// M10 S2 spike: run a script before page code in every frame of a WebView
// (Android only; see FrameScriptsModule.kt). Null where the module isn't built.
import { requireOptionalNativeModule } from 'expo';

type FrameScriptsModule = {
  isSupported(): boolean;
  addDocumentStartScript(viewTag: number, script: string, originRules: string[]): Promise<boolean>;
  removeDocumentStartScripts(viewTag: number): Promise<void>;
};

export const FrameScripts = requireOptionalNativeModule<FrameScriptsModule>('FrameScripts');
