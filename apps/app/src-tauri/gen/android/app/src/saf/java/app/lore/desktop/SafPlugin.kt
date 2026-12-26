package app.lore.desktop

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.util.Base64
import androidx.activity.result.ActivityResult
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin
import java.io.FileNotFoundException
import java.util.concurrent.Executors

@TauriPlugin
class SafPlugin(private val activity: Activity) : Plugin(activity) {
  private val io = Executors.newSingleThreadExecutor()
  private val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
  private val resolver get() = activity.contentResolver
  private val faults = mutableMapOf<Pair<Uri, String>, String>()

  @Command
  fun pick(invoke: Invoke) {
    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(flags or
      Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or Intent.FLAG_GRANT_PREFIX_URI_PERMISSION)
    startActivityForResult(invoke, intent, "picked")
  }

  @ActivityCallback
  fun picked(invoke: Invoke, result: ActivityResult) {
    if (result.resultCode == Activity.RESULT_CANCELED) return invoke.resolve()
    run(invoke) {
      val data = requireNotNull(result.data)
      val uri = requireNotNull(data.data)
      check(result.resultCode == Activity.RESULT_OK && data.flags and flags == flags)
      val hadGrant = resolver.persistedUriPermissions.any { it.uri == uri }
      resolver.takePersistableUriPermission(uri, data.flags and flags)
      try {
        SafTree(resolver, uri)
      } catch (e: Exception) {
        if (!hadGrant) resolver.releasePersistableUriPermission(uri, flags)
        throw e
      }
      uri.toString()
    }
  }

  @Command
  fun pickArchive(invoke: Invoke) {
    // DocumentsUI may report exported JSON as application/octet-stream.
    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
      .setType("*/*").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    startActivityForResult(invoke, intent, "archivePicked")
  }

  @ActivityCallback
  fun archivePicked(invoke: Invoke, result: ActivityResult) {
    if (result.resultCode == Activity.RESULT_CANCELED) return invoke.resolve()
    run(invoke) {
      val uri = requireNotNull(result.data?.data)
      check(result.resultCode == Activity.RESULT_OK && uri.scheme == "content")
      val raw = resolver.readComplete(uri, invoke.getArgs().getInt("limit"))
      Base64.encodeToString(raw, Base64.NO_WRAP)
    }
  }

  @Command
  fun exportCopy(invoke: Invoke) {
    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(flags or
      Intent.FLAG_GRANT_PREFIX_URI_PERMISSION)
    startActivityForResult(invoke, intent, "exportPicked")
  }

  @ActivityCallback
  fun exportPicked(invoke: Invoke, result: ActivityResult) {
    if (result.resultCode == Activity.RESULT_CANCELED) return invoke.resolve()
    run(invoke) {
      val data = requireNotNull(result.data)
      check(result.resultCode == Activity.RESULT_OK && data.flags and flags == flags)
      // Never persist the destination or change the vault's grant when exporting.
      val target = SafTree(resolver, requireNotNull(data.data), requirePersisted = false)
      val args = invoke.getArgs()
      val ext = args.getString("extension")
      val name = target.exportCopy(args.getString("stem"), ext, Base64.decode(args.getString("data"), Base64.DEFAULT))
      if (ext == "json") mapOf("tree" to target.tree.toString(), "name" to name) else name
    }
  }

  private fun run(invoke: Invoke, block: () -> Any) {
    io.execute {
      try {
        invoke.resolveObject(block())
      } catch (e: UncertainChange) {
        invoke.reject(e.message, "operation-uncertain")
      } catch (e: SecurityException) {
        invoke.reject("书库授权不可用，请重新选择同一目录。", "permission")
      } catch (e: ConcurrentModificationException) {
        invoke.reject(e.message, "conflict")
      } catch (e: FileNotFoundException) {
        invoke.reject("未找到文档，请检查书库。", "not-found")
      } catch (e: Exception) {
        invoke.reject(e.message ?: "SAF 操作失败", "io")
      }
    }
  }

  @Command
  fun access(invoke: Invoke) = run(invoke) {
    val args = invoke.getArgs()
    val rel = args.optString("rel")
    if (args.getString("op") == "importSpace") {
      check(android.os.StatFs(activity.applicationInfo.dataDir).availableBytes >= args.getLong("minimum")) {
        "本机空间不足，请保留外部备份。"
      }
      return@run true
    }
    val uri = Uri.parse(args.getString("tree"))
    if (args.getString("op") == "verifyBackup") {
      require(rel.startsWith("恢复-完整归档-") && rel.endsWith(".json") && '/' !in rel)
      val target = SafTree(resolver, uri, requirePersisted = false)
      return@run Base64.encodeToString(resolver.readComplete(target.find(rel).uri, args.getInt("limit")), Base64.NO_WRAP)
    }
    val tree = SafTree(resolver, uri)
    when (val op = args.getString("op")) {
      "scan" -> {
        val blocked = args.getJSONArray("blocked")
        tree.scan((0 until blocked.length()).map { blocked.getString(it) }.toSet())
      }
      "read" -> mapOf("data" to tree.bytes(tree.find(rel)),
        "book" to (rel.contains('/') && tree.hasMarker(rel)))
      "replace" -> {
        val fault = faults.remove(tree.tree to rel)
        tree.replace(rel, args.getString("expected"), args.getString("text").toByteArray(), fault)
        true
      }
      "space" -> {
        val available = if (faults[tree.tree to rel] == "lowSpace") {
          faults.remove(tree.tree to rel)
          0L
        } else android.os.StatFs(activity.applicationInfo.dataDir).availableBytes
        check(available >= args.getLong("minimum")) { "本机空间不足，无法保护原稿和草稿。请先释放空间。" }
        true
      }
      "short", "pause", "lowSpace" -> {
        require(rel in listOf("试验书/正文/第1章.md", "资料/笔记.md"))
        faults[tree.tree to rel] = op
        true
      }
      "partialQuery", "timeoutQuery" -> {
        require(rel in listOf("资料", "随笔.md"))
        faults[tree.tree to rel] = op
        true
      }
      "pauseRename", "failQuery" -> {
        require(rel in listOf("资料", "资料/笔记.md", "随笔.md"))
        faults[tree.tree to rel] = op
        true
      }
      "snapshot" -> tree.snapshot(tree.find(rel))
      "observe" -> {
        val key = tree.tree to rel
        when (faults[key]) {
          "observe" -> { faults.remove(key); throw java.io.IOException("模拟改名后查询失败") }
          "partialQuery" -> { faults.remove(key); throw java.io.IOException("模拟目录仅返回部分条目") }
          "timeoutQuery" -> { faults.remove(key); throw android.os.OperationCanceledException("模拟提供方查询超时") }
        }
        tree.observe(rel, args.getString("target"))
      }
      "pauseCreate" -> {
        require(rel == "C7-interrupt.md" || rel == "C7-folder")
        faults[tree.tree to rel] = op
        true
      }
      "document", "directory", "rename" -> {
        val snapshot = args.optJSONObject("snapshot")
        val expected = snapshot?.keys()?.asSequence()?.associateWith { snapshot.getString(it) } ?: emptyMap()
        val fault = if (op == "rename") faults.remove(tree.tree to rel)
          else faults.remove(tree.tree to args.getString("name"))
        if (fault == "failQuery") faults[tree.tree to rel] = "observe"
        tree.change(op, rel, args.getString("name"), expected, fault)
      }
      "revoke" -> { resolver.releasePersistableUriPermission(tree.tree, flags); true }
      else -> tree.probe(op, rel, args.optString("text"))
    }
  }
}
