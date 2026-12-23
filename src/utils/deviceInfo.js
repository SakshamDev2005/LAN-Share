/**
 * deviceInfo.js
 *
 * Collects device identity from every available source:
 *   - OS, browser, device type (UA string + Capacitor native info)
 *   - Local IP via WebRTC ICE candidate trick (gracefully skipped on native)
 *   - Screen resolution, pixel ratio, orientation
 *   - Hardware: CPU cores, device memory
 *   - Language & timezone
 *
 * Capacitor changes:
 *   - getPlatform() used to set accurate OS/deviceType on Android/iOS
 *   - getLocalIPs() wrapped in a try/catch that resolves [] on native
 *     (some Android WebViews block RTCPeerConnection without a valid ICE config)
 */

import { getPlatform, isNative } from "./capacitor.js";

// ─── UA Parsing ───────────────────────────────────────────────────────────────

export function parseOS(ua = navigator.userAgent) {
  // Check Capacitor native platform first — more reliable than UA sniffing
  if (isNative()) {
    const platform = getPlatform();
    if (platform === "android") {
      const ver = ua.match(/Android ([\d.]+)/)?.[1];
      return { name: `Android${ver ? " " + ver : ""}`, short: "Android", icon: "🤖" };
    }
    if (platform === "ios") {
      const ver = ua.match(/OS ([\d_]+)/)?.[1]?.replace(/_/g, ".");
      return { name: `iOS${ver ? " " + ver : ""}`, short: "iOS", icon: "📱" };
    }
  }

  if (/Windows NT 10\.0/i.test(ua)) return { name: "Windows 11/10", short: "Win",     icon: "🪟" };
  if (/Windows NT 6\.3/i.test(ua))  return { name: "Windows 8.1",   short: "Win",     icon: "🪟" };
  if (/Windows NT 6\.1/i.test(ua))  return { name: "Windows 7",     short: "Win",     icon: "🪟" };
  if (/Windows/i.test(ua))          return { name: "Windows",        short: "Win",     icon: "🪟" };

  if (/iPhone/i.test(ua)) {
    const ver = ua.match(/iPhone OS ([\d_]+)/)?.[1]?.replace(/_/g, ".");
    return { name: `iOS${ver ? " " + ver : ""}`, short: "iOS", icon: "📱" };
  }
  if (/iPad/i.test(ua))   return { name: "iPadOS",   short: "iPad",    icon: "📲" };
  if (/Android/i.test(ua)) {
    const ver = ua.match(/Android ([\d.]+)/)?.[1];
    return { name: `Android${ver ? " " + ver : ""}`, short: "Android", icon: "🤖" };
  }
  if (/CrOS/i.test(ua))   return { name: "ChromeOS", short: "CrOS",    icon: "💻" };
  if (/Mac OS X/i.test(ua)) {
    const ver = ua.match(/Mac OS X ([\d_]+)/)?.[1]?.replace(/_/g, ".");
    return { name: `macOS${ver ? " " + ver : ""}`, short: "Mac",       icon: "🍎" };
  }
  if (/Linux/i.test(ua))  return { name: "Linux",    short: "Linux",   icon: "🐧" };
  return { name: "Unknown OS", short: "OS?", icon: "💻" };
}

