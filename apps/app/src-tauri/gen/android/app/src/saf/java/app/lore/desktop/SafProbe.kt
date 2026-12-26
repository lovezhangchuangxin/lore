package app.lore.desktop

import android.provider.DocumentsContract as DC

// Only in the isolated debug source set. Mutations target newly created fixtures.
internal fun SafTree.probe(op: String, rel: String, text: String): Any {
  when (op) {
    "inspectExport" -> {
      require('/' !in rel && rel.startsWith("恢复-") && (rel.endsWith(".bin") || rel.endsWith(".json")))
      return mapOf("data" to bytes(find(rel)))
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
      require(rel in listOf("试验书/正文/第1章.md", "试验书/正文/第一卷/第2章.md", "资料/笔记.md", "随笔.md"))
      val entry = find(rel)
      if (op == "external") write(entry, text.toByteArray())
      val current = find(rel)
      return mapOf("data" to bytes(current), "mtime" to current.modified, "flags" to current.flags)
    }
    "crud" -> {
      val dir = create(root, "操作试验")
      val first = create(dir.uri, "甲.md", "甲")
      val second = create(dir.uri, "乙.md", "乙")
      check(list(root)["空目录"] == null)
      val collision = runCatching { DC.renameDocument(resolver, first.uri, second.name) }
      val after = list(dir.uri)
      check(String(bytes(after.getValue(second.name))) == "乙")
      val original = after.values.single { String(bytes(it)) == "甲" }
      val renamed = requireNotNull(DC.renameDocument(resolver, original.uri, "丙.md"))
      val files = list(dir.uri)
      check(files.size == 2 && files.getValue("丙.md").uri == renamed && String(bytes(files.getValue("丙.md"))) == "甲")
      check(DC.deleteDocument(resolver, renamed) && DC.deleteDocument(resolver, second.uri))
      check(list(dir.uri).isEmpty())
      val next = requireNotNull(DC.renameDocument(resolver, dir.uri, "空目录"))
      check(DC.deleteDocument(resolver, next) && next !in list(root).values.map { it.uri })
      return mapOf("collision" to (collision.exceptionOrNull()?.javaClass?.simpleName ?: after.keys.toList()),
        "fileUriChanged" to (renamed != original.uri), "dirUriChanged" to (next != dir.uri),
        "dirFlags" to dir.flags, "fileFlags" to first.flags)
    }
    else -> error("未知测试操作")
  }
}
