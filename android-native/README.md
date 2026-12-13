# JOY STOCK MANAGER — Native Android foundation

This is a separate native Android implementation under `android-native/`. The existing PWA and WebView wrapper remain unchanged.

## Current foundation
- Kotlin + Jetpack Compose UI
- Room database for local/offline product storage
- Dashboard stock metrics
- Product add, list and delete
- Indian rupee formatting

## Build
Use JDK 17 and Android SDK 35. From this directory:

```bash
gradle assembleDebug
```

The APK is generated at `app/build/outputs/apk/debug/app-debug.apk`.

## Not yet implemented
Barcode camera scanning, product editing, GST invoice calculations/PDF, sales and purchase ledgers, customer/supplier management, cloud authentication, multi-device sync, encrypted export/restore, and release signing. These must be completed and tested before production use.

No API keys, OAuth secrets, GSTIN, phone number, or other shop credentials belong in source control.
