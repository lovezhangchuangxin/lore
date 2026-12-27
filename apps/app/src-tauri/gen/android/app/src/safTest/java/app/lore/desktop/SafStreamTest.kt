package app.lore.desktop

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.nio.file.Files
import java.security.MessageDigest
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import org.junit.Assert.*
import org.junit.Test

class SafStreamTest {
  @Test fun subtreeFilesMatchEditorIdentityAndDirectoryIdsMatchProviderReceipts() {
    val uri = "content://provider/document/id"
    fun digest(value: String) = MessageDigest.getInstance("SHA-256").digest(value.toByteArray()).hex()
    for (book in listOf(false, true)) {
      val file = snapshotIdentity(uri, directory = false, markedBook = book)
      assertEquals(documentIdentity(uri, book), file)
      assertEquals(digest("$book:$uri"), file)
      assertNotEquals(providerIdentity(uri), file)
      assertEquals(digest(uri), snapshotIdentity(uri, directory = true, markedBook = book))
    }
  }

  @Test fun editorIdentityBindsDocumentUriAndBookMarker() {
    val uri = "content://provider/document/id"
    val original = documentIdentity(uri, false)
    assertEquals(original, documentIdentity(uri, false))
    assertNotEquals(original, documentIdentity(uri, true))
    assertNotEquals(original, documentIdentity("$uri-2", false))
  }

