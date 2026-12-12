// GlassMesh: Descubrimiento LAN + Vinculación segura por PIN (PC <-> Laptop) + Envío de archivos y control remoto
const crypto = require("crypto");
const dgram = require("dgram");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const DISCOVERY_PORT = 41234;
const PEER_TTL_MS = 32_000;
const PAIR_TTL_MS = 3 * 60 * 1000;

function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ""), "utf8");
  const bb = Buffer.from(String(b || ""), "utf8");
  if (!ba.length || ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function getLocalLanIp() {
  const nets = os.networkInterfaces();
  const list = [];
  for (const [name, addrs] of Object.entries(nets)) {
    if (!addrs) continue;
    const low = name.toLowerCase();
    if (/vethernet|wsl|docker|vmware|virtualbox|loopback|tailscale|zerotier|hamachi/.test(low)) continue;
    for (const a of addrs) {
      if (a.family !== "IPv4" || a.internal) continue;
      const prio = /wi-?fi|wlan|wireless/.test(low) ? 0 : a.address.startsWith("192.168.") ? 1 : 2;
      list.push({ ip: a.address, prio });
    }
  }
  list.sort((a, b) => a.prio - b.prio);
  return list[0]?.ip || "127.0.0.1";
}

function normalizePeersList(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const p of raw) {
    if (!p || !p.id || !p.ip || !p.token || seen.has(p.id)) continue;
    seen.add(p.id);
    out.push({
      id: String(p.id).slice(0, 48),
      name: String(p.name || p.hostname || "Otra PC").slice(0, 40),
      ip: String(p.ip).trim(),
      port: Number(p.port) || 8765,
      token: String(p.token),
      pairedAt: Number(p.pairedAt) || Date.now(),
    });
  }
  return out.slice(0, 12);
}

function httpJsonRequest(ip, port, reqPath, method = "GET", bodyObj = null, bearerToken = "", timeoutMs = 4500) {
  return new Promise((resolve) => {
    const payload = bodyObj != null ? JSON.stringify(bodyObj) : "";
    const headers = { Accept: "application/json" };
    if (payload) {
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = Buffer.byteLength(payload);
    }
    if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;
    const req = http.request(
      { hostname: ip, port: Number(port) || 8765, path: reqPath, method, headers, timeout: timeoutMs },
      (res) => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (c) => {
          if (raw.length < 1_500_000) raw += c;
        });
        res.on("end", () => {
          try {
            resolve({ status: res.statusCode || 0, data: JSON.parse(raw || "{}") });
          } catch {
            resolve({ status: res.statusCode || 0, data: null });
          }
        });
      },
    );
    req.on("error", () => resolve({ status: 0, data: null }));
    req.on("timeout", () => {
      req.destroy();
      resolve({ status: 0, data: null });
    });
    if (payload) req.write(payload);
    req.end();
  });
}

