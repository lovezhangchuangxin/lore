package app.lore.desktop

import java.io.File
import java.io.FileInputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.security.MessageDigest
import java.util.concurrent.Callable
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicBoolean

internal const val DOCUMENT_LIMIT = 16L * 1024 * 1024
internal const val ARCHIVE_LIMIT = 3 * DOCUMENT_LIMIT + 65536 + 44
internal const val RAW_LIMIT = 128L * 1024 * 1024

internal fun ByteArray.hex() = joinToString("") { "%02x".format(it) }

internal fun providerIdentity(uri: String): String =
  MessageDigest.getInstance("SHA-256").digest(uri.toByteArray()).hex()

// A foreground scan can update the current classification while the editor
// still holds the earlier one. Bind the marker state to that editor's token.
internal fun documentIdentity(uri: String, markedBook: Boolean) = providerIdentity("$markedBook:$uri")

// Provider receipts contain the raw URI. File entries in a subtree must instead
// match the editor, including the marker of their top-level directory.
internal fun snapshotIdentity(uri: String, directory: Boolean, markedBook: Boolean) =
  if (directory) providerIdentity(uri) else documentIdentity(uri, markedBook)

internal data class TransferInfo(val length: Long, val hash: String)

/** No provider output stream was opened, so no bytes could have been written. */
internal class WriteNotStarted(message: String, cause: Throwable? = null) : IOException(message, cause)

/** Only the open call is classified; a timeout or failure after open stays uncertain. */
internal inline fun <T : Any> openWriteStream(open: () -> T?): T {
  try {
    return open() ?: throw WriteNotStarted("尚未开始写入：提供方未返回输出流。")
  } catch (error: WriteNotStarted) {
    throw error
  } catch (error: Exception) {
    val reason = error.message?.takeIf { it.isNotBlank() } ?: error.javaClass.simpleName
    throw WriteNotStarted("尚未开始写入：无法打开提供方输出流。$reason", error)
  }
}

/** A short stream or a stream lying about its length is not a completed transfer. */
internal fun InputStream.transfer(
  limit: Long,
  length: Long?,
  target: OutputStream? = null,
  active: () -> Unit = {},
): TransferInfo {
  require(limit in 0..RAW_LIMIT)
  val cap = length ?: limit
  check(cap in 0..limit) { "文件大小异常或超过限制" }
  val buffer = ByteArray(65536)
  val digest = MessageDigest.getInstance("SHA-256")
  var count = 0L
  while (true) {
    active()
    val n = read(buffer, 0, minOf(buffer.size.toLong(), cap - count + 1).toInt())
    if (n < 0) break
    check(n > 0 && n <= cap - count) { "文件长度变化、超限或读取中断" }
    active()
    target?.write(buffer, 0, n)
    digest.update(buffer, 0, n)
    count += n
  }
  check(length == null || count == length) { "文件长度变化或读取不完整" }
  return TransferInfo(count, digest.digest().hex())
}

// Only Rust allocates transfer slots. Never accept a path or follow a link into the journal.
internal fun transferSlot(data: File, token: String): File {
  require(token.matches(Regex("[0-9a-f]{64}")))
  val slot = File(File(data.canonicalFile, "saf-transfer"), token)
  check(slot.canonicalFile == slot && slot.isFile) { "未找到本次传输文件" }
  return slot
}

/** Check before touching the provider, keep the descriptor open and hash again as we write. */
internal fun <T> File.withVerifiedInput(expected: TransferInfo, limit: Long, block: (FileInputStream) -> T): T =
  inputStream().use { input ->
    check(input.transfer(limit, expected.length) == expected) { "传输文件已变化，已停止写入" }
    input.channel.position(0)
    block(input)
  }

/**
 * One provider call in flight. A timeout ends the wait, not necessarily the operation.
 * Reject subsequent work until the late call actually returns. Never replay a mutation.
 */
internal class ProviderCalls(private val timeoutMs: Long = 10000) : AutoCloseable {
  private val worker = Executors.newSingleThreadExecutor()
  private val cancellation = Executors.newSingleThreadExecutor()
  private val pending = AtomicBoolean(false)

  fun <T> await(cancel: (() -> Unit)? = null, call: (active: () -> Unit) -> T): T {
    if (!pending.compareAndSet(false, true)) throw IOException("提供方上次操作仍未结束，请稍后再核对")
    val expired = AtomicBoolean(false)
    val active = { if (expired.get()) throw IOException("提供方操作超时") }
    val result = worker.submit(Callable {
      try {
        active()
        call(active)
      } finally {
        pending.set(false)
      }
    })
    try {
      return result.get(timeoutMs, TimeUnit.MILLISECONDS)
    } catch (e: ExecutionException) {
      throw e.cause ?: e
    } catch (e: Exception) {
      expired.set(true)
      // A remote CancellationSignal can itself block. Do not block the response on it.
      if (cancel != null) cancellation.execute { cancel() }
      if (e is TimeoutException) throw IOException("提供方操作超时，结果未确认，请稍后核对", e)
      throw e
    }
  }

  override fun close() {
    worker.shutdown()
    cancellation.shutdown()
  }
}
