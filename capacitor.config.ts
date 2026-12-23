import type { CapacitorConfig } from "@capacitor/cli";

/**
 * Capacitor configuration for LanShare Android (and future iOS) builds.
 *
 * Key decisions:
 *  - webDir: "dist"  — Vite output directory; run `npm run build` before `npx cap sync`
 *  - server.hostname: "lanshare.app" — used in the WebView origin; must match ALLOWED_ORIGIN on the server
 *  - server.androidScheme: "https" — avoids mixed-content blocks when calling wss://
 *  - cleartext: true  — allows http:// signaling during local dev; remove for production
 *  - allowNavigation: locked to the production frontend domain
 *
 * After editing this file run:  npx cap sync android
 */
const config: CapacitorConfig = {
  appId:   "app.lanshare.transfer",
  appName: "LanShare",
  webDir:  "dist",

  server: {
    // The hostname Capacitor's WebView will use as its origin.
    // Keep this in sync with ALLOWED_ORIGIN on the Railway signaling server.
    hostname:      "lanshare.app",
    androidScheme: "https",

    // Allow navigation to the production Vercel URL (e.g. in-app links).
    allowNavigation: ["lanshare.netlify.app"],
  },

  android: {
    // Allow cleartext HTTP during local dev (signaling server on localhost).
    // Remove or set to false before publishing to Play Store.
    allowMixedContent: true,

    // Capture keyboard events for the chat input inside the WebView.
    captureInput: true,

    // Prevent the app from sleeping mid-transfer on Android 8+.
    // Requires WAKE_LOCK permission (added to AndroidManifest.xml automatically).
    webContentsDebuggingEnabled: true,   // ← flip to false for production APK
  },

  plugins: {
    // ── Local Notifications ───────────────────────────────────────────────────
    // Shown when a file transfer completes while the app is backgrounded.
    LocalNotifications: {
      smallIcon:    "ic_stat_lanshare",
      iconColor:    "#00e5a0",
      sound:        "default",
    },

    // ── Filesystem ────────────────────────────────────────────────────────────
    // Received files are saved to the app's Documents directory on Android.
    // No extra config needed — the directory is specified per-call in idb.js.

    // ── Network ───────────────────────────────────────────────────────────────
    // Network status changes are handled in src/utils/capacitor.js.
    // No static config required.

    // ── SplashScreen ──────────────────────────────────────────────────────────
    SplashScreen: {
      launchShowDuration:   1500,
      backgroundColor:      "#080c10",
      androidSplashResourceName: "splash",
      showSpinner:          false,
    },
  },
};

export default config;
