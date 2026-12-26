package app.lore.desktop

import android.content.ContentResolver
import android.net.Uri
import android.provider.DocumentsContract as DC
import android.provider.DocumentsContract.Document as Doc
import java.io.FileNotFoundException
import java.io.IOException
import java.security.MessageDigest

/** A fresh lookup for each operation. Never derive a child ID from a display name. */
internal class SafTree(val resolver: ContentResolver, val tree: Uri, requirePersisted: Boolean = true) {
  data class Entry(val uri: Uri, val name: String, val directory: Boolean, val flags: Int, val modified: Long?)
  data class Listing(val name: String, val children: List<Listing>?, val marker: String?, val first: String?)
  val root = DC.buildDocumentUriUsingTree(tree, DC.getTreeDocumentId(tree))

  init {
    if (requirePersisted && !resolver.persistedUriPermissions.any { it.uri == tree && it.isReadPermission && it.isWritePermission }) {
      throw SecurityException("请重新选择书库目录并允许读写")
    }
    // This debug APK only accepts dedicated test libraries.
    val name = resolver.query(root, arrayOf(Doc.COLUMN_DISPLAY_NAME), null, null, null)?.use {
      if (it.moveToFirst()) it.getString(0) else null
    }
    check(name?.matches(Regex("LoreSAF-[a-zA-Z0-9-]+")) == true) { "验证版仅打开 LoreSAF- 开头的测试目录" }
  }

  fun list(parent: Uri): Map<String, Entry> {
    val children = DC.buildChildDocumentsUriUsingTree(tree, DC.getDocumentId(parent))
    val columns = arrayOf(Doc.COLUMN_DOCUMENT_ID, Doc.COLUMN_DISPLAY_NAME, Doc.COLUMN_MIME_TYPE,
      Doc.COLUMN_FLAGS, Doc.COLUMN_LAST_MODIFIED)
    val entries = linkedMapOf<String, Entry>()
    val cursor = resolver.query(children, columns, null, null, null) ?: throw IOException("目录暂时不可用")
    cursor.use {
      while (it.moveToNext()) {
        val name = it.getString(1) ?: throw IOException("缺少显示名")
        check(name.isNotEmpty() && name != "." && name != ".." && '/' !in name && '\\' !in name)
        val entry = Entry(DC.buildDocumentUriUsingTree(tree, it.getString(0)), name,
          it.getString(2) == Doc.MIME_TYPE_DIR, it.getInt(3), if (it.isNull(4)) null else it.getLong(4))
        check(entries.put(name, entry) == null) { "同名条目无法安全定位" }
      }
      if (it.extras.getBoolean(DC.EXTRA_LOADING) || it.extras.containsKey(DC.EXTRA_ERROR)) {
        throw IOException("目录尚未完整加载")
      }
    }
    return entries
  }

  fun find(rel: String): Entry {
    var parent = root
    val parts = rel.split('/')
    for ((i, name) in parts.withIndex()) {
      require(name.isNotEmpty() && !name.startsWith('.') && '\\' !in name)
      val child = list(parent)[name] ?: throw FileNotFoundException(rel)
      if (i == parts.lastIndex) return child
      check(child.directory)
      parent = child.uri
    }
    throw FileNotFoundException(rel)
  }

  private fun marker(entries: Map<String, Entry>): Entry? = entries[".lore"]?.takeIf { it.directory }
    ?.let { list(it.uri)["book.json"] }?.takeUnless { it.directory }

  fun hasMarker(rel: String) = marker(list(find(rel.substringBefore('/')).uri)) != null

  private fun input(uri: Uri) = resolver.openInputStream(uri) ?: throw IOException("无法读取文档")
  fun bytes(entry: Entry): ByteArray {
    require(!entry.directory)
    return input(entry.uri).use { it.readBytes() }
  }

  fun scan(): List<Listing> {
    val seen = mutableSetOf(root)
    fun visit(entries: Map<String, Entry>, depth: Int): List<Listing> {
      check(depth <= 48) { "目录层级过深" }
      return entries.values.mapNotNull { e ->
        when {
          e.name.startsWith('.') -> null
          e.directory -> {
            check(seen.add(e.uri)) { "目录重复或循环" }
            val items = list(e.uri)
            val meta = marker(items)?.let { String(bytes(it), Charsets.UTF_8) }
            Listing(e.name, visit(items, depth + 1), meta, null)
          }
          e.name.endsWith(".md", ignoreCase = true) -> {
            val first = input(e.uri).bufferedReader().use { it.readLine() }
            Listing(e.name, null, null, first)
          }
          else -> null
        }
      }
    }
    return visit(list(root), 0)
  }

