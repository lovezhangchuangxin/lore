package app.lore.desktop

import android.content.res.Configuration
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  private var imeVisible = false
  private var insetTop = -1f
  private var insetRight = -1f
  private var insetBottom = -1f
  private var insetLeft = -1f
  private var pushedState: String? = null
  private var retryCount = 0

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)

    // Provide the keyboard inset to the WebView by shrinking its content
    // frame. With edge-to-edge on Android 11+ (API 30+), adjustResize no longer
    // resizes the window, so the page would otherwise be covered by the IME.
    // Older releases keep the classic adjustResize path.
    val manualImeInset = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
    window.setSoftInputMode(
      if (manualImeInset) {
        WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING
      } else {
        WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE
      },
    )
    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val imeBottom = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
      if (manualImeInset && view.paddingBottom != imeBottom) {
        view.setPadding(view.paddingLeft, view.paddingTop, view.paddingRight, imeBottom)
      }
      imeVisible = imeBottom > 0

      // WebView's env(safe-area-inset-*) misses the status bar in landscape and
      // the gesture inset on Android 14. Expose the real system bar / cutout
      // insets in CSS pixels so the mobile shell can pad itself reliably.
      val density = view.resources.displayMetrics.density
      val bars =
        insets.getInsets(
          WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(),
        )
      insetTop = bars.top / density
      insetRight = bars.right / density
      insetBottom = bars.bottom / density
      insetLeft = bars.left / density
      pushWindowState(view, force = false)
      insets
    }
    ViewCompat.requestApplyInsets(content)
  }

  override fun onResume() {
    super.onResume()
    pushWindowState(findContentView(), force = true)
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) {
      pushWindowState(findContentView(), force = true)
    }
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    // Re-apply edge-to-edge styling so system bar icon contrast and scrims follow
    // a light/dark switch while the activity handles uiMode without recreation.
    enableEdgeToEdge()
    window.decorView.requestApplyInsets()
    window.decorView.post { pushWindowState(findContentView(), force = true) }
  }

  private fun findContentView(): View {
    return findViewById(android.R.id.content)
  }

  private fun stateKey(): String {
    return "$imeVisible|$insetTop|$insetRight|$insetBottom|$insetLeft"
  }

  private fun stateScript(): String {
    val ime = if (imeVisible) "true" else "false"
    return """
      (function () {
        var d = document.documentElement;
        if (!d) return false;
        d.dataset.imeVisible = '$ime';
        d.style.setProperty('--lore-inset-top', '${insetTop}px');
        d.style.setProperty('--lore-inset-right', '${insetRight}px');
        d.style.setProperty('--lore-inset-bottom', '${insetBottom}px');
        d.style.setProperty('--lore-inset-left', '${insetLeft}px');
        var app = document.querySelector('#app');
        return !!(app && app.childElementCount > 0);
      })()
    """.trimIndent()
  }

  private fun pushWindowState(view: View, force: Boolean) {
    if (insetTop < 0f) return
    val webView = findWebView(view) ?: return
    val key = stateKey()
    if (!force && key == pushedState) return
    pushedState = key
    webView.evaluateJavascript(stateScript()) { result ->
      if (result != "true") {
        // The page is still about:blank or mounting; retry until #app exists.
        pushedState = null
        if (retryCount < 40) {
          retryCount += 1
          webView.postDelayed({ pushWindowState(webView, force = false) }, 250L)
        }
      } else {
        retryCount = 0
      }
    }
  }

  private fun findWebView(view: View?): WebView? {
    if (view is WebView) {
      return view
    }
    if (view is ViewGroup) {
      for (index in 0 until view.childCount) {
        findWebView(view.getChildAt(index))?.let { return it }
      }
    }
    return null
  }
}
