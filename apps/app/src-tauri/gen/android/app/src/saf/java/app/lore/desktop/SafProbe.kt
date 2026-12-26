package app.lore.desktop

import java.io.OutputStream
import java.security.MessageDigest

private val fixtures = setOf("试验书/正文/第1章.md", "试验书/正文/第一卷/第2章.md", "资料/笔记.md", "随笔.md")

// Mutating probes are deliberately unavailable on earlier validation trees.
internal fun SafTree.requireProbeTree() {
  check(rootName.startsWith("LoreSAF-D4-") && tree.authority == "com.android.externalstorage.documents") {
    "仅允许对本阶段专用测试树注入故障"
  }
}

internal fun String.isRecoveryCopy() = '/' !in this && startsWith("恢复-") &&
  (endsWith(".bin") || endsWith(".lore") || endsWith(".md"))

internal fun shortWrite(output: OutputStream, length: Long) = object : OutputStream() {
  private var remaining = length

  override fun write(b: Int) {
    if (remaining > 0) {
      output.write(b)
      remaining--
    }
  }

  override fun write(b: ByteArray, off: Int, len: Int) {
    val count = minOf(remaining, len.toLong()).toInt()
    if (count > 0) output.write(b, off, count)
    remaining -= count
  }
}

// Only in the isolated debug source set. Mutations target newly created fixtures.
internal fun SafTree.probe(op: String, rel: String, text: String): Any {
  if (op != "inspect" && op != "digest" && op != "inspectExport") requireProbeTree()
  when (op) {
    "inspectExport" -> {
      require(rel.isRecoveryCopy())
      return mapOf("data" to resolver.smallBytes(find(rel).uri, 1024 * 1024))
    }
    "digest" -> {
      require(rel in fixtures || rel == "大稿.md" || rel.isRecoveryCopy() ||
        (rel.startsWith("D4-") && '/' !in rel && rel.endsWith(".md")))
      val file = find(rel)
      val info = resolver.readInto(file.uri, RAW_LIMIT)
      check(find(rel).uri == file.uri)
      return info
    }
    "stress" -> {
      // Bounded, create-only fixtures. A retry must not reuse a partially built set.
      val book = create(root, "SAF压力样本")
      val content = create(book.uri, "正文")
      for (i in 1..120) create(content.uri, "第${i}章.md", "# 测试$i\n小节。\n")
      val lore = create(book.uri, ".lore")
      create(lore.uri, "book.json", """{"version":1,"title":"压力样本"}""")
      var current = create(root, "SAF深层样本")
      repeat(24) { current = create(current.uri, "层$it") }
      create(current.uri, "文档.md", "深层正文")
      create(root, "SAF大文件.md", "# 大文件\n" + "大段正文\n".repeat(81920))
      return list(content.uri).size
    }
    "bulk" -> {
      val count = text.toInt()
      require(count in 1..1000)
      val dir = create(root, "批量样本-$count")
      for (i in 1..count) {
        create(dir.uri, "样本$i.md", "# 样本$i\n测试\n")
      }
      return list(dir.uri).size
    }
    "seed" -> {
      check(list(root).isEmpty()) { "只能在空测试树准备样本" }
      val book = create(root, "试验书")
      val content = create(book.uri, "正文")
      val volume = create(content.uri, "第一卷")
      create(volume.uri, "第2章.md", "# 雨停\n第二章。\n")
      create(content.uri, "第1章.md", "# 雨落\n窗外是雨，远山如墨。\n")
      create(create(root, "资料").uri, "笔记.md", "# 笔记\n普通文档。\n")
      create(root, "随笔.md", "原文。\n")
      val lore = create(book.uri, ".lore")
      create(lore.uri, "book.json", """{"version":1,"title":"雨夜"}""")
      return list(book.uri).keys.toList()
    }
    "inspect", "external" -> {
      require(rel in fixtures)
      val entry = find(rel)
      if (op == "external") {
        val bytes = text.toByteArray()
        require(bytes.size <= 65536)
        val info = TransferInfo(bytes.size.toLong(), MessageDigest.getInstance("SHA-256").digest(bytes).hex())
        resolver.write(entry, bytes.inputStream(), info)
      }
      val current = find(rel)
      return mapOf("data" to resolver.smallBytes(current.uri, 1024 * 1024), "mtime" to current.modified,
        "flags" to current.flags)
    }
    else -> error("未知测试操作")
  }
}

internal fun validateFault(op: String, rel: String) {
  when (op) {
    "short", "pause", "lowSpace" -> require(rel in listOf("试验书/正文/第1章.md", "资料/笔记.md", "大稿.md"))
    "partialQuery", "timeoutQuery", "lateQuery", "pauseRename", "failQuery" ->
      require(rel in listOf("资料", "资料/笔记.md", "随笔.md"))
    "pauseCreate" -> require(rel == "D4-interrupt.md" || rel == "D4-folder")
    else -> error("未知验证操作")
  }
}