  fun write(file: Entry, data: ByteArray, afterTruncate: () -> Unit = {}) {
    check(!file.directory && file.flags and Doc.FLAG_SUPPORTS_WRITE != 0) { "文档不支持写入" }
    val stream = resolver.openOutputStream(file.uri, "wt") ?: throw IOException("无法打开写入流")
    stream.use {
      afterTruncate()
      it.write(data)
      it.flush()
    }
  }

  fun replace(rel: String, expected: String, data: ByteArray, fault: String?) {
    val file = find(rel)
    val digest = MessageDigest.getInstance("SHA-256").digest(bytes(file)).joinToString("") { "%02x".format(it) }
    if (digest != expected) throw ConcurrentModificationException("保存前正文已变化")
    write(file, if (fault == "short") data.copyOf(data.size / 2) else data) {
      if (fault == "pause") {
        android.util.Log.i("LoreSAF", "paused after provider truncate")
        Thread.sleep(30000)
        throw IOException("测试中断超时")
      }
    }
  }
}

internal fun SafTree.create(parent: Uri, name: String, text: String? = null) =
  createEntry(parent, name, text?.toByteArray())

private fun SafTree.createEntry(parent: Uri, name: String, data: ByteArray?): SafTree.Entry {
  val before = list(parent)
  check(before.keys.none { it.equals(name, ignoreCase = true) }) { "同名条目已存在" }
  val mime = if (data == null) Doc.MIME_TYPE_DIR else "application/octet-stream"
  val uri = requireNotNull(DC.createDocument(resolver, parent, mime, name))
  check(before.values.none { it.uri == uri }) { "未获得新文档，请检查目录" }
  val actual = list(parent).values.single { it.uri == uri }
  check(actual.name == name && actual.directory == (data == null)) { "无法确认新建条目，请检查目录" }
  if (data != null) {
    check(bytes(actual).isEmpty()) { "新建文档已有内容，已停止写入，请检查目录" }
    write(actual, data)
    val saved = list(parent)[name]
    check(saved != null && saved.uri == uri && bytes(saved).contentEquals(data)) {
      "副本回读不一致，请检查目录"
    }
  }
  return actual
}

internal fun SafTree.exportCopy(stem: String, data: ByteArray): String {
  require(stem.startsWith("恢复-") && '/' !in stem && '\\' !in stem)
  val occupied = list(root).keys.map { it.lowercase() }.toSet()
  var name = "$stem.md"
  var index = 2
  while (name.lowercase() in occupied) name = "$stem (${index++}).md"
  return createEntry(root, name, data).name
}

// The spike does not migrate directory subtrees or book metadata.
internal fun SafTree.change(op: String, rel: String, name: String): Boolean {
  val creating = op == "document" || op == "directory"
  val dir = if (creating) rel else rel.substringBeforeLast('/', "")
  val parent = if (dir.isEmpty()) root else find(dir).also { check(it.directory) }.uri
  if (dir.isNotEmpty() && hasMarker(dir)) {
    check(dir.substringAfter('/', "").substringBefore('/') != "正文" && !(name == "正文" && '/' !in dir)) {
      "验证版暂不修改章节结构"
    }
  }
  if (creating) {
    create(parent, name, if (op == "document") "" else null)
    return true
  }
  val entry = find(rel)
  check(!entry.directory && entry.name.endsWith(".md", true)) { "验证版仅支持普通文档" }
  if (op == "rename") {
    check(entry.flags and Doc.FLAG_SUPPORTS_RENAME != 0) { "不支持改名" }
    check(list(parent).keys.none { it.equals(name, true) }) { "同名条目已存在" }
    val before = bytes(entry)
    val uri = requireNotNull(DC.renameDocument(resolver, entry.uri, name))
    val items = list(parent)
    val actual = items.values.single { it.uri == uri }
    check(entry.name !in items && actual.name == name && bytes(actual).contentEquals(before)) {
      "改名结果与请求不符，请重新扫描书库"
    }
  } else {
    check(op == "delete" && entry.flags and Doc.FLAG_SUPPORTS_DELETE != 0) { "不支持删除" }
    check(DC.deleteDocument(resolver, entry.uri) && entry.name !in list(parent)) { "删除结果未确认" }
  }
  return true
}
