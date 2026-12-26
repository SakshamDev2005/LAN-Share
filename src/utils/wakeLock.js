/**
 * wakeLock.js — Screen Wake Lock manager
 *
 * Keeps the screen on during active file transfers so Android/iOS doesn't
 * suspend the WebRTC DataChannel halfway through a large video.
 *
 * API surface
 * ───────────
 *   acquireWakeLock()   → Promise<void>   Request the lock (idempotent).
 *   releaseWakeLock()   → Promise<void>   Release the lock (idempotent).
 *   isWakeLockHeld()    → boolean         True while the lock is active.
 *
 * Behaviour
 * ─────────
 *  - Only one lock is held at a time regardless of how many transfers are
 *    running. Use a reference counter so that concurrent transfers each
 *    call acquire/release independently without racing.
 *  - Re-acquires automatically when the page becomes visible again (the
 *    browser releases wake locks on page hide; this restores it on
 *    document.visibilitychange → visible).
 *  - Silently no-ops on browsers that don't support the Wake Lock API
 *    (Firefox, Safari < 16.4) — transfers still work, the screen may dim.
 *  - Never throws — all errors are logged and swallowed so a failed lock
 *    request doesn't abort a transfer.
 */

let _lock      = null;   // WakeLockSentinel | null
let _refCount  = 0;      // how many concurrent callers have acquired

// ─── Internal helpers ─────────────────────────────────────────────────────────

function isSupported() {
  return "wakeLock" in navigator;
}

async function _acquire() {
  if (!isSupported() || _lock !== null) return;
  try {
    _lock = await navigator.wakeLock.request("screen");
    _lock.addEventListener("release", () => {
      // Sentinel was released externally (e.g. page hidden by OS).
      // Clear our reference so the next acquire() call requests a fresh one.
      _lock = null;
    });
  } catch (err) {
    // NotAllowedError: document is not visible (tab backgrounded).
    // This is expected and harmless — the OS is already managing power.
    if (err.name !== "NotAllowedError") {
      console.warn("[WakeLock] acquire failed:", err.message);
    }
    _lock = null;
  }
}

async function _release() {
  if (_lock === null) return;
  try {
    await _lock.release();
  } catch {
    // Already released externally — nothing to do.
  }
  _lock = null;
}

// ─── Visibility re-acquire ────────────────────────────────────────────────────
// Browsers release wake locks when the page is hidden.
// When the user returns to the tab while a transfer is still in progress,
// we re-request the lock automatically.

function handleVisibilityChange() {
  if (document.visibilityState === "visible" && _refCount > 0) {
    _acquire().catch(() => {});
  }
}

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", handleVisibilityChange);
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Request a screen wake lock.
 * Call once per transfer start. Safe to call concurrently — only one OS-level
 * lock is held; it stays active until the last caller releases it.
 */
export async function acquireWakeLock() {
  _refCount++;
  if (_refCount === 1) {
    await _acquire();
  }
}

/**
 * Release the caller's hold on the screen wake lock.
 * When all callers have released, the OS lock is released too.
 */
export async function releaseWakeLock() {
  if (_refCount <= 0) return;
  _refCount = Math.max(0, _refCount - 1);
  if (_refCount === 0) {
    await _release();
  }
}

/**
 * Returns true if the wake lock sentinel is currently held by this page.
 */
export function isWakeLockHeld() {
  return _lock !== null;
}