export function parseBrowser(ua = navigator.userAgent) {
  if (/Edg\//i.test(ua)) {
    const ver = ua.match(/Edg\/([\d.]+)/)?.[1]?.split(".")[0];
    return { name: `Edge${ver ? " " + ver : ""}`, short: "Edge", icon: "🔷" };
  }
  if (/OPR\//i.test(ua) || /Opera/i.test(ua)) return { name: "Opera", short: "Opera", icon: "🔴" };
  if (/SamsungBrowser/i.test(ua)) return { name: "Samsung Browser", short: "Samsung", icon: "🌐" };
  if (/Firefox\//i.test(ua)) {
    const ver = ua.match(/Firefox\/([\d.]+)/)?.[1]?.split(".")[0];
    return { name: `Firefox${ver ? " " + ver : ""}`, short: "Firefox", icon: "🦊" };
  }
  if (/Chrome\//i.test(ua)) {
    const ver = ua.match(/Chrome\/([\d.]+)/)?.[1]?.split(".")[0];
    return { name: `Chrome${ver ? " " + ver : ""}`, short: "Chrome", icon: "🟡" };
  }
  if (/Safari\//i.test(ua)) {
    const ver = ua.match(/Version\/([\d.]+)/)?.[1]?.split(".")[0];
    return { name: `Safari${ver ? " " + ver : ""}`, short: "Safari", icon: "🧭" };
  }
  return { name: "Browser", short: "Browser", icon: "🌐" };
}

export function parseDeviceType(ua = navigator.userAgent) {
  // Native platform is authoritative
  if (isNative()) {
    const platform = getPlatform();
    if (platform === "android" || platform === "ios") {
      // Capacitor doesn't distinguish phone vs tablet; use screen size heuristic
      const isTablet = Math.min(screen.width, screen.height) >= 600;
      return isTablet ? "tablet" : "phone";
    }
  }
  if (/iPhone/i.test(ua))  return "phone";
  if (/iPad/i.test(ua))    return "tablet";
  if (/Android/i.test(ua)) return /Mobile/i.test(ua) ? "phone" : "tablet";
  if (/Mobile/i.test(ua))  return "phone";
  return "desktop";
}

// ─── WebRTC local IP trick ────────────────────────────────────────────────────
// Creates a throwaway RTCPeerConnection with no ICE servers to collect host
// candidates, which contain the device's LAN IP(s).
//
// On some Android WebViews (especially inside Capacitor) this fails because
// RTCPeerConnection is not available without a valid TURN/STUN config or
// because the WebView blocks host candidates entirely. We wrap it in a
// try/catch and return [] on any failure rather than crashing.

export function getLocalIPs() {
  return new Promise((resolve) => {
    const ips = new Set();
    let pc;

    try {
      pc = new RTCPeerConnection({ iceServers: [] });
    } catch {
      // RTCPeerConnection unavailable (some restricted WebViews)
      resolve([]);
      return;
    }

    try { pc.createDataChannel(""); } catch { /* ignore */ }

    pc.onicecandidate = ({ candidate }) => {
      if (!candidate) {
        try { pc.close(); } catch {}
        resolve([...ips]);
        return;
      }
      const ipv4 = candidate.candidate.match(
        /(\b(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\b)/
      )?.[1];
      if (ipv4 && !ipv4.startsWith("127.") && !ipv4.startsWith("169.254.")) {
        ips.add(ipv4);
      }
    };

    pc.createOffer()
      .then((o) => pc.setLocalDescription(o))
      .catch(() => resolve([]));

    setTimeout(() => {
      try { pc.close(); } catch {}
      resolve([...ips]);
    }, 2000);
  });
}

// ─── Screen & Hardware info ───────────────────────────────────────────────────

export function getScreenInfo() {
  return {
    width:       screen.width,
    height:      screen.height,
    dpr:         window.devicePixelRatio || 1,
    orientation: screen.orientation?.type ?? (screen.width > screen.height ? "landscape" : "portrait"),
  };
}

export function getHardwareInfo() {
  return {
    cores:       navigator.hardwareConcurrency ?? null,
    memory:      navigator.deviceMemory        ?? null,
    language:    navigator.language            ?? null,
    timezone:    Intl.DateTimeFormat().resolvedOptions().timeZone ?? null,
    platform:    navigator.platform            ?? null,
    touchPoints: navigator.maxTouchPoints      ?? 0,
  };
}

// ─── Auto-generate display name ───────────────────────────────────────────────

export function generateDisplayName(os, browser, deviceType, ips) {
  const ipSuffix = ips.length > 0 ? ` · ${ips[0]}` : "";
  const platform = navigator.platform || "";
  let deviceLabel = os.short;

  if (isNative()) {
    // On native, use a cleaner label without the IP suffix
    if (deviceType === "phone")  return deviceType === "phone" && os.short === "iOS" ? "iPhone" : "Android Phone";
    if (deviceType === "tablet") return os.short === "iPad" ? "iPad" : "Android Tablet";
  }

  if (deviceType === "phone")  deviceLabel = os.name.startsWith("iOS") ? "iPhone" : "Android Phone";
  else if (deviceType === "tablet") deviceLabel = os.name.startsWith("iPad") ? "iPad" : "Android Tablet";
  else if (platform.includes("Mac")) deviceLabel = "Mac";
  else if (platform.startsWith("Win")) deviceLabel = "Windows PC";
  else if (platform.startsWith("Linux")) deviceLabel = "Linux PC";

  return `${deviceLabel} · ${browser.short}${ipSuffix}`;
}

// ─── Master collector ─────────────────────────────────────────────────────────

export async function collectDeviceInfo() {
  const ua         = navigator.userAgent;
  const os         = parseOS(ua);
  const browser    = parseBrowser(ua);
  const deviceType = parseDeviceType(ua);
  const screenInfo = getScreenInfo();
  const hardware   = getHardwareInfo();

  // On native, skip the WebRTC IP trick — it's unreliable in the WebView and
  // the LAN IP isn't meaningful for cross-network sharing anyway.
  const localIPs = isNative() ? [] : await getLocalIPs();

  const displayName = generateDisplayName(os, browser, deviceType, localIPs);

  return {
    displayName,
    os,
    browser,
    deviceType,
    localIPs,
    screen:    screenInfo,
    hardware,
    userAgent: ua,
  };
}
