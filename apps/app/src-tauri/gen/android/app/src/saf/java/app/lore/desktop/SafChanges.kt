package app.lore.desktop

import android.net.Uri
import android.provider.DocumentsContract as DC
import android.provider.DocumentsContract.Document as Doc
import java.io.IOException
import java.io.InputStream
import java.security.MessageDigest

private fun ByteArray.info() = TransferInfo(size.toLong(), MessageDigest.getInstance("SHA-256").digest(this).hex())

internal fun SafTree.create(parent: Uri, name: String, text: String? = null) =
  createEntry(parent, name, text?.toByteArray()?.let { it.inputStream() to it.info() })

private fun SafTree.createEntry(
  parent: Uri,
  name: String,
  data: Pair<InputStream, TransferInfo>?,
): SafTree.Entry {
  val before = list(parent)
  check(before.keys.none { it.equals(name, ignoreCase = true) }) { "同名条目已存在" }
  val mime = if (data == null) Doc.MIME_TYPE_DIR else if (name.endsWith(".json")) "application/json" else "application/octet-stream"
  val uri = provider.await { requireNotNull(DC.createDocument(resolver, parent, mime, name)) }
  check(before.values.none { it.uri == uri }) { "未获得新文档，请检查目录" }
  val after = list(parent)
  val actual = after[name]
  check(actual != null && actual.uri == uri && actual.directory == (data == null) &&
    after.keys == before.keys + name) { "无法确认新建条目，请检查目录" }
  if (data == null) {
    check(list(uri).isEmpty()) { "新建目录已有内容，已停止操作" }
  } else {
    val (input, info) = data
    check(resolver.readInto(uri, 0).length == 0L) { "新建文档已有内容，已停止写入" }
    if (info.length > 0) {
      val current = list(parent)[name]
      check(current != null && !current.directory && current.uri == uri) { "新建文档标识已变化，已停止写入" }
      resolver.write(current, input, info)
      check(list(parent)[name]?.uri == uri && resolver.readInto(uri, info.length) == info) {
        "副本回读不一致，请检查目录"
      }
    }
  }
  return actual
}

internal fun SafTree.exportCopy(stem: String, extension: String, data: InputStream, info: TransferInfo): SafTree.Entry {
  require(stem.startsWith("恢复-") && '/' !in stem && '\\' !in stem)
  check(canCreate(null)) { "目标目录不支持新建" }
  val occupied = list(root).keys.map { it.lowercase() }.toSet()
  var name = "$stem.$extension"
  var index = 2
  while (name.lowercase() in occupied) name = "$stem (${index++}).$extension"
  return createEntry(root, name, data to info)
}

// Never compare IDs across a rename. Hash even hidden files and attachments, and
// include empty directories so an incomplete copy cannot pass verification.
internal fun SafTree.snapshot(
  entry: SafTree.Entry, rel: String, identities: MutableMap<String, String>?,
): Map<String, String> {
  val result = sortedMapOf<String, String>()
  val seen = mutableSetOf(root)
  val budget = ListingBudget()
  // A top-level directory containing its own marker is rejected below.
  val markedBook = rel.contains('/') && hasMarker(rel)
  fun visit(item: SafTree.Entry, path: String, depth: Int) {
    check(depth <= 48 && seen.add(item.uri)) { "目录重复、循环或层级过深" }
    budget.entry(path)
    budget.text(item.uri.encodedPath)
    identities?.put(path, snapshotIdentity(item.uri.toString(), item.directory, markedBook))
    if (item.directory) {
      val children = list(item.uri)
      check(children[".lore"]?.takeIf { it.directory }?.let { list(it.uri)["book.json"] } == null) {
        "暂不改动含有书籍标记的目录"
      }
      result[path] = "dir"
      for (child in children.values) visit(child, if (path.isEmpty()) child.name else "$path/" + child.name, depth + 1)
    } else {
      result[path] = resolver.readInto(item.uri, RAW_LIMIT).hash
    }
  }
  visit(entry, "", 0)
  return result
}

private data class Location(
  val parent: Uri,
  val entries: Map<String, SafTree.Entry>,
  val old: SafTree.Entry?,
  val new: SafTree.Entry?,
  val identity: String,
)

