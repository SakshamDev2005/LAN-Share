/**
 * deviceInfo.js
 * Collects rich device identity from every available browser source:
 *   - Local IP via WebRTC ICE candidate trick
 *   - OS, browser, device type parsed from User-Agent
 *   - Screen resolution, pixel ratio, orientation
 *   - Hardware: CPU cores, device memory
 *   - Language & timezone
 */

// ─── UA Parsing ──────────────────────────────────────────────────────────────

export function parseOS(ua = navigator.userAgent) {
  if (/Windows NT 10\.0/i.test(ua)) return { name: "Windows 11/10", short: "Win", icon: "🪟" };
  if (/Windows NT 6\.3/i.test(ua))  return { name: "Windows 8.1",  short: "Win", icon: "🪟" };
  if (/Windows NT 6\.1/i.test(ua))  return { name: "Windows 7",    short: "Win", icon: "🪟" };
  if (/Windows/i.test(ua))          return { name: "Windows",       short: "Win", icon: "🪟" };

  if (/iPhone/i.test(ua)) {
    const ver = ua.match(/iPhone OS ([\d_]+)/)?.[1]?.replace(/_/g, ".");
    return { name: `iOS${ver ? " " + ver : ""}`, short: "iOS", icon: "📱" };
  }
  if (/iPad/i.test(ua)) {
    return { name: "iPadOS", short: "iPad", icon: "📲" };
  }
  if (/Android/i.test(ua)) {
    const ver = ua.match(/Android ([\d.]+)/)?.[1];
    return { name: `Android${ver ? " " + ver : ""}`, short: "Android", icon: "🤖" };
  }
  if (/CrOS/i.test(ua))             return { name: "ChromeOS",  short: "CrOS",  icon: "💻" };
  if (/Mac OS X/i.test(ua)) {
    const ver = ua.match(/Mac OS X ([\d_]+)/)?.[1]?.replace(/_/g, ".");
    return { name: `macOS${ver ? " " + ver : ""}`, short: "Mac", icon: "🍎" };
  }
  if (/Linux/i.test(ua))            return { name: "Linux",     short: "Linux", icon: "🐧" };

  return { name: "Unknown OS", short: "OS?", icon: "💻" };
}

export function parseBrowser(ua = navigator.userAgent) {
  // Order matters — check Edge/OPR before Chrome, Samsung before Safari
  if (/Edg\//i.test(ua)) {
    const ver = ua.match(/Edg\/([\d.]+)/)?.[1]?.split(".")[0];
    return { name: `Edge${ver ? " " + ver : ""}`, short: "Edge", icon: "🔷" };
  }
  if (/OPR\//i.test(ua) || /Opera/i.test(ua)) {
    return { name: "Opera", short: "Opera", icon: "🔴" };
  }
  if (/SamsungBrowser/i.test(ua)) {
    return { name: "Samsung Browser", short: "Samsung", icon: "🌐" };
  }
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
  if (/iPhone/i.test(ua)) return "phone";
  if (/iPad/i.test(ua))   return "tablet";
  if (/Android/i.test(ua)) {
    if (/Mobile/i.test(ua)) return "phone";
    return "tablet";
  }
  if (/Mobile/i.test(ua)) return "phone";
  return "desktop";
}

// ─── WebRTC local IP trick ────────────────────────────────────────────────────
// Creates a throwaway RTCPeerConnection with no ICE servers.
// The browser emits local ICE candidates that include the device's LAN IP(s).

export function getLocalIPs() {
  return new Promise((resolve) => {
    const ips = new Set();
    let pc;

    try {
      pc = new RTCPeerConnection({ iceServers: [] });
    } catch {
      resolve([]);
      return;
    }

    pc.createDataChannel("");

    pc.onicecandidate = ({ candidate }) => {
      if (!candidate) {
        // null candidate = gathering complete
        pc.close();
        resolve([...ips]);
        return;
      }
      // candidate.candidate looks like:
      // "candidate:... 192.168.1.42 ... typ host ..."
      const ipv4 = candidate.candidate.match(
        /(\b(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\b)/
      )?.[1];
      if (ipv4 && !ipv4.startsWith("127.") && !ipv4.startsWith("169.254.")) {
        ips.add(ipv4);
      }
      // Also grab IPv6 link-local if useful
    };

    pc.createOffer()
      .then((o) => pc.setLocalDescription(o))
      .catch(() => resolve([]));

    // Timeout after 2 s in case ICE gathering stalls
    setTimeout(() => {
      try { pc.close(); } catch {}
      resolve([...ips]);
    }, 2000);
  });
}

// ─── Screen & Hardware info ───────────────────────────────────────────────────

export function getScreenInfo() {
  return {
    width: screen.width,
    height: screen.height,
    dpr: window.devicePixelRatio || 1,
    orientation: screen.orientation?.type ?? (screen.width > screen.height ? "landscape" : "portrait"),
  };
}

export function getHardwareInfo() {
  return {
    cores: navigator.hardwareConcurrency ?? null,    // logical CPU cores
    memory: navigator.deviceMemory ?? null,          // approximate GB RAM (Chrome only)
    language: navigator.language ?? null,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone ?? null,
    platform: navigator.platform ?? null,            // deprecated but still populated
    touchPoints: navigator.maxTouchPoints ?? 0,
  };
}

// ─── Auto-generate display name ───────────────────────────────────────────────
// Produces names like:  "MacBook · Safari"  /  "iPhone 15 · Firefox"

export function generateDisplayName(os, browser, deviceType, ips) {
  const ipSuffix = ips.length > 0 ? ` · ${ips[0]}` : "";

  // Attempt a nicer device label from platform string
  const platform = navigator.platform || "";
  let deviceLabel = os.short;

  if (deviceType === "phone") {
    deviceLabel = os.name.startsWith("iOS") ? "iPhone" : "Android Phone";
  } else if (deviceType === "tablet") {
    deviceLabel = os.name.startsWith("iPad") ? "iPad" : "Android Tablet";
  } else if (platform.includes("Mac")) {
    // Distinguish MacBook from iMac etc. — can't be certain, but common
    deviceLabel = "Mac";
  } else if (platform.startsWith("Win")) {
    deviceLabel = "Windows PC";
  } else if (platform.startsWith("Linux")) {
    deviceLabel = "Linux PC";
  }

  return `${deviceLabel} · ${browser.short}${ipSuffix}`;
}

// ─── Master collector ─────────────────────────────────────────────────────────

export async function collectDeviceInfo() {
  const ua = navigator.userAgent;
  const os = parseOS(ua);
  const browser = parseBrowser(ua);
  const deviceType = parseDeviceType(ua);
  const screen = getScreenInfo();
  const hardware = getHardwareInfo();

  // Run IP collection in parallel (has a 2 s cap)
  const localIPs = await getLocalIPs();

  const displayName = generateDisplayName(os, browser, deviceType, localIPs);

  return {
    displayName,
    os,
    browser,
    deviceType,
    localIPs,
    screen,
    hardware,
    userAgent: ua,
  };
}
