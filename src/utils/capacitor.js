/**
 * capacitor.js — Capacitor bridge utilities for LanShare
 *
 * This module is the single place where all Capacitor plugin imports live.
 * Every import is dynamic so the web build never tries to resolve the native
 * packages (they aren't in the browser bundle — Capacitor injects them into
 * the WebView at runtime via the native bridge).
 *
 * Public API
 * ──────────
 *  isNative()                              → true when running inside Capacitor
 *  getPlatform()                           → "android" | "ios" | "web"
 *  onNetworkChange(cb)                     → registers a listener; returns cleanup fn
 *  getCurrentNetworkStatus()              → Promise<{ connected, connectionType }>
 *  saveFileNative(fileName, base64Data)    → saves a file to Android Documents dir
 *  listNativeFiles()                       → lists files in Android Documents dir
 *  deleteNativeFile(fileName)              → deletes a file from Android Documents dir
 *  showTransferNotification(fileName)      → shows a local notification
 *  hideSplashScreen()                      → hides the native splash screen
 */

// ── Platform detection ────────────────────────────────────────────────────────

/**
 * Returns true when the app is running inside a Capacitor native container
 * (Android or iOS), false when running as a plain web page.
 *
 * We check window.Capacitor which is injected by the native bridge before
 * the WebView loads the app bundle.
 */
export function isNative() {
  return !!(
    typeof window !== "undefined" &&
    window.Capacitor &&
    window.Capacitor.isNativePlatform?.()
  );
}

/**
 * Returns the current platform string.
 *   "android" — running in an Android WebView via Capacitor
 *   "ios"     — running in a WKWebView via Capacitor
 *   "web"     — plain browser
 */
export function getPlatform() {
  if (typeof window === "undefined") return "web";
  return window.Capacitor?.getPlatform?.() ?? "web";
}

// ── Network change listener ───────────────────────────────────────────────────

/**
 * Register a callback that fires whenever the device's network status changes.
 *
 * On native (Android/iOS) this uses @capacitor/network which delivers reliable
 * change events including switching between Wi-Fi ↔ mobile data.
 *
 * On web this falls back to the standard online/offline events, which cover
 * the common case (tab goes offline) but cannot distinguish Wi-Fi vs mobile.
 *
 * The callback receives: { connected: boolean, connectionType: string }
 *   connectionType: "wifi" | "cellular" | "none" | "unknown"
 *
 * Returns a cleanup function — call it to remove the listener.
 *
 * Usage:
 *   const cleanup = onNetworkChange(({ connected, connectionType }) => {
 *     if (connected) reconnect();
 *   });
 *   // later:
 *   cleanup();
 */
