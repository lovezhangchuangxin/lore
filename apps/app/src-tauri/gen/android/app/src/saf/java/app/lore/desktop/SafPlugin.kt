package app.lore.desktop

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.StatFs
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin
import java.io.FileNotFoundException
import java.io.IOException
import java.util.UUID
import java.util.concurrent.Executors
import org.json.JSONObject

// An Activity can be replaced while an older command is still between provider
// calls. Serialize complete commands across all plugin instances in this process.
private val io = Executors.newSingleThreadExecutor()

@TauriPlugin
class SafPlugin(activity: Activity) : Plugin(activity) {
  private val context = activity.applicationContext
  @Volatile private var host: AppCompatActivity? = activity as AppCompatActivity
  private val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
  private val resolver get() = context.contentResolver
  private val faults = mutableMapOf<Pair<Uri, String>, String>()
  private class Picker(val owner: AppCompatActivity, val invoke: Invoke, val launcher: ActivityResultLauncher<Intent>)
  private var picker: Picker? = null

  private fun origin(invoke: Invoke) = if (invoke.isContextual) invoke.activity as? AppCompatActivity else host

  // The legacy Tauri launcher has one shared callback. A new export must never
  // receive the directory chosen for another request, even across recreation.
  private fun choose(invoke: Invoke, intent: Intent, permissions: Int, accept: (Uri) -> Any) {
    val owner = origin(invoke) ?: return invoke.reject("窗口已关闭，请重新选择。", "io")
    owner.runOnUiThread {
      if (picker != null || owner !== host || owner.isFinishing || owner.isDestroyed) {
        return@runOnUiThread invoke.reject("系统选择器暂不可用，请先完成当前选择。", "busy")
      }
      try {
        val launcher = owner.activityResultRegistry.register(
          "lore-saf-" + UUID.randomUUID(), ActivityResultContracts.StartActivityForResult()
        ) { result ->
          val current = picker ?: return@register
          if (current.invoke !== invoke) return@register
          picker = null
          current.launcher.unregister()
          if (result.resultCode == Activity.RESULT_CANCELED) return@register invoke.resolve()
          run(invoke, owner) {
            val data = requireNotNull(result.data)
            val uri = requireNotNull(data.data)
            check(result.resultCode == Activity.RESULT_OK && uri.scheme == "content" &&
              data.flags and permissions == permissions) { "选择器未返回有效授权" }
            accept(uri)
          }
        }
        picker = Picker(owner, invoke, launcher)
        launcher.launch(intent.addFlags(permissions))
      } catch (e: Exception) {
        picker?.launcher?.unregister()
        picker = null
        invoke.reject(e.message ?: "打开系统选择器失败", "io")
      }
    }
  }

  override fun onResume(activity: AppCompatActivity) {
    host = activity
  }

  override fun onDestroy(activity: AppCompatActivity) {
    if (activity === host) host = null
    val current = picker ?: return
    if (current.owner !== activity) return
    picker = null
    current.launcher.unregister()
    current.invoke.reject("选择已中断，请重新选择。", "io")
  }

  @Command
  fun pick(invoke: Invoke) {
    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(
      Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or Intent.FLAG_GRANT_PREFIX_URI_PERMISSION)
    choose(invoke, intent, flags) { uri ->
      // Validate the temporary grant before persisting anything. Never roll back
      // another selection's existing permissions on error.
      val selected = SafTree(resolver, uri, requirePersisted = false)
      provider.await { resolver.takePersistableUriPermission(uri, flags) }
      selected.requireGrant()
      uri.toString()
    }
  }

  private fun JSONObject.slot() = transferSlot(context.dataDir, getString("token"))
  private fun JSONObject.info() = TransferInfo(getLong("length"), getString("hash"))
  private fun JSONObject.archiveLimit() = getLong("limit").also { require(it in 1..ARCHIVE_LIMIT) }

  @Command
  fun pickArchive(invoke: Invoke) {
    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
    choose(invoke, intent, Intent.FLAG_GRANT_READ_URI_PERMISSION) { uri ->
      val args = invoke.getArgs()
      resolver.receive(uri, args.slot(), args.archiveLimit(), archive = true)
    }
  }

  @Command
  fun exportCopy(invoke: Invoke) {
    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(Intent.FLAG_GRANT_PREFIX_URI_PERMISSION)
    choose(invoke, intent, flags) { uri ->
      // Never persist the destination or change the vault's grant when exporting.
      val target = SafTree(resolver, uri, requirePersisted = false)
      val args = invoke.getArgs()
      val ext = args.getString("extension")
      val limit = when (ext) {
        "md" -> DOCUMENT_LIMIT
        "lore" -> ARCHIVE_LIMIT
        "bin" -> RAW_LIMIT
        else -> error("无法识别副本格式")
      }
      val info = args.info()
      val copy = args.slot().withVerifiedInput(info, limit) {
        target.exportCopy(args.getString("stem"), ext, it, info)
      }
      if (ext == "lore") {
        mapOf("tree" to target.tree.toString(), "name" to copy.name, "identity" to copy.uri.identity())
      } else copy.name
    }
  }

