import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const port = 4317;
const serverPath = fileURLToPath(new URL("../../server/signaling.js", import.meta.url));

function startServer() {
  const child = spawn(process.execPath, [serverPath], {
    env: { ...process.env, PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  return new Promise((resolve, reject) => {
    const onData = (data) => {
      if (data.toString().includes("signaling server")) {
        child.stdout.off("data", onData);
        resolve(child);
      }
    };
    child.stdout.on("data", onData);
    child.once("error", reject);
    child.once("exit", (code) => reject(new Error(`signaling server exited: ${code}`)));
  });
}

function connect(roomId, name) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    ws.once("error", reject);
    ws.once("message", (data) => {
      const welcome = JSON.parse(data);
      ws.send(JSON.stringify({ type: "register", roomId, name }));
      resolve({ ws, id: welcome.peerId });
    });
  });
}

function nextMessage(ws, expectedType, timeout = 500) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.removeListener("message", onMessage);
      reject(new Error("timed out waiting for WebSocket message"));
    }, timeout);
    const onMessage = (data) => {
      clearTimeout(timer);
      const message = JSON.parse(data);
      if (message.type === expectedType) {
        clearTimeout(timer);
        resolve(message);
      } else {
        nextMessage(ws, expectedType, timeout).then(resolve, reject);
      }
    };
    ws.once("message", onMessage);
  });
}

test("signaling routes only within the registered room", async () => {
  const server = await startServer();
  const peers = [];
  try {
    const peerA = await connect("room-a", "A");
    const peerB = await connect("room-b", "B");
    peers.push(peerA, peerB);

    peerA.ws.send(JSON.stringify({ type: "offer", to: peerB.id, offer: { type: "offer" } }));
    await assert.rejects(nextMessage(peerB.ws, "offer"), /timed out/);

    const peerC = await connect("room-a", "C");
    peers.push(peerC);
    const updatedPeerList = await nextMessage(peerA.ws, "peer-list");
    assert.deepEqual(
      updatedPeerList.peers.map((peer) => peer.name).sort(),
      ["A", "C"]
    );
    peerA.ws.send(JSON.stringify({ type: "offer", to: peerC.id, offer: { type: "offer" } }));
    const routed = await nextMessage(peerC.ws, "offer");
    assert.equal(routed.type, "offer");
    assert.equal(routed.from, peerA.id);
  } finally {
    for (const peer of peers) peer.ws.close();
    server.kill();
  }
});