export function onNetworkChange(callback) {
  if (!isNative()) {
    // Web fallback — browser online/offline events
    const handleOnline  = () => callback({ connected: true,  connectionType: "unknown" });
    const handleOffline = () => callback({ connected: false, connectionType: "none" });
    window.addEventListener("online",  handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online",  handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }

  // Native path — dynamic import so web builds never pull in Capacitor
  let pluginListener = null;

  import("@capacitor/network").then(({ Network }) => {
    Network.addListener("networkStatusChange", (status) => {
      callback({
        connected:      status.connected,
        connectionType: status.connectionType ?? "unknown",
      });
    }).then((listener) => {
      pluginListener = listener;
    });
  }).catch((err) => {
    console.warn("[Capacitor] Network plugin unavailable:", err);
  });

  return () => {
    pluginListener?.remove().catch(() => {});
  };
}

/**
 * Returns the current network status once.
 * On web, reads navigator.onLine.
 * On native, calls Network.getStatus().
 */
export async function getCurrentNetworkStatus() {
  if (!isNative()) {
    return {
      connected:      navigator.onLine,
      connectionType: "unknown",
    };
  }
  try {
    const { Network } = await import("@capacitor/network");
    return await Network.getStatus();
  } catch {
    return { connected: navigator.onLine, connectionType: "unknown" };
  }
}

// ── Filesystem helpers (Android file saving) ──────────────────────────────────

/**
 * Save a file to the user-visible Documents directory on Android.
 * On web this is a no-op (web uses IndexedDB + blob URLs instead).
 *
 * @param {string} fileName      — e.g. "photo.jpg"
 * @param {string} base64Data    — base64-encoded file content (no data: prefix)
 * @param {string} [mimeType]    — optional MIME hint
 * @returns {Promise<{ uri: string } | null>}
 */
export async function saveFileNative(fileName, base64Data, mimeType) {
  if (!isNative()) return null;
  try {
    const { Filesystem, Directory } = await import("@capacitor/filesystem");
    const result = await Filesystem.writeFile({
      path:      `LanShare/${fileName}`,
      data:      base64Data,
      directory: Directory.Documents,
      recursive: true,
    });
    console.info("[FS] Saved to", result.uri);
    return { uri: result.uri };
  } catch (err) {
    console.error("[FS] saveFileNative failed:", err);
    return null;
  }
}

/**
 * List all files previously saved by LanShare in the Documents/LanShare directory.
 * Returns an empty array on web or on error.
 *
 * @returns {Promise<Array<{ name: string, size: number, mtime: number }>>}
 */
export async function listNativeFiles() {
  if (!isNative()) return [];
  try {
    const { Filesystem, Directory } = await import("@capacitor/filesystem");
    const { files } = await Filesystem.readdir({
      path:      "LanShare",
      directory: Directory.Documents,
    });
    return files.map((f) => ({
      name:  f.name,
      size:  f.size  ?? 0,
      mtime: f.mtime ?? 0,
      uri:   f.uri   ?? "",
    }));
  } catch {
    return [];
  }
}

/**
 * Delete a saved file from the Documents/LanShare directory.
 * No-op on web.
 */
export async function deleteNativeFile(fileName) {
  if (!isNative()) return;
  try {
    const { Filesystem, Directory } = await import("@capacitor/filesystem");
    await Filesystem.deleteFile({
      path:      `LanShare/${fileName}`,
      directory: Directory.Documents,
    });
  } catch (err) {
    console.warn("[FS] deleteNativeFile failed:", err);
  }
}

// ── Local Notifications ───────────────────────────────────────────────────────

/**
 * Show a local notification when a file transfer completes.
 * Only fires on native — silently skipped on web.
 *
 * @param {string} fileName
 * @param {number} [fileSizeBytes]
 */
export async function showTransferNotification(fileName, fileSizeBytes) {
  if (!isNative()) return;
  try {
    const { LocalNotifications } = await import("@capacitor/local-notifications");
    const { display } = await LocalNotifications.checkPermissions();
    if (display !== "granted") {
      const { display: granted } = await LocalNotifications.requestPermissions();
      if (granted !== "granted") return;
    }
    const sizeText = fileSizeBytes
      ? ` (${(fileSizeBytes / 1024 / 1024).toFixed(1)} MB)`
      : "";
    await LocalNotifications.schedule({
      notifications: [{
        id:    Math.floor(Math.random() * 100_000),
        title: "Transfer complete",
        body:  `${fileName}${sizeText} received`,
        extra: { fileName },
      }],
    });
  } catch (err) {
    console.warn("[Notifications] showTransferNotification failed:", err);
  }
}

// ── Splash screen ─────────────────────────────────────────────────────────────

/**
 * Hide the native splash screen once the app is ready.
 * No-op on web.
 */
export async function hideSplashScreen() {
  if (!isNative()) return;
  try {
    const { SplashScreen } = await import("@capacitor/splash-screen");
    await SplashScreen.hide({ fadeOutDuration: 300 });
  } catch (err) {
    console.warn("[SplashScreen] hide failed:", err);
  }
}

// ── ArrayBuffer ↔ base64 helper ───────────────────────────────────────────────

/**
 * Convert an ArrayBuffer to a base64 string suitable for Filesystem.writeFile.
 * Avoids the stack-overflow risk of String.fromCharCode(...new Uint8Array(buf))
 * on large buffers by processing in 64 KB chunks.
 */
export function arrayBufferToBase64(buffer) {
  const bytes  = new Uint8Array(buffer);
  const CHUNK  = 65536;
  let   binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}
