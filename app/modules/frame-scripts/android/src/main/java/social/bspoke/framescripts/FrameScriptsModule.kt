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

// AndroidX WebKit features react-native-webview doesn't expose, for the viewer
// host (M10 S2, M11 T1):
// - document-start scripts in every frame (react-native-webview runs its early
//   script in the main frame only); they apply to page loads after the call;
// - the host's own web message listener, which reports whether a message came
//   from the main frame and from which origin. react-native-webview's listener
//   drops both, and falls back to addJavascriptInterface on old WebViews, which
//   Google Play lists as a violation for untrusted content (M10 T3). Add it
//   before the page loads: the page gets the JS object when it's created.
class FrameScriptsModule : Module() {
  private val handlers = mutableMapOf<Int, ScriptHandler>()
  private val listeners = mutableMapOf<Int, Pair<WebView, String>>()

  override fun definition() = ModuleDefinition {
    Name("FrameScripts")

    Events("onMessage")

    Function("isMessageListenerSupported") {
      WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
    }

    AsyncFunction("addMessageListener") { viewTag: Int, objectName: String ->
      if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
        throw CodedException("ERR_UNSUPPORTED", "This WebView doesn't support web message listeners", null)
      }
      val web = webViewUnder(viewTag)
      removeListener(viewTag)
      // "*" is the only rule that matches the viewer's opaque origin; the
      // host checks the reported origin and frame itself.
      WebViewCompat.addWebMessageListener(web, objectName, setOf("*")) { _, message, sourceOrigin, isMainFrame, _ ->
        sendEvent(
          "onMessage",
          mapOf(
            "viewTag" to viewTag,
            "data" to (message.data ?: ""),
            "origin" to sourceOrigin.toString(),
            "isMainFrame" to isMainFrame,
          ),
        )
      }
      listeners[viewTag] = web to objectName
      true
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("removeMessageListener") { viewTag: Int ->
      removeListener(viewTag)
    }.runOnQueue(Queues.MAIN)

    // All of an app's WebViews share one renderer process on Android, so a
    // viewer stuck in a loop freezes every web view, the default viewer's
    // included. The host ends the renderer before falling back; a new one
    // starts for the next page, and the other web views get onRenderProcessGone.
    Function("canTerminateRenderer") {
      WebViewFeature.isFeatureSupported(WebViewFeature.GET_WEB_VIEW_RENDERER) &&
        WebViewFeature.isFeatureSupported(WebViewFeature.WEB_VIEW_RENDERER_TERMINATE)
    }

    AsyncFunction("terminateRenderer") { viewTag: Int ->
      if (!WebViewFeature.isFeatureSupported(WebViewFeature.GET_WEB_VIEW_RENDERER) ||
        !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_VIEW_RENDERER_TERMINATE)
      ) {
        return@AsyncFunction false
      }
      WebViewCompat.getWebViewRenderProcess(webViewUnder(viewTag))?.terminate() ?: false
    }.runOnQueue(Queues.MAIN)

    Function("isSupported") {
      WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
    }

    AsyncFunction("addDocumentStartScript") { viewTag: Int, script: String, originRules: List<String> ->
      if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
        throw CodedException("ERR_UNSUPPORTED", "This WebView doesn't support document-start scripts", null)
      }
      val web = webViewUnder(viewTag)
      handlers.remove(viewTag)?.remove()
      handlers[viewTag] = WebViewCompat.addDocumentStartJavaScript(web, script, originRules.toSet())
      true
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("removeDocumentStartScripts") { viewTag: Int ->
      handlers.remove(viewTag)?.remove()
    }.runOnQueue(Queues.MAIN)
  }

  private fun webViewUnder(viewTag: Int): WebView {
    val root = appContext.findView<View>(viewTag)
      ?: throw CodedException("ERR_NO_VIEW", "No view with tag $viewTag", null)
    return findWebView(root)
      ?: throw CodedException("ERR_NO_WEBVIEW", "No WebView under view $viewTag", null)
  }

  private fun removeListener(viewTag: Int) {
    listeners.remove(viewTag)?.let { (web, name) -> WebViewCompat.removeWebMessageListener(web, name) }
  }

  private fun findWebView(view: View): WebView? {
    if (view is WebView) return view
    if (view is ViewGroup) {
      for (i in 0 until view.childCount) findWebView(view.getChildAt(i))?.let { return it }
    }
    return null
  }
}
