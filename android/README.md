# PawsitiveMileage for Android

Native Android app (Kotlin, Jetpack Compose) for PawsitiveMileage. It talks to the same `/v1` API as the web app and `pm` ([API reference](../docs/api-reference.md)), through a client generated from the API contract. The signed production APK is published with every production deploy and linked from the footer of https://pawsitivemileage.app, for anyone to install. On Google Play the app is in testing, open to invited testers only.

## What it does

- **Sign in with Google** through the Cognito Hosted UI in a Custom Tab (authorization code + PKCE, [AppAuth](https://github.com/openid/AppAuth-Android)). The Hosted UI domain, the Android client ID and its redirect URI come from `GET /v1/meta`, so only the API URL is built in.
- **Garage**: your vehicles (archived ones behind "Show archived") and vehicles shared with you, with who shared them. Each shows its odometer, average MPG, last fill-up and most urgent service. Add a vehicle; owners edit details, set or remove a photo, and archive or unarchive.
- **Shared vehicles** follow the share's permission: read-only shares are view-only; fuel, maintenance and full shares can add and edit fill-ups and maintenance; full shares can also import and recalculate. Vehicle details and sharing stay with the owner.
- **Dash**, the vehicle's first tab: odometer, gauges for the latest figures, the fuel economy trend, service coming up and the latest fill-ups.
- **Fill-ups and maintenance** in their own tabs, newest first or sorted by any field, with maintenance reminders on top. Fill-ups with a location also show on a map. The lists load whole, because the dash, sorting and the map need every record.
- **Record details**: every field, the files, and a map of where it was; from there, edit or delete. People with a read-only share see the same details.
- **Metrics preview**: MPG, miles and cost per mile appear while you enter a fill-up, worked out as the API does.
- **Add records online or not.** New fill-ups, maintenance and their files go to a Room queue first. A WorkManager job sends them when there's a network, using the entry's ID as the `Idempotency-Key`, so retries and restarts never record anything twice. An entry the API rejects stays in the list, marked, until you discard it.
- **Photos and documents**, up to 20 per record, from the camera or files (several at once): images are re-encoded as JPEG (at most 2560 px), PDF and Word files kept as-is, 10 MB each. They're uploaded through a presigned URL before the record is created, or attached to an existing record afterwards, and work offline like everything else in the queue.
- **Location**: "Use my location" saves GPS coordinates and the street address (the phone's built-in geocoder; no Google Play Services or API key). The station name is pre-filled from your nearest earlier stop within 200 m. The address can be typed instead.
- **Maps** are OpenStreetMap tiles, drawn by the app (`ui/components/TileMap.kt`); no map SDK or API key.
- **Analytics** (vehicle menu, **More**): MPG, spending, cost per mile and gas price over time, a year summary to save or share as an image, and the years side by side.
- **Exports**: fill-ups or maintenance as CSV, or a PDF report, for a date range, saved to a file or shared with another app.
- **Imports**: fuel-ups or maintenance from a Fuelly CSV, and recalculating every fill-up's metrics.
- **Sharing**: owners add people by email, change what they may do, and remove them.
- **Admin**, from the account screen for administrators: users and their role, maintenance types, and usage.
- **Editing** needs a connection and sends `If-Match`: if someone else changed the record first, the app says so ("Changed somewhere else") instead of overwriting their change.
- **Offline viewing**: the last garage, each opened vehicle's fill-ups and maintenance, reminders and maintenance types are kept on the device (`files/snapshots`) and shown offline, labelled "Offline · last updated …". Sign-out deletes them. Analytics, exports, imports, sharing and admin need a connection.
- **Account**: from the garage. Shows who's signed in, sets the theme (system, light or dark), signs out, and deletes the account (type DELETE to confirm), which also clears everything the app keeps on the device. Required by Google Play.
- **Version gate**: if `/v1/meta` says `minimumVersions.android` is above this build, the app asks for an update instead of signing in.

## Build

Requires JDK 17 and the Android SDK (platform 37.2). Android Studio provides both; open `android/`.

```bash
cd android
./gradlew :app:assembleStagingDebug          # app/build/outputs/apk/staging/debug/
./gradlew :app:testStagingDebugUnitTest      # JVM unit tests
./gradlew :app:lintStagingDebug
./gradlew :app:assembleProductionRelease     # unsigned, R8-minified
```

On the command line, put the SDK path in `android/local.properties` (`sdk.dir=…`, git-ignored) or set `ANDROID_HOME`.

`compileSdk` follows what the libraries need. `targetSdk` (36) is raised separately, because it changes how the app behaves on a device and needs testing there.

### Flavors

| Flavor | Application ID | API | Sign-in redirect |
|---|---|---|---|
| `staging` | `app.pawsitivemileage.staging` | `https://api-staging.pawsitivemileage.app` | `app.pawsitivemileage.staging://callback` |
| `production` | `app.pawsitivemileage` | `https://api.pawsitivemileage.app` | `app.pawsitivemileage://callback` |

The two install side by side. The redirect URIs are registered on each environment's Cognito Android client (`infra/lib/client-metadata.ts`).

Test with the **staging** flavor against staging. Don't install the production build on a test device or emulator: anything it saves goes into real users' data.

### A signed build to sideload

Release builds are signed when `android/keystore.properties` exists (git-ignored; CI builds stay unsigned):

```properties
storeFile=/home/you/.pawsitivemileage-android/upload.jks
storePassword=…
keyAlias=upload
keyPassword=…
```

The key is `upload.jks`, kept outside the repo and backed up. CI has the same key in the `production` environment's secrets. Then:

```bash
./gradlew :app:assembleProductionRelease   # app/build/outputs/apk/production/release/app-production-release.apk
```

**Easiest:** download it from the phone icon next to the version in the footer of https://pawsitivemileage.app. Every production deploy publishes the current release there ([docs/ci-cd.md](../docs/ci-cd.md)); CI signs it with the same key from the `production` environment's secrets.

To sideload a local build instead, copy the APK to the phone, allow your file manager or browser to install unknown apps, and open it. The production build uses the production API and your real data. Installing a newer build over it needs the same key; switching between a debug build and this one means uninstalling first.

## Google Play

Play takes an Android App Bundle, signed with the upload key (`keystore.properties` above):

```bash
./gradlew :app:bundleProductionRelease -PappVersion=vX.Y.Z
# → app/build/outputs/bundle/productionRelease/app-production-release.aab
```

- **`-PappVersion`** sets `versionName` and `versionCode` from a release tag (v1.2.3 → 1.2.3 and 1002003; without it, 1.0.0 and 1). Play rejects a `versionCode` it has already seen, so build each upload at the newest release.
- The bundle includes the R8 mapping file, so Play's crash reports are deobfuscated.
- Play's "native code without debug symbols" warning can be ignored: the only native code is AndroidX's small `libandroidx.graphics.path.so`, none of ours. Silencing it would need the NDK on every build.
- **Play App Signing:** with the default (Google creates the app signing key), the upload key can be reset through Play support if it's lost, but Play-installed copies are signed differently from the sideloaded APK. Anyone with the sideloaded app uninstalls it once before installing from Play.
- Store listing assets (icon, feature graphic, screenshots) are made from the staging app with sample data, never from production.

## Release builds and R8

R8 shrinks release builds. `app/proguard-rules.pro` keeps the generated Retrofit interfaces and models and the enum fields that Retrofit and the converters use by reflection. Without them, release builds fail at runtime even though debug builds work, so test release builds on a device before shipping.

## The generated API client

`./gradlew :app:generateApiClient` (run automatically before every build) generates Retrofit interfaces and kotlinx.serialization models from `packages/contracts/openapi.json` into `app/build/generated/openapi`. Nothing generated is committed: change the contract, regenerate `openapi.json` (`npm run openapi -w @pawsitivemileage/contracts`), and the next Android build uses it.

- `prepareApiSpec` adjusts a build-time copy of the document. It drops `additionalProperties` from object schemas: the API's response schemas are open so clients tolerate new fields, but the Kotlin generator's output for them doesn't compile, and the app ignores unknown keys anyway. It also drops `const` from booleans, which would otherwise become enums that can't decode a JSON `true`.
- Numbers map to `Double`, and UUID and URI formats to `String`.
- `ApiClient` adds `X-Client: android/<version>` and the bearer token, decodes leniently, and turns the `{ error, code, requestId }` envelope into `ApiException`. Enum query parameters go out as their contract value (`order=desc`).

## Layout

```
app/src/main/kotlin/app/pawsitivemileage/
├── PawsitiveApp.kt        # Application + AppContainer (wiring, no DI framework)
├── MainActivity.kt        # sign-in gate and navigation
├── api/                   # ApiClient, ApiException, enum query and update-body converters
├── auth/                  # AuthManager (AppAuth), AuthConfig from /v1/meta, SecureStore (Keystore AES-GCM)
├── data/                  # Room queue (Queue, OpQueue), Uploader, Records, Vehicles, SnapshotCache, Transfers (exports, imports), Settings
├── location/              # Locations: GPS + geocoder, nearby station names
├── media/                 # Attachments: photos and documents from the camera or files, re-encoding
├── sync/                  # SyncWorker (WorkManager), SyncOutcome
└── ui/                    # Compose screens, form models (Forms.kt), figures (Stats.kt); components/ has the charts, map and shared parts
```

## Security notes

- Tokens (AppAuth's `AuthState`) are encrypted with an AES key held in the Android Keystore and excluded from backups and device transfer (`res/xml/*_rules.xml`); a restored device signs in again.
- Sign-out revokes the refresh token at Cognito.
- The Android client is public (no secret) and gets `openid email profile` only; PKCE protects the code exchange.
