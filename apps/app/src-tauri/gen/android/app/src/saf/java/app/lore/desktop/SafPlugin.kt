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
      target.exportCopy(args.getString("stem"), Base64.decode(args.getString("data"), Base64.DEFAULT))
    }
  }

  private fun run(invoke: Invoke, block: () -> Any) {
    io.execute {
      try {
        invoke.resolveObject(block())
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
    val tree = SafTree(resolver, Uri.parse(args.getString("tree")))
    val rel = args.optString("rel")
    when (val op = args.getString("op")) {
      "scan" -> tree.scan()
      "read" -> mapOf("data" to tree.bytes(tree.find(rel)),
        "book" to (rel.contains('/') && tree.hasMarker(rel)))
      "replace" -> {
        val fault = faults.remove(tree.tree to rel)
        tree.replace(rel, args.getString("expected"), args.getString("text").toByteArray(), fault)
        true
      }
      "short", "pause" -> {
        require(rel in listOf("试验书/正文/第1章.md", "资料/笔记.md"))
        faults[tree.tree to rel] = op
        true
      }
      "document", "directory", "rename", "delete" -> tree.change(op, rel, args.getString("name"))
      "revoke" -> { resolver.releasePersistableUriPermission(tree.tree, flags); true }
      else -> tree.probe(op, rel, args.optString("text"))
    }
  }
}
