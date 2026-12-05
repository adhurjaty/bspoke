# S2 spike: atproto OAuth and Spaces in an Expo dev build

Throwaway code for M0 spike S2 (see `docs/M0.md`). One screen: sign in with
atproto OAuth (`@atproto/oauth-client-expo`), write a message to the S1 test
space, get a service-auth token for our backend, force a token refresh, sign
out. Results show on screen and in Metro's log as `S2 [ios|android] PASS|FAIL`.

`oauth-client-metadata.json` must match the copy served at
https://bspoke.social/oauth-client-metadata.json (`deploy/web/public/`).

```sh
npm install
npx expo run:ios --device <simulator or device UDID>   # builds and installs
npx expo start --dev-client                            # later runs: Metro only
```

On a real iPhone with a free Apple team, `expo run:ios` can't create the
provisioning profile for a new bundle ID; build and install directly:

```sh
cd ios && xcodebuild -workspace bspokeS2.xcworkspace -scheme bspokeS2 \
  -configuration Debug -destination id=<device UDID> -derivedDataPath build \
  -allowProvisioningUpdates -allowProvisioningDeviceRegistration build
xcrun devicectl device install app --device <UDID> build/Build/Products/Debug-iphoneos/bspokeS2.app
```

Then trust the developer certificate on the phone (Settings → General → VPN &
Device Management) and allow local network access so it can reach Metro.

Don't start Metro with `CI=1`: it stops watching files, and the app keeps
running stale code.

Android (emulator; no Android test phone): SDK in `~/Library/Android/sdk`
(`brew install --cask android-commandlinetools`, then `sdkmanager` for
platform-tools, emulator, `platforms;android-37.0`, `build-tools;37.0.0`,
`ndk;27.1.12297006` and `system-images;android-36;google_apis_playstore;arm64-v8a`;
use the Play image so Chrome is there for Custom Tabs). Create the AVD with the
SDK's own `cmdline-tools/latest/bin/avdmanager` (Homebrew's looks in the wrong
SDK root), boot it, then `npx expo run:android --device emulator-5554`. App
logs: `adb logcat -s ReactNativeJS`. `adb shell uiautomator dump` sees web
content in Chrome too, so the sign-in page can be driven with `adb shell input`.

Driving the iOS simulator from the terminal: `idb` (`brew install
facebook/fb/idb-companion`, `pipx install fb-idb`); `idb ui describe-all`
lists native elements with frames, `idb ui tap X Y` taps in points. The
sign-in page is web content, invisible to `describe-all`: use
`xcrun simctl io <udid> screenshot` and divide pixel coordinates by 3.
