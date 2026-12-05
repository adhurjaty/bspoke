# bspoke app

Expo SDK 58 with Expo Router (`src/app/`). iOS and Android only. Native
folders are generated (`npx expo prebuild`) and not committed.

```sh
npx expo start --dev-client       # Metro, from app/
npx expo run:ios                  # build + run on the iOS simulator
npx expo run:android              # build + run on the Android emulator
npm run typecheck && npm run lint
```

Real iPhone with the free (personal) team, until EAS builds exist (T7):

```sh
npx expo prebuild --platform ios
cd ios && xcodebuild -workspace bspoke.xcworkspace -scheme bspoke -configuration Debug \
  -destination id=<udid> -derivedDataPath build -allowProvisioningUpdates \
  -allowProvisioningDeviceRegistration DEVELOPMENT_TEAM=5TTW32BTLD build
xcrun devicectl device install app --device <udid> build/Build/Products/Debug-iphoneos/bspoke.app
```

Then open the app on the unlocked phone and connect to Metro at
`http://<mac LAN IP>:8081`. The first install needs the developer certificate
trusted (Settings > General > VPN & Device Management) and local-network
access allowed.

Lexicon types come from the `@bspoke/lexicons` workspace (`../lexicons`).