private fun SafTree.locate(rel: String, target: String, action: String?): Location {
  val dir = target.substringBeforeLast('/', "")
  val name = target.substringAfterLast('/')
  require(rel.isEmpty() || dir == rel.substringBeforeLast('/', ""))
  if (action != null && dir.isNotEmpty() && hasMarker(dir)) {
    // Check the source itself too. The parent of the content root is the book.
    val inContent = (rel.ifEmpty { target }).substringAfter('/', "").substringBefore('/') == "正文"
    check(!inContent && !(name == "正文" && '/' !in dir)) { "验证版暂不修改章节结构" }
  }
  val folder = if (dir.isEmpty()) null else find(dir).also { check(it.directory) }
  val parent = folder?.uri ?: root
  val entries = list(parent)
  val oldName = rel.substringAfterLast('/')
  check(entries.keys.none { (it.equals(name, true) && it != name) || (it.equals(oldName, true) && it != oldName) }) {
    "存在大小写相近的名字，请核对目录"
  }
  val old = entries[oldName]
  val new = entries[name]
  // Verify eligibility before a plan is made, then verify again just before committing.
  if (action != null) {
    when (action) {
      "document", "directory" -> check(rel.isEmpty() && canCreate(folder)) { "目录不支持新建" }
      "rename" -> {
        check(old != null && (old.directory || old.name.endsWith(".md", true))) { "无法定位改名源" }
        check(old.flags and Doc.FLAG_SUPPORTS_RENAME != 0) { "不支持改名" }
      }
      else -> error("未知结构操作")
    }
  }
  val id = old?.uri ?: new?.uri ?: parent
  return Location(parent, entries, old, new, id.identity())
}

internal fun SafTree.observe(rel: String, target: String, action: String?): Map<String, Any> {
  val at = locate(rel, target, action)
  // A review can accept only one occupied position. Collect its object IDs in
  // the same walk that hashes bytes, so descendants are never rebound by path.
  val identities = mutableMapOf<String, String>()
  return buildMap {
    put("names", at.entries.keys.toList())
    put("parentIdentity", at.parent.identity())
    put("identity", at.identity)
    at.old?.let { put("old", snapshot(it, rel, identities)) }
    at.new?.let { put("new", snapshot(it, target, if (at.old == null) identities else null)) }
    put("identities", identities)
  }
}

internal class UncertainChange(cause: Exception) : IOException("文件操作结果未确认，请重新扫描，勿重复操作。", cause)

internal fun SafTree.change(
  op: String, rel: String, name: String, expected: Map<String, String>,
  identities: Map<String, String>, parentIdentity: String, identity: String, names: Set<String>, fault: String?,
): String {
  val creating = op == "document" || op == "directory"
  val dir = if (creating) rel else rel.substringBeforeLast('/', "")
  val source = if (creating) "" else rel
  val target = if (dir.isEmpty()) name else "$dir/$name"
  if (!creating) {
    val observed = mutableMapOf<String, String>()
    check(snapshot(find(rel), rel, observed) == expected && observed == identities) { "改名前内容或文件身份已变化" }
  }
  requireGrant()
  val at = locate(source, target, op)
  check(at.parent.identity() == parentIdentity && at.identity == identity && at.entries.keys == names && at.new == null) {
    "父目录、同级条目或文档标识已变化"
  }
  try {
    // Return the provider's receipt before any fallible readback. Rust records
    // it durably and checks the directory and both snapshots before committing.
    val targetUri = if (creating) {
      val mime = if (op == "directory") Doc.MIME_TYPE_DIR else "application/octet-stream"
      val uri = provider.await { requireNotNull(DC.createDocument(resolver, at.parent, mime, name)) }
      if (fault == "pauseCreate") {
        android.util.Log.i("LoreSAF", "paused after provider create")
        Thread.sleep(30000)
        throw IOException("模拟新建回调丢失")
      }
      uri
    } else {
      val entry = requireNotNull(at.old)
      val uri = provider.await { requireNotNull(DC.renameDocument(resolver, entry.uri, name)) }
      if (fault == "pauseRename") {
        android.util.Log.i("LoreSAF", "paused after provider rename")
        Thread.sleep(30000)
        throw IOException("模拟改名回调丢失")
      }
      uri
    }
    return targetUri.identity()
  } catch (e: Exception) {
    throw UncertainChange(e)
  }
}
