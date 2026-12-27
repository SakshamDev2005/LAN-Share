import { useState, useRef, useCallback, useEffect } from "react";
import { useSignaling } from "./hooks/useSignaling.js";
import { useWebRTC } from "./hooks/useWebRTC.js";
import { collectDeviceInfo } from "./utils/deviceInfo.js";
import { listReceivedFiles, getReceivedFileURL, deleteReceivedFile, clearReceivedFiles } from "./utils/idb.js";

// ─── QR Code ──────────────────────────────────────────────────────────────────
// Renders an invite URL as a scannable QR code using the `qrcode` npm package.
// Falls back to a copy-only UI if the package is unavailable.

function QRCode({ url }) {
  const canvasRef = useRef(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!url || !canvasRef.current) return;
    // Dynamically import qrcode so the app still loads if the package is missing
    import("qrcode").then((QR) => {
      QR.toCanvas(canvasRef.current, url, {
        width: 180,
        margin: 2,
        color: { dark: "#00e5a0", light: "#0e1318" },
      }).catch(() => setError(true));
    }).catch(() => setError(true));
  }, [url]);

  if (error) {
    return (
      <div style={{
        width: 180, height: 180, background: "var(--bg3)",
        border: "2px dashed var(--border-bright)", borderRadius: 8,
        display: "flex", alignItems: "center", justifyContent: "center",
        fontFamily: "var(--font-mono)", fontSize: 10, color: "var(--text-dim)",
        textAlign: "center", padding: 12,
      }}>
        Run <code>npm install</code> to enable QR scanning
      </div>
    );
  }

  return (
    <canvas
      ref={canvasRef}
      style={{ borderRadius: 8, display: "block" }}
      aria-label="QR code for invite link"
    />
  );
}

// Legacy alias used by ShareAnywhereModal before qrcode loads
function QRPlaceholder({ url }) {
  return <QRCode url={url} />;
}

// ─── SVG Icon Components ─────────────────────────────────────────────────────

function GitHubIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0 0 24 12c0-6.63-5.37-12-12-12z" />
    </svg>
  );
}

function DiscordIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189z" />
    </svg>
  );
}

function XIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
    </svg>
  );
}

function GlobeIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="10" />
      <line x1="2" y1="12" x2="22" y2="12" />
      <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
    </svg>
  );
}

function FeedbackIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </svg>
  );
}

function BookIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
      <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
    </svg>
  );
}

function MenuIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="3" y1="12" x2="21" y2="12" />
      <line x1="3" y1="6" x2="21" y2="6" />
      <line x1="3" y1="18" x2="21" y2="18" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  );
}

function SendIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="22" y1="2" x2="11" y2="13" />
      <polygon points="22 2 15 22 11 13 2 9 22 2" />
    </svg>
  );
}

function CheckCircleIcon() {
  return (
    <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="var(--green)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
      <polyline points="22 4 12 14.01 9 11.01" />
    </svg>
  );
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatBytes(b) {
  if (!b) return "0 B";
  const k = 1024, s = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(b) / Math.log(k));
  return `${(b / Math.pow(k, i)).toFixed(1)} ${s[i]}`;
}

function formatSpeed(bps) {
  if (!bps) return null;
  const k = 1024, s = ["B/s", "KB/s", "MB/s", "GB/s"];
  const i = Math.min(3, Math.floor(Math.log(bps) / Math.log(k)));
  return `${(bps / Math.pow(k, i)).toFixed(1)} ${s[i]}`;
}

function fileIcon(name = "") {
  const ext = name.split(".").pop().toLowerCase();
  if (["jpg", "jpeg", "png", "gif", "webp", "svg", "avif"].includes(ext)) return "🖼";
  if (["mp4", "mov", "avi", "mkv", "webm"].includes(ext)) return "🎬";
  if (["mp3", "wav", "flac", "ogg", "m4a"].includes(ext)) return "🎵";
  if (["pdf"].includes(ext)) return "📄";
  if (["zip", "rar", "7z", "tar", "gz"].includes(ext)) return "📦";
  if (["js", "ts", "jsx", "tsx", "py", "go", "rs", "c", "cpp", "java"].includes(ext)) return "🔧";
  if (["doc", "docx", "txt", "md"].includes(ext)) return "📝";
  return "📁";
}

function uid() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

// ─── Bottom Nav ───────────────────────────────────────────────────────────────

function BottomNav({ activeTab, onChange }) {
  const tabs = [
    { id: "peers", label: "Peers", icon: "💻" },
    { id: "shares", label: "Share", icon: "📤" },
    { id: "browse", label: "Browse", icon: "📡" },
    { id: "transfers", label: "Transfers", icon: "⚡" },
    { id: "offline", label: "Saved", icon: "💾" }
  ];
  return (
    <nav className="bottom-nav" aria-label="App sections">
      {tabs.map((t) => (
        <button key={t.id} className={`bn-tab ${activeTab === t.id ? "active" : ""}`} onClick={() => onChange(t.id)}
          aria-current={activeTab === t.id ? "page" : undefined}>
          <span className="bn-icon" aria-hidden="true">{t.icon}</span>
          <span className="bn-label">{t.label}</span>
        </button>
      ))}
    </nav>
  );
}

// ─── Navbar ───────────────────────────────────────────────────────────────────

function Navbar({ activePage, onNavigate, onOpenFeedback }) {
  const [mobileOpen, setMobileOpen] = useState(false);

  const navItems = [
    { id: "app", label: "Transfer", emoji: "⚡" },
    { id: "chat", label: "Chat", emoji: "💬" },
    { id: "guide", label: "Guide", icon: <BookIcon /> },
  ];

  const handleNav = (id) => {
    if (id === "feedback") {
      onOpenFeedback();
    } else {
      onNavigate(id);
    }
    setMobileOpen(false);
  };

  return (
    <nav className="navbar" role="navigation" aria-label="Main navigation">
      <div className="nav-inner">
        {/* Logo */}
        <div className="nav-brand" onClick={() => handleNav("app")} role="button" tabIndex={0}
          onKeyDown={(e) => e.key === "Enter" && handleNav("app")}>
          <span className="nav-logo-bracket">[</span>
          <span className="nav-logo-text">LanShare</span>
          <span className="nav-logo-bracket">]</span>

        </div>

        {/* Desktop nav links */}
        <div className="nav-links">
          {navItems.map((item) => (
            <button key={item.id}
              className={`nav-link ${activePage === item.id ? "active" : ""}`}
              onClick={() => handleNav(item.id)}>
              {item.icon || <span className="nav-link-emoji">{item.emoji}</span>}
              <span>{item.label}</span>
            </button>
          ))}
          <a className="nav-link" href="/how-it-works.html">How It Works</a>
          <a className="nav-link" href="/phone-to-pc-file-transfer.html">Phone to PC</a>
          <a className="nav-link" href="/privacy.html">Privacy</a>
          <button className="nav-link" onClick={() => handleNav("feedback")}>
            <FeedbackIcon />
            <span>Feedback</span>
          </button>
        </div>

        {/* Social icons */}
        <div className="nav-socials">
          <a href="https://github.com/Sakshamdev2005" target="_blank" rel="noopener noreferrer"
            className="nav-social-link" title="GitHub" aria-label="GitHub Profile">
            <GitHubIcon />
          </a>
          <a href="https://syberverse.netlify.app" target="_blank" rel="noopener noreferrer"
            className="nav-social-link nav-social-sv" title="SyberVerse" aria-label="Visit SyberVerse">
            <GlobeIcon />
          </a>
        </div>

        {/* Mobile hamburger */}
        <button className="nav-hamburger" onClick={() => setMobileOpen(!mobileOpen)}
          aria-label={mobileOpen ? "Close menu" : "Open menu"}>
          {mobileOpen ? <CloseIcon /> : <MenuIcon />}
        </button>
      </div>

      {/* Mobile dropdown */}
      {mobileOpen && (
        <div className="nav-mobile-menu">
          {navItems.map((item) => (
            <button key={item.id}
              className={`nav-mobile-link ${activePage === item.id ? "active" : ""}`}
              onClick={() => handleNav(item.id)}>
              {item.icon || <span>{item.emoji}</span>}
              <span>{item.label}</span>
            </button>
          ))}
          <button className="nav-mobile-link" onClick={() => handleNav("feedback")}>
            <FeedbackIcon />
            <span>Feedback</span>
          </button>
          <a className="nav-mobile-link" href="/how-it-works.html">How It Works</a>
          <a className="nav-mobile-link" href="/phone-to-pc-file-transfer.html">Phone to PC Guide</a>
          <a className="nav-mobile-link" href="/privacy.html">Privacy</a>
          <div className="nav-mobile-divider" />
          <div className="nav-mobile-socials">
            <a href="https://github.com/Sakshamdev2005" target="_blank" rel="noopener noreferrer"
              className="nav-social-link" aria-label="GitHub"><GitHubIcon /></a>
            <a href="https://syberverse.netlify.app" target="_blank" rel="noopener noreferrer"
              className="nav-social-link" aria-label="SyberVerse">
              <GlobeIcon />
            </a>
          </div>
        </div>
      )}
    </nav>
  );
}

// ─── Feedback Modal ───────────────────────────────────────────────────────────

