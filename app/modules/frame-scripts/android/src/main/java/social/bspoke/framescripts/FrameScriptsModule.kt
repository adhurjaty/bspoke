package social.bspoke.framescripts

import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import androidx.webkit.ScriptHandler
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// M10 S2: react-native-webview runs its early script in the main frame only on
// Android. This registers a script with AndroidX WebKit's document-start API,
// which runs it before the page's own code in every frame whose origin matches
// the rules, iframes included. It applies to page loads after the call.
class FrameScriptsModule : Module() {
  private val handlers = mutableMapOf<Int, ScriptHandler>()

  override fun definition() = ModuleDefinition {
    Name("FrameScripts")

    Function("isSupported") {
      WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
    }

    AsyncFunction("addDocumentStartScript") { viewTag: Int, script: String, originRules: List<String> ->
      if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
        throw CodedException("ERR_UNSUPPORTED", "This WebView doesn't support document-start scripts", null)
      }
      val root = appContext.findView<View>(viewTag)
        ?: throw CodedException("ERR_NO_VIEW", "No view with tag $viewTag", null)
      val web = findWebView(root)
        ?: throw CodedException("ERR_NO_WEBVIEW", "No WebView under view $viewTag", null)
      handlers.remove(viewTag)?.remove()
      handlers[viewTag] = WebViewCompat.addDocumentStartJavaScript(web, script, originRules.toSet())
      true
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("removeDocumentStartScripts") { viewTag: Int ->
      handlers.remove(viewTag)?.remove()
    }.runOnQueue(Queues.MAIN)
  }

  private fun findWebView(view: View): WebView? {
    if (view is WebView) return view
    if (view is ViewGroup) {
      for (i in 0 until view.childCount) findWebView(view.getChildAt(i))?.let { return it }
    }
    return null
  }
}
