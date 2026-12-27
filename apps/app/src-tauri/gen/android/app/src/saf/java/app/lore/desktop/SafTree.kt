package app.lore.desktop

import android.content.ContentResolver
import android.net.Uri
import android.provider.DocumentsContract as DC
import android.provider.DocumentsContract.Document as Doc
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream

internal fun Uri.identity() = providerIdentity(toString())

/** Bound listing metadata independently of the size of individual manuscripts. */
internal class ListingBudget {
  private var remaining = 2 * 1024 * 1024
  private var entries = 10000

  fun entry(path: String) {
    check(--entries >= 0) { "目录项过多，无法完整核对" }
    text(path)
  }

  fun text(value: String?) {
    remaining -= value?.length ?: 0
    check(remaining >= 0) { "目录信息过大，无法完整核对" }
  }
}

/** A fresh lookup for each operation. Never derive a child ID from a display name. */
internal class SafTree(val resolver: ContentResolver, val tree: Uri, requirePersisted: Boolean = true) {
  data class Entry(val uri: Uri, val name: String, val directory: Boolean, val flags: Int, val modified: Long?)
  data class Listing(val name: String, val children: List<Listing>?, val marker: String?, val first: String?, val entryKey: String)
  private val rootFlags: Int
  val root = DC.buildDocumentUriUsingTree(tree, DC.getTreeDocumentId(tree))
  val rootName: String

  init {
    require(tree.scheme == "content" && DC.isTreeUri(tree) && tree.pathSegments.size == 2 &&
      tree.query == null && tree.fragment == null) { "书库地址无效" }
    if (requirePersisted) requireGrant()
    // This debug APK only accepts dedicated test libraries.
    val columns = arrayOf(Doc.COLUMN_DISPLAY_NAME, Doc.COLUMN_FLAGS, Doc.COLUMN_DOCUMENT_ID, Doc.COLUMN_MIME_TYPE)
    val (name, flags) = resolver.queryComplete(root, columns) {
      check(it.moveToFirst() && it.count == 1 && it.getString(2) == DC.getTreeDocumentId(tree) &&
        it.getString(3) == Doc.MIME_TYPE_DIR) { "目录属性不完整" }
      it.getString(0) to it.getInt(1)
    }
    rootFlags = flags
    check(name?.matches(Regex("LoreSAF-[a-zA-Z0-9-]+")) == true) { "验证版仅打开 LoreSAF- 开头的测试目录" }
    rootName = name
  }

  fun requireGrant() {
    if (!provider.await { resolver.persistedUriPermissions.any { it.uri == tree && it.isReadPermission && it.isWritePermission } }) {
      throw SecurityException("请重新选择书库目录并允许读写")
    }
  }

  fun list(parent: Uri): Map<String, Entry> {
    val children = DC.buildChildDocumentsUriUsingTree(tree, DC.getDocumentId(parent))
    val columns = arrayOf(Doc.COLUMN_DOCUMENT_ID, Doc.COLUMN_DISPLAY_NAME, Doc.COLUMN_MIME_TYPE,
      Doc.COLUMN_FLAGS, Doc.COLUMN_LAST_MODIFIED)
    val entries = linkedMapOf<String, Entry>()
    val budget = ListingBudget()
    val ids = mutableSetOf(parent, root)
    resolver.queryComplete(children, columns) {
      while (it.moveToNext()) {
        val id = it.getString(0) ?: throw IOException("缺少文档标识")
        val name = it.getString(1) ?: throw IOException("缺少显示名")
        check(id.isNotEmpty() && name.isNotEmpty() && name != "." && name != ".." &&
          '/' !in name && '\\' !in name && 0.toChar() !in name) { "目录项名称或标识异常" }
        budget.entry(name)
        budget.text(id)
        val entry = Entry(DC.buildDocumentUriUsingTree(tree, id), name,
          it.getString(2) == Doc.MIME_TYPE_DIR, it.getInt(3), if (it.isNull(4)) null else it.getLong(4))
        check(!it.isNull(2) && ids.add(entry.uri)) { "目录项缺失或重复" }
        check(entries.put(name, entry) == null) { "同名条目无法安全定位" }
      }
      check(entries.size == it.count) { "目录尚未完整加载" }
    }
    return entries
  }

  fun find(rel: String): Entry {
    var parent = root
    val parts = rel.split('/')
    require(parts.size <= 50)
    val seen = mutableSetOf(root)
    for ((i, name) in parts.withIndex()) {
      require(name.isNotEmpty() && !name.startsWith('.') && '\\' !in name)
      val child = list(parent)[name] ?: throw FileNotFoundException(rel)
      check(seen.add(child.uri)) { "目录项循环" }
      if (i == parts.lastIndex) return child
      check(child.directory)
      parent = child.uri
    }
    throw FileNotFoundException(rel)
  }

