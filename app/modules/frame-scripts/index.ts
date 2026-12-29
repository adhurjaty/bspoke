// AndroidX WebKit features for the viewer host (Android only; see
// FrameScriptsModule.kt). Null where the module isn't built (iOS).
import { type NativeModule, requireOptionalNativeModule } from 'expo';

export type FrameMessage = { viewTag: number; data: string; origin: string; isMainFrame: boolean };

type FrameScriptsEvents = { onMessage: (e: FrameMessage) => void };

declare class FrameScriptsModule extends NativeModule<FrameScriptsEvents> {
  isSupported(): boolean;
  addDocumentStartScript(viewTag: number, script: string, originRules: string[]): Promise<boolean>;
  removeDocumentStartScripts(viewTag: number): Promise<void>;
  isMessageListenerSupported(): boolean;
  /** Defines window[objectName].postMessage(string) in the page; messages arrive as onMessage events. */
  addMessageListener(viewTag: number, objectName: string): Promise<boolean>;
  removeMessageListener(viewTag: number): Promise<void>;
  canTerminateRenderer(): boolean;
  /** Ends the app's WebView renderer process (shared by every WebView). False where unsupported. */
  terminateRenderer(viewTag: number): Promise<boolean>;
}

export const FrameScripts = requireOptionalNativeModule<FrameScriptsModule>('FrameScripts');
