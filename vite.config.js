import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/**
 * Vite configuration for LanShare — web + Capacitor Android builds.
 *
 * Key Capacitor requirements:
 *  1. base: "./"  — all asset URLs must be relative so Capacitor's WebView
 *     can resolve them from the local filesystem (file:///android_asset/…).
 *     Already set; documented here for clarity.
 *
 *  2. No absolute /public paths in JS — Capacitor loads from dist/ directly.
 *
 *  3. rollupOptions.output.manualChunks — split vendor bundle so the WebView
 *     doesn't load a 500 KB monolith on every cold start.
 *
 *  4. target: "es2020" — Capacitor's WebView on Android 7+ supports ES2020.
 *     Avoids unnecessary transpilation of async/await and optional chaining.
 *
 * Dev server notes:
 *  - host: "0.0.0.0" lets other LAN devices reach the Vite dev server
 *    for quick same-network testing without an APK build.
 *  - HMR host pinned to "localhost" so the browser doesn't try to connect
 *    HMR WebSocket to 0.0.0.0 (which fails).
 *  - The ?sig= query param can override VITE_SIGNALING_URL at runtime
 *    without a rebuild — useful when testing against a local server.
 */
export default defineConfig({
  // ── MUST be "./" for Capacitor WebView ──────────────────────────────────
  base: "./",

  plugins: [react()],

  resolve: {
    dedupe: ["react", "react-dom"],
  },

  optimizeDeps: {
    include: ["react", "react-dom"],
    // "ws" is a Node-only package used only in tests — never bundle it.
    exclude: ["ws"],
  },

  build: {
    // Target Android 7+ (Chromium 69+) — ES2020 is safe.
    target: "es2020",

    // Increase the chunk-size warning threshold to 600 KB.
    // The transfer engine + crypto bundles are intentionally large.
    chunkSizeWarningLimit: 600,

    rollupOptions: {
      output: {
        // Split vendor code from app code so the WebView only re-parses
        // the app bundle on each update, not the full vendor tree.
        manualChunks: {
          "vendor-react":   ["react", "react-dom"],
          "vendor-qrcode":  ["qrcode"],
        },
      },
    },
  },

  server: {
    // Bind to all interfaces so other LAN devices can reach the dev server.
    host:        "0.0.0.0",
    port:        5173,
    strictPort:  true,
    hmr: {
      // Prevents the browser from trying to open a WS to 0.0.0.0.
      host:     "localhost",
      protocol: "ws",
    },
  },
});