function createGlassMesh({ getConfig, saveMeshConfig, getServerPort, onPairingPinEvent }) {
  const hostName = os.hostname();
  const discovered = new Map(); // id -> { id, name, ip, port, lastSeen }
  let udpSock = null;
  let beaconTimer = null;
  let pendingIncoming = null; // { fromId, fromName, fromIp, fromPort, pin, challengeId, expiresAt, attemptsLeft }

  function ensureNodeId() {
    const cfg = getConfig?.() || {};
    const mesh = cfg.glassMesh && typeof cfg.glassMesh === "object" ? cfg.glassMesh : {};
    if (mesh.nodeId && typeof mesh.nodeId === "string") return mesh.nodeId;
    const nodeId = `pc_${crypto.randomBytes(6).toString("hex")}`;
    saveMeshConfig?.({ nodeId, peers: normalizePeersList(mesh.peers) });
    return nodeId;
  }

  function getPeers() {
    const cfg = getConfig?.() || {};
    const mesh = cfg.glassMesh && typeof cfg.glassMesh === "object" ? cfg.glassMesh : {};
    return normalizePeersList(mesh.peers);
  }

  function savePeers(nextPeers) {
    const nodeId = ensureNodeId();
    const cleaned = normalizePeersList(nextPeers);
    saveMeshConfig?.({ nodeId, peers: cleaned });
    return cleaned;
  }

  function upsertPeer(peer) {
    const cur = getPeers().filter((p) => p.id !== peer.id);
    return savePeers([peer, ...cur]);
  }

  function removePeer(peerId) {
    return savePeers(getPeers().filter((p) => p.id !== peerId));
  }

  function verifyIncomingPeerAuth(authHeader = "") {
    const m = String(authHeader || "").match(/^Bearer\s+([a-f0-9]{32,128})$/i);
    if (!m?.[1]) return null;
    const tok = m[1];
    return getPeers().find((p) => safeEqual(p.token, tok)) || null;
  }

  // --- Descubrimiento automático LAN vía UDP Broadcast ---
  function startDiscovery() {
    if (udpSock) return;
    const nodeId = ensureNodeId();
    try {
      const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
      sock.on("error", () => {
        // Puerto UDP ocupado en otra instancia local: ignora silenciosamente
      });
      sock.on("message", (msg, rinfo) => {
        try {
          const data = JSON.parse(msg.toString("utf8"));
          if (data?.app !== "GlassIsland" || !data.id || data.id === nodeId) return;
          discovered.set(data.id, {
            id: String(data.id).slice(0, 48),
            name: String(data.name || "Otra PC").slice(0, 40),
            ip: String(rinfo.address || data.ip || "").trim(),
            port: Number(data.port) || 8765,
            lastSeen: Date.now(),
          });
        } catch {
          // ignore
        }
      });
      sock.bind(DISCOVERY_PORT, () => {
        try {
          sock.setBroadcast(true);
        } catch {
          // ignore
        }
      });
      udpSock = sock;

      const sendBeacon = () => {
        const port = Number(getServerPort?.() || 0);
        if (!port || !udpSock) return;
        const packet = Buffer.from(
          JSON.stringify({
            app: "GlassIsland",
            id: nodeId,
            name: hostName,
            ip: getLocalLanIp(),
            port,
          }),
          "utf8",
        );
        try {
          udpSock.send(packet, 0, packet.length, DISCOVERY_PORT, "255.255.255.255");
        } catch {
          // ignore
        }
      };
      sendBeacon();
      beaconTimer = setInterval(sendBeacon, 8000);
    } catch {
      // ignore
    }
  }

  function stopDiscovery() {
    if (beaconTimer) {
      clearInterval(beaconTimer);
      beaconTimer = null;
    }
    if (udpSock) {
      try {
        udpSock.close();
      } catch {
        // ignore
      }
      udpSock = null;
    }
  }

  function getDiscoveredPeers() {
    const now = Date.now();
    const linkedIds = new Set(getPeers().map((p) => p.id));
    const out = [];
    for (const [id, item] of discovered.entries()) {
      if (now - item.lastSeen > PEER_TTL_MS) {
        discovered.delete(id);
        continue;
      }
      out.push({ ...item, paired: linkedIds.has(id) });
    }
    return out;
  }

  // --- Lado receptor: otra PC solicita vincularse -> generamos PIN de 6 dígitos ---
  function handleIncomingPairRequest(body, remoteIp) {
    const fromId = String(body?.fromId || "").trim().slice(0, 48);
    const fromName = String(body?.fromName || "Otra PC").trim().slice(0, 40);
    const fromPort = Number(body?.fromPort) || 8765;
    if (!fromId) return { ok: false, error: "missing_from_id" };
    const pin = String(crypto.randomInt(100000, 999999));
    const challengeId = crypto.randomBytes(12).toString("hex");
    pendingIncoming = {
      fromId,
      fromName,
      fromIp: remoteIp,
      fromPort,
      pin,
      challengeId,
      expiresAt: Date.now() + PAIR_TTL_MS,
      attemptsLeft: 3,
    };
    onPairingPinEvent?.({
      kind: "peer_pin_request",
      fromName,
      fromIp: remoteIp,
      pin,
      expiresAt: pendingIncoming.expiresAt,
    });
    return {
      ok: true,
      challengeId,
      targetId: ensureNodeId(),
      targetName: hostName,
      expiresInSec: Math.round(PAIR_TTL_MS / 1000),
    };
  }

  function handleIncomingPairConfirm(body, remoteIp) {
    if (!pendingIncoming || Date.now() >= pendingIncoming.expiresAt) {
      pendingIncoming = null;
      return { ok: false, expired: true, error: "PIN expirado. Solicita un nuevo código." };
    }
    const cid = String(body?.challengeId || "");
    const pin = String(body?.pin || "").replace(/\D/g, "");
    if (!safeEqual(cid, pendingIncoming.challengeId)) {
      return { ok: false, locked: true, error: "Solicitud inválida." };
    }
    if (!safeEqual(pin, pendingIncoming.pin)) {
      pendingIncoming.attemptsLeft = Math.max(0, pendingIncoming.attemptsLeft - 1);
      const left = pendingIncoming.attemptsLeft;
      if (left <= 0) {
        pendingIncoming = null;
        return { ok: false, locked: true, attemptsLeft: 0, error: "3 intentos fallidos. PIN destruido." };
      }
      return { ok: false, attemptsLeft: left, error: `PIN incorrecto. Quedan ${left} intento(s).` };
    }
    // PIN correcto: creamos token mutuo de 256 bits y destruimos el PIN
    const sharedToken = crypto.randomBytes(32).toString("hex");
    const peerInfo = {
      id: pendingIncoming.fromId,
      name: pendingIncoming.fromName,
      ip: pendingIncoming.fromIp || remoteIp,
      port: pendingIncoming.fromPort,
      token: sharedToken,
      pairedAt: Date.now(),
    };
    pendingIncoming = null;
    upsertPeer(peerInfo);
    onPairingPinEvent?.({ kind: "peer_paired", peerName: peerInfo.name, peerIp: peerInfo.ip });
    return {
      ok: true,
      token: sharedToken,
      peer: { id: ensureNodeId(), name: hostName, port: Number(getServerPort?.() || 8765) },
    };
  }

  // --- Lado emisor: iniciar y confirmar vinculación hacia otra PC ---
  async function requestPairWithPeer(ip, port = 8765) {
    const cleanIp = String(ip || "").trim();
    if (!cleanIp) return { ok: false, error: "missing_ip" };
    const r = await httpJsonRequest(cleanIp, port, "/api/peer/pair-request", "POST", {
      fromId: ensureNodeId(),
      fromName: hostName,
      fromPort: Number(getServerPort?.() || 8765),
    });
    if (!r.data?.ok) return { ok: false, error: r.data?.error || "No se pudo contactar con la otra PC" };
    return { ok: true, ip: cleanIp, port: Number(port) || 8765, ...r.data };
  }

  async function confirmPairWithPeer(ip, port, challengeId, pin) {
    const cleanIp = String(ip || "").trim();
    const r = await httpJsonRequest(cleanIp, port, "/api/peer/pair-confirm", "POST", {
      challengeId: String(challengeId || ""),
      pin: String(pin || "").replace(/\D/g, ""),
    });
    if (!r.data?.ok || !r.data.token || !r.data.peer?.id) {
      return { ok: false, ...(r.data || { error: "Error verificando PIN" }) };
    }
    const saved = upsertPeer({
      id: r.data.peer.id,
      name: r.data.peer.name || cleanIp,
      ip: cleanIp,
      port: Number(r.data.peer.port || port) || 8765,
      token: r.data.token,
      pairedAt: Date.now(),
    });
    return { ok: true, peer: saved[0], peers: saved };
  }

  // --- Operaciones remotas autenticadas PC <-> PC ---
  async function fetchPeerState(peerId) {
    const peer = getPeers().find((p) => p.id === peerId);
    if (!peer) return { ok: false, online: false, error: "peer_not_found" };
    const r = await httpJsonRequest(peer.ip, peer.port, "/api/peer/state", "GET", null, peer.token, 4000);
    if (r.status === 200 && r.data?.ok) {
      return { ...r.data, online: true, peerId: peer.id, peerName: peer.name };
    }
    return { ok: false, online: false, peerId: peer.id, peerName: peer.name, error: "offline" };
  }

  async function sendPeerAction(peerId, payload) {
    const peer = getPeers().find((p) => p.id === peerId);
    if (!peer) return { ok: false, error: "peer_not_found" };
    const r = await httpJsonRequest(peer.ip, peer.port, "/api/peer/action", "POST", payload, peer.token, 5000);
    return r.data || { ok: false, error: "peer_unreachable" };
  }

  async function sendClipToPeer(peerId, text) {
    const peer = getPeers().find((p) => p.id === peerId);
    if (!peer) return { ok: false, error: "peer_not_found" };
    const r = await httpJsonRequest(peer.ip, peer.port, "/api/peer/clip", "POST", { text: String(text || "") }, peer.token, 4000);
    return r.data || { ok: false };
  }

  function sendFileToPeer(peerId, filePath) {
    return new Promise((resolve) => {
      const peer = getPeers().find((p) => p.id === peerId);
      if (!peer || !filePath || !fs.existsSync(filePath)) return resolve({ ok: false, error: "invalid_file_or_peer" });
      const fileName = path.basename(filePath);
      const stat = fs.statSync(filePath);
      const req = http.request(
        {
          hostname: peer.ip,
          port: Number(peer.port) || 8765,
          path: `/api/peer/upload?name=${encodeURIComponent(fileName)}`,
          method: "POST",
          headers: {
            Authorization: `Bearer ${peer.token}`,
            "Content-Type": "application/octet-stream",
            "Content-Length": stat.size,
          },
          timeout: 30_000,
        },
        (res) => {
          let raw = "";
          res.setEncoding("utf8");
          res.on("data", (c) => {
            raw += c;
          });
          res.on("end", () => {
            try {
              resolve(JSON.parse(raw || '{"ok":false}'));
            } catch {
              resolve({ ok: res.statusCode >= 200 && res.statusCode < 300 });
            }
          });
        },
      );
      req.on("error", () => resolve({ ok: false, error: "peer_unreachable" }));
      req.on("timeout", () => {
        req.destroy();
        resolve({ ok: false, error: "timeout" });
      });
      fs.createReadStream(filePath).pipe(req);
    });
  }

  return {
    ensureNodeId,
    getPeers,
    removePeer,
    getDiscoveredPeers,
    startDiscovery,
    stopDiscovery,
    verifyIncomingPeerAuth,
    handleIncomingPairRequest,
    handleIncomingPairConfirm,
    requestPairWithPeer,
    confirmPairWithPeer,
    fetchPeerState,
    sendPeerAction,
    sendClipToPeer,
    sendFileToPeer,
  };
}

module.exports = { createGlassMesh };