  @Test fun streamsFullThreePartArchiveWithoutLargeBuffers() {
    val size = 3 * 16L * 1024 * 1024 + 65536 + 44
    val expected = MessageDigest.getInstance("SHA-256")
    var remaining = size
    var written = 0L
    val source = object : InputStream() {
      override fun read(): Int = error("unexpected byte read")
      override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        assertTrue(buffer.size <= 65536)
        if (remaining == 0L) return -1
        val n = minOf(length.toLong(), remaining, 32767L).toInt()
        buffer.fill(remaining.toByte(), offset, offset + n)
        expected.update(buffer, offset, n)
        remaining -= n
        return n
      }
    }
    val target = object : OutputStream() {
      override fun write(b: Int) = error("unexpected byte write")
      override fun write(buffer: ByteArray, offset: Int, length: Int) {
        assertTrue(length <= 65536)
        written += length
      }
    }
    val result = source.transfer(ARCHIVE_LIMIT, size, target)
    assertEquals(size, written)
    assertEquals(TransferInfo(size, expected.digest().hex()), result)
  }

  @Test fun rejectsExtraBytesShortReadAndStalledStreams() {
    val bytes = byteArrayOf(0, 1, 2, 3)
    assertThrows(IllegalStateException::class.java) { bytes.inputStream().transfer(5, 5) }
    assertThrows(IllegalStateException::class.java) { bytes.inputStream().transfer(5, 3) }
    assertThrows(IllegalStateException::class.java) { bytes.inputStream().transfer(3, null) }
    assertThrows(IllegalStateException::class.java) { bytes.inputStream().transfer(3, 4) }
    assertThrows(IllegalArgumentException::class.java) { bytes.inputStream().transfer(RAW_LIMIT + 1, 4) }
    val stalled = object : InputStream() {
      override fun read() = 0
      override fun read(buffer: ByteArray, offset: Int, length: Int) = 0
    }
    assertThrows(IllegalStateException::class.java) { stalled.transfer(10, null) }
  }

  @Test fun shortWritesAndTargetFailureAreObservable() {
    val original = ByteArray(150003) { (it % 127).toByte() }
    val sink = ByteArrayOutputStream()
    val info = original.inputStream().transfer(DOCUMENT_LIMIT, null, shortWrite(sink, 75001))
    assertArrayEquals(original.copyOf(75001), sink.toByteArray())
    assertNotEquals(info.hash, sink.toByteArray().inputStream().transfer(DOCUMENT_LIMIT, null).hash)
    val failing = object : OutputStream() {
      override fun write(b: Int) { throw IOException("no space") }
    }
    assertThrows(IOException::class.java) { original.inputStream().transfer(DOCUMENT_LIMIT, null, failing) }
  }

  @Test fun onlyExistingUnchangedTransfersCanReachTheWriter() {
    val root = Files.createTempDirectory("lore-test-").toFile()
    try {
      val dir = File(root, "saf-transfer").apply { mkdir() }
      val token = "a".repeat(64)
      val file = File(dir, token)
      assertThrows(IllegalArgumentException::class.java) { transferSlot(root, "../draft") }
      assertThrows(IllegalStateException::class.java) { transferSlot(root, token) }
      val bytes = byteArrayOf(0xff.toByte(), 0xfe.toByte(), 0x41, 0, 13, 0, 10, 0)
      val info = bytes.inputStream().transfer(DOCUMENT_LIMIT, null)
      file.writeBytes(bytes)
      transferSlot(root, token).withVerifiedInput(info, DOCUMENT_LIMIT) { assertArrayEquals(bytes, it.readBytes()) }
      file.writeBytes(bytes.reversedArray())
      assertThrows(IllegalStateException::class.java) {
        transferSlot(root, token).withVerifiedInput(info, DOCUMENT_LIMIT) { fail("replaced data reached writer") }
      }
      val link = "b".repeat(64)
      Files.createSymbolicLink(File(dir, link).toPath(), file.toPath())
      assertThrows(IllegalStateException::class.java) { transferSlot(root, link) }
    } finally {
      root.deleteRecursively()
    }
  }

  @Test fun openingTheOutputStreamClassifiesOnlyPreWriteFailuresAsNotStarted() {
    val stream = ByteArrayOutputStream()
    assertSame(stream, openWriteStream { stream })
    for (error in listOf(IOException("no stream"), FileNotFoundException("gone"), SecurityException("revoked"))) {
      val wrapped = assertThrows(WriteNotStarted::class.java) { openWriteStream<String> { throw error } }
      assertSame(error, wrapped.cause)
      assertTrue(wrapped.message!!.contains("尚未开始写入"))
    }
    val missing = assertThrows(WriteNotStarted::class.java) { openWriteStream<String> { null } }
    assertTrue(missing.message!!.contains("尚未开始写入"))

    // Failures after open are never reclassified as pre-write rejections.
    val bytes = byteArrayOf(1, 2, 3)
    assertThrows(IOException::class.java) {
      val output = openWriteStream { object : OutputStream() {
        override fun write(b: Int) { throw IOException("short write") }
        override fun write(buffer: ByteArray, offset: Int, length: Int) { throw IOException("short write") }
      } }
      bytes.inputStream().transfer(DOCUMENT_LIMIT, bytes.size.toLong(), output)
    }.also { assertFalse(it is WriteNotStarted) }
  }

  @Test fun timeoutWhileOpeningTheOutputStreamIsNotReportedAsPreWrite() {
    val release = CountDownLatch(1)
    val finish = CountDownLatch(1)
    ProviderCalls(timeoutMs = 250).use { calls ->
      try {
        assertThrows(IOException::class.java) {
          calls.await { active ->
            try {
              active()
              openWriteStream {
                release.await(5, TimeUnit.SECONDS)
                ByteArrayOutputStream()
              }
            } finally {
              finish.countDown()
            }
          }
        }.also { assertFalse(it is WriteNotStarted) }
        assertThrows(IOException::class.java) { calls.await { "still pending" } }
      } finally {
        release.countDown()
      }
      assertTrue(finish.await(5, TimeUnit.SECONDS))
    }
  }

  @Test fun timeoutQuarantinesLateWorkAndNeverRunsAQueuedMutation() {
    val cancel = CountDownLatch(1)
    val release = CountDownLatch(1)
    val finished = CountDownLatch(1)
    val lateMutation = AtomicBoolean(false)
    ProviderCalls(timeoutMs = 250).use { calls ->
      try {
        assertThrows(IOException::class.java) {
          calls.await(cancel::countDown) { active ->
            try {
              release.await()
              active()
              lateMutation.set(true)
            } finally {
              finished.countDown()
            }
          }
        }
        assertTrue(cancel.await(1, TimeUnit.SECONDS))
        assertThrows(IOException::class.java) { calls.await { fail("provider is still pending") } }
      } finally {
        release.countDown()
      }
      assertTrue(finished.await(1, TimeUnit.SECONDS))
      assertFalse(lateMutation.get())
    }
  }

  @Test fun providerExceptionsKeepTheirTypeAndDoNotPoisonNextCall() {
    ProviderCalls().use { calls ->
      assertThrows(SecurityException::class.java) { calls.await { throw SecurityException("permission") } }
      assertEquals("complete", calls.await { "complete" })
    }
  }

  @Test fun streamCanceledWhileReadingCannotWriteTheLateChunk() {
    var canceled = false
    val source = object : InputStream() {
      override fun read() = error("unexpected byte read")
      override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        canceled = true
        return 1
      }
    }
    val output = ByteArrayOutputStream()
    assertThrows(IOException::class.java) {
      source.transfer(1, 1, output) { if (canceled) throw IOException("timeout") }
    }
    assertEquals(0, output.size())
  }

  @Test fun boundedMetadataCannotBecomeAPartialDirectory() {
    val wide = ListingBudget()
    repeat(10000) { wide.entry("$it.md") }
    assertThrows(IllegalStateException::class.java) { wide.entry("another.md") }
    val large = ListingBudget()
    val title = "文".repeat(4096)
    repeat(512) { large.text(title) }
    assertThrows(IllegalStateException::class.java) { large.text("末") }
  }
}