  private fun marker(entries: Map<String, Entry>): Entry? = entries[".lore"]?.takeIf { it.directory }
    ?.let { list(it.uri)["book.json"] }?.takeUnless { it.directory }

  fun hasMarker(rel: String) = marker(list(find(rel.substringBefore('/')).uri)) != null

  private fun checkEntry(rel: String, file: Entry): Entry {
    val current = find(rel)
    if (file.uri != current.uri || current.directory) throw ConcurrentModificationException("同名文档的标识已变化")
    return current
  }

  fun read(rel: String, slot: File, limit: Long): Map<String, Any> {
    val file = find(rel)
    require(!file.directory && limit in 1..DOCUMENT_LIMIT)
    val info = resolver.receive(file.uri, slot, limit)
    checkEntry(rel, file)
    val book = rel.contains('/') && hasMarker(rel)
    return mapOf("length" to info.length, "hash" to info.hash,
      "identity" to documentIdentity(file.uri.toString(), book), "book" to book)
  }

  fun replace(rel: String, expected: String, identity: String, data: InputStream, info: TransferInfo, fault: String?) {
    val file = find(rel)
    require(!file.directory && info.length in 0..DOCUMENT_LIMIT)
    val book = rel.contains('/') && hasMarker(rel)
    if (documentIdentity(file.uri.toString(), book) != identity || resolver.readInto(file.uri, DOCUMENT_LIMIT).hash != expected) {
      throw ConcurrentModificationException("保存前正文或文档标识已变化")
    }
    requireGrant()
    resolver.write(checkEntry(rel, file), data, info, fault)
  }

  fun canCreate(dir: Entry?) = (dir?.flags ?: rootFlags) and Doc.FLAG_DIR_SUPPORTS_CREATE != 0

  // Bound even a single-line novel. A long first line falls back to the filename.
  private fun title(uri: Uri): String? = provider.await { active ->
    val input = resolver.openInputStream(uri) ?: throw IOException("无法读取文档")
    input.bufferedReader().use { reader ->
      active()
      val line = StringBuilder()
      while (line.length <= 4096) {
        val c = reader.read()
        if (c < 0 || c == 10 || c == 13) return@use line.toString()
        line.append(c.toChar())
      }
      null
    }
  }

  private fun dense(entries: Map<String, Entry>) = entries.values.count { !it.directory && it.name.endsWith(".md", true) } > 100

  // Match the title shown in the list, including the dense-directory policy.
  // The validation package only authorizes renames of ordinary entries.
  fun reviewedFirstLine(entry: Entry, rel: String): String? {
    if (entry.directory) return null
    val parent = if ('/' in rel) find(rel.substringBeforeLast('/')).uri else root
    return if (dense(list(parent))) null else title(entry.uri)
  }

  fun scan(blocked: Set<String>): Map<String, Any> {
    val actions = mutableMapOf<String, List<String>>()
    val create = listOf("new-document", "new-directory")
    if (canCreate(null)) actions[""] = create
    val seen = mutableSetOf(root)
    val budget = ListingBudget()
    fun visit(entries: Map<String, Entry>, depth: Int, prefix: String, inBook: Boolean): List<Listing> {
      check(depth <= 48) { "目录层级过深" }
      // Opening 500 streams took ~15 s on the reference phone. Keep chapter
      // titles authoritative, use filenames for dense ordinary directories.
      val dense = dense(entries)
      return entries.values.mapNotNull { e ->
        val path = prefix + e.name
        budget.entry(path)
        budget.text(e.uri.encodedPath)
        check(seen.add(e.uri)) { "目录项重复或循环" }
        val ordinary = !inBook || path.substringAfter('/').substringBefore('/') != "正文"
        when {
          e.name.startsWith('.') -> null
          path in blocked -> Listing(e.name, if (e.directory) emptyList() else null, null, null, "")
          e.directory -> {
            val items = list(e.uri)
            val meta = marker(items)?.let { String(resolver.smallBytes(it.uri, 65536), Charsets.UTF_8) }
            budget.text(meta)
            val book = depth == 0 && meta != null
            if (ordinary) actions[path] = buildList {
              if (canCreate(e)) addAll(create)
              if (meta == null && e.flags and Doc.FLAG_SUPPORTS_RENAME != 0) add("rename")
            }
            Listing(e.name, visit(items, depth + 1, "$path/", book || inBook), meta, null, e.uri.identity())
          }
          e.name.endsWith(".md", ignoreCase = true) -> {
            if (ordinary) actions[path] = buildList {
              if (e.flags and Doc.FLAG_SUPPORTS_RENAME != 0) add("rename")
            }
            val first = if (dense && ordinary) null else title(e.uri)
            budget.text(first)
            Listing(e.name, null, null, first, documentIdentity(e.uri.toString(), inBook))
          }
          else -> null
        }
      }
    }
    val entries = visit(list(root), 0, "", false)
    return mapOf("entries" to entries, "actions" to actions)
  }
}
