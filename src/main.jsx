import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <App />
  </StrictMode>
);

// ─── Capacitor initialisation ─────────────────────────────────────────────────
// On native Android/iOS, hide the splash screen once the React tree has
// mounted and run any per-platform startup work.
//
// Dynamic import keeps Capacitor entirely out of the web bundle — the import
// only resolves when window.Capacitor is present (injected by the native bridge).
import("./utils/capacitor.js").then(({ isNative, hideSplashScreen }) => {
  if (!isNative()) return;

  // Hide the splash screen after a short delay so the UI has painted.
  // The delay prevents a white flash between splash and first React render.
  setTimeout(() => hideSplashScreen(), 200);
}).catch(() => {
  // Not a Capacitor environment — safe to ignore
});

// ─── Service Worker Registration (PWA — web only) ────────────────────────────
// Skip SW in:
//   1. Dev mode — stale caches break Vite HMR
//   2. Capacitor native — Capacitor serves assets from the APK, not from SW
//
// The isNative() check is intentionally repeated here without importing the
// whole module so the SW registration path stays synchronous and minimal.
const runningNative = !!(
  typeof window !== "undefined" &&
  window.Capacitor &&
  window.Capacitor.isNativePlatform?.()
);

if ("serviceWorker" in navigator && import.meta.env.PROD && !runningNative) {
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register(`${import.meta.env.BASE_URL}sw.js`, { scope: import.meta.env.BASE_URL })
      .then((reg) => {
        console.log("[SW] Registered, scope:", reg.scope);
        if (reg.waiting) reg.waiting.postMessage({ type: "SKIP_WAITING" });
        reg.addEventListener("updatefound", () => {
          const newWorker = reg.installing;
          newWorker?.addEventListener("statechange", () => {
            if (newWorker.state === "installed" && navigator.serviceWorker.controller) {
              console.log("[SW] Update available — reload to apply");
            }
          });
        });
      })
      .catch((err) => console.warn("[SW] Registration failed:", err));
  });
}