  private fun run(invoke: Invoke, owner: AppCompatActivity? = origin(invoke), block: () -> Any) {
    io.execute {
      if (owner == null || owner !== host || owner.isFinishing || owner.isDestroyed) {
        return@execute invoke.reject("窗口已关闭，请重新核对。", "io")
      }
      try {
        invoke.resolveObject(block())
      } catch (e: WriteNotStarted) {
        invoke.reject(e.message ?: "尚未开始写入。", "write-not-started")
      } catch (e: UncertainChange) {
        invoke.reject(e.message, "operation-uncertain")
      } catch (e: SecurityException) {
        invoke.reject("授权不可用，请重新选择相同的目录或文件。", "permission")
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
    val op = args.getString("op")
    if (op == "importSpace") {
      check(StatFs(context.dataDir.path).availableBytes >= args.getLong("minimum")) {
        "本机空间不足，请保留外部备份。"
      }
      return@run true
    }
    val uri = Uri.parse(args.getString("tree"))
    if (op == "verifyBackup") {
      require(rel.isRecoveryCopy() && rel.startsWith("恢复-完整归档-") && rel.endsWith(".lore"))
      val target = SafTree(resolver, uri, requirePersisted = false)
      val file = target.find(rel)
      check(!file.directory && file.uri.identity() == args.getString("identity")) { "备份文件的标识已变化" }
      val info = resolver.receive(file.uri, args.slot(), args.archiveLimit())
      check(target.find(rel).uri == file.uri) { "备份文件的标识已变化" }
      return@run info
    }
    val temporary = (op == "digest" || op == "inspectExport") && rel.isRecoveryCopy()
    val tree = SafTree(resolver, uri, requirePersisted = !temporary)
    val key = tree.tree to rel
    when (op) {
      "scan" -> {
        val blocked = args.getJSONArray("blocked")
        tree.scan((0 until blocked.length()).map { blocked.getString(it) }.toSet())
      }
      "read" -> tree.read(rel, args.slot(), args.getLong("limit"))
      "replace" -> {
        val info = args.info()
        args.slot().withVerifiedInput(info, DOCUMENT_LIMIT) {
          tree.replace(rel, args.getString("expected"), args.getString("identity"), it, info, faults.remove(key))
        }
        true
      }
      "space" -> {
        val available = if (faults[key] == "lowSpace") {
          faults.remove(key)
          0L
        } else StatFs(context.dataDir.path).availableBytes
        check(available >= args.getLong("minimum")) { "本机空间不足，无法保护原稿和草稿。请先释放空间。" }
        true
      }
      "snapshot" -> {
        val entry = tree.find(rel)
        val identities = mutableMapOf<String, String>()
        val snapshot = tree.snapshot(entry, rel, identities)
        mapOf("identity" to entry.uri.identity(), "snapshot" to snapshot, "identities" to identities,
          "first" to tree.reviewedFirstLine(entry, rel))
      }
      "observe" -> {
        when (faults[key]) {
          "observe" -> { faults.remove(key); throw IOException("模拟改名后查询失败") }
          "partialQuery" -> { faults.remove(key); throw IOException("模拟目录仅返回部分条目") }
          "timeoutQuery" -> { faults.remove(key); throw android.os.OperationCanceledException("模拟提供方查询超时") }
          "lateQuery" -> { faults.remove(key); provider.await { Thread.sleep(11000) } }
        }
        tree.observe(rel, args.getString("target"), if (args.optBoolean("preflight")) args.getString("action") else null)
      }
      "document", "directory", "rename" -> {
        val ids = args.optJSONObject("identities")
        val identities = ids?.keys()?.asSequence()?.associateWith { ids.getString(it) } ?: emptyMap()
        val snapshot = args.optJSONObject("snapshot")
        val expected = snapshot?.keys()?.asSequence()?.associateWith { snapshot.getString(it) } ?: emptyMap()
        val name = args.getString("name")
        val names = args.getJSONArray("names")
        val siblings = (0 until names.length()).map { names.getString(it) }.toSet()
        val fault = faults.remove(if (op == "rename") key else tree.tree to name)
        val parent = args.getString("parentIdentity")
        tree.change(op, rel, name, expected, identities, parent, args.getString("identity"), siblings, fault).also {
          if (fault == "failQuery") faults[key] = "observe"
        }
      }
      "revoke" -> {
        tree.requireProbeTree()
        provider.await { resolver.releasePersistableUriPermission(tree.tree, flags) }
        faults.keys.removeAll { it.first == tree.tree }
        true
      }
      "short", "pause", "lowSpace", "partialQuery", "timeoutQuery", "lateQuery", "pauseRename", "failQuery", "pauseCreate" -> {
        tree.requireProbeTree()
        validateFault(op, rel)
        faults[key] = op
        true
      }
      else -> tree.probe(op, rel, args.optString("text"))
    }
  }
}
