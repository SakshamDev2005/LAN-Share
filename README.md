# LanShare

> Private peer-to-peer file sharing and chat between devices on the same local network.

LanShare runs in the browser. Files travel directly between devices via WebRTC, while the signaling server only brokers the initial connection and never sees file data.

**Live:** [lanshare.netlify.app](https://lanshare.netlify.app)  
**Source:** [github.com/SakshamDev2005/Lanshare](https://github.com/SakshamDev2005/Lanshare)

## Features

| Feature | Description |
|---|---|
| **Share Files** | Select a peer, drop files, and send through direct WebRTC data channels. |
| **Browse & Pull** | Publish shared files for peers to request on demand. |
| **Text & Clipboard** | Send text, links, and clipboard content to a selected peer. |
| **Peer Chat** | Use the dedicated `/chat` page for session-only peer conversations. |
| **E2E Encrypted** | AES-256-GCM encryption in the browser when peer keys are available. |
| **Offline / PWA** | Received files are saved locally in IndexedDB for offline access. |
| **Relay Fallback** | WebSocket relay fallback supports connections where direct WebRTC fails. |

## Stack

- **Frontend:** React + Vite
- **Signaling server:** Node.js + `ws`
- **P2P transport:** WebRTC Data Channels with STUN/TURN support

## Local Development

Start the signaling server:

```bash
cd server
npm install
npm run dev
```

Start the frontend in a second terminal:

```bash
npm install
npm run dev
```

The frontend uses `ws://localhost:4000` by default in development. Display names must contain 2 to 20 characters; spaces and control characters are removed automatically.

## Environment Variables

### Frontend

| Variable | Description |
|---|---|
| `VITE_SIGNALING_URL` | Deployed `wss://` signaling server URL |
| `VITE_TURN_USER` | Optional TURN username |
| `VITE_TURN_CRED` | Optional TURN credential |

### Signaling server

| Variable | Description |
|---|---|
| `PORT` | Server port; Railway provides this automatically |
| `ALLOWED_ORIGIN` | Allowed frontend origin, such as `https://lanshare.netlify.app` |

## Deployment

The frontend can deploy to Netlify using the repository build command `npm run build` and output directory `dist`. The signaling server can deploy from `server/` to Railway using the included `Procfile` and `railway.json`.

The GitHub Pages workflow at `.github/workflows/deploy.yml` builds and deploys the frontend on pushes to `master` when GitHub Pages is configured for the repository.

## Project Structure

```text
lanshare/
├── src/
│   ├── App.jsx
│   ├── hooks/
│   └── utils/
├── server/
│   └── signaling.js
├── public/
│   ├── llms.txt
│   ├── robots.txt
│   ├── sitemap.xml
│   └── sw.js
└── vite.config.js
```

## License

MIT — [Saksham (SyberVerse)](https://github.com/SakshamDev2005/Lanshare)# [LanShare]

> Peer-to-peer file transfer over your local network — no cloud, no accounts, no installs.

LanShare runs entirely in the browser. Files travel directly between devices via WebRTC. The signaling server only brokers the initial connection — it never sees your file data.

**Live:** [lanshare.netlify.app](https://lanshare.netlify.app)  
**Source:** [github.com/SakshamDev2005/Lanshare](https://github.com/SakshamDev2005/Lanshare)

---

## Features

| Feature | Description |
|---|---|
| **Share Files** | Select a peer, drop files, send. Drag & drop or click to browse. |
| **Browse & Pull** | Share files to a network library; any peer can pull them on demand. |
| **Text & Clipboard** | Send text, links, or clipboard content directly to a peer. |
| **Peer Chat** | Open the dedicated [/chat](https://lanshare.netlify.app/chat) page for in-session conversations without storing chat logs. |
| **E2E Encrypted** | AES-256-GCM encryption in the browser. Files never touch the server. |
| **Offline / PWA** | Received files saved locally (IndexedDB). Installable as a PWA. |
| **Relay Fallback** | Auto-falls back to WS relay if WebRTC P2P fails (strict NAT, VPN). |

---

## Stack

- **Frontend** — React + Vite, deployed on Vercel
- **Signaling server** — Node.js + `ws`, deployed on Railway
- **P2P transport** — WebRTC Data Channels (STUN + optional TURN)

---

## Local Development

### 1. Signaling server

```bash
cd server
npm install
npm run dev        # starts on port 4000
```

### 2. Frontend

```bash
npm install
npm run dev        # starts on http://localhost:5173
```

The frontend auto-connects to `ws://localhost:4000` in dev mode.

Display names are limited to 20 characters, must contain at least 2 characters, and spaces are removed automatically.

---

## Environment Variables

### Frontend (Vite build)

Set these on Vercel (or in a `.env.local` file locally):

| Variable | Description |
|---|---|
| `VITE_SIGNALING_URL` | Full `wss://` URL of your deployed signaling server |
| `VITE_TURN_USER` | TURN server username (optional, for internet transfers) |
| `VITE_TURN_CRED` | TURN server credential (optional) |

If `VITE_SIGNALING_URL` is not set, the frontend falls back to `ws://<hostname>:4000`.

### Signaling server

| Variable | Description |
|---|---|
| `PORT` | Port to listen on (Railway sets this automatically) |
| `ALLOWED_ORIGIN` | Restrict WebSocket connections to your Netlify domain (e.g. `https://lanshare.netlify.app`) |

---

## Deployment

### Frontend → Vercel

1. Import the repo in Vercel
2. Framework: **Vite** — build command `npm run build`, output `dist`
3. Add `VITE_SIGNALING_URL` pointing to your Railway server URL
4. Deploy — Vercel handles the rest via `vercel.json`

The included GitHub Actions workflow (`.github/workflows/deploy.yml`) also supports deploying to **GitHub Pages** on every push to `master`.

### Signaling server → Railway

1. Point Railway at the `server/` subdirectory (or use the included `railway.json`)
2. Set `ALLOWED_ORIGIN` to your Vercel URL
3. Railway reads `Procfile` → `node signaling.js`

### GitHub Pages

The included workflow at `.github/workflows/deploy.yml` builds and deploys the frontend to GitHub Pages when changes are pushed to `master`.

---

## Project Structure

```
lanshare/
├── src/
│   ├── App.jsx              # Main UI
│   ├── hooks/
│   │   ├── useSignaling.js  # WebSocket signaling + crypto init
│   │   └── useWebRTC.js     # P2P connections, transfers, relay
│   └── utils/
│       ├── crypto.js        # ECDH key exchange + AES-256-GCM
│       ├── transferEngine.js# Chunking, compression, speed tracker
│       ├── wsRelay.js       # WS relay fallback transport
│       ├── idb.js           # IndexedDB (offline file storage)
│       └── deviceInfo.js    # UA parsing, local IP detection
├── server/
│   └── signaling.js         # WebSocket signaling server
├── public/
│   ├── llms.txt             # Machine-readable project summary
│   └── sw.js                # PWA service worker
└── vite.config.js
```

---

## License

MIT — [Saksham (SyberVerse)](https://github.com/SakshamDev2005/Lanshare)
