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
  private var lastImeVisible: Boolean? = null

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
      }
    )
    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val imeBottom = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
      if (manualImeInset && view.paddingBottom != imeBottom) {
        view.setPadding(view.paddingLeft, view.paddingTop, view.paddingRight, imeBottom)
      }
      val imeVisible = imeBottom > 0
      if (imeVisible != lastImeVisible) {
        lastImeVisible = imeVisible
        findWebView(view)?.evaluateJavascript(
          "document.documentElement.dataset.imeVisible='$imeVisible'",
          null,
        )
      }
      insets
    }
    ViewCompat.requestApplyInsets(content)
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    window.decorView.requestApplyInsets()
  }

  private fun findWebView(view: View): WebView? {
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
