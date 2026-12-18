# AnimeTeal Android — Native App

AnimeTeal is a standalone Kotlin + Jetpack Compose application with native Media3 playback. It does not use a WebView for its main interface.

## Native features

- Home feed with trending, recently updated and popular anime.
- Search backed by the AniList catalogue through the managed backend.
- Native anime details and episode lists.
- Multi-provider sub/dub source discovery with server-side verification and fallback.
- Native HLS/MP4 playback through Android Media3 and the backend media proxy.
- Local favorites, continue-watching progress, and episode-frame thumbnails captured during playback.
- No user-editable API settings; the service is configured by the app.

## Build and publish

The **Build and publish AnimeTeal Android APK** workflow builds a release APK when Android source files change on `main`. A commit whose message starts with `[release]` also updates the `android-latest` GitHub release asset used by the in-app updater and download page.

The workflow restores the private `animeteal` PKCS#12 keystore from repository secrets, signs the APK, and verifies that its certificate SHA-256 fingerprint matches the pinned release certificate before uploading or publishing anything. The private key is never stored in the repository.

For a manual build, use GitHub Actions → **Build and publish AnimeTeal Android APK** and set `publish` to `true` only when the release is ready.

## Signed app updates

The app checks `https://animeteal.vercel.app/api/android/version` on startup. Version 6 and later verify the update manifest with the embedded RSA public key before trusting its version, release notes, or website destination.

- The matching private manifest-signing key is stored only in Vercel as the sensitive Production variable `ANDROID_UPDATE_SIGNING_PRIVATE_KEY_B64`.
- Keep both the Android APK signing key and manifest-signing key permanently. Rotating either requires a coordinated app update.
- Android package installation enforces APK signing-certificate continuity. The manifest RSA signature authenticates update metadata; it does not replace APK signing.
- The current release is AnimeTeal 2.2.9 (versionCode 13).

The APK uses the existing permanent Android signing identity so that compatible existing installations can update in place.