function FeedbackModal({ onClose }) {
  const [formData, setFormData] = useState({ name: "", email: "", type: "feedback", message: "" });
  const [submitted, setSubmitted] = useState(false);
  const [sending, setSending] = useState(false);

  const handleSubmit = (e) => {
    e.preventDefault();
    setSending(true);

    // Build a mailto link as a reliable cross-platform fallback.
    // A server-side handler (Vercel Function, Formspree, etc.) can replace this.
    try {
      const subject = encodeURIComponent(`[LanShare ${formData.type}] from ${formData.name}`);
      const body = encodeURIComponent(
        `Name: ${formData.name}\nEmail: ${formData.email || "N/A"}\nType: ${formData.type}\n\n${formData.message}`
      );
      window.open(`mailto:sakshamdev2005@gmail.com?subject=${subject}&body=${body}`, "_blank");
      setSending(false);
      setSubmitted(true);
    } catch (error) {
      console.error("Feedback submission error:", error);
      setSending(false);
      alert("Failed to open your email client. You can reach us on GitHub Issues instead.");
    }
  };


  if (submitted) {
    return (
      <div className="modal-overlay" onClick={onClose}>
        <div className="feedback-modal" onClick={(e) => e.stopPropagation()}>
          <div className="feedback-success">
            <CheckCircleIcon />
            <h3>Thanks for your feedback!</h3>
            <p>We'll review your message and get back to you if needed.</p>
            <button className="btn-connect" onClick={onClose}>Close</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="feedback-modal" onClick={(e) => e.stopPropagation()}>
        <div className="feedback-header">
          <h2><FeedbackIcon /> Send Feedback</h2>
          <button className="feedback-close" onClick={onClose} aria-label="Close"><CloseIcon /></button>
        </div>
        <p className="feedback-sub">Help us improve LanShare! Report bugs, suggest features, or share your thoughts.</p>
        <form onSubmit={handleSubmit} className="feedback-form">
          <div className="feedback-row">
            <div className="field">
              <label>Name</label>
              <input value={formData.name} onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                placeholder="Your name" required />
            </div>
            <div className="field">
              <label>Email (optional)</label>
              <input type="email" value={formData.email}
                onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                placeholder="your@email.com" />
            </div>
          </div>
          <div className="field">
            <label>Type</label>
            <div className="feedback-type-group">
              {["feedback", "bug", "feature", "other"].map((t) => (
                <button type="button" key={t}
                  className={`feedback-type-btn ${formData.type === t ? "active" : ""}`}
                  onClick={() => setFormData({ ...formData, type: t })}>
                  {t === "feedback" ? "💬" : t === "bug" ? "🐛" : t === "feature" ? "✨" : "📝"} {t}
                </button>
              ))}
            </div>
          </div>
          <div className="field">
            <label>Message</label>
            <textarea value={formData.message}
              onChange={(e) => setFormData({ ...formData, message: e.target.value })}
              placeholder="Tell us what's on your mind..."
              rows={5} required />
          </div>
          <button type="submit" className="btn-connect feedback-submit" disabled={sending}>
            {sending ? "Sending..." : <><SendIcon /> Submit Feedback</>}
          </button>
        </form>
      </div>
    </div>
  );
}

// ─── Blog / Guide Page ────────────────────────────────────────────────────────

const GUIDE_ARTICLES = [
  {
    id: 1, icon: "🚀",
    title: "Getting Started",
    tag: "Beginner", tagColor: "green",
    summary: "Open LanShare in a browser on two devices for free browser file transfer. Enter a display name and hit Connect. Nearby devices using a compatible Wi-Fi network appear automatically, with no account, app install, or pairing code.",
  },
  {
    id: 8, icon: "🌐",
    title: "Share Anywhere — Cross-Network",
    tag: "New", tagColor: "green",
    summary: "Click Share Anywhere in the header to create a private invite room. Share the link or QR code with the other device — works across different Wi-Fi networks, Jio to Airtel, mobile data to Wi-Fi, anywhere with internet. The other device opens the link and you're connected peer-to-peer.",
  },
  {
    id: 9, icon: "🔗",
    title: "Joining a Room",
    tag: "New", tagColor: "green",
    summary: "On the receiving device, click Join Room and paste the invite link or the 32-character room code. You can also open the invite link directly — the app auto-detects it and opens the join dialog. Both devices land in the same private room and discover each other automatically.",
  },
  {
    id: 2, icon: "📤",
    title: "Share & Browse Files",
    tag: "Core", tagColor: "blue",
    summary: "Select a peer and drop files into the Share panel to push them directly. Add files to My Shared Files to let any peer pull them on demand from the Browse tab — useful for sharing a folder of files without sending each one manually.",
  },
  {
    id: 3, icon: "💬",
    title: "Text, Links & Clipboard",
    tag: "Core", tagColor: "blue",
    summary: "Switch tabs in the Share panel to send plain text, URLs, or your clipboard to a peer. Trust a device to allow automatic clipboard requests from it. All text transfers go through the same encrypted DataChannel as files.",
  },
  {
    id: 6, icon: "🔐",
    title: "Private Peer Chat",
    tag: "Core", tagColor: "blue",
    summary: "Chat privately with connected peers from the Chat tab. Messages are sent over the encrypted WebRTC DataChannel — the same path as files. Chat works across networks too once a connection is established via Share Anywhere. Messages are session-only and not saved.",
  },
  {
    id: 7, icon: "🤝",
    title: "Chat Connection Checklist",
    tag: "Important", tagColor: "amber",
    summary: "The sender selects the recipient and sends the message. The recipient does not need to select back, but their LanShare tab must be open and Connected. If either device is offline or disconnected, the P2P message has nowhere to go — reconnect and retry.",
  },
  {
    id: 4, icon: "🔒",
    title: "End-to-End Encrypted P2P File Transfer",
    tag: "Security", tagColor: "amber",
    summary: "Every transfer is AES-256-GCM encrypted in the browser before it leaves your device. ECDH P-256 key exchange ensures only the two peers can decrypt the data. TURN relay, when used, forwards encrypted packets it cannot read. SHA-256 integrity verification catches any corruption.",
  },
  {
    id: 10, icon: "📱",
    title: "Android App",
    tag: "New", tagColor: "purple",
    summary: "LanShare has a native Android app built with Capacitor. It uses the same web codebase, adds native file saving to your Documents folder, local notifications when transfers complete, and handles network switches (Wi-Fi ↔ mobile data) automatically with ICE restart.",
  },
  {
    id: 5, icon: "💾",
    title: "Offline & PWA",
    tag: "Offline", tagColor: "purple",
    summary: "Received files are saved locally in your browser (IndexedDB) and available in the Saved tab even after closing the tab. Install LanShare as a PWA for home-screen access. On Android the native app saves files directly to your Documents folder.",
  },
];

function GuidePage({ onBack }) {
  return (
    <div className="guide-page">
      <div className="guide-hero">
        <div className="guide-hero-bg" />
        <div className="guide-hero-content">
          <span className="guide-hero-badge">P2P File Sharing · WebRTC · No App Install</span>
          <h1>LanShare — Free Browser P2P File Sharing &amp; Chat Guide</h1>
          <p>Share files over Wi-Fi or across networks with direct browser-to-browser WebRTC file transfer. Send large files, text, and links without app installation, sign-up, or cloud storage.</p>
          <div style={{ display: "flex", gap: 10, justifyContent: "center", flexWrap: "wrap", marginTop: 4 }}>
            <button className="btn-connect guide-back-btn" onClick={onBack}>⚡ Open Transfer App</button>
            <a className="btn-connect guide-back-btn" href="https://github.com/SakshamDev2005/LAN-Share" target="_blank" rel="noopener noreferrer"
              style={{ textDecoration: "none", display: "inline-flex", alignItems: "center", gap: 6 }}>★ Star on GitHub</a>
          </div>
        </div>
      </div>

      <section className="guide-seo-section" aria-labelledby="guide-steps-title">
        <h2 id="guide-steps-title">How to Share Files Over Wi-Fi Without an App</h2>
        <div className="guide-feature-grid">
          <article className="guide-feature-card">
            <h3>1. Open LanShare on two devices</h3>
            <p>Use Chrome, Safari, Edge, or Firefox. Enter a display name and connect; no LanShare account or app download is required.</p>
          </article>
          <article className="guide-feature-card">
            <h3>2. Discover or join a peer</h3>
            <p>LanShare discovers nearby devices on compatible local networks. For mobile data or separate networks, create or join a private Share Anywhere room.</p>
          </article>
          <article className="guide-feature-card">
            <h3>3. Send files and text directly</h3>
            <p>Select the peer, choose or drop files, and send. Chat and links use the same encrypted browser-to-browser WebRTC DataChannel.</p>
          </article>
        </div>
      </section>

      <div className="guide-grid">
        {GUIDE_ARTICLES.map((guide) => (
          <article key={guide.id} className="guide-card">
            <div className="guide-card-header">
              <span className="guide-card-icon">{guide.icon}</span>
              <div>
                <h3 className="guide-card-title">{guide.title}</h3>
                <span className={`guide-tag guide-tag-${guide.tagColor}`}>{guide.tag}</span>
              </div>
            </div>
            <p className="guide-card-summary">{guide.summary}</p>
          </article>
        ))}
      </div>

      <section className="guide-seo-section" aria-labelledby="guide-faq-title">
        <h2 id="guide-faq-title">P2P File Sharing and Browser Transfer FAQ</h2>
        <details className="guide-faq">
          <summary>How do I transfer files from Android or iPhone to a PC without a USB cable or app?</summary>
          <p>Open LanShare in a browser on both devices. On compatible Wi-Fi, select the peer and send the file. No cable, app install, account, or iTunes setup is required.</p>
        </details>
        <details className="guide-faq">
          <summary>How do I send files from Android to Windows over Wi-Fi?</summary>
          <p>Open LanShare in Chrome on Android and in a modern browser on Windows. After discovery, select the Windows peer and choose or drop the file into the share panel.</p>
        </details>
        <details className="guide-faq">
          <summary>How do I transfer files from iPhone to Windows PC without iTunes?</summary>
          <p>Open LanShare in Safari or Chrome on iPhone and Chrome or Edge on Windows. Join the same local room or a Share Anywhere room, select the PC, and send the file.</p>
        </details>
        <details className="guide-faq">
          <summary>How can I share files between devices on the same Wi-Fi network?</summary>
          <p>LanShare displays compatible nearby peers automatically. Select a peer and transfer through WebRTC. Router AP isolation or a VPN may block discovery, in which case use a room link.</p>
        </details>
        <details className="guide-faq">
          <summary>How does peer to peer file transfer across different networks work?</summary>
          <p>Create a Share Anywhere room on one device and send its link or QR code to the other. LanShare uses STUN, TURN, and relay fallback to connect devices across networks or ISPs.</p>
        </details>
        <details className="guide-faq">
          <summary>How can I send large files between devices without cloud storage?</summary>
          <p>LanShare streams file chunks directly through WebRTC rather than uploading to a cloud server. There is no LanShare server-side file-size limit; storage and browser support are the practical limits.</p>
        </details>
        <details className="guide-faq">
          <summary>How can I send text and links from phone to laptop instantly?</summary>
          <p>Connect the devices, select the peer, and open the Chat tab or Send panel. Text and links are delivered through the same private P2P connection used for files.</p>
        </details>
      </section>

      <footer className="guide-footer">
        <nav aria-label="Guide footer navigation">
          <a href="/">Home</a>
          <a href="/how-it-works.html">How It Works</a>
          <a href="/phone-to-pc-file-transfer.html">Phone to PC Guide</a>
          <a href="/privacy.html">Privacy</a>
          <a href="https://github.com/SakshamDev2005/LAN-Share" target="_blank" rel="noopener noreferrer">GitHub</a>
        </nav>
        <p>LanShare — Free Browser P2P File Sharing</p>
      </footer>
    </div>
  );
}

// ─── Room Switcher ────────────────────────────────────────────────────────────
// Shows the current connection mode (Auto LAN vs Custom Room) and lets the
// user switch between them without leaving the main view.

function RoomSwitcher({ status, myIP, onEnterRoom, onShareAnywhere, onJoinRoom }) {
  const [mode,     setMode]     = useState("auto"); // "auto" | "custom"
  const [roomCode, setRoomCode] = useState("");
  const [copied,   setCopied]   = useState(false);

  // Detect if currently in a custom room via ?room= query param
  const queryRoom = new URLSearchParams(window.location.search).get("room");

  const shareableUrl = roomCode.trim()
    ? `${window.location.protocol}//${window.location.host}${window.location.pathname}?room=${encodeURIComponent(roomCode.trim())}`
    : null;

  const handleJoin = () => {
    const code = roomCode.trim();
    if (!code) return;
    onEnterRoom(code);
    // Update the URL so a refresh lands in the same room
    const url = new URL(window.location.href);
    url.searchParams.set("room", code);
    window.history.pushState({}, "", url.toString());
  };

  const handleLeave = () => {
    setMode("auto");
    setRoomCode("");
    onEnterRoom(null); // null → server assigns LAN room
    const url = new URL(window.location.href);
    url.searchParams.delete("room");
    window.history.pushState({}, "", url.toString());
  };

  const handleCopy = () => {
    if (!shareableUrl) return;
    navigator.clipboard.writeText(shareableUrl).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }).catch(() => {});
  };

  const isInCustomRoom = queryRoom || mode === "custom";

  return (
    <div className="room-switcher">
      <div className="room-switcher-tabs">
        <button
          className={`rs-tab ${!isInCustomRoom ? "active" : ""}`}
          onClick={handleLeave}
          title="Automatic LAN discovery — devices on the same Wi-Fi appear instantly">
          🏠 Auto LAN
        </button>
        <button
          className={`rs-tab ${isInCustomRoom ? "active" : ""}`}
          onClick={() => setMode("custom")}
          title="Enter a room code to connect across different networks">
          🌐 Custom Room
        </button>
      </div>

      {!isInCustomRoom && (
        <p className="rs-hint">
          Devices on the same Wi-Fi appear automatically.
          {myIP && <span className="rs-ip"> Your IP: <code>{myIP}</code></span>}
        </p>
      )}

      {(isInCustomRoom || mode === "custom") && (
        <div className="rs-custom">
          <div className="rs-input-row">
            <input
              className="rs-input"
              value={roomCode || queryRoom || ""}
              onChange={(e) => setRoomCode(e.target.value.trim())}
              placeholder="Enter room code…"
              onKeyDown={(e) => e.key === "Enter" && handleJoin()}
              maxLength={48}
            />
            <button className="btn-get rs-join-btn" onClick={handleJoin}
              disabled={!roomCode.trim() && !queryRoom}>
              Join
            </button>
          </div>
          <div className="rs-actions">
            <button className="btn-sm" onClick={onShareAnywhere} title="Create a private invite room with QR code">
              🌐 Share Anywhere
            </button>
            <button className="btn-sm" onClick={onJoinRoom} title="Join using an invite link">
              🔗 Join via Link
            </button>
            {shareableUrl && (
              <button className="btn-sm" onClick={handleCopy}>
                {copied ? "✓ Copied!" : "📋 Copy Link"}
              </button>
            )}
            {isInCustomRoom && (
              <button className="btn-sm btn-danger" onClick={handleLeave}>
                ✕ Leave Room
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Peer Card ────────────────────────────────────────────────────────────────

function PeerCard({ peer, isSelected, onSelect, isTrusted, onToggleTrust }) {
  const fileCount = peer.sharedFiles?.length ?? 0;

  const handleTrustToggle = (e) => {
    e.stopPropagation();
    onToggleTrust(peer.id);
  };

  // Connection type badge derived from the transport string set by classifyTransport()
  // and the roomMode set by the server in peer-list broadcasts.
  function ConnectionBadge() {
    const t = peer.transport;
    if (!t || t === "unknown") return null;
    if (t === "direct") return <span className="badge-conn badge-conn-direct" title="Direct LAN connection — full local speed">🟢 LAN Direct</span>;
    if (t === "stun")   return <span className="badge-conn badge-conn-stun"   title="Internet P2P via STUN — no relay needed">🔵 Internet P2P</span>;
    if (t === "turn")   return <span className="badge-conn badge-conn-turn"   title="Relayed via TURN — strict NAT / CGNAT detected">🟡 Relayed</span>;
    return null;
  }

  return (
    <div className={`peer-card ${isSelected ? "selected" : ""}`}
      onClick={onSelect ? () => onSelect(peer) : undefined}
      role={onSelect ? "button" : undefined}
      tabIndex={onSelect ? 0 : undefined}
      aria-label={onSelect ? `Select peer: ${peer.name}` : `Peer: ${peer.name}`}
      aria-pressed={onSelect ? isSelected : undefined}
      onKeyDown={onSelect ? (e) => e.key === "Enter" && onSelect(peer) : undefined}>
      <div className="pc-top">
        <span className="pc-os-icon">{peer.os?.icon ?? "💻"}</span>
        <div className="pc-name-group">
          <span className="pc-name">{peer.name}</span>
          <span className="pc-device-name">{peer.deviceName || peer.name}</span>
        </div>
        <div className="pc-badges">
          <button className={`btn-trust ${isTrusted ? "trusted" : ""}`} onClick={handleTrustToggle} title={isTrusted ? "Trusted Device" : "Trust Device"}>
            {isTrusted ? "🛡 Trusted" : "☆ Trust"}
          </button>
          {fileCount > 0 && <span className="badge-files">{fileCount} file{fileCount !== 1 ? "s" : ""}</span>}
          {onSelect && isSelected && <span className="badge-sel">✓</span>}
        </div>
      </div>
      <div className="pc-pills">
        {peer.os && <span className="pill pill-os">{peer.os.name}</span>}
        <ConnectionBadge />
      </div>
    </div>
  );
}

// ─── My Shares Panel ─────────────────────────────────────────────────────────

function MySharesPanel({ shares, onAdd, onRemove, onClear, className = "" }) {
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef(null);

  const handleDrop = (e) => {
    e.preventDefault(); setDragging(false);
    const files = [...e.dataTransfer.files];
    if (files.length) onAdd(files);
  };

  return (
    <section className={`panel shares-panel ${className}`}>
      <div className="panel-header">
        <span className="panel-title">MY SHARED FILES</span>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <span className="peer-count">{shares.length}</span>
          {shares.length > 0 && (
            <button className="btn-sm btn-danger" onClick={onClear}>Clear</button>
          )}
        </div>
      </div>

      {/* Drop zone to add files */}
      <div
        className={`share-dropzone ${dragging ? "dragging" : ""}`}
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        onClick={() => inputRef.current?.click()}
        role="button" tabIndex={0}
        onKeyDown={(e) => e.key === "Enter" && inputRef.current?.click()}
      >
        <input ref={inputRef} type="file" multiple style={{ display: "none" }}
          onChange={(e) => { const f = [...e.target.files]; if (f.length) onAdd(f); e.target.value = ""; }} />
        <span className="share-drop-icon">＋</span>
        <span className="share-drop-text">{dragging ? "Release to share" : "Drop to share"}</span>
      </div>

      {/* Shared file list */}
      {shares.length === 0 ? (
        <div className="empty-shares">
          <p>No files shared</p>
          <p className="hint">Drop files above to make them available to any peer on the network.</p>
        </div>
      ) : (
        <div className="share-list">
          {shares.map((f) => (
            <div key={f.id} className="share-row">
              <span className="share-file-icon">{fileIcon(f.name)}</span>
              <div className="share-file-info">
                <span className="share-file-name">{f.name}</span>
                <span className="share-file-size">{formatBytes(f.size)}</span>
              </div>
              <button
                className="btn-remove"
                onClick={() => onRemove(f.id)}
                title="Stop sharing"
              >✕</button>
            </div>
          ))}
        </div>
      )}

      {shares.length > 0 && (
        <div className="shares-footer">
          <span className="shares-notice">
            🟢 Visible to all peers · {formatBytes(shares.reduce((a, f) => a + f.size, 0))} total
          </span>
        </div>
      )}
    </section>
  );
}

// ─── Browse Panel (pull files from others) ────────────────────────────────────

function BrowsePanel({ peers, myId, onRequest, className = "" }) {
  const peersWithFiles = peers.filter((p) => p.id !== myId && (p.sharedFiles?.length ?? 0) > 0);

  return (
    <section className={`panel browse-panel ${className}`}>
      <div className="panel-header">
        <span className="panel-title">BROWSE NETWORK</span>
        <span className="peer-count">
          {peersWithFiles.reduce((a, p) => a + (p.sharedFiles?.length ?? 0), 0)} files
        </span>
      </div>

      {peersWithFiles.length === 0 ? (
        <div className="empty-browse">
          <div className="browse-empty-icon">📡</div>
          <p>No shared files on network</p>
          <p className="hint">When a peer adds files to their "My Shared Files" panel, they'll appear here.</p>
        </div>
      ) : (
        <div className="browse-list">
          {peersWithFiles.map((peer) => (
            <div key={peer.id} className="browse-group">
              <div className="browse-group-header">
                <span className="bg-icon">{peer.os?.icon ?? "💻"}</span>
                <span className="bg-name">{peer.name}</span>
                {peer.os && <span className="bg-device">{peer.os.name}</span>}
                <span className="bg-count">{peer.sharedFiles.length} file{peer.sharedFiles.length !== 1 ? "s" : ""}</span>
              </div>
              {peer.sharedFiles.map((sf) => (
                <div key={sf.id} className="browse-file-row">
                  <span className="bf-icon">{fileIcon(sf.name)}</span>
                  <div className="bf-info">
                    <span className="bf-name">{sf.name}</span>
                    <span className="bf-size">{formatBytes(sf.size)}</span>
                  </div>
                  <button
                    className="btn-get"
                    onClick={() => onRequest(peer.id, peer.name, sf.id, sf.name, sf.size)}
                    title={`Download from ${peer.name}`}
                  >
                    ↓ Get
                  </button>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

// ─── Send Panel (push to selected peer) ──────────────────────────────────────

function SendPanel({ selectedPeer, onPayloads, status, onRequestClipboard }) {
  const [tab, setTab] = useState("file"); // "file", "text", "clipboard"
  const [textValue, setTextValue] = useState("");
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef(null);
  const disabled = !selectedPeer || status !== "connected";

  const handleDrop = (e) => {
    e.preventDefault(); setDragging(false);
    if (disabled || tab !== "file") return;
    const f = [...e.dataTransfer.files];
    if (f.length) onPayloads(f.map(file => ({ type: "file", data: file })));
  };

  const handleSendText = () => {
    if (disabled || !textValue.trim()) return;
    const isLink = /^https?:\/\//i.test(textValue.trim());
    onPayloads([{ type: isLink ? "link" : "text", name: isLink ? "Link" : "Text", data: textValue }]);
    setTextValue("");
  };

  const handleSendClipboard = async () => {
    if (disabled) return;
    try {
      const text = await navigator.clipboard.readText();
      if (!text) {
        alert("Your clipboard is empty or doesn't contain text.");
        return;
      }
      onPayloads([{ type: "clipboard", name: "Clipboard", data: text }]);
    } catch (e) {
      console.error("Clipboard read failed", e);
      if (e.name === "NotAllowedError") {
        alert("Please grant clipboard permissions to use this feature.");
      } else {
        alert("Could not read clipboard. It may not contain text, or permissions were denied.");
      }
    }
  };

  return (
    <div className="send-area">
      {selectedPeer ? (
        <div className="send-target">
          <span className="st-icon">{selectedPeer.os?.icon ?? "💻"}</span>
          <div>
            <div className="st-name">{selectedPeer.name}</div>
            <div className="st-meta">
              {selectedPeer.os && <span>{selectedPeer.os.name}</span>}
            </div>
          </div>
        </div>
      ) : (
        <div className="send-hint">← Select a peer to share directly</div>
      )}

      <div className="send-tabs">
        <button className={`send-tab ${tab === "file" ? "active" : ""}`} onClick={() => setTab("file")}>📁 Files</button>
        <button className={`send-tab ${tab === "text" ? "active" : ""}`} onClick={() => setTab("text")}>💬 Text</button>
        <button className={`send-tab ${tab === "clipboard" ? "active" : ""}`} onClick={() => setTab("clipboard")}>📋 Clipboard</button>
      </div>

      <div className="send-tab-content">
        {tab === "file" && (
          <div
            className={`dropzone ${dragging ? "dragging" : ""} ${disabled ? "disabled" : ""}`}
            onDragOver={(e) => { e.preventDefault(); if (!disabled) setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
            onClick={() => !disabled && inputRef.current?.click()}
            role="button" tabIndex={0}
            onKeyDown={(e) => e.key === "Enter" && !disabled && inputRef.current?.click()}
          >
            <input ref={inputRef} type="file" multiple style={{ display: "none" }}
              onChange={(e) => { const f = [...e.target.files]; if (f.length) onPayloads(f.map(file => ({ type: "file", data: file }))); e.target.value = ""; }} />
            <div className="drop-icon">⬆</div>
            <div className="drop-text">
              {disabled ? (selectedPeer ? "Not connected" : "Select a peer first") : dragging ? "Release to send" : "Share Files: drop or click"}
            </div>
          </div>
        )}
        {tab === "text" && (
          <div className="send-text-area">
            <textarea
              className="send-textarea"
              placeholder="Type a message or paste a link..."
              value={textValue}
              onChange={(e) => setTextValue(e.target.value)}
              disabled={disabled}
            />
            <button className="btn-connect" disabled={disabled || !textValue.trim()} onClick={handleSendText}>
              Send Text
            </button>
          </div>
        )}
        {tab === "clipboard" && (
          <div className="send-clipboard-area">
            <div style={{ display: "flex", gap: 8, width: "100%" }}>
              <button className="btn-connect" disabled={disabled} onClick={handleSendClipboard} style={{ flex: 1 }}>
                📋 Share
              </button>
              <button className="btn-connect" disabled={disabled} onClick={onRequestClipboard} style={{ flex: 1, background: "rgba(30,144,255,0.1)", color: "var(--blue)" }}>
                📥 Request
              </button>
            </div>
            <p className="hint" style={{ marginTop: 8, textAlign: "center", width: "100%" }}>Share your clipboard or request theirs (requires Trust).</p>
          </div>
        )}
      </div>
    </div>
  );
}

function ChatPanel({ peer, status, messages, onSend, onSeen }) {
  const [draft, setDraft] = useState("");
  const messagesEndRef = useRef(null);
  const seenMessageIdsRef = useRef(new Set());
  const disabled = status !== "connected";
  const peerMessages = messages.filter((message) => message.peerId === peer.id);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [peerMessages.length]);

  useEffect(() => {
    for (const message of peerMessages) {
      if (message.direction !== "incoming" || seenMessageIdsRef.current.has(message.id)) continue;
      seenMessageIdsRef.current.add(message.id);
      onSeen(peer, message.id);
    }
  }, [onSeen, peer, peerMessages]);

  const handleSubmit = async (event) => {
    event.preventDefault();
    const text = draft.trim();
    if (disabled || !text) return;
    setDraft("");
    await onSend(peer, text);
  };

  return (
    <div className="chat-panel">
      <div className="chat-heading">
        Chat with {peer.name}
      </div>
      <div className="chat-messages" aria-live="polite">
        {peerMessages.length === 0 ? (
          <p className="chat-empty">
            Messages with this peer will appear here.
          </p>
        ) : peerMessages.map((message) => (
          <div key={message.id} className={`chat-message ${message.direction === "outgoing" ? "sent" : "received"}`}>
            <span className="chat-message-author">{message.direction === "outgoing" ? "You" : message.peerName}</span>
            <span className="chat-message-text">{message.text}</span>
            {message.direction === "outgoing" && (
              <span className="chat-message-status">{message.seen ? "Seen" : "Sent"}</span>
            )}
          </div>
        ))}
        <div ref={messagesEndRef} aria-hidden="true" />
      </div>
      <form className="chat-compose" onSubmit={handleSubmit}>
        <input
          className="chat-input"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={disabled ? "Connect to a peer first" : "Write a message..."}
          disabled={disabled}
          aria-label="Chat message"
        />
        <button className="btn-connect chat-send" type="submit" disabled={disabled || !draft.trim()} title="Send message">Send</button>
      </form>
    </div>
  );
}

function ChatPage({ peers, trustedPeers, onToggleTrust, status, messages, onSend, onSeen, onBack }) {
  const [selectedPeerId, setSelectedPeerId] = useState(null);

  useEffect(() => {
    if (selectedPeerId && peers.some((peer) => peer.id === selectedPeerId)) return;
    setSelectedPeerId(peers[0]?.id ?? null);
  }, [peers, selectedPeerId]);

  const selectedPeer = peers.find((peer) => peer.id === selectedPeerId) ?? null;

  return (
    <div className="chat-page">
      <div className="chat-page-intro">
        <button className="btn-sm" onClick={onBack}>← Transfer</button>
        <div>
          <h1>Private Peer Chat</h1>
          <p>Talk directly with connected peers — same Wi-Fi or cross-network via Share Anywhere. Messages stay in this session and are not saved.</p>
        </div>
      </div>
      <div className="chat-connection-guide" role="note">
        <strong>Before chatting:</strong> both devices must be connected — same Wi-Fi or via <strong>Share Anywhere</strong> for cross-network. The sender selects the recipient. The recipient does not need to select back, but must keep this app open and stay <strong>Connected</strong>. If either side disconnects, reconnect and retry.
      </div>
      <main className="chat-page-main">
        <section className="panel chat-peer-picker" aria-label="Connected peers">
          <div className="panel-header">
            <span className="panel-title">PEERS</span>
            <span className="peer-count">{peers.length}</span>
          </div>
          {peers.length === 0 ? (
            <div className="empty-peers"><div className="pulse-ring" /><p>Scanning for peers...</p></div>
          ) : (
            <div className="peer-list">
              {peers.map((peer) => (
                <div key={peer.id} style={{ position: "relative" }}>
                  <PeerCard peer={peer}
                    isSelected={peer.id === selectedPeerId}
                    onSelect={(selected) => setSelectedPeerId(selected.id)}
                    isTrusted={trustedPeers.has(peer.id)}
                    onToggleTrust={onToggleTrust} />
                </div>
              ))}
            </div>
          )}
        </section>
        <section className="panel chat-page-conversation">
          {peers.length === 0 ? (
            <div className="chat-panel">
              <div className="chat-heading">Waiting for peers</div>
              <p className="chat-empty">Any connected peer will appear here with its own chat.</p>
            </div>
          ) : peers.map((peer) => (
            <div key={peer.id} className={peer.id === selectedPeer?.id ? "chat-conversation-selected" : "chat-conversation-peer"}>
              <ChatPanel peer={peer} status={status} messages={messages} onSend={onSend} onSeen={onSeen} />
            </div>
          ))}
        </section>
      </main>
    </div>
  );
}

// ─── Transfers Panel ─────────────────────────────────────────────────────────

function TransfersPanel({ transfers }) {
  return (
    <section className="panel right-panel">
      <div className="panel-header">
        <span className="panel-title">TRANSFERS</span>
        <span className="peer-count">{transfers.length}</span>
      </div>

      {transfers.length === 0 ? (
        <div className="empty-transfers">
          <p>No transfers yet</p>
          <p className="hint">Send a file to a peer or pull one from Browse.</p>
        </div>
      ) : (
        <div className="transfer-list">
          {transfers.map((t) => (
            <TransferRow key={t.id} t={t} />
          ))}
        </div>
      )}
    </section>
  );
}

function TransferRow({ t, onCancel }) {
  const isIn = t.direction === "incoming";
  const active = t.status === "transferring" || t.status === "connecting" || t.status === "encrypting" || t.status === "decrypting";
  return (
    <div className={`transfer-row ${t.status}`}>
      <div className="ti">{fileIcon(t.fileName)}</div>
      <div className="transfer-body">
        <div className="transfer-header">
          <span className="transfer-name">{t.fileName}</span>
          <span className={`transfer-dir ${isIn ? "in" : "out"}`}>
            {isIn ? "↙" : "↗"} {t.peerName}
          </span>
        </div>
        <div className="transfer-size">{formatBytes(t.fileSize)}</div>
        <div className="progress-track">
          <div className="progress-fill" style={{ width: `${t.progress}%` }} />
        </div>
        <div className="transfer-footer">
          <span className="transfer-pct">{t.progress}%</span>
          <span className={`transfer-status ${t.status}`}>
            {t.status === "error" && t.direction === "incoming" && t.progress === 0
              ? "unavailable"
              : t.status}
          </span>
          {t.encrypted && (
            <span className="transfer-lock" title="End-to-end encrypted (AES-256-GCM)">🔒</span>
          )}
          {t.transport && t.transport !== "unknown" && (
            <span className={`badge-transport badge-transport-${t.transport}`} title={`Connection: ${t.transport}`}>
              {t.transport === "direct" ? "P2P" :
                t.transport === "stun" ? "STUN" :
                  t.transport === "turn" ? "TURN" : "Relay"}
            </span>
          )}
          {active && t.speed > 0 && (
            <span className="transfer-speed">{formatSpeed(t.speed)}</span>
          )}
          {t.status === "done" && t.url && t.pendingSave && (!t.payloadType || t.payloadType === "file") && (
            <a href={t.url} download={t.fileName} className="download-link"
              rel="noopener noreferrer">↓ Save</a>
          )}
          {t.status === "done" && t.diskSaved && (
            <span className="download-link" title="Saved directly to your Downloads folder">✓ Saved to disk</span>
          )}
          {t.status === "done" && t.textData && (
            <div style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
              {t.payloadType === "link" && (
                <a href={t.textData} target="_blank" rel="noopener noreferrer" className="download-link" style={{ alignSelf: "center" }}>↗ Open</a>
              )}
              <button className="btn-sm" onClick={() => navigator.clipboard.writeText(t.textData)} title="Copy to clipboard">📋 Copy</button>
            </div>
          )}
          {active && (
            <button className="btn-cancel" onClick={() => onCancel(t.id)} title="Cancel">✕</button>
          )}
        </div>
      </div>
    </div>
  );
}

// ─── Share Anywhere Modal ─────────────────────────────────────────────────────
// Creates a private invite room and displays the shareable link + token.

function ShareAnywhereModal({ onClose, onCreateInvite }) {
  const [state, setState] = useState("idle"); // idle | loading | ready | error
  const [invite, setInvite] = useState(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setState("loading");
    onCreateInvite()
      .then((inv) => { setInvite(inv); setState("ready"); })
      .catch(() => setState("error"));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const handleCopy = () => {
    if (!invite?.url) return;
    navigator.clipboard.writeText(invite.url).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }).catch(() => {});
  };

  const expiresIn = invite ? Math.max(0, Math.round((invite.expiresAt - Date.now()) / 60000)) : 0;

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal modal-share-anywhere" onClick={(e) => e.stopPropagation()}>
        <div className="feedback-header">
          <h2>🌐 Share Anywhere</h2>
          <button className="feedback-close" onClick={onClose} aria-label="Close">✕</button>
        </div>

        <p className="feedback-sub">
          Share across different networks — mobile data, different Wi-Fi, anywhere with internet access.
          End-to-end encrypted. Files never touch the server.
        </p>

        {state === "loading" && (
          <div style={{ textAlign: "center", padding: "32px 0", color: "var(--text-dim)", fontFamily: "var(--font-mono)", fontSize: 13 }}>
            Creating private room…
          </div>
        )}

        {state === "error" && (
          <div style={{ textAlign: "center", padding: "24px 0", color: "var(--red)", fontFamily: "var(--font-mono)", fontSize: 13 }}>
            Could not create invite. Check your connection and try again.
          </div>
        )}

        {state === "ready" && invite && (
          <div className="share-anywhere-body">
            <QRPlaceholder url={invite.url} />

            <div className="share-anywhere-token-row">
              <span className="share-anywhere-label">Room code</span>
              <code className="share-anywhere-token">{invite.token}</code>
            </div>

            <div className="share-anywhere-url">{invite.url}</div>

            <button className="btn-connect" onClick={handleCopy} style={{ marginTop: 4 }}>
              {copied ? "✓ Copied!" : "📋 Copy Link"}
            </button>

            <p className="hint" style={{ textAlign: "center", width: "100%", marginTop: 4 }}>
              Link expires in {expiresIn} minute{expiresIn !== 1 ? "s" : ""}.
              The other device opens this link, enters the same room, and you connect peer-to-peer.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Join Modal ───────────────────────────────────────────────────────────────
// Lets the receiving device paste a room code / link to join a private room.

function JoinModal({ onClose, onJoin }) {
  const [input, setInput] = useState("");
  const [state, setState] = useState("idle"); // idle | joining | error
  const [errorMsg, setErrorMsg] = useState("");

  // Pre-fill from URL hash if opened automatically via #join=TOKEN
  useEffect(() => {
    const hashParams = new URLSearchParams(window.location.hash.slice(1));
    const token = hashParams.get("join");
    if (token) setInput(token);
  }, []);

  const handleJoin = async () => {
    // Accept either a full URL (extract #join=TOKEN) or a bare token
    let token = input.trim();
    try {
      const hashParams = new URLSearchParams(new URL(token).hash.slice(1));
      const extracted = hashParams.get("join");
      if (extracted) token = extracted;
    } catch { /* not a URL — use as-is */ }

    if (!/^[0-9a-f]{32}$/.test(token)) {
      setErrorMsg("Invalid code. Paste the full invite link or the 32-character room code.");
      return;
    }

    setState("joining");
    setErrorMsg("");
    try {
      await onJoin(token);
      onClose();
    } catch (err) {
      const reason = err.message || "unknown";
      setErrorMsg(
        reason === "expired-or-not-found"
          ? "This invite has expired or does not exist. Ask the other device to create a new one."
          : `Failed to join: ${reason}`
      );
      setState("idle");
    }
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="feedback-header">
          <h2>🔗 Join Room</h2>
          <button className="feedback-close" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <p className="feedback-sub">
          Paste the invite link or 32-character room code from the other device.
        </p>
        <div className="field">
          <label>Invite link or room code</label>
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="https://…#join=abc123… or abc123…"
            autoFocus
            onKeyDown={(e) => e.key === "Enter" && state === "idle" && handleJoin()}
          />
          {errorMsg && <span className="field-hint field-error">{errorMsg}</span>}
        </div>
        <button
          className="btn-connect"
          disabled={!input.trim() || state === "joining"}
          onClick={handleJoin}
        >
          {state === "joining" ? "Joining…" : "Join Room →"}
        </button>
      </div>
    </div>
  );
}

// ─── Setup Modal ──────────────────────────────────────────────────────────────

// Signaling URL resolution priority:
// 1. VITE_SIGNALING_URL build env (set this on Vercel to your Railway wss:// URL)
// 2. ?sig= query param (useful for testing without a rebuild)
// 3. Same host fallback (works when frontend + backend are on the same domain)
function resolveSignalingUrl() {
  const env = import.meta.env?.VITE_SIGNALING_URL;
  if (env) return env;
  const param = new URLSearchParams(window.location.search).get("sig");
  if (param) return param;
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.hostname}:4000`;
}

const SIGNALING_URL = resolveSignalingUrl();

const MAX_DISPLAY_NAME_LENGTH = 20;

function normalizeDisplayName(value) {
  return value.replace(/[\u0000-\u001F\u007F]/g, "").replace(/\s+/g, "").trim();
}

function getDisplayNameError(value) {
  const name = normalizeDisplayName(value);
  if (!name) return "Enter a display name or use the detected device name.";
  if (name.length < 2) return "Use at least 2 characters with no spaces.";
  if (name.length > MAX_DISPLAY_NAME_LENGTH) return `Keep your name under ${MAX_DISPLAY_NAME_LENGTH} characters.`;
  return "";
}

// ─── Setup Modal ──────────────────────────────────────────────────────────────

function SetupModal({ onConnect }) {
  const [name, setName] = useState("");
  const [detecting, setDetecting] = useState(true);
  const [autoName, setAutoName] = useState("");
  const normalizedName = normalizeDisplayName(name || autoName);
  const nameError = getDisplayNameError(name ? name : autoName);

  useEffect(() => {
    collectDeviceInfo().then((info) => { setAutoName(info.displayName); setDetecting(false); });
  }, []);

  return (
    <div className="modal-overlay">
      <div className="modal" role="dialog" aria-labelledby="setup-title" aria-describedby="setup-desc">
        <h2 id="setup-title" className="modal-logo"><span className="lb">[</span>LanShare<span className="lb">]</span></h2>
        <p id="setup-desc" className="modal-sub">P2P file sharing — same network or anywhere in the world</p>
        <nav className="setup-links" aria-label="Explore LanShare before connecting">
          <a href="/guide">Guide</a>
          <a href="/how-it-works.html">How It Works</a>
          <a href="/phone-to-pc-file-transfer.html">Phone to PC</a>
          <a href="/privacy.html">Privacy</a>
        </nav>
        <div className="field">
          <label>Your Display Name</label>
          <input value={name} onChange={(e) => setName(normalizeDisplayName(e.target.value))}
            onBlur={() => setName(normalizeDisplayName(name))}
            placeholder={detecting ? "Detecting device…" : autoName} maxLength={MAX_DISPLAY_NAME_LENGTH}
            aria-invalid={Boolean(name && nameError)} aria-describedby="display-name-hint" />
          {autoName && !name && <span className="field-hint">Auto-detected: <strong>{autoName}</strong></span>}
          <span id="display-name-hint" className={`field-hint ${nameError && name ? "field-error" : ""}`}>
            {nameError && name ? nameError : `2–${MAX_DISPLAY_NAME_LENGTH} characters; spaces are removed.`}
          </span>
        </div>
        <button className="btn-connect" disabled={detecting || Boolean(nameError)}
          onClick={() => onConnect(normalizedName)}>
          {detecting ? "Detecting…" : "Connect →"}
        </button>
      </div>
    </div>
  );
}

// ─── Receive Mode Modal ───────────────────────────────────────────────────────

function ReceiveModeModal({ myId, deviceInfo, onClose }) {
  const [copied, setCopied] = useState(false);

  let base = `${window.location.protocol}//${window.location.host}${window.location.pathname}`;
  if (window.location.hostname === "localhost") {
    const localIPv4 = deviceInfo?.localIPs?.find(ip => /^\d+\.\d+\.\d+\.\d+$/.test(ip) && ip !== "127.0.0.1" && !ip.startsWith("169.254"));
    if (localIPv4) {
      base = `http://${localIPv4}${window.location.port ? ':' + window.location.port : ''}${window.location.pathname}`;
    }
  }
  const receiveUrl = `${base}#receive=${myId}`;

  const handleCopy = () => {
    navigator.clipboard.writeText(receiveUrl).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }).catch(() => { });
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="feedback-header">
          <h2>Receive Mode</h2>
          <button className="feedback-close" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <p className="feedback-sub">Share this link with another device — same network or different network — to send files here directly. For cross-network sharing, use the <strong>Share Anywhere</strong> button instead.</p>
        <div style={{ background: "var(--bg3)", border: "1px solid var(--border-bright)", borderRadius: "var(--radius)", padding: "12px 14px", wordBreak: "break-all", fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--green)" }}>
          {receiveUrl}
        </div>
        <button className="btn-connect" onClick={handleCopy} style={{ marginTop: 4 }}>
          {copied ? "✓ Copied!" : "📋 Copy Link"}
        </button>
        <p className="hint" style={{ textAlign: "center", width: "100%" }}>Open this URL on the sending device to connect directly.</p>
      </div>
    </div>
  );
}

// ─── My Device Badge ──────────────────────────────────────────────────────────

function MyDeviceBadge({ deviceInfo, myIP, name, myFingerprint }) {
  const ip = myIP || deviceInfo?.localIPs?.[0];
  return (
    <div className="my-badge">
      <span>{deviceInfo?.os?.icon ?? "💻"}</span>
      <span className="my-label">
        <strong>{name}</strong>
        {ip && <span className="my-ip"> · {ip}</span>}
        {deviceInfo?.browser && <span className="my-br"> · {deviceInfo.browser.short}</span>}
      </span>
      {myFingerprint && (
        <span className="fingerprint-badge" title={`Key fingerprint: ${myFingerprint}`}>
          🔒 {myFingerprint.slice(0, 19)}
        </span>
      )}
    </div>
  );
}

// ─── Offline Files Panel (IndexedDB) ──────────────────────────────────────────

function OfflineFilesPanel({ files, onDelete, onClear, className = "" }) {
  const handleDownload = useCallback(async (id, fileName) => {
    const url = await getReceivedFileURL(id);
    if (!url) return;
    const a = document.createElement("a");
    a.href = url; a.download = fileName; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }, []);

  return (
    <section className={`panel offline-panel ${className}`}>
      <div className="panel-header">
        <span className="panel-title">💾 SAVED FILES</span>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <span className="peer-count">{files.length}</span>
          {files.length > 0 && (
            <button className="btn-sm btn-danger" onClick={onClear}>Clear all</button>
          )}
        </div>
      </div>

      {files.length === 0 ? (
        <div className="empty-transfers">
          <p>No saved files</p>
          <p className="hint">Received files are auto-saved here for offline access.</p>
        </div>
      ) : (
        <div className="offline-list">
          {files.map((f) => (
            <div key={f.id} className="offline-row">
              <span className="share-file-icon">{fileIcon(f.fileName)}</span>
              <div className="share-file-info">
                <span className="share-file-name">{f.fileName}</span>
                <span className="share-file-size">{new Date(f.ts).toLocaleDateString()}</span>
              </div>
              <div style={{ display: "flex", gap: 6 }}>
                <button className="btn-get" onClick={() => handleDownload(f.id, f.fileName)}>↓ Save</button>
                <button className="btn-remove" title="Delete" onClick={() => onDelete(f.id)}>✕</button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

// ─── Root App ─────────────────────────────────────────────────────────────────

export default function App() {
  const [config, setConfig] = useState(null);
  const [peers, setPeers] = useState([]);
  const [selectedPeer, setSelectedPeer] = useState(null);
  const [activePage, setActivePage] = useState(() => {
    const path = window.location.pathname.replace(/\/$/, "");
    return path === "/chat" || path === "/guide" ? path.slice(1) : "app";
  });
  const [showFeedback, setShowFeedback] = useState(false);
  const [mobileTab, setMobileTab] = useState("peers");
  const [showReceiveMode, setShowReceiveMode] = useState(false);
  const [showShareAnywhere, setShowShareAnywhere] = useState(false);
  const [showJoinModal, setShowJoinModal] = useState(false);
  const [pendingClipboardRequests, setPendingClipboardRequests] = useState([]);
  const [chatMessages, setChatMessages] = useState([]);
  const chatMessageIdsRef = useRef(new Set());

  const handleIncomingChat = useCallback((message) => {
    if (!message?.id || chatMessageIdsRef.current.has(message.id)) return;
    chatMessageIdsRef.current.add(message.id);
    setChatMessages((prev) => [...prev, { ...message, direction: "incoming" }]);
  }, []);

  const handleChatSeen = useCallback((peer, messageId) => {
    if (!peer || !messageId) return;
    signalingRef.current?.({ type: "chat-seen", to: peer.id, messageId });
  }, []);

  const navigatePage = useCallback((page) => {
    setActivePage(page);
    window.history.pushState({}, "", page === "app" ? "/" : `/${page}`);
  }, []);

  useEffect(() => {
    const handlePopState = () => {
      const path = window.location.pathname.replace(/\/$/, "");
      setActivePage(path === "/chat" || path === "/guide" ? path.slice(1) : "app");
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  // Auto-open join modal when the page loads with a #join=TOKEN in the URL
  useEffect(() => {
    const hashParams = new URLSearchParams(window.location.hash.slice(1));
    if (hashParams.get("join") && config) {
      setShowJoinModal(true);
    }
  }, [config]); // runs once after setup modal is dismissed

  useEffect(() => {
    const pageMeta = activePage === "chat"
      ? {
        title: "LanShare Chat | Encrypted P2P Chat — Any Network",
        description: "Private peer-to-peer chat between any two devices — same Wi-Fi or different networks. LanShare chat is browser-based, end-to-end encrypted, and session-only.",
        path: "/chat",
        name: "LanShare Private Peer Chat",
      }
      : activePage === "guide"
        ? {
          title: "LanShare Guide — Free Browser P2P File Sharing & Chat (No App)",
          description: "Learn WebRTC P2P file sharing, Wi-Fi transfer, cross-network rooms, local chat, and encrypted browser-to-browser sending with no app install or cloud upload.",
          path: "/guide",
          name: "LanShare Feature Guide",
        }
        : {
          title: "LanShare | Free P2P File Sharing & Chat — Same Network or Anywhere",
          description: "Share files and chat peer-to-peer across any network — same Wi-Fi, different Wi-Fi, or mobile data. WebRTC-powered, end-to-end encrypted, no account required.",
          path: "/",
          name: "LanShare — Free Cross-Network P2P File Sharing",
        };
    document.title = pageMeta.title;
    const description = document.querySelector('meta[name="description"]');
    const canonical = document.querySelector('link[rel="canonical"]');
    if (description) description.content = pageMeta.description;
    if (canonical) canonical.href = `https://lanshare.netlify.app${pageMeta.path}`;

    const setMeta = (selector, content) => {
      const element = document.querySelector(selector);
      if (element) element.setAttribute("content", content);
    };
    setMeta('meta[property="og:url"]', `https://lanshare.netlify.app${pageMeta.path}`);
    setMeta('meta[property="og:title"]', pageMeta.title);
    setMeta('meta[property="og:description"]', pageMeta.description);
    setMeta('meta[name="twitter:url"]', `https://lanshare.netlify.app${pageMeta.path}`);
    setMeta('meta[name="twitter:title"]', pageMeta.title);
    setMeta('meta[name="twitter:description"]', pageMeta.description);

    const pageSchema = document.getElementById("page-schema");
    if (pageSchema) {
      pageSchema.textContent = JSON.stringify({
        "@context": "https://schema.org",
        "@type": "WebPage",
        name: pageMeta.name,
        url: `https://lanshare.netlify.app${pageMeta.path}`,
        description: pageMeta.description,
        isPartOf: { "@type": "WebSite", name: "LanShare", url: "https://lanshare.netlify.app/" },
        author: { "@type": "Person", name: "Saksham (SyberVerse)", url: "https://github.com/SakshamDev2005" },
      }, null, 2);
    }
  }, [activePage]);

  const [trustedPeers, setTrustedPeers] = useState(() => {
    try { return new Set(JSON.parse(localStorage.getItem("trustedPeers") || "[]")); }
    catch { return new Set(); }
  });

  const toggleTrust = useCallback((peerId) => {
    setTrustedPeers((prev) => {
      const next = new Set(prev);
      if (next.has(peerId)) next.delete(peerId);
      else next.add(peerId);
      localStorage.setItem("trustedPeers", JSON.stringify([...next]));
      return next;
    });
  }, []);

  // My shared files: { id, name, size, mimeType, file }
  const [myShares, setMySharesState] = useState([]);

  // Offline received files loaded from IndexedDB
  const [offlineFiles, setOfflineFiles] = useState([]);

  const signalingRef = useRef(null);
  const webrtcHandlerRef = useRef(null);
  const binaryHandlerRef = useRef(null);
  const onPeersUpdatedRef = useRef(null); // stable ref to onPeersUpdated
  const myIdRef = useRef(null);

  const trustedPeersRef = useRef(trustedPeers);
  useEffect(() => { trustedPeersRef.current = trustedPeers; }, [trustedPeers]);
  const sendPayloadRef = useRef(null);

  const handleSignalingMsg = useCallback((msg) => {
    if (msg.type === "peer-list") {
      const filtered = msg.peers.filter((p) => p.id !== myIdRef.current);
      setPeers(filtered);
      // Pre-derive E2E shared keys for any new peers that have a public key
      onPeersUpdatedRef.current?.(filtered);
      return;
    } else if (msg.type === "clipboard-request") {
      if (trustedPeersRef.current.has(msg.from)) {
        navigator.clipboard.readText().then(text => {
          if (text) sendPayloadRef.current?.(msg.from, msg.fromName || "Peer", { type: "clipboard", name: "Clipboard", data: text });
        }).catch(() => {
          setPendingClipboardRequests(prev => [...prev, msg]);
        });
      } else {
        setPendingClipboardRequests(prev => [...prev, msg]);
      }
      return;
    } else if (msg.type === "chat-seen") {
      if (!msg.messageId) return;
      setChatMessages((prev) => prev.map((message) =>
        message.id === msg.messageId && message.direction === "outgoing"
          ? { ...message, seen: true }
          : message
      ));
      return;
    }
    webrtcHandlerRef.current?.(msg);
  }, []);

  const handleBinaryMsg = useCallback((data) => {
    binaryHandlerRef.current?.(data);
  }, []);

  const { status, myId, myIP, deviceInfo, myKeyPair, myFingerprint, send, reconnect, wsRef, enterPrivateRoom, sendRegister, createInvite, joinInvite } = useSignaling(
    SIGNALING_URL,
    config?.name ?? "Unknown",
    handleSignalingMsg,
    handleBinaryMsg
  );

  useEffect(() => { myIdRef.current = myId; }, [myId]);
  useEffect(() => { signalingRef.current = (obj) => send(obj); }, [send]);

  const { handleSignalingMessage, handleBinaryMessage, sendPayload, requestFile, cancelTransfer, clearFinished, setSharedFiles, onPeersUpdated, transfers, getPeerTransport } =
    useWebRTC(myId, signalingRef, wsRef, myKeyPair, handleIncomingChat);

  useEffect(() => { sendPayloadRef.current = sendPayload; }, [sendPayload]);
  useEffect(() => { webrtcHandlerRef.current = handleSignalingMessage; }, [handleSignalingMessage]);
  useEffect(() => { binaryHandlerRef.current = handleBinaryMessage; }, [handleBinaryMessage]);
  useEffect(() => { onPeersUpdatedRef.current = onPeersUpdated; }, [onPeersUpdated]);

  // Load offline received files from IndexedDB on mount
  useEffect(() => {
    listReceivedFiles().then(setOfflineFiles).catch(() => { });
  }, []);

  // Refresh offline list when a new transfer completes
  useEffect(() => {
    const hasDone = transfers.some((t) => t.status === "done" && t.direction === "incoming");
    if (hasDone) {
      listReceivedFiles().then(setOfflineFiles).catch(() => { });
    }
  }, [transfers]);

  // Deselect peer if they disconnect
  useEffect(() => {
    if (selectedPeer && !peers.find((p) => p.id === selectedPeer.id)) setSelectedPeer(null);
  }, [peers, selectedPeer]);

  // ── Share management ──────────────────────────────────────────────────────────

  const addShares = useCallback((files) => {
    setMySharesState((prev) => {
      // Deduplicate by name+size
      const existing = new Set(prev.map((f) => `${f.name}:${f.size}`));
      const newEntries = files
        .filter((f) => !existing.has(`${f.name}:${f.size}`))
        .map((f) => ({ id: uid(), name: f.name, size: f.size, mimeType: f.type || "application/octet-stream", file: f }));
      const merged = [...prev, ...newEntries];
      setSharedFiles(merged); // sync to WebRTC hook + broadcast metadata
      return merged;
    });
  }, [setSharedFiles]);

  const removeShare = useCallback((fileId) => {
    setMySharesState((prev) => {
      const next = prev.filter((f) => f.id !== fileId);
      setSharedFiles(next);
      return next;
    });
  }, [setSharedFiles]);

  const clearShares = useCallback(() => {
    setMySharesState([]);
    setSharedFiles([]);
  }, [setSharedFiles]);

  // ── Offline file handlers ─────────────────────────────────────────────────────
  const handleDeleteOffline = useCallback((id) => {
    deleteReceivedFile(id).then(() =>
      setOfflineFiles((prev) => prev.filter((f) => f.id !== id))
    ).catch(() => { });
  }, []);

  const handleClearOffline = useCallback(() => {
    clearReceivedFiles().then(() => setOfflineFiles([])).catch(() => { });
  }, []);

  // ── Push send ─────────────────────────────────────────────────────────────────

  const handlePushPayloads = useCallback(async (payloads) => {
    if (!selectedPeer) return;
    for (const payload of payloads) {
      await sendPayload(selectedPeer.id, selectedPeer.name, payload);
    }
  }, [selectedPeer, sendPayload]);

  const handleChatSend = useCallback(async (peer, text) => {
    if (!peer) return;
    const id = `chat-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    setChatMessages((prev) => [...prev, {
      id,
      peerId: peer.id,
      peerName: peer.name,
      direction: "outgoing",
      text,
    }]);
    await sendPayload(peer.id, peer.name, { type: "chat", name: "Chat message", data: text });
  }, [handleIncomingChat, sendPayload]);

  const shareTransfers = transfers.filter((transfer) => transfer.payloadType !== "chat");

  if (activePage === "guide") {
    return (
      <>
        <GlobalStyles />
        <div className="app">
          <Navbar activePage={activePage} onNavigate={navigatePage} onOpenFeedback={() => setShowFeedback(true)} />
          <GuidePage onBack={() => navigatePage("app")} />
          {showFeedback && <FeedbackModal onClose={() => setShowFeedback(false)} />}
        </div>
      </>
    );
  }

  if (!config) {
    return (<><GlobalStyles /><SetupModal onConnect={(name) => setConfig({ name })} /></>);
  }

  if (activePage === "chat") {
    return (
      <>
        <GlobalStyles />
        <div className="app">
          <Navbar activePage={activePage} onNavigate={navigatePage} onOpenFeedback={() => setShowFeedback(true)} />
          <ChatPage peers={peers}
            trustedPeers={trustedPeers} onToggleTrust={toggleTrust} status={status}
            messages={chatMessages} onSend={handleChatSend} onSeen={handleChatSeen}
            onBack={() => navigatePage("app")} />
          {showFeedback && <FeedbackModal onClose={() => setShowFeedback(false)} />}
        </div>
      </>
    );
  }

  const statusColor = { connected: "#00e5a0", connecting: "#f5a623", disconnected: "#ff4c4c", error: "#ff4c4c" }[status] ?? "#888";

  return (
    <>
      <GlobalStyles />
      <div className="app">
        {/* ── Navbar ── */}
        <Navbar activePage={activePage} onNavigate={navigatePage} onOpenFeedback={() => setShowFeedback(true)} />
        {showFeedback && <FeedbackModal onClose={() => setShowFeedback(false)} />}
        {showReceiveMode && <ReceiveModeModal myId={myId} deviceInfo={deviceInfo} onClose={() => setShowReceiveMode(false)} />}
        {showShareAnywhere && (
          <ShareAnywhereModal
            onClose={() => setShowShareAnywhere(false)}
            onCreateInvite={createInvite}
          />
        )}
        {showJoinModal && (
          <JoinModal
            onClose={() => { setShowJoinModal(false); window.location.hash = ""; }}
            onJoin={joinInvite}
          />
        )}
        {/* ── Header ── */}
        <header className="header">
          <div className="header-left">
            <span className="logo-sm"><span className="lb">[</span>LS<span className="lb">]</span></span>
            <span className="header-title">LanShare</span>
          </div>
          <h1 className="sr-only">LanShare — Peer-to-Peer File Transfer Over Your Local Network</h1>
          <div className="header-center">
            <MyDeviceBadge deviceInfo={deviceInfo} myIP={myIP} name={config.name} myFingerprint={myFingerprint} />
          </div>
          <div className="header-right">
            <button className="btn-sm btn-share-anywhere" onClick={() => setShowShareAnywhere(true)} title="Share across different networks">🌐 Share Anywhere</button>
            <button className="btn-sm" onClick={() => setShowJoinModal(true)} title="Join a room using an invite link">🔗 Join Room</button>
            <button className="btn-sm" onClick={() => {
              setShowReceiveMode(true);
              if (myId) enterPrivateRoom(myId);
            }}>Receive Mode</button>
            <span className="status-dot" style={{ background: statusColor }} />
            <span className="status-label">{status}</span>
            {status !== "connected" && <button className="btn-sm" onClick={reconnect}>Retry</button>}
          </div>
        </header>

        <noscript>
          <div style={{ padding: '40px', textAlign: 'center', color: '#c8d8e8', fontFamily: 'sans-serif' }}>
            <h2>JavaScript Required</h2>
            <p>LanShare requires JavaScript to establish peer-to-peer connections for file transfer. Please enable JavaScript in your browser settings.</p>
          </div>
        </noscript>

        {/* ── Pending Clipboard Requests ── */}
        {pendingClipboardRequests.length > 0 && (
          <div style={{ padding: "10px 20px", background: "var(--bg3)", borderBottom: "1px solid var(--border)", display: "flex", flexDirection: "column", gap: 8 }}>
            {pendingClipboardRequests.map((req, i) => (
              <div key={i} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", background: "var(--bg2)", padding: "10px 14px", borderRadius: "var(--radius)", border: "1px solid var(--border-bright)", flexWrap: "wrap", gap: 10 }}>
                <span style={{ fontSize: 13, color: "var(--text-bright)" }}><strong>{req.fromName || "A peer"}</strong> is requesting your clipboard.</span>
                <div style={{ display: "flex", gap: 8 }}>
                  <button className="btn-sm btn-danger" onClick={() => setPendingClipboardRequests(prev => prev.filter(r => r !== req))}>Decline</button>
                  <button className="btn-get" onClick={async () => {
                    try {
                      const text = await navigator.clipboard.readText();
                      if (text) sendPayloadRef.current?.(req.from, req.fromName || "Peer", { type: "clipboard", name: "Clipboard", data: text });
                    } catch (e) {
                      alert("Could not read clipboard. Please ensure permissions are granted.");
                    }
                    setPendingClipboardRequests(prev => prev.filter(r => r !== req));
                  }}>Send Clipboard</button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* ── Main 5-column grid ── */}
        <main className="main">

          {/* Col 1: Peers */}
          <section className={`panel peers-panel ${mobileTab === 'peers' ? 'mobile-active' : ''}`} aria-label="Discovered peers">
            <div className="panel-header">
              <span className="panel-title">PEERS</span>
              <span className="peer-count">{peers.length}</span>
            </div>
            <RoomSwitcher
              status={status}
              myIP={myIP}
              onEnterRoom={(code) => { if (code) enterPrivateRoom(code); else sendRegister(null); }}
              onShareAnywhere={() => setShowShareAnywhere(true)}
              onJoinRoom={() => setShowJoinModal(true)}
            />
            {peers.length === 0 ? (
              <div className="empty-peers">
                <div className="pulse-ring" />
                <p>Scanning…</p>
                <p className="hint">Open on another device on the same Wi-Fi, or use <strong>Custom Room</strong> for cross-network.</p>
              </div>
            ) : (
              <div className="peer-list">
                {peers.map((p) => (
                  <PeerCard key={p.id} peer={{ ...p, transport: getPeerTransport(p.id) }}
                    isSelected={selectedPeer?.id === p.id}
                    onSelect={setSelectedPeer}
                    isTrusted={trustedPeers.has(p.id)}
                    onToggleTrust={toggleTrust} />
                ))}
              </div>
            )}
          </section>

          {/* Col 2: My Shares */}
          <MySharesPanel
            className={mobileTab === 'shares' ? 'mobile-active' : ''}
            shares={myShares}
            onAdd={addShares}
            onRemove={removeShare}
            onClear={clearShares}
          />

          {/* Col 3: Browse Network */}
          <BrowsePanel peers={peers} myId={myId} onRequest={requestFile} className={mobileTab === 'browse' ? 'mobile-active' : ''} />

          {/* Col 4: Share send + Transfers */}
          <section className={`panel right-panel ${mobileTab === 'transfers' ? 'mobile-active' : ''}`}>
            <div className="panel-header">
              <span className="panel-title">SHARE & TRANSFERS</span>
              <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <span className="peer-count">{shareTransfers.length}</span>
                {shareTransfers.some((t) => ["done", "error", "cancelled"].includes(t.status)) && (
                  <button className="btn-sm" onClick={clearFinished}>Clear done</button>
                )}
              </div>
            </div>
            <SendPanel selectedPeer={selectedPeer} onPayloads={handlePushPayloads} status={status}
              onRequestClipboard={() => selectedPeer && signalingRef.current({ type: "clipboard-request", to: selectedPeer.id })} />
            <div className="divider" />
            {shareTransfers.length === 0 ? (
              <div className="empty-transfers"><p>No transfers yet</p></div>
            ) : (
              <div className="transfer-list">
                {shareTransfers.map((t) => <TransferRow key={t.id} t={t} onCancel={cancelTransfer} />)}
              </div>
            )}
          </section>

          {/* Col 5: Offline saved files (IndexedDB) */}
          <OfflineFilesPanel
            className={mobileTab === 'offline' ? 'mobile-active' : ''}
            files={offlineFiles}
            onDelete={handleDeleteOffline}
            onClear={handleClearOffline}
          />

        </main>

        <footer className="footer" role="contentinfo">
          <span>P2P via WebRTC — files never touch the server</span>
          <span className="footer-sep">·</span>
          <a href="/how-it-works.html">How It Works</a>
          <span className="footer-sep">·</span>
          <a href="/phone-to-pc-file-transfer.html">Phone to PC</a>
          <span className="footer-sep">·</span>
          <a href="/privacy.html">Privacy</a>
          <span className="footer-sep">·</span>
          <a href="https://github.com/SakshamDev2005/LAN-Share" target="_blank" rel="noopener noreferrer">GitHub</a>
          {myFingerprint && <><span className="footer-sep">·</span><span className="footer-fp" title={myFingerprint}>🔒 E2E</span></>}
          {myIP && <><span className="footer-sep">·</span><span>IP: <code>{myIP}</code></span></>}
          {myShares.length > 0 && <><span className="footer-sep">·</span><span className="footer-sharing">Sharing {myShares.length} file{myShares.length !== 1 ? "s" : ""}</span></>}
        </footer>
        {activePage === 'app' && <BottomNav activeTab={mobileTab} onChange={setMobileTab} />}
      </div>
      {activePage === 'app' && <SeoHomepage />}
    </>
  );
}

function SeoHomepage() {
  return (
    <main className="seo-homepage" aria-label="LanShare browser P2P file sharing guide">
      <section className="seo-section">
        <h1>LanShare — Free Browser P2P File Sharing &amp; Chat (No App Install)</h1>
        <p>
          LanShare is private P2P file sharing for the browser, with direct WebRTC file transfer and
          instant text chat. Use it for local file transfer over Wi-Fi, browser file sharing between
          a phone and laptop, or direct file transfer across different networks. It is a no upload
          file sharing alternative to cloud links and a practical AirDrop alternative for Windows,
          Android, iPhone, and Mac.
        </p>
        <p>
          Open LanShare on two devices and share files, links, or text without a cable, app download,
          account, or file-hosting subscription. The peer-to-peer connection is established with
          WebRTC; files move in chunks directly between browsers rather than through server storage.
          LanShare supports automatic discovery on the same Wi-Fi and private cross-network room
          links for mobile data, separate routers, offices, and home networks.
        </p>
      </section>

      <section className="seo-section" aria-labelledby="how-it-works-title">
        <h2 id="how-it-works-title">How to Share Files Over Wi-Fi Without an App</h2>
        <ol className="seo-steps">
          <li><strong>Open LanShare on two devices.</strong> The app runs entirely in Chrome, Edge, Firefox, or Safari; there is no download or account setup.</li>
          <li><strong>Discover or join a peer.</strong> Devices on compatible networks appear automatically. For different networks, use Share Anywhere and send the room link or QR code.</li>
          <li><strong>Send files and chat directly.</strong> LanShare establishes an encrypted browser-to-browser DataChannel and transfers files, text, and links without cloud storage.</li>
        </ol>
      </section>

      <section className="seo-section" aria-labelledby="features-title">
        <h2 id="features-title">Free Browser File Transfer Features</h2>
        <h3>End-to-End Encrypted P2P File Transfer</h3>
        <p>
          LanShare encrypts payloads with AES-256-GCM and ECDH P-256 key exchange, while WebRTC DTLS
          protects the transport. The shared session key is derived by the two devices rather than
          stored in a cloud account.
        </p>
        <h3>Transfer Files Without App or Cable</h3>
        <p>
          Send documents, photos, videos, archives, and links from Android to Windows, iPhone to PC,
          or Mac to Linux. LanShare streams large files in chunks, displays transfer progress, verifies
          integrity with SHA-256, and does not impose a server-side file-size limit.
        </p>
        <h3>Local Network Chat &amp; Link Sync</h3>
        <p>
          The Chat tab sends text and links instantly alongside files through the same private peer
          connection. Clipboard requests use a trust prompt and remain separate from file storage.
        </p>
        <h3>Cross-Network P2P Rooms</h3>
        <p>
          Private P2P file sharing across different networks works with a room link or QR code.
          STUN discovers NAT paths, TURN provides a relay where needed, and WebSocket relay fallback
          keeps transfers available behind restrictive networks.
        </p>
      </section>

      <section className="seo-section" aria-labelledby="faq-title">
        <h2 id="faq-title">LanShare FAQ</h2>
        <details>
          <summary>How do I transfer files from Android or iPhone to a PC without a USB cable or app?</summary>
          <p>Open LanShare in a browser on the phone and PC. When discovery works, select the peer and choose or drop a file. No cable, app install, account, or iTunes setup is needed.</p>
        </details>
        <details>
          <summary>How do I send files from Android to Windows over Wi-Fi?</summary>
          <p>Open LanShare in Chrome on Android and a modern browser on Windows. After both peers connect on compatible Wi-Fi, select the Windows peer and send the file directly.</p>
        </details>
        <details>
          <summary>How do I transfer files from iPhone to Windows PC without iTunes?</summary>
          <p>Open LanShare in Safari or Chrome on the iPhone and in a browser on Windows. Join the same room or compatible Wi-Fi network, select the PC peer, and send the file.</p>
        </details>
        <details>
          <summary>How can I share files between devices on the same Wi-Fi network?</summary>
          <p>LanShare automatically discovers peers that are using the same compatible public network context. Select the nearby peer and transfer with WebRTC. AP isolation or a VPN may require an invite room instead.</p>
        </details>
        <details>
          <summary>Why aren't my devices showing up on the same Wi-Fi?</summary>
          <p>Router AP isolation, client isolation, corporate Wi-Fi rules, or VPN behavior can prevent nearby-device discovery. If automatic discovery fails, use Share Anywhere to generate a private room link or QR code.</p>
        </details>
        <details>
          <summary>How does peer to peer file transfer across different networks work?</summary>
          <p>One device creates a Share Anywhere room and sends the link or QR code to the second device. LanShare uses STUN, TURN, and relay fallback to establish a private browser connection across networks or ISPs.</p>
        </details>
        <details>
          <summary>How can I send large files between devices without cloud storage?</summary>
          <p>LanShare streams large files in chunks through WebRTC instead of uploading them to cloud storage. There is no LanShare server-side file-size limit; storage space and browser/device performance remain the practical limits.</p>
        </details>
        <details>
          <summary>How can I send text and links from phone to laptop instantly?</summary>
          <p>Connect both devices, select the peer, and open the Chat tab. Text and links move immediately through the same encrypted P2P connection used for file transfer.</p>
        </details>
        <details>
          <summary>Is end-to-end encrypted P2P file transfer in a browser secure?</summary>
          <p>LanShare encrypts payload data with AES-256-GCM, derives peer keys with ECDH P-256 and HKDF-SHA-256, and uses WebRTC DTLS transport protection. Files are not copied to LanShare server storage.</p>
        </details>
      </section>

      <footer className="seo-footer">
        <nav aria-label="SEO footer navigation">
          <a href="/">Home</a>
          <a href="/how-it-works.html">How It Works</a>
          <a href="/phone-to-pc-file-transfer.html">Phone to PC Guide</a>
          <a href="/privacy.html">Privacy</a>
          <a href="https://github.com/SakshamDev2005/LAN-Share" target="_blank" rel="noopener noreferrer">GitHub</a>
        </nav>
      </footer>
    </main>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

function GlobalStyles() {
  return (
    <style>{`
      *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
      :root {
        --bg: #080c10; --bg2: #0e1318; --bg3: #141a22; --bg4: #0b1117;
        --border: #1e2a38; --border-bright: #2a3d54;
        --green: #00e5a0; --blue: #1e90ff; --amber: #f5a623; --red: #ff4c4c; --purple: #a78bfa;
        --text: #c8d8e8; --text-dim: #5a7a96; --text-bright: #eaf2ff;
        --font-mono: "IBM Plex Mono", monospace;
        --font-sans: "Space Grotesk", sans-serif;
        --radius: 6px;
        /* Dynamic viewport height — resolves mobile address-bar issues */
        --app-height: 100dvh;
      }
      @supports not (height: 100dvh) {
        :root { --app-height: 100vh; }
      }
      html { min-height: 100%; overflow-x: hidden; }
      body, #root { min-height: 100%; background: var(--bg); color: var(--text); font-family: var(--font-sans); font-size: 14px; line-height: 1.5; overflow-x: hidden; -webkit-text-size-adjust: 100%; }
      body::before { content: ""; position: fixed; inset: 0; background-image: repeating-linear-gradient(0deg, transparent, transparent 2px, rgba(0,229,160,0.01) 2px, rgba(0,229,160,0.01) 3px); pointer-events: none; z-index: 0; }

      /* Screen-reader-only utility (hidden visually, available to crawlers & assistive tech) */
      .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0,0,0,0); white-space: nowrap; border: 0; }

      .app { position: relative; z-index: 1; display: flex; flex-direction: column; height: var(--app-height); overflow: hidden; }

      /* ─── Navbar ─── */
      .navbar { background: rgba(14,19,24,0.85); backdrop-filter: blur(16px) saturate(180%); -webkit-backdrop-filter: blur(16px) saturate(180%); border-bottom: 1px solid var(--border); flex-shrink: 0; position: relative; z-index: 50; }
      .nav-inner { display: flex; align-items: center; justify-content: space-between; padding: 0 20px; height: 48px; max-width: 100%; }
      .nav-brand { display: flex; align-items: center; gap: 2px; cursor: pointer; user-select: none; flex-shrink: 0; transition: opacity 0.15s; }
      .nav-brand:hover { opacity: 0.85; }
      .nav-logo-bracket { font-family: var(--font-mono); font-size: 20px; color: var(--text-dim); font-weight: 300; }
      .nav-logo-text { font-family: var(--font-mono); font-size: 17px; font-weight: 700; color: var(--green); letter-spacing: -0.5px; }
      .nav-version { font-family: var(--font-mono); font-size: 9px; color: var(--text-dim); background: var(--bg3); border: 1px solid var(--border); padding: 1px 5px; border-radius: 3px; margin-left: 6px; }
      .nav-links { display: flex; align-items: center; gap: 2px; }
      .nav-link { display: flex; align-items: center; gap: 6px; padding: 6px 14px; font-family: var(--font-mono); font-size: 12px; font-weight: 500; color: var(--text-dim); background: transparent; border: none; border-radius: var(--radius); cursor: pointer; transition: all 0.2s ease; white-space: nowrap; }
      .nav-link:hover { color: var(--text-bright); background: rgba(255,255,255,0.04); }
      .nav-link.active { color: var(--green); background: rgba(0,229,160,0.08); }
      .nav-link-emoji { font-size: 13px; }
      .nav-socials { display: flex; align-items: center; gap: 4px; }
      .nav-social-link { display: flex; align-items: center; justify-content: center; gap: 5px; width: 32px; height: 32px; color: var(--text-dim); border-radius: var(--radius); transition: all 0.2s ease; text-decoration: none; flex-shrink: 0; }
      .nav-social-link:hover { color: var(--text-bright); background: rgba(255,255,255,0.06); transform: translateY(-1px); }
      .nav-social-sv { width: auto; padding: 0 10px; gap: 5px; font-family: var(--font-mono); font-size: 11px; border: 1px solid var(--border); }
      .nav-social-sv:hover { border-color: var(--green); color: var(--green); }
      .sv-label { display: inline; }
      .nav-hamburger { display: none; background: transparent; border: 1px solid var(--border); color: var(--text-dim); width: 36px; height: 36px; border-radius: var(--radius); cursor: pointer; align-items: center; justify-content: center; transition: all 0.2s; }
      .nav-hamburger:hover { border-color: var(--green); color: var(--green); }
      .nav-mobile-menu { display: none; flex-direction: column; padding: 8px 16px 16px; background: rgba(14,19,24,0.95); backdrop-filter: blur(20px); border-bottom: 1px solid var(--border); animation: navSlideDown 0.2s ease; }
      @keyframes navSlideDown { from { opacity: 0; transform: translateY(-8px); } to { opacity: 1; transform: translateY(0); } }
      .nav-mobile-link { display: flex; align-items: center; gap: 8px; padding: 10px 12px; font-family: var(--font-mono); font-size: 13px; color: var(--text-dim); background: transparent; border: none; border-radius: var(--radius); cursor: pointer; transition: all 0.15s; text-align: left; width: 100%; }
      .nav-mobile-link:hover, .nav-mobile-link.active { color: var(--green); background: rgba(0,229,160,0.06); }
      .nav-mobile-divider { height: 1px; background: var(--border); margin: 8px 0; }
      .nav-mobile-socials { display: flex; align-items: center; gap: 8px; padding: 4px 8px; }

      /* ─── Feedback Modal ─── */
      .feedback-modal { background: var(--bg2); border: 1px solid var(--border-bright); border-radius: 12px; padding: 32px; width: 560px; max-width: 95vw; max-height: 90vh; overflow-y: auto; box-shadow: 0 0 60px rgba(0,229,160,0.06), 0 24px 48px rgba(0,0,0,0.5); animation: modalFadeIn 0.25s ease; }
      @keyframes modalFadeIn { from { opacity: 0; transform: scale(0.96) translateY(8px); } to { opacity: 1; transform: scale(1) translateY(0); } }
      .feedback-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 4px; }
      .feedback-header h2 { font-family: var(--font-mono); font-size: 18px; font-weight: 600; color: var(--green); display: flex; align-items: center; gap: 8px; }
      .feedback-close { background: transparent; border: 1px solid var(--border); color: var(--text-dim); width: 32px; height: 32px; border-radius: var(--radius); cursor: pointer; display: flex; align-items: center; justify-content: center; transition: all 0.15s; }
      .feedback-close:hover { border-color: var(--red); color: var(--red); }
      .feedback-sub { font-size: 13px; color: var(--text-dim); margin-bottom: 20px; }
      .feedback-form { display: flex; flex-direction: column; gap: 16px; }
      .feedback-row { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
      .feedback-type-group { display: flex; gap: 6px; flex-wrap: wrap; }
      .feedback-type-btn { font-family: var(--font-mono); font-size: 11px; padding: 6px 12px; background: var(--bg3); border: 1px solid var(--border); color: var(--text-dim); border-radius: 99px; cursor: pointer; transition: all 0.15s; text-transform: capitalize; }
      .feedback-type-btn:hover { border-color: var(--border-bright); color: var(--text); }
      .feedback-type-btn.active { border-color: var(--green); color: var(--green); background: rgba(0,229,160,0.08); }
      .field textarea { background: var(--bg3); border: 1px solid var(--border-bright); color: var(--text-bright); padding: 10px 12px; border-radius: var(--radius); font-family: var(--font-mono); font-size: 13px; outline: none; transition: border-color 0.15s; resize: vertical; min-height: 80px; }
      .field textarea:focus { border-color: var(--green); }
      .field textarea::placeholder { color: var(--text-dim); }
      .feedback-submit { display: flex; align-items: center; justify-content: center; gap: 8px; }
      .feedback-success { display: flex; flex-direction: column; align-items: center; gap: 16px; padding: 32px 16px; text-align: center; }
      .feedback-success h3 { font-family: var(--font-mono); font-size: 18px; color: var(--green); }
      .feedback-success p { font-size: 13px; color: var(--text-dim); max-width: 300px; }

      /* ─── Guide / Blog Page ─── */
      .guide-page { flex: 1; overflow-y: auto; -webkit-overflow-scrolling: touch; }
      .guide-hero { position: relative; padding: 60px 32px 48px; text-align: center; overflow: hidden; }
      .guide-hero-bg { position: absolute; inset: 0; background: radial-gradient(ellipse at 50% 30%, rgba(0,229,160,0.08) 0%, transparent 70%); pointer-events: none; }
      .guide-hero-content { position: relative; z-index: 1; max-width: 640px; margin: 0 auto; }
      .guide-hero-badge { display: inline-block; font-family: var(--font-mono); font-size: 11px; color: var(--green); background: rgba(0,229,160,0.1); border: 1px solid rgba(0,229,160,0.25); padding: 4px 14px; border-radius: 99px; margin-bottom: 16px; }
      .guide-hero h1 { font-family: var(--font-sans); font-size: 32px; font-weight: 700; color: var(--text-bright); margin-bottom: 12px; letter-spacing: -0.5px; }
      .guide-hero p { font-size: 14px; color: var(--text-dim); max-width: 480px; margin: 0 auto 24px; line-height: 1.7; }
      .guide-back-btn { font-size: 12px; padding: 10px 20px; }
      .guide-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(360px, 1fr)); gap: 16px; padding: 0 24px 40px; max-width: 1200px; margin: 0 auto; }
      .guide-card { background: var(--bg2); border: 1px solid var(--border); border-radius: 10px; padding: 24px; transition: all 0.25s ease; }
      .guide-card:hover { border-color: var(--border-bright); transform: translateY(-2px); box-shadow: 0 8px 24px rgba(0,0,0,0.3); }
      .guide-card-header { display: flex; align-items: flex-start; gap: 14px; margin-bottom: 18px; }
      .guide-card-icon { font-size: 28px; flex-shrink: 0; background: var(--bg3); border-radius: 10px; width: 48px; height: 48px; display: flex; align-items: center; justify-content: center; }
      .guide-card-title { font-family: var(--font-sans); font-size: 15px; font-weight: 600; color: var(--text-bright); margin-bottom: 6px; line-height: 1.3; }
      .guide-card-meta { display: flex; align-items: center; gap: 8px; }
      .guide-card-summary { font-size: 13px; color: var(--text); line-height: 1.65; margin-top: 12px; }
      .guide-seo-section { max-width: 1200px; margin: 0 auto; padding: 0 24px 40px; }
      .guide-seo-section h2 { font-family: var(--font-sans); font-size: 22px; color: var(--text-bright); margin-bottom: 16px; }
      .guide-feature-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }
      .guide-feature-card { background: var(--bg2); border: 1px solid var(--border); border-radius: 10px; padding: 20px; }
      .guide-feature-card h3 { color: var(--green); font-family: var(--font-mono); font-size: 13px; margin-bottom: 8px; }
      .guide-feature-card p { color: var(--text); font-size: 13px; line-height: 1.65; }
      .guide-faq { border: 1px solid var(--border); background: var(--bg2); border-radius: var(--radius); margin: 8px 0; }
      .guide-faq summary { cursor: pointer; color: var(--text-bright); font-weight: 600; padding: 14px 16px; }
      .guide-faq p { color: var(--text); padding: 0 16px 14px; line-height: 1.65; }
      .guide-footer { border-top: 1px solid var(--border); max-width: 1200px; margin: 0 auto; padding: 24px; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px; }
      .guide-footer nav { display: flex; gap: 14px; flex-wrap: wrap; }
      .guide-footer a { color: var(--text-dim); font-family: var(--font-mono); font-size: 11px; text-decoration: none; }
      .guide-footer a:hover { color: var(--green); }
      .guide-footer p { color: var(--text-dim); font-family: var(--font-mono); font-size: 10px; }
      .guide-tag { font-family: var(--font-mono); font-size: 9px; padding: 2px 8px; border-radius: 99px; text-transform: uppercase; letter-spacing: 0.5px; }
      .guide-tag-green { background: rgba(0,229,160,0.1); color: var(--green); border: 1px solid rgba(0,229,160,0.25); }
      .guide-tag-blue { background: rgba(30,144,255,0.1); color: var(--blue); border: 1px solid rgba(30,144,255,0.25); }
      .guide-tag-amber { background: rgba(245,166,35,0.1); color: var(--amber); border: 1px solid rgba(245,166,35,0.25); }
      .guide-tag-purple { background: rgba(167,139,250,0.1); color: var(--purple); border: 1px solid rgba(167,139,250,0.25); }
      .guide-date { font-family: var(--font-mono); font-size: 10px; color: var(--text-dim); }
      .guide-steps { list-style: none; display: flex; flex-direction: column; gap: 10px; }
      .guide-step { display: flex; align-items: flex-start; gap: 10px; font-size: 13px; color: var(--text); line-height: 1.6; }
      .guide-step-num { font-family: var(--font-mono); font-size: 10px; font-weight: 600; color: var(--green); background: rgba(0,229,160,0.1); border: 1px solid rgba(0,229,160,0.2); width: 20px; height: 20px; border-radius: 50%; display: flex; align-items: center; justify-content: center; flex-shrink: 0; margin-top: 2px; }

      /* Header */
      .header { display: flex; align-items: center; justify-content: space-between; padding: 10px 20px; background: var(--bg2); border-bottom: 1px solid var(--border); flex-shrink: 0; gap: 16px; min-height: 0; }
      .header-left { display: flex; align-items: center; gap: 10px; flex-shrink: 0; }
      .logo-sm { font-family: var(--font-mono); font-size: 18px; font-weight: 600; color: var(--green); }
      .lb { color: var(--text-dim); }
      .header-title { font-weight: 700; font-size: 16px; color: var(--text-bright); }
      .header-center { flex: 1; display: flex; justify-content: center; min-width: 0; overflow: hidden; }
      .header-right { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
      .status-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; box-shadow: 0 0 8px currentColor; }
      .status-label { font-family: var(--font-mono); font-size: 11px; color: var(--text-dim); text-transform: uppercase; }
      .my-badge { display: flex; align-items: center; gap: 6px; font-family: var(--font-mono); font-size: 12px; color: var(--text-dim); background: var(--bg3); border: 1px solid var(--border); padding: 4px 10px; border-radius: 99px; max-width: 100%; overflow: hidden; }
      .my-label { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .my-label strong { color: var(--text-bright); }
      .my-ip, .my-br { font-size: 11px; }

      /* Main 5-column grid */
      .main { flex: 1; display: grid; grid-template-columns: 210px 1fr 1fr 270px 230px; overflow: hidden; min-height: 0; }
      .panel { display: flex; flex-direction: column; border-right: 1px solid var(--border); overflow: hidden; min-height: 0; }
      .panel:last-child { border-right: none; }
      .panel-header { display: flex; align-items: center; justify-content: space-between; padding: 9px 14px; border-bottom: 1px solid var(--border); background: var(--bg2); flex-shrink: 0; }
      .panel-title { font-family: var(--font-mono); font-size: 10px; font-weight: 600; letter-spacing: 2px; color: var(--text-dim); }
      .peer-count { font-family: var(--font-mono); font-size: 11px; background: var(--bg3); border: 1px solid var(--border); border-radius: 99px; padding: 1px 7px; color: var(--green); }

      /* Buttons */
      .btn-sm { font-family: var(--font-mono); font-size: 11px; background: transparent; border: 1px solid var(--border-bright); color: var(--text-dim); padding: 3px 8px; border-radius: var(--radius); cursor: pointer; transition: all 0.15s; }
      .btn-sm:hover { border-color: var(--blue); color: var(--blue); }
      .btn-danger { border-color: rgba(255,76,76,0.3) !important; color: var(--red) !important; }
      .btn-danger:hover { background: rgba(255,76,76,0.1) !important; }
      .btn-remove { width: 22px; height: 22px; border-radius: 50%; border: 1px solid var(--border); background: transparent; color: var(--text-dim); cursor: pointer; font-size: 10px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; transition: all 0.15s; }
      .btn-remove:hover { border-color: var(--red); color: var(--red); }
      .btn-get { font-family: var(--font-mono); font-size: 11px; padding: 4px 10px; background: rgba(0,229,160,0.1); border: 1px solid rgba(0,229,160,0.3); color: var(--green); border-radius: var(--radius); cursor: pointer; white-space: nowrap; flex-shrink: 0; transition: all 0.15s; }
      .btn-get:hover { background: rgba(0,229,160,0.2); transform: translateY(-1px); }
      .btn-trust { font-family: var(--font-mono); font-size: 9px; padding: 1px 5px; background: transparent; border: 1px solid var(--border-bright); color: var(--text-dim); border-radius: 3px; cursor: pointer; transition: all 0.15s; white-space: nowrap; }
      .btn-trust:hover { border-color: var(--purple); color: var(--purple); }
      .btn-trust.trusted { background: rgba(167,139,250,0.15); border-color: rgba(167,139,250,0.3); color: var(--purple); }

      /* Peer panel */
      .peers-panel { }
      .peer-list { overflow-y: auto; padding: 6px; display: flex; flex-direction: column; gap: 5px; -webkit-overflow-scrolling: touch; }
      .peer-card { padding: 9px 10px; border-radius: var(--radius); border: 1px solid var(--border); background: var(--bg2); cursor: pointer; transition: all 0.15s; display: flex; flex-direction: column; gap: 5px; }
      .peer-card:hover { border-color: var(--border-bright); background: var(--bg3); }
      .peer-card.selected { border-color: var(--green); background: rgba(0,229,160,0.05); }
      .pc-top { display: flex; align-items: center; gap: 7px; }
      .pc-os-icon { font-size: 18px; flex-shrink: 0; }
      .pc-name-group { flex: 1; min-width: 0; }
      .pc-name { font-weight: 600; font-size: 12px; color: var(--text-bright); display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .pc-device-name { display: block; margin-top: 2px; color: var(--text-dim); font-size: 10px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .pc-badges { display: flex; gap: 4px; align-items: center; flex-shrink: 0; }
      .badge-files { font-family: var(--font-mono); font-size: 9px; background: rgba(167,139,250,0.15); border: 1px solid rgba(167,139,250,0.3); color: var(--purple); padding: 1px 5px; border-radius: 3px; white-space: nowrap; }
      .badge-sel { font-family: var(--font-mono); font-size: 9px; background: rgba(0,229,160,0.15); border: 1px solid rgba(0,229,160,0.3); color: var(--green); padding: 1px 5px; border-radius: 3px; }
      .pc-pills { display: flex; flex-wrap: wrap; gap: 3px; }
      .pill { font-family: var(--font-mono); font-size: 9px; padding: 1px 5px; border-radius: 3px; }
      .pill-os { background: rgba(30,144,255,0.1); color: var(--blue); border: 1px solid rgba(30,144,255,0.2); }

      /* Empty states */
      .empty-peers, .empty-transfers, .empty-shares, .empty-browse { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; color: var(--text-dim); font-size: 13px; padding: 24px; text-align: center; }
      .hint { font-size: 11px; opacity: 0.7; max-width: 200px; }
      .browse-empty-icon { font-size: 32px; margin-bottom: 4px; }
      .pulse-ring { width: 40px; height: 40px; border-radius: 50%; border: 2px solid var(--green); opacity: 0.6; animation: pulse 2s ease-out infinite; margin-bottom: 8px; }
      @keyframes pulse { 0% { transform: scale(0.5); opacity: 0.6; } 100% { transform: scale(2); opacity: 0; } }

      /* My Shares panel */
      .shares-panel { background: var(--bg4); }
      .share-dropzone { margin: 10px 10px 0; border: 2px dashed var(--border-bright); border-radius: var(--radius); padding: 14px 10px; display: flex; flex-direction: column; align-items: center; gap: 5px; cursor: pointer; transition: all 0.2s; flex-shrink: 0; }
      .share-dropzone:hover { border-color: var(--green); background: rgba(0,229,160,0.04); }
      .share-dropzone.dragging { border-color: var(--green); background: rgba(0,229,160,0.08); }
      .share-drop-icon { font-size: 20px; color: var(--text-dim); line-height: 1; }
      .share-drop-text { font-size: 11px; color: var(--text-dim); font-family: var(--font-mono); }
      .share-list { flex: 1; overflow-y: auto; padding: 6px 8px; display: flex; flex-direction: column; gap: 4px; -webkit-overflow-scrolling: touch; }
      .share-row { display: flex; align-items: center; gap: 8px; padding: 7px 8px; border-radius: var(--radius); border: 1px solid var(--border); background: var(--bg2); }
      .share-file-icon { font-size: 16px; flex-shrink: 0; }
      .share-file-info { flex: 1; min-width: 0; }
      .share-file-name { font-size: 12px; font-weight: 500; color: var(--text-bright); display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .share-file-size { font-family: var(--font-mono); font-size: 10px; color: var(--text-dim); }
      .shares-footer { padding: 8px 12px; border-top: 1px solid var(--border); flex-shrink: 0; }
      .shares-notice { font-family: var(--font-mono); font-size: 10px; color: var(--green); opacity: 0.8; }

      /* Browse panel */
      .browse-panel { }
      .browse-list { flex: 1; overflow-y: auto; padding: 6px 8px; display: flex; flex-direction: column; gap: 8px; -webkit-overflow-scrolling: touch; }
      .browse-group { border: 1px solid var(--border); border-radius: var(--radius); overflow: hidden; }
      .browse-group-header { display: flex; align-items: center; gap: 7px; padding: 7px 10px; background: var(--bg2); border-bottom: 1px solid var(--border); }
      .bg-icon { font-size: 15px; }
      .bg-name { font-weight: 600; font-size: 12px; color: var(--text-bright); flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .bg-device { font-family: var(--font-mono); font-size: 10px; color: var(--text-dim); }
      .bg-count { font-family: var(--font-mono); font-size: 10px; color: var(--purple); background: rgba(167,139,250,0.1); border: 1px solid rgba(167,139,250,0.2); padding: 1px 6px; border-radius: 99px; white-space: nowrap; }
      .browse-file-row { display: flex; align-items: center; gap: 8px; padding: 7px 10px; border-bottom: 1px solid var(--border); background: var(--bg3); }
      .browse-file-row:last-child { border-bottom: none; }
      .bf-icon { font-size: 16px; flex-shrink: 0; }
      .bf-info { flex: 1; min-width: 0; }
      .bf-name { font-size: 12px; font-weight: 500; color: var(--text-bright); display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .bf-size { font-family: var(--font-mono); font-size: 10px; color: var(--text-dim); }

      /* Right panel: push + transfers */
      .right-panel { }
      .send-area { padding: 10px; display: flex; flex-direction: column; gap: 8px; flex-shrink: 0; border-bottom: 1px solid var(--border); }
      .send-target { display: flex; align-items: center; gap: 8px; }
      .st-icon { font-size: 22px; }
      .st-name { font-weight: 600; font-size: 13px; color: var(--text-bright); }
      .st-meta { font-family: var(--font-mono); font-size: 10px; color: var(--text-dim); }
      .send-hint { font-family: var(--font-mono); font-size: 11px; color: var(--text-dim); text-align: center; padding: 4px 0; }
      .dropzone { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; border: 2px dashed var(--border-bright); border-radius: var(--radius); padding: 20px 10px; cursor: pointer; transition: all 0.2s; color: var(--text-dim); }
      .dropzone:hover:not(.disabled) { border-color: var(--blue); background: rgba(30,144,255,0.04); color: var(--blue); }
      .dropzone.dragging { border-color: var(--blue); background: rgba(30,144,255,0.08); color: var(--blue); }
      .dropzone.disabled { opacity: 0.4; cursor: not-allowed; }
      .drop-icon { font-size: 24px; }
      .drop-text { font-size: 12px; font-weight: 500; text-align: center; }
      .divider { height: 1px; background: var(--border); flex-shrink: 0; }

      /* Send Area Tabs */
      .send-tabs { display: flex; gap: 8px; margin-bottom: 8px; padding: 0 10px; }
      .send-tab { flex: 1; padding: 6px 0; background: transparent; border: 1px solid var(--border); color: var(--text-dim); border-radius: var(--radius); font-family: var(--font-mono); font-size: 11px; cursor: pointer; transition: all 0.15s; }
      .send-tab.active { background: rgba(30,144,255,0.1); color: var(--blue); border-color: rgba(30,144,255,0.3); }
      .send-tab:hover:not(.active) { background: rgba(255,255,255,0.04); color: var(--text-bright); }
      .send-tab-content { display: flex; flex-direction: column; gap: 8px; }
      .send-text-area { padding: 0 10px; display: flex; flex-direction: column; gap: 8px; }
      .send-textarea { background: var(--bg3); border: 1px solid var(--border-bright); color: var(--text-bright); padding: 10px; border-radius: var(--radius); font-family: var(--font-mono); font-size: 13px; outline: none; transition: border-color 0.15s; resize: vertical; min-height: 80px; width: 100%; }
      .send-textarea:focus { border-color: var(--blue); }
      .send-textarea::placeholder { color: var(--text-dim); }
      .send-clipboard-area { padding: 10px; display: flex; flex-direction: column; align-items: center; }

      /* Chat mode */
      .chat-panel { flex: 1; min-height: 0; display: flex; flex-direction: column; padding: 10px; gap: 8px; }
      .chat-heading { font-family: var(--font-mono); font-size: 11px; color: var(--text-dim); }
      .chat-messages { flex: 1; min-height: 120px; overflow-y: auto; display: flex; flex-direction: column; gap: 7px; padding: 4px; }
      .chat-empty { margin: auto; color: var(--text-dim); font-size: 12px; text-align: center; }
      .chat-message { max-width: 86%; display: flex; flex-direction: column; gap: 2px; padding: 7px 9px; border: 1px solid var(--border); border-radius: var(--radius); background: var(--bg2); }
      .chat-message.sent { align-self: flex-end; border-color: rgba(0,229,160,0.28); background: rgba(0,229,160,0.06); }
      .chat-message-author { font-family: var(--font-mono); font-size: 9px; color: var(--text-dim); }
      .chat-message-text { color: var(--text-bright); font-size: 12px; white-space: pre-wrap; overflow-wrap: anywhere; }
      .chat-message-status { align-self: flex-end; font-family: var(--font-mono); font-size: 9px; color: var(--text-dim); }
      .chat-compose { display: flex; gap: 6px; border-top: 1px solid var(--border); padding-top: 8px; }
      .chat-input { flex: 1; min-width: 0; background: var(--bg3); border: 1px solid var(--border-bright); color: var(--text-bright); padding: 8px 9px; border-radius: var(--radius); font: 12px var(--font-sans); outline: none; }
      .chat-input:focus { border-color: var(--green); }
      .chat-input::placeholder { color: var(--text-dim); }
      .chat-send { flex-shrink: 0; }
      .chat-page { flex: 1; min-height: 0; display: flex; flex-direction: column; padding: 18px 20px 20px; gap: 16px; overflow: hidden; }
      .chat-page-intro { display: flex; align-items: flex-start; gap: 14px; max-width: 1080px; width: 100%; margin: 0 auto; }
      .chat-page-intro h1 { margin: 0; color: var(--text-bright); font-size: 22px; }
      .chat-page-intro p { margin: 4px 0 0; color: var(--text-dim); font-size: 12px; }
      .chat-connection-guide { width: 100%; max-width: 1080px; margin: -4px auto 0; padding: 10px 12px; border: 1px solid rgba(245,166,35,0.35); border-radius: var(--radius); background: rgba(245,166,35,0.08); color: var(--text-dim); font-size: 11px; line-height: 1.5; }
      .chat-connection-guide strong { color: var(--amber); }
      .chat-page-main { flex: 1; min-height: 0; width: 100%; max-width: 1080px; margin: 0 auto; display: grid; grid-template-columns: minmax(220px, 300px) minmax(0, 1fr); gap: 12px; }
      .chat-peer-picker, .chat-page-conversation { min-height: 0; }
      .chat-page-conversation { display: flex; }

      /* Transfers */
      .transfer-list { flex: 1; overflow-y: auto; padding: 6px; display: flex; flex-direction: column; gap: 6px; -webkit-overflow-scrolling: touch; }
      .transfer-row { display: flex; gap: 8px; padding: 9px 10px; border-radius: var(--radius); border: 1px solid var(--border); background: var(--bg2); transition: border-color 0.3s; }
      .transfer-row.done { border-color: rgba(0,229,160,0.25); }
      .ti { font-size: 18px; line-height: 1; flex-shrink: 0; padding-top: 2px; }
      .transfer-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
      .transfer-header { display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap; }
      .transfer-name { font-weight: 600; font-size: 12px; color: var(--text-bright); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 130px; }
      .transfer-dir { font-family: var(--font-mono); font-size: 10px; white-space: nowrap; }
      .transfer-dir.in { color: var(--blue); }
      .transfer-dir.out { color: var(--amber); }
      .transfer-size { font-family: var(--font-mono); font-size: 10px; color: var(--text-dim); }
      .progress-track { height: 3px; background: var(--bg3); border-radius: 2px; overflow: hidden; }
      .progress-fill { height: 100%; background: linear-gradient(90deg, var(--blue), var(--green)); border-radius: 2px; transition: width 0.2s ease; }
      .transfer-footer { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .transfer-pct { font-family: var(--font-mono); font-size: 10px; color: var(--text-dim); }
      .transfer-speed { font-family: var(--font-mono); font-size: 10px; color: var(--amber); margin-left: auto; }
      .transfer-status { font-family: var(--font-mono); font-size: 9px; letter-spacing: 0.5px; padding: 1px 5px; border-radius: 3px; }
      .transfer-status.transferring { background: rgba(30,144,255,0.15); color: var(--blue); }
      .transfer-status.connecting { background: rgba(245,166,35,0.15); color: var(--amber); }
      .transfer-status.encrypting { background: rgba(168,85,247,0.15); color: #a855f7; }
      .transfer-status.decrypting { background: rgba(168,85,247,0.15); color: #a855f7; }
      .transfer-status.done { background: rgba(0,229,160,0.15); color: var(--green); }
      .transfer-status.error { background: rgba(255,76,76,0.15); color: var(--red); }
      .transfer-status.cancelled { background: rgba(90,122,150,0.15); color: var(--text-dim); }
      .transfer-lock { font-size: 10px; opacity: 0.7; }
      .badge-transport { font-family: var(--font-mono); font-size: 9px; padding: 1px 5px; border-radius: 3px; }
      .badge-transport-direct { background: rgba(0,229,160,0.12); color: var(--green); border: 1px solid rgba(0,229,160,0.3); }
      .badge-transport-stun   { background: rgba(30,144,255,0.12); color: var(--blue); border: 1px solid rgba(30,144,255,0.3); }
      .badge-transport-turn   { background: rgba(245,166,35,0.12); color: var(--amber); border: 1px solid rgba(245,166,35,0.3); }
      .badge-transport-relay  { background: rgba(167,139,250,0.12); color: var(--purple); border: 1px solid rgba(167,139,250,0.3); }

      /* ─── Connection type badges (on PeerCard) ─── */
      .badge-conn { font-family: var(--font-mono); font-size: 9px; padding: 1px 6px; border-radius: 3px; white-space: nowrap; cursor: default; }
      .badge-conn-direct { background: rgba(0,229,160,0.12);  color: var(--green); border: 1px solid rgba(0,229,160,0.3);  }
      .badge-conn-stun   { background: rgba(30,144,255,0.12); color: var(--blue);  border: 1px solid rgba(30,144,255,0.3); }
      .badge-conn-turn   { background: rgba(245,166,35,0.12); color: var(--amber); border: 1px solid rgba(245,166,35,0.3); }

      /* ─── Room Switcher ─── */
      .room-switcher { padding: 8px 10px; border-bottom: 1px solid var(--border); flex-shrink: 0; display: flex; flex-direction: column; gap: 6px; }
      .room-switcher-tabs { display: flex; gap: 4px; }
      .rs-tab { flex: 1; font-family: var(--font-mono); font-size: 10px; padding: 5px 6px; background: var(--bg3); border: 1px solid var(--border); color: var(--text-dim); border-radius: var(--radius); cursor: pointer; transition: all 0.15s; white-space: nowrap; }
      .rs-tab:hover { border-color: var(--border-bright); color: var(--text); }
      .rs-tab.active { border-color: var(--green); color: var(--green); background: rgba(0,229,160,0.08); }
      .rs-hint { font-family: var(--font-mono); font-size: 10px; color: var(--text-dim); line-height: 1.4; }
      .rs-ip { color: var(--blue); }
      .rs-ip code { font-family: var(--font-mono); }
      .rs-custom { display: flex; flex-direction: column; gap: 6px; }
      .rs-input-row { display: flex; gap: 6px; }
      .rs-input { flex: 1; background: var(--bg3); border: 1px solid var(--border-bright); color: var(--text-bright); padding: 6px 8px; border-radius: var(--radius); font-family: var(--font-mono); font-size: 11px; outline: none; min-width: 0; }
      .rs-input:focus { border-color: var(--green); }
      .rs-input::placeholder { color: var(--text-dim); }
      .rs-join-btn { padding: 4px 10px; flex-shrink: 0; }
      .rs-actions { display: flex; gap: 4px; flex-wrap: wrap; }

      .fingerprint-badge { font-family: var(--font-mono); font-size: 9px; color: #a855f7; background: rgba(168,85,247,0.1); padding: 2px 6px; border-radius: 4px; cursor: help; white-space: nowrap; margin-left: 6px; }
      .footer-fp { color: #a855f7; cursor: help; font-family: var(--font-mono); }
      .btn-cancel { margin-left: auto; width: 18px; height: 18px; border-radius: 50%; border: 1px solid rgba(255,76,76,0.3); background: transparent; color: var(--red); cursor: pointer; font-size: 9px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; transition: all 0.15s; opacity: 0.7; }
      .btn-cancel:hover { opacity: 1; background: rgba(255,76,76,0.1); }
      .download-link { font-family: var(--font-mono); font-size: 10px; color: var(--green); text-decoration: none; margin-left: auto; }
      .download-link:hover { text-decoration: underline; }

      /* Footer */
      .footer { padding: 6px 20px; border-top: 1px solid var(--border); background: var(--bg2); font-family: var(--font-mono); font-size: 10px; color: var(--text-dim); display: flex; align-items: center; gap: 8px; flex-shrink: 0; flex-wrap: wrap; }
      .footer code { color: var(--blue); word-break: break-all; }
      .footer-sep { color: var(--border-bright); }
      .footer-sharing { color: var(--green); }
      .footer a { color: var(--text-dim); text-decoration: none; }
      .footer a:hover { color: var(--green); }

      .seo-homepage { position: relative; z-index: 1; max-width: 860px; margin: 0 auto; padding: 64px 24px 40px; background: var(--bg); border-top: 1px solid var(--border); }
      .seo-section { margin-bottom: 36px; }
      .seo-section h1 { color: var(--text-bright); font-size: clamp(28px, 5vw, 44px); line-height: 1.12; margin-bottom: 18px; }
      .seo-section h2 { color: var(--green); font-family: var(--font-mono); font-size: 20px; margin-bottom: 14px; }
      .seo-section p { color: var(--text); line-height: 1.75; margin: 10px 0; }
      .seo-steps { list-style: decimal; padding-left: 22px; color: var(--text); }
      .seo-steps li { padding: 7px 0 7px 8px; line-height: 1.75; }
      .seo-steps strong { color: var(--text-bright); }
      .seo-section details { border: 1px solid var(--border); background: var(--bg2); border-radius: var(--radius); margin: 8px 0; }
      .seo-section summary { cursor: pointer; color: var(--text-bright); font-weight: 600; padding: 14px 16px; }
      .seo-section details p { padding: 0 16px 14px; }
      .seo-footer { border-top: 1px solid var(--border); padding-top: 20px; }
      .seo-footer nav { display: flex; gap: 18px; flex-wrap: wrap; }
      .seo-footer a { color: var(--text-dim); font-family: var(--font-mono); font-size: 12px; text-decoration: none; }
      .seo-footer a:hover { color: var(--green); }

      /* Modal */
      .modal-overlay { position: fixed; inset: 0; background: rgba(8,12,16,0.95); display: flex; align-items: center; justify-content: center; z-index: 100; backdrop-filter: blur(4px); padding: 16px; }
      .modal { background: var(--bg2); border: 1px solid var(--border-bright); border-radius: 12px; padding: 40px 36px; width: 440px; max-width: 100%; max-height: 100%; overflow-y: auto; display: flex; flex-direction: column; gap: 20px; box-shadow: 0 0 60px rgba(0,229,160,0.06), 0 24px 48px rgba(0,0,0,0.5); -webkit-overflow-scrolling: touch; }
      .modal-logo { font-family: var(--font-mono); font-size: 28px; font-weight: 600; color: var(--green); text-align: center; }
      .modal-sub { text-align: center; color: var(--text-dim); font-size: 13px; margin-top: -12px; }
      .setup-links { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; border: 1px solid var(--border); border-radius: var(--radius); padding: 8px; background: var(--bg3); }
      .setup-links a { color: var(--text-dim); font-family: var(--font-mono); font-size: 10px; text-align: center; text-decoration: none; padding: 6px 4px; border: 1px solid var(--border); border-radius: var(--radius); }
      .setup-links a:hover { color: var(--green); border-color: var(--border-bright); background: rgba(0,229,160,0.04); }
      .field { display: flex; flex-direction: column; gap: 6px; }
      .field label { font-family: var(--font-mono); font-size: 10px; letter-spacing: 1.5px; color: var(--text-dim); text-transform: uppercase; }
      .field input { background: var(--bg3); border: 1px solid var(--border-bright); color: var(--text-bright); padding: 10px 12px; border-radius: var(--radius); font-family: var(--font-mono); font-size: 16px; outline: none; transition: border-color 0.15s; -webkit-appearance: none; }
      .field input:focus { border-color: var(--green); }
      .field input::placeholder { color: var(--text-dim); }
      .field-hint { font-size: 11px; color: var(--text-dim); }
      .field-hint code { color: var(--blue); font-family: var(--font-mono); }
      .field-hint strong { color: var(--text-bright); }
      .field-error { color: var(--red); }
      .btn-connect { padding: 12px 24px; background: var(--green); color: #080c10; border: none; border-radius: var(--radius); font-family: var(--font-mono); font-size: 13px; font-weight: 700; cursor: pointer; transition: all 0.15s; -webkit-appearance: none; }
      .btn-connect:hover:not(:disabled) { filter: brightness(1.1); transform: translateY(-1px); box-shadow: 0 4px 16px rgba(0,229,160,0.3); }
      .btn-connect:disabled { opacity: 0.5; cursor: wait; }

      /* ─── Share Anywhere Modal ─── */
      .modal-share-anywhere { max-width: 440px; }
      .share-anywhere-body { display: flex; flex-direction: column; align-items: center; gap: 16px; width: 100%; }
      .share-anywhere-token-row { display: flex; align-items: center; gap: 10px; width: 100%; }
      .share-anywhere-label { font-family: var(--font-mono); font-size: 10px; color: var(--text-dim); letter-spacing: 1px; text-transform: uppercase; white-space: nowrap; }
      .share-anywhere-token { font-family: var(--font-mono); font-size: 13px; color: var(--green); background: var(--bg3); border: 1px solid var(--border-bright); border-radius: var(--radius); padding: 4px 10px; word-break: break-all; flex: 1; }
      .share-anywhere-url { width: 100%; background: var(--bg3); border: 1px solid var(--border-bright); border-radius: var(--radius); padding: 10px 12px; font-family: var(--font-mono); font-size: 11px; color: var(--green); word-break: break-all; line-height: 1.5; }
      .btn-share-anywhere { border-color: rgba(0,229,160,0.4) !important; color: var(--green) !important; }
      .btn-share-anywhere:hover { background: rgba(0,229,160,0.08) !important; }

      ::-webkit-scrollbar { width: 4px; }
      ::-webkit-scrollbar-track { background: var(--bg); }
      ::-webkit-scrollbar-thumb { background: var(--border-bright); border-radius: 2px; }

      /* ─── Bottom Nav ─── */
      .bottom-nav { display: none; }

      /* ─── Responsive Layout ─── */
      @media (max-width: 1400px) {
        .main { grid-template-columns: 210px 1fr 1fr 270px; }
        .offline-panel { display: none; }
      }

      @media (max-width: 1000px) {
        .main { grid-template-columns: 1fr 1fr; grid-template-rows: 1fr 1fr; }
        .panel { border-right: 1px solid var(--border); border-bottom: 1px solid var(--border); }
        .panel:nth-child(2n) { border-right: none; }
        .panel:nth-last-child(-n+2) { border-bottom: none; }
        .sv-label { display: none; }
        .nav-social-sv { width: 32px; padding: 0; }
        /* Keep offline panel hidden on tablet to maintain 2x2 grid */
        .offline-panel { display: none; }
      }

      /* ─── Mobile: single-column active tab layout ─── */
      @media (max-width: 600px) {
        /* Bottom Nav */
        .bottom-nav {
          display: flex; align-items: center; justify-content: space-around; overflow-x: auto;
          background: rgba(14,19,24,0.95); backdrop-filter: blur(20px);
          border-top: 1px solid var(--border); padding: 8px 12px 24px;
          flex-shrink: 0; z-index: 50;
        }
        .bn-tab {
          display: flex; flex-direction: column; align-items: center; gap: 4px;
          background: transparent; border: none; color: var(--text-dim);
          font-family: var(--font-mono); font-size: 10px; cursor: pointer;
          padding: 6px 4px; border-radius: var(--radius); transition: all 0.2s; flex: 1; min-width: 0;
        }
        .bn-tab.active { color: var(--green); }
        .bn-icon { font-size: 20px; line-height: 1; }
        .bn-label { font-weight: 500; }

        /* Navbar mobile */
        .nav-links { display: none; }
        .nav-socials { display: none; }
        .nav-hamburger { display: flex; }
        .nav-mobile-menu { display: flex; }
        .nav-inner { padding: 0 12px; height: 44px; }

        /* Header compact */
        .header { padding: 8px 12px; gap: 8px; }
        .header-left, .header-right { min-width: 0; }
        .header-right { gap: 5px; }
        .header-right .btn-sm { padding: 6px 8px; min-height: 32px; }
        .status-label { display: none; }
        .header-title { font-size: 14px; }
        .header-center { display: none; }
        .logo-sm { font-size: 16px; }

        /* Switch main to show only the active panel */
        .main {
          display: flex;
          flex-direction: column;
          flex: 1;
          overflow: hidden;
        }
        .panel {
          display: none !important;
          border: none !important;
          width: 100%;
          height: 100%;
          flex: 1;
        }
        .panel.mobile-active { display: flex !important; }
        .panel-header { min-width: 0; padding: 8px 10px; }
        .panel-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

        /* Inner scroll containers inside panels need to stretch */
        .peers-panel, .shares-panel, .browse-panel, .right-panel, .offline-panel {
          max-height: none;
        }
        .peer-list, .share-list, .browse-list, .transfer-list, .offline-list {
          max-height: none;
          flex: 1;
        }

        /* Dropzone bigger touch target */
        .dropzone { padding: 16px 10px; min-height: 70px; }
        .share-dropzone { padding: 12px 8px; }

        /* Buttons: enlarge for touch */
        .btn-sm { padding: 6px 12px; font-size: 12px; min-height: 36px; display: inline-flex; align-items: center; justify-content: center; }
        .btn-remove { width: 32px; height: 32px; font-size: 12px; }
        .btn-get { padding: 8px 14px; font-size: 12px; min-height: 36px; }
        .btn-cancel { width: 28px; height: 28px; font-size: 11px; }
        .btn-connect { padding: 14px 24px; font-size: 14px; min-height: 48px; }

        /* Peer card bigger touch target */
        .peer-card { padding: 12px; }

        /* Browse file rows bigger touch target */
        .browse-file-row { padding: 10px; }
        .share-row { padding: 10px 8px; }

        /* Footer compact */
        .footer { padding: 6px 12px; gap: 4px; justify-content: center; text-align: center; display: none; }
        
        /* Modal mobile adjustments */
        .modal { padding: 28px 20px; border-radius: 10px; }
        .modal-logo { font-size: 24px; }
        .feedback-modal { padding: 20px; }
        .feedback-row { grid-template-columns: 1fr; }

        /* Guide mobile */
        .guide-hero { padding: 40px 16px 32px; }
        .guide-hero h1 { font-size: 24px; }
        .guide-grid { grid-template-columns: 1fr; padding: 0 12px 32px; }
        .guide-card { padding: 18px; }
        .guide-seo-section { padding: 0 12px 32px; }
        .guide-feature-grid { grid-template-columns: 1fr; }

        /* Send area adjustments */
        .send-hint { font-size: 12px; padding: 8px 0; }
        .chat-page { padding: 12px 10px 0; gap: 10px; overflow-y: auto; }
        .chat-page-intro { gap: 8px; }
        .chat-page-intro h1 { font-size: 18px; }
        .chat-page-intro p { font-size: 11px; }
        .chat-page-main { display: flex; flex-direction: column; gap: 8px; overflow: visible; }
        .chat-page .panel { display: flex !important; }
        .chat-peer-picker { flex: 0 0 clamp(180px, 32vh, 280px); min-height: 180px; max-height: none; }
        .chat-peer-picker .peer-list { min-height: 0; overflow-y: auto; }
        .chat-page-conversation { flex: 1 1 auto; min-height: 240px; }
      }

      /* ─── Very small screens (iPhone SE, etc.) ─── */
      @media (max-width: 380px) {
        .header { padding: 6px 8px; }
        .header-title { display: none; }
        .modal { padding: 20px 16px; }
        .modal-logo { font-size: 22px; }
        .field input { font-size: 16px; padding: 12px; }
        .bn-label { font-size: 9px; }
        .bn-icon { font-size: 18px; }
        .header-right .btn-sm { padding-left: 6px; padding-right: 6px; }
      }

      /* ─── Landscape mobile ─── */
      @media (max-height: 500px) and (orientation: landscape) {
        .header { padding: 4px 12px; }
        .header-title { display: none; }
        .footer { padding: 3px 12px; display: none; }
        .bottom-nav { padding: 4px 12px 8px; }
        .modal { padding: 16px 20px; gap: 12px; }
        .modal-logo { font-size: 20px; }
        .modal-sub { margin-top: -8px; font-size: 11px; }
        .btn-connect { padding: 8px 20px; }
      }

      /* Prevent iOS zoom on input focus */
      @supports (-webkit-touch-callout: none) {
        .field input { font-size: 16px; }
      }

      /* ─── Offline / Saved Files panel ─── */
      .offline-panel { background: var(--bg); }
      .offline-list { overflow-y: auto; flex: 1; padding: 6px; display: flex; flex-direction: column; gap: 4px; -webkit-overflow-scrolling: touch; }
      .offline-row { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-radius: var(--radius); border: 1px solid var(--border); background: var(--bg2); transition: all 0.15s; }
      .offline-row:hover { border-color: var(--border-bright); }

      /* ─── Relay transport badge (shown in transfer rows) ─── */
      .badge-relay { font-family: var(--font-mono); font-size: 9px; background: rgba(245,166,35,0.12); border: 1px solid rgba(245,166,35,0.3); color: var(--amber); padding: 1px 5px; border-radius: 3px; white-space: nowrap; margin-left: 4px; }
    `}</style>
  );
}
