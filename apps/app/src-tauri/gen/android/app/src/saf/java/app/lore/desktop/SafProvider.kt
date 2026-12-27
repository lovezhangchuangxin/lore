package app.lore.desktop

import android.content.ContentResolver
import android.database.Cursor
import android.net.Uri
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.os.StatFs
import android.provider.DocumentsContract as DC
import android.provider.DocumentsContract.Document as Doc
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream

// The plugin command queue is serial. Keep a separate, bounded wait for each
// ContentResolver call, including cursor traversal and stream close.
internal val provider = ProviderCalls()

internal fun <T> ContentResolver.queryComplete(uri: Uri, columns: Array<String>, read: (Cursor) -> T): T {
  val signal = CancellationSignal()
  return provider.await(signal::cancel) { active ->
    val cursor = query(uri, columns, null, null, null, signal) ?: throw IOException("查询无结果")
    cursor.use {
      active()
      val result = read(it)
      check(!it.extras.getBoolean(DC.EXTRA_LOADING) && !it.extras.containsKey(DC.EXTRA_ERROR)) {
        "提供方尚未返回完整结果"
      }
      active()
      result
    }
  }
}

private fun ContentResolver.reportedSize(uri: Uri): Long? =
  queryComplete(uri, arrayOf(Doc.COLUMN_SIZE)) {
    check(it.moveToFirst() && it.count == 1) { "文件信息不完整" }
    if (it.isNull(0)) null else it.getLong(0).also { n -> check(n >= 0) { "文件长度异常" } }
  }

/**
 * Require a verifiable length for documents, including the original before a
 * destructive write. A picked import can also be checked against its envelope.
 */
internal fun ContentResolver.readInto(
  uri: Uri,
  limit: Long,
  target: OutputStream? = null,
  archive: Boolean = false,
  size: Long? = reportedSize(uri),
): TransferInfo {
  check(size != null || archive) { "提供方未报告文件长度，无法安全核对" }
  check(size == null || size <= limit) { "文件过大，超过验证版读取限制" }
  val info = provider.await { active ->
    (openInputStream(uri) ?: throw IOException("无法打开文件")).use { it.transfer(limit, size, target, active) }
  }
  check(reportedSize(uri) == size) { "读取时文件长度发生变化" }
  return info
}

// Only for small book markers and the fixed, debug-only probe fixtures.
internal fun ContentResolver.smallBytes(uri: Uri, limit: Long): ByteArray {
  val out = ByteArrayOutputStream()
  readInto(uri, limit, out)
  return out.toByteArray()
}

internal fun ContentResolver.receive(uri: Uri, slot: File, limit: Long, archive: Boolean = false): TransferInfo {
  check(slot.length() == 0L) { "传输文件已占用" }
  val size = reportedSize(uri)
  val required = size ?: limit
  check(required <= limit && StatFs(slot.path).availableBytes >= required + 65536) { "传输文件超限或本机空间不足" }
  // MODE_WRITE_ONLY without CREATE/TRUNCATE. A canceled Rust request must
  // never cause an old transfer file to be created again by a late callback.
  val fd = ParcelFileDescriptor.open(slot, ParcelFileDescriptor.MODE_WRITE_ONLY)
  return ParcelFileDescriptor.AutoCloseOutputStream(fd).use { output ->
    check(output.channel.size() == 0L) { "传输文件已占用" }
    readInto(uri, limit, output, archive, size).also { output.fd.sync() }
  }
}

internal fun ContentResolver.write(
  file: SafTree.Entry,
  data: InputStream,
  info: TransferInfo,
  fault: String? = null,
) {
  if (file.directory || file.flags and Doc.FLAG_SUPPORTS_WRITE == 0) {
    throw WriteNotStarted("尚未开始写入：文档不支持写入。")
  }
  provider.await { active ->
    // A timeout before opening must remain uncertain, not become "not started".
    active()
    val stream = openWriteStream { openOutputStream(file.uri, "wt") }
    stream.use {
      if (fault == "pause") {
        android.util.Log.i("LoreSAF", "paused after provider truncate")
        Thread.sleep(30000)
        throw IOException("测试中断超时")
      }
      val out = if (fault == "short") shortWrite(it, info.length / 2) else it
      check(data.transfer(info.length, info.length, out, active) == info) { "传输文件在写入时变化" }
      it.flush()
    }
  }
}
