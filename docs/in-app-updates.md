# In-app runtime updates

Signed runtime updates work with iOS loaders and Android launchers starting at 0.5.8. Loaders up to 0.5.7 trust an earlier signing key that was lost, so they don't receive updates anymore: install the 0.5.8 IPA, or the 0.5.8 launcher and choose **Reinstall Moggcord**, once. Android checks for compatible updates when you first open **Settings**. **Moggcord updates → Update and restart** downloads the signed JavaScript runtime and reloads Discord. Updating Discord or changing the native loader still requires a new signed application.

## Distribution

The public update entry points are `https://raw.githubusercontent.com/moggcord/moggcord-mobile/updates/ios/manifest.json` and `https://raw.githubusercontent.com/moggcord/moggcord-mobile/updates/android/manifest.json`, on this repository's `updates` branch. Versioned runtimes sit next to them as `PLATFORM/VERSION/moggcord-mobile.js`. An envelope contains base64-encoded `payload` and `signature` fields. The signature uses ECDSA P-256, DER encoding, and SHA-256 over the exact decoded payload bytes.

The signed payload specifies the schema, runtime version, minimum loader protocol, Discord build, exact download URL, byte length, SHA-256 and source revision. Both native verifiers pin the public key defined in `ios/UpdatePublicKey.h`. Application requests omit Discord credentials.

The native loader verifies downloaded and cached payloads. Pending updates are written atomically. A candidate is marked attempted before it runs and becomes the confirmed runtime only after successful initialization and five seconds of startup. If that confirmation does not happen, the next launch uses the last confirmed runtime or the embedded payload. Settings reports a recovery when this happens. This detects startup failures; it cannot prove that every plugin feature works.

## Publish a runtime

Publishing a GitHub release publishes the in-app update. The **Publish in-app update** workflow (`.github/workflows/publish-update.yml`) runs for every published release that isn't a prerelease:

1. It takes `moggcord-mobile.js` from the release's `Moggcord-Android.apk` and checks that `Moggcord-Mobile-iOS-vVERSION-kit.zip` carries the same file and that it is the tag's version.
2. It signs it for iOS and for Android with the `MOGGCORD_UPDATE_SIGNING_KEY` secret. `scripts/sign-mobile-update.py` refuses a key that doesn't match `ios/UpdatePublicKey.h`. Android manifests name the Discord build in the `MOGGCORD_ANDROID_DISCORD_BUILD` repository variable, 353011 when it isn't set. Launchers before 0.5.11 take updates only on that Discord build. From 0.5.11 on they take them on any Discord build, since the launcher installs into whichever Discord the phone has.
3. It commits the runtime to the `updates` branch and waits until raw.githubusercontent.com serves it, then commits the two manifests. It refuses to change a published runtime or to offer an older version than the one that's out.
4. It waits until both manifests offer the new version. raw.githubusercontent.com keeps files for up to five minutes.

A release can go out with the APK first, when GitHub has no Mac free for the iOS build: the workflow then publishes the update for Android alone and warns. Once the iOS kit is attached, together with its `MoggcordMobile.dylib` on its own for signing apps that inject tweaks, run the workflow by hand with the tag to publish it for iOS too; Android keeps its manifest. To publish a release again, run the workflow by hand with its tag. A release therefore needs its version set in `package.json`, passing tests, and both native artifacts from GitHub Actions attached under the names above.

Keep a copy of the private key outside the repository, like in a password manager. Losing it requires a new key in `ios/UpdatePublicKey.h`, new loaders, and every user installing one of them once, as 0.5.8 did. Never replace the key merely to publish a normal update.

## Verification

`npm test` exercises native user-menu integration, permissions and the update client. On macOS, `bash scripts/test-ios-updates.sh` exercises the production native verifier and storage with temporary test keys: signature failures, altered payloads, incompatible targets, staging, confirmation and rollback. The iOS GitHub job runs these checks before producing its loader. Real-device confirmation is still required for the Discord reload and profile integration.
