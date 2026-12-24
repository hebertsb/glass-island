// GlassDrop: servidor Wi-Fi local bidireccional (Laptop <-> Celular) sin apps externas ni internet
const { execFile } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

function getLocalLanIp() {
  const nets = os.networkInterfaces();
  const candidates = [];
  for (const [name, addrs] of Object.entries(nets)) {
    if (!addrs) continue;
    const low = name.toLowerCase();
    // Ignorar adaptadores virtuales (WSL, Hyper-V, Docker, VirtualBox, VMware, Loopback)
    if (/vethernet|wsl|docker|vmware|virtualbox|loopback|tailscale|zerotier|hamachi/.test(low)) {
      continue;
    }
    for (const a of addrs) {
      if (a.family !== "IPv4" || a.internal) continue;
      const priority = /wi-?fi|wlan|wireless/.test(low)
        ? 0
        : a.address.startsWith("192.168.")
          ? 1
          : a.address.startsWith("10.")
            ? 2
            : 3;
      candidates.push({ ip: a.address, priority });
    }
  }
  candidates.sort((a, b) => a.priority - b.priority);
  return candidates[0]?.ip || "127.0.0.1";
}

function buildMobileHtml(token) {
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1" />
<title>GlassDrop · Transferencia Wi-Fi</title>
<style>
  :root {
    --bg: #070b14;
    --card: rgba(15, 23, 42, 0.72);
    --border: rgba(148, 163, 184, 0.18);
    --accent: #38bdf8;
    --accent-2: #6366f1;
    --text: #f8fafc;
    --muted: #94a3b8;
  }
  * { box-sizing: border-box; font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; }
  body {
    margin: 0; min-height: 100vh; color: var(--text); padding: 20px 14px 40px;
    background:
      radial-gradient(ellipse at top, rgba(56, 189, 248, 0.16) 0%, transparent 55%),
      radial-gradient(ellipse at bottom right, rgba(99, 102, 241, 0.14) 0%, transparent 55%),
      var(--bg);
  }
  .wrap { max-width: 520px; margin: 0 auto; display: flex; flex-direction: column; gap: 14px; }
  .topbar {
    display: flex; align-items: center; justify-content: space-between;
    padding: 4px 2px;
  }
  .brand { display: flex; align-items: center; gap: 10px; }
  .brand-icon {
    width: 34px; height: 34px; border-radius: 10px; display: grid; place-items: center;
    background: linear-gradient(135deg, #38bdf8, #6366f1); color: #fff; font-weight: 800; font-size: 16px;
    box-shadow: 0 6px 18px rgba(56, 189, 248, 0.3);
  }
  .brand h1 { margin: 0; font-size: 18px; font-weight: 700; letter-spacing: -0.02em; }
  .brand p { margin: 1px 0 0; font-size: 11px; color: var(--muted); }
  .pill {
    font-size: 11px; padding: 5px 10px; border-radius: 999px; font-weight: 600;
    background: rgba(16, 185, 129, 0.14); border: 1px solid rgba(16, 185, 129, 0.38); color: #6ee7b7;
  }
  .card {
    background: var(--card); border: 1px solid var(--border);
    border-radius: 18px; padding: 16px; backdrop-filter: blur(20px);
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.32);
  }
  .section-title {
    margin: 0 0 12px; font-size: 11.5px; font-weight: 700; text-transform: uppercase;
    letter-spacing: 0.08em; color: var(--muted); display: flex; align-items: center; justify-content: space-between;
  }
  .dropzone {
    border: 1.5px dashed rgba(56, 189, 248, 0.45); border-radius: 14px;
    background: rgba(56, 189, 248, 0.06); padding: 16px 12px; text-align: center;
    transition: background 0.18s ease, border-color 0.18s ease, transform 0.15s ease;
  }
  .dropzone.over {
    background: rgba(56, 189, 248, 0.2); border-color: #38bdf8; transform: scale(1.01);
  }
  .drop-hint { font-size: 12.5px; color: #cbd5e1; margin-bottom: 12px; line-height: 1.4; }
  .btn-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .action-btn {
    display: inline-flex; align-items: center; justify-content: center; gap: 7px;
    padding: 12px 10px; border-radius: 12px; font-size: 13px; font-weight: 700;
    cursor: pointer; border: 1px solid rgba(255, 255, 255, 0.14); transition: transform 0.12s ease, opacity 0.15s;
    text-decoration: none;
  }
  .action-btn:active { transform: scale(0.97); }
  .action-btn--primary {
    background: linear-gradient(135deg, #38bdf8, #3b82f6); color: #041222; border: none;
  }
  .action-btn--secondary {
    background: rgba(255, 255, 255, 0.08); color: #f8fafc;
  }
  .prog-wrap {
    margin-top: 10px; height: 6px; border-radius: 999px; background: rgba(255,255,255,0.08);
    overflow: hidden; display: none;
  }
  .prog-bar { height: 100%; width: 0%; background: linear-gradient(90deg, #38bdf8, #818cf8); transition: width 0.12s linear; }
  .status { margin-top: 8px; font-size: 12px; color: #7dd3fc; min-height: 16px; }
  .list { display: flex; flex-direction: column; gap: 8px; }
  .row {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    background: rgba(2, 6, 23, 0.55); border: 1px solid rgba(148, 163, 184, 0.15);
    border-radius: 12px; padding: 10px 12px;
  }
  .row-left { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .ext-badge {
    width: 34px; height: 34px; border-radius: 9px; display: grid; place-items: center; flex-shrink: 0;
    background: rgba(56, 189, 248, 0.14); border: 1px solid rgba(56, 189, 248, 0.3);
    font-size: 10px; font-weight: 800; color: #7dd3fc; letter-spacing: 0.04em;
  }
  .fname { font-size: 13px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .fsize { font-size: 11px; color: var(--muted); margin-top: 2px; }
  .dl-btn {
    text-decoration: none; background: #f8fafc; color: #0f172a; font-weight: 700;
    font-size: 12px; padding: 8px 13px; border-radius: 10px; flex-shrink: 0;
  }
  .clip-row { display: flex; gap: 8px; }
  .clip-input {
    flex: 1; background: rgba(2, 6, 23, 0.65); border: 1px solid rgba(148, 163, 184, 0.22);
    border-radius: 11px; padding: 10px 12px; color: #fff; font-size: 13px; outline: none;
  }
  .clip-input:focus { border-color: var(--accent); }
  .clip-btn {
    background: linear-gradient(135deg, #38bdf8, #3b82f6); color: #041222; border: none;
    border-radius: 11px; padding: 0 16px; font-weight: 700; font-size: 13px; cursor: pointer;
  }
  .empty { font-size: 12.5px; color: var(--muted); text-align: center; padding: 14px 4px; }
</style>
</head>
<body>
<div class="wrap">
  <header class="topbar">
    <div class="brand">
      <div class="brand-icon">G</div>
      <div>
        <h1>GlassDrop</h1>
        <p>Transferencia local segura · GlassIsland</p>
      </div>
    </div>
    <div style="display:flex;align-items:center;gap:6px">
      <a href="/deck?t=${token}" style="text-decoration:none;font-size:11px;padding:6px 10px;border-radius:999px;font-weight:700;background:linear-gradient(135deg,#38bdf8,#6366f1);color:#041222">🎛️ GlassDeck</a>
      <span class="pill">● Red local</span>
    </div>
  </header>

  <section class="card">
    <div class="section-title">
      <span>Enviar a tu Laptop</span>
      <span style="font-size:10.5px;font-weight:500;text-transform:none">Sin pérdida de calidad</span>
    </div>
    <div id="dropzone" class="dropzone">
      <div class="drop-hint">
        Arrastra y suelta fotos o archivos aquí (pantalla dividida), o elige directamente desde tu galería o carpetas:
      </div>
      <div class="btn-grid">
        <label class="action-btn action-btn--primary">
          <span>🖼️ Galería / Fotos</span>
          <input id="galleryInput" type="file" accept="image/*,video/*" multiple style="display:none" />
        </label>
        <label class="action-btn action-btn--secondary">
          <span>📁 Archivos</span>
          <input id="fileInput" type="file" multiple style="display:none" />
        </label>
      </div>
    </div>
    <div id="progWrap" class="prog-wrap"><div id="progBar" class="prog-bar"></div></div>
    <div id="upStatus" class="status"></div>
  </section>

  <section class="card">
    <div class="section-title">
      <span>Estante de tu Laptop</span>
      <span id="fileCount" style="color:#7dd3fc">0</span>
    </div>
    <div id="fileList" class="list"><div class="empty">Cargando archivos…</div></div>
  </section>

  <section class="card">
    <div class="section-title"><span>Portapapeles instantáneo (Ctrl+V)</span></div>
    <div class="clip-row">
      <input id="clipInput" class="clip-input" placeholder="Pega un enlace o texto para enviarlo a tu PC…" />
      <button id="clipBtn" class="clip-btn" type="button">Enviar</button>
    </div>
    <div id="clipStatus" class="status"></div>
  </section>
</div>
<script>
const TOKEN = ${JSON.stringify(token)};
const dropzone = document.getElementById("dropzone");
const galleryInput = document.getElementById("galleryInput");
const fileInput = document.getElementById("fileInput");
const progWrap = document.getElementById("progWrap");
const progBar = document.getElementById("progBar");
const upStatus = document.getElementById("upStatus");
const fileList = document.getElementById("fileList");
const fileCount = document.getElementById("fileCount");
const clipInput = document.getElementById("clipInput");
const clipBtn = document.getElementById("clipBtn");
const clipStatus = document.getElementById("clipStatus");

function fmtSize(b) {
  if (!b) return "0 B";
  if (b < 1024) return b + " B";
  if (b < 1024 * 1024) return (b / 1024).toFixed(1) + " KB";
  return (b / (1024 * 1024)).toFixed(1) + " MB";
}

function extLabel(name) {
  const m = String(name || "").match(/\.([a-z0-9]{1,5})$/i);
  return m ? m[1].toUpperCase() : "FILE";
}

let dropDead = false;
let dropErrs = 0;

function lockDropScreen(msg) {
  if (dropDead) return;
  dropDead = true;
  document.body.innerHTML =
    '<div style="min-height:100vh;display:grid;place-items:center;padding:20px;text-align:center">' +
    '<div style="max-width:360px;background:rgba(15,23,42,.92);border:1px solid rgba(251,113,133,.45);border-radius:20px;padding:24px 20px">' +
    '<div style="font-size:34px;margin-bottom:8px">🔒</div>' +
    '<h2 style="margin:0 0 8px;font-size:17px">Sesión finalizada</h2>' +
    '<p style="margin:0;font-size:13px;color:#94a3b8;line-height:1.5">' + msg + '</p>' +
    '</div></div>';
}

async function loadFiles() {
  if (dropDead) return;
  try {
    const res = await fetch("/api/files?t=" + encodeURIComponent(TOKEN) + "&_=" + Date.now(), { cache: "no-store" });
    if (res.status === 401 || res.status === 403) {
      lockDropScreen("GlassIsland se reinició o revocó tu sesión. Escanea un nuevo QR + PIN en tu laptop.");
      return;
    }
    if (!res.ok) throw new Error("http");
    dropErrs = 0;
    const data = await res.json();
    const files = Array.isArray(data.files) ? data.files : [];
    fileCount.textContent = String(files.length);
    if (files.length === 0) {
      fileList.innerHTML = '<div class="empty">Arrastra archivos al Estante en GlassIsland y aparecerán aquí al instante.</div>';
      return;
    }
    fileList.innerHTML = files.map((f, i) =>
      '<div class="row"><div class="row-left"><div class="ext-badge">' + extLabel(f.name) +
      '</div><div style="min-width:0"><div class="fname">' + f.name.replace(/</g, "&lt;") +
      '</div><div class="fsize">' + fmtSize(f.size_bytes) +
      '</div></div></div><a class="dl-btn" href="/api/download?idx=' + i + '&t=' + encodeURIComponent(TOKEN) + '">Descargar</a></div>'
    ).join("");
  } catch {
    dropErrs += 1;
    if (dropErrs >= 2) {
      lockDropScreen("Se perdió la conexión con GlassIsland. Escanea un nuevo QR + PIN desde tu laptop.");
    } else {
      fileList.innerHTML = '<div class="empty">Verificando conexión con tu laptop…</div>';
    }
  }
}

function uploadSingle(file, idx, total) {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/upload?t=" + encodeURIComponent(TOKEN) + "&name=" + encodeURIComponent(file.name));
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) {
        const pct = Math.round(((idx + ev.loaded / ev.total) / total) * 100);
        progBar.style.width = pct + "%";
        upStatus.textContent = "Enviando (" + (idx + 1) + "/" + total + ") · " + pct + "% — " + file.name;
      }
    };
    xhr.onload = () => resolve(xhr.status >= 200 && xhr.status < 300);
    xhr.onerror = () => resolve(false);
    xhr.send(file);
  });
}

async function handleFiles(fileListObj) {
  const files = Array.from(fileListObj || []);
  if (!files.length) return;
  progWrap.style.display = "block";
  progBar.style.width = "4%";
  let okCount = 0;
  for (let i = 0; i < files.length; i++) {
    const ok = await uploadSingle(files[i], i, files.length);
    if (ok) okCount++;
  }
  progBar.style.width = "100%";
  upStatus.textContent = "✓ " + okCount + " archivo(s) enviados a tu Laptop (Descargas/GlassDrop).";
  setTimeout(() => { progWrap.style.display = "none"; progBar.style.width = "0%"; }, 1800);
  galleryInput.value = "";
  fileInput.value = "";
  loadFiles();
}

galleryInput.addEventListener("change", () => handleFiles(galleryInput.files));
fileInput.addEventListener("change", () => handleFiles(fileInput.files));

["dragenter", "dragover"].forEach((ev) => {
  dropzone.addEventListener(ev, (e) => { e.preventDefault(); e.stopPropagation(); dropzone.classList.add("over"); });
});
["dragleave", "drop"].forEach((ev) => {
  dropzone.addEventListener(ev, (e) => { e.preventDefault(); e.stopPropagation(); dropzone.classList.remove("over"); });
});
dropzone.addEventListener("drop", (e) => {
  if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
    handleFiles(e.dataTransfer.files);
  }
});

window.addEventListener("paste", (e) => {
  const items = e.clipboardData && e.clipboardData.files;
  if (items && items.length) handleFiles(items);
});

clipBtn.addEventListener("click", async () => {
  const text = clipInput.value.trim();
  if (!text) return;
  try {
    const res = await fetch("/api/clip?t=" + encodeURIComponent(TOKEN), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    });
    if (res.ok) {
      clipStatus.textContent = "✓ Copiado al portapapeles (Ctrl+V) de tu Laptop.";
      clipInput.value = "";
    }
  } catch {
    clipStatus.textContent = "Error al enviar.";
  }
});

loadFiles();
setInterval(loadFiles, 3000);
</script>
</body>
</html>`;
}

function getCategoryFolder(filename) {
  const ext = path.extname(String(filename || "")).toLowerCase();
  if (/^\.(jpg|jpeg|png|webp|gif|heic|heif|bmp|svg|avif|ico)$/.test(ext)) return "Imagenes";
  if (/^\.(mp4|mov|mkv|avi|webm|3gp|m4v)$/.test(ext)) return "Videos";
  if (/^\.(pdf|doc|docx|xls|xlsx|ppt|pptx|txt|md|csv|rtf|odt)$/.test(ext)) return "Documentos";
  if (/^\.(mp3|wav|m4a|ogg|flac|aac|opus)$/.test(ext)) return "Audio";
  if (/^\.(zip|rar|7z|tar|gz|bz2)$/.test(ext)) return "Comprimidos";
  if (/^\.(apk|exe|msi|py|js|ts|tsx|jsx|json|html|css|java|cpp|c|cs|sql|sh|ps1)$/.test(ext)) {
    return "Apps_y_Codigo";
  }
  return "Otros";
}

function detectDeviceLabel(ua = "") {
  const s = String(ua || "");
  if (/iPhone/i.test(s)) return "iPhone";
  if (/iPad/i.test(s)) return "iPad";
  const androidModel = s.match(/Android [^;]+;\s*([^)]+)\)/i);
  if (androidModel?.[1]) {
    const clean = androidModel[1].replace(/Build\/.*$/i, "").trim();
    if (clean && clean !== "K") return clean.slice(0, 28);
  }
  if (/Android/i.test(s)) return "Celular Android";
  return "Dispositivo Wi-Fi";
}

function isPrivateLanAddress(rawIp = "") {
  const ip = String(rawIp || "").replace(/^::ffff:/i, "").trim();
  if (!ip || ip === "::1" || ip.startsWith("127.")) return true;
  if (ip.startsWith("192.168.") || ip.startsWith("10.")) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip)) return true; // Tailscale CGNAT
  return false;
}

function safeEqualStr(a, b) {
  const ba = Buffer.from(String(a || ""), "utf8");
  const bb = Buffer.from(String(b || ""), "utf8");
  if (ba.length !== bb.length || ba.length === 0) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function parseCookies(cookieHeader = "") {
  const out = {};
  for (const part of String(cookieHeader || "").split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function buildPinGateHtml({ pairToken, nextPath, attemptsLeft, expiresInSec }) {
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no" />
<title>GlassIsland · Verificación PIN</title>
<style>
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; font-family: "Inter", system-ui, -apple-system, sans-serif; }
  html, body {
    margin: 0; min-height: 100%; background: #07090f; color: #f1f5f9;
    display: flex; align-items: center; justify-content: center; padding: 18px;
    background-image: radial-gradient(65% 55% at 50% 0%, rgba(56, 189, 248, 0.16), transparent 70%);
  }
  .box {
    width: 100%; max-width: 360px; background: rgba(15, 23, 42, 0.88);
    border: 1px solid rgba(148, 163, 184, 0.22); border-radius: 24px; padding: 22px 20px;
    box-shadow: 0 20px 50px rgba(0, 0, 0, 0.55); text-align: center;
  }
  .shield {
    width: 48px; height: 48px; border-radius: 14px; margin: 0 auto 10px; display: grid; place-items: center;
    background: linear-gradient(135deg, rgba(56,189,248,.22), rgba(99,102,241,.24));
    border: 1px solid rgba(56,189,248,.45); font-size: 22px;
  }
  h1 { margin: 0; font-size: 18px; font-weight: 800; }
  .sub { margin: 6px 0 16px; font-size: 12.5px; color: #94a3b8; line-height: 1.45; }
  .dots { display: flex; justify-content: center; gap: 10px; margin-bottom: 14px; }
  .dot {
    width: 38px; height: 46px; border-radius: 12px; border: 1.5px solid rgba(148,163,184,.28);
    background: rgba(2, 6, 23, 0.72); display: grid; place-items: center;
    font-size: 20px; font-weight: 800; color: #38bdf8; transition: border-color .15s, transform .12s;
  }
  .dot.filled { border-color: #38bdf8; transform: scale(1.04); }
  .dots.shake { animation: shk .34s ease; }
  @keyframes shk { 0%,100%{transform:translateX(0)} 25%{transform:translateX(-8px)} 75%{transform:translateX(8px)} }
  .msg { min-height: 20px; font-size: 12.5px; font-weight: 600; color: #fb7185; margin-bottom: 14px; }
  .msg.ok { color: #34d399; }
  .pad { display: grid; grid-template-columns: repeat(3, 1fr); gap: 9px; }
  .key {
    height: 54px; border-radius: 14px; border: 1px solid rgba(255,255,255,.1);
    background: rgba(255,255,255,.06); color: #f8fafc; font-size: 20px; font-weight: 700;
    cursor: pointer; transition: transform .1s, background .14s;
  }
  .key:active { transform: scale(.93); background: rgba(56,189,248,.22); }
  .key.fn { font-size: 14px; color: #94a3b8; }
  .key.go { background: linear-gradient(135deg, #38bdf8, #6366f1); color: #041222; border: none; font-size: 15px; font-weight: 800; }
  .meta { margin-top: 14px; font-size: 11px; color: #64748b; }
</style>
</head>
<body>
  <div class="box">
    <div class="shield">🔒</div>
    <h1>Verificación de Seguridad</h1>
    <div class="sub">Ingresa el PIN de 6 dígitos que aparece en tu laptop (<b>GlassIsland</b>). El código se destruye tras verificarse.</div>
    <div class="dots" id="dots">
      <div class="dot"></div><div class="dot"></div><div class="dot"></div>
      <div class="dot"></div><div class="dot"></div><div class="dot"></div>
    </div>
    <div class="msg" id="msg"></div>
    <div class="pad" id="pad">
      <button class="key" data-k="1">1</button><button class="key" data-k="2">2</button><button class="key" data-k="3">3</button>
      <button class="key" data-k="4">4</button><button class="key" data-k="5">5</button><button class="key" data-k="6">6</button>
      <button class="key" data-k="7">7</button><button class="key" data-k="8">8</button><button class="key" data-k="9">9</button>
      <button class="key fn" data-k="clr">Borrar</button><button class="key" data-k="0">0</button><button class="key fn" data-k="del">⌫</button>
    </div>
    <div class="meta" id="meta">Intentos restantes: ${attemptsLeft} · Expira en <span id="ttl">${expiresInSec}</span>s</div>
  </div>
<script>
const PAIR = ${JSON.stringify(pairToken)};
const NEXT = ${JSON.stringify(nextPath)};
let pin = "";
let locked = false;
let ttl = ${Math.max(1, Number(expiresInSec) || 180)};

const dotsEl = document.getElementById("dots");
const dotNodes = Array.from(dotsEl.children);
const msgEl = document.getElementById("msg");
const metaEl = document.getElementById("meta");
const ttlEl = document.getElementById("ttl");

setInterval(() => {
  if (locked) return;
  ttl = Math.max(0, ttl - 1);
  if (ttlEl) ttlEl.textContent = String(ttl);
  if (ttl === 0) {
    locked = true;
    msgEl.textContent = "🔒 QR expirado. Genera y escanea uno nuevo en tu laptop.";
    document.getElementById("pad").style.opacity = "0.35";
  }
}, 1000);

function renderDots() {
  dotNodes.forEach((n, i) => {
    n.textContent = pin[i] ? "•" : "";
    n.classList.toggle("filled", Boolean(pin[i]));
  });
}

async function verifyPin() {
  if (locked || pin.length !== 6) return;
  locked = true;
  msgEl.className = "msg ok";
  msgEl.textContent = "Verificando...";
  try {
    const r = await fetch("/api/pair/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pairToken: PAIR, pin, next: NEXT }),
    });
    const d = await r.json();
    if (r.ok && d.ok) {
      msgEl.className = "msg ok";
      msgEl.textContent = "✓ Dispositivo autorizado. Entrando...";
      window.location.replace(d.redirect || NEXT || "/deck");
      return;
    }
    pin = "";
    renderDots();
    dotsEl.classList.remove("shake");
    void dotsEl.offsetWidth;
    dotsEl.classList.add("shake");
    msgEl.className = "msg";
    if (d.locked || d.expired) {
      locked = true;
      msgEl.textContent = d.message || "🔒 QR invalidado. Escanea un nuevo QR en tu laptop.";
      metaEl.textContent = "Código bloqueado por seguridad";
      document.getElementById("pad").style.opacity = "0.35";
      return;
    }
    msgEl.textContent = d.message || "PIN incorrecto";
    if (typeof d.attemptsLeft === "number") {
      metaEl.innerHTML = 'Intentos restantes: ' + d.attemptsLeft + ' · Expira en <span id="ttl">' + ttl + '</span>s';
    }
    setTimeout(() => { locked = false; }, 900);
  } catch {
    msgEl.className = "msg";
    msgEl.textContent = "Error de conexión con tu laptop";
    setTimeout(() => { locked = false; }, 900);
  }
}

document.getElementById("pad").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-k]");
  if (!btn || locked) return;
  const k = btn.getAttribute("data-k");
  if (k === "clr") { pin = ""; renderDots(); return; }
  if (k === "del") { pin = pin.slice(0, -1); renderDots(); return; }
  if (/^[0-9]$/.test(k) && pin.length < 6) {
    pin += k;
    renderDots();
    if (pin.length === 6) verifyPin();
  }
});
</script>
</body>
</html>`;
}

function buildBlockedHtml(reason = "Escanea un nuevo código QR en GlassIsland para conectarte.") {
  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Acceso restringido · GlassIsland</title>
<style>
  body { margin:0; min-height:100vh; display:grid; place-items:center; padding:20px; background:#07090f; color:#f1f5f9; font-family:system-ui,sans-serif; }
  .c { max-width:360px; background:rgba(15,23,42,.9); border:1px solid rgba(251,113,133,.38); border-radius:20px; padding:24px 20px; text-align:center; }
  h2 { margin:8px 0 8px; font-size:17px; }
  p { margin:0; font-size:13px; color:#94a3b8; line-height:1.5; }
</style></head>
<body><div class="c"><div style="font-size:32px">🔒</div><h2>Sesión no autorizada</h2><p>${String(reason).replace(/</g, "&lt;")}</p></div></body></html>`;
}

function createGlassDropServer({ getShelfFiles, onFileReceived, onClipReceived, onDeviceConnected, onSecurityEvent, glassDeck, glassMesh }) {
  let server = null;
  let pairToken = "";
  let pairPin = "";
  let pairExpiresAt = 0;
  let pairAttemptsLeft = 3;
  let pairActive = false;
  const sessions = new Map(); // sessionId -> { apiToken, ip, ua, device, createdAt }
  let port = 8765;
  let ip = "127.0.0.1";
  let lastDevice = "";
  const downloadDir = path.join(os.homedir(), "Downloads", "GlassDrop");
  let quickAccessPinned = false;
  const PAIR_TTL_MS = 3 * 60 * 1000; // 3 minutos para completar emparejamiento QR + PIN

  function generateFreshPairing() {
    pairToken = crypto.randomBytes(16).toString("hex");
    pairPin = String(crypto.randomInt(100000, 999999));
    pairExpiresAt = Date.now() + PAIR_TTL_MS;
    pairAttemptsLeft = 3;
    pairActive = true;
  }

  function invalidatePairing() {
    pairToken = "";
    pairPin = "";
    pairExpiresAt = 0;
    pairAttemptsLeft = 0;
    pairActive = false;
  }

  function getClientIp(req) {
    return String(req.socket?.remoteAddress || "").replace(/^::ffff:/i, "").trim();
  }

  function getValidSession(req, reqToken = "") {
    const cookies = parseCookies(req.headers.cookie || "");
    const sid = cookies.gd_sess || "";
    if (!sid || !sessions.has(sid)) return null;
    const sess = sessions.get(sid);
    const clientIp = getClientIp(req);
    const clientUa = String(req.headers["user-agent"] || "").slice(0, 180);
    if (sess.ip !== clientIp || sess.ua !== clientUa) return null;
    if (reqToken && !safeEqualStr(reqToken, sess.apiToken)) return null;
    return sess;
  }

  /**
   * Mantiene `Downloads\GlassDrop` siempre en la primera fila de Descargas ("Hoy"):
   * Windows no actualiza la fecha de la carpeta padre cuando se guarda un archivo
   * en una subcarpeta (`Imagenes/`, `Documentos/`, etc.), así que actualizamos su
   * `mtime` al arrancar, al recibir archivos y al abrirla.
   */
  function touchDownloadDir() {
    try {
      fs.mkdirSync(downloadDir, { recursive: true });
      try {
        const now = new Date();
        fs.utimesSync(downloadDir, now, now);
      } catch {
        // En Windows, si el Explorador tiene abierta la carpeta, `utimesSync`
        // puede dar EBUSY; crear y borrar un marcador efímero dentro actualiza
        // la fecha de modificación de `GlassDrop` al instante sin errores.
        const marker = path.join(downloadDir, `.glassdrop_top_${Date.now()}.tmp`);
        fs.writeFileSync(marker, "");
        fs.unlinkSync(marker);
      }
    } catch {
      // ignore
    }
  }

  /**
   * Ancla `Downloads\GlassDrop` al Acceso Rápido (barra lateral del Explorador de
   * Windows) una sola vez de forma silenciosa para tenerla siempre a 1 clic.
   */
  function ensurePinnedToQuickAccess() {
    if (quickAccessPinned || process.platform !== "win32") return;
    quickAccessPinned = true;
    try {
      touchDownloadDir();
      const psScript = [
        "$p = $env:GLASSDROP_DIR;",
        "$shell = New-Object -ComObject Shell.Application;",
        "$qa = $shell.Namespace('shell:::{679f85cb-0220-4080-b29b-5540cc05aab6}');",
        "$exists = $false;",
        "if ($qa) { foreach ($i in $qa.Items()) { if ($i.Path -ieq $p) { $exists = $true; break } } };",
        "if (-not $exists) { $ns = $shell.Namespace($p); if ($ns) { $ns.Self.InvokeVerb('pintohome') } }",
      ].join(" ");
      execFile(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", psScript],
        { env: { ...process.env, GLASSDROP_DIR: downloadDir }, windowsHide: true, timeout: 8000 },
        () => {},
      );
    } catch {
      // ignore
    }
  }

  // Al iniciar Glass Island, refresca la fecha de GlassDrop y asegúrala en Acceso rápido
  touchDownloadDir();
  ensurePinnedToQuickAccess();

  function stop() {
    invalidatePairing();
    sessions.clear();
    lastDevice = "";
    if (server) {
      try {
        server.close();
      } catch {
        // ignore
      }
      server = null;
    }
    return { running: false };
  }

  function buildPublicUrl() {
    return `http://${ip}:${port}/go/${pairToken}`;
  }

  function buildDeckUrl() {
    return `http://${ip}:${port}/deck?p=${pairToken}`;
  }

  function buildStatusPayload() {
    return {
      running: Boolean(server),
      url: pairActive ? buildPublicUrl() : "",
      deckUrl: pairActive ? buildDeckUrl() : "",
      ip,
      port,
      pin: pairActive ? pairPin : "",
      expiresAt: pairActive ? pairExpiresAt : 0,
      pairActive,
    };
  }

  function rotatePairing() {
    ip = getLocalLanIp();
    generateFreshPairing();
    return buildStatusPayload();
  }

  function start() {
    touchDownloadDir();
    ensurePinnedToQuickAccess();
    ip = getLocalLanIp();
    if (server) {
      if (!pairActive || Date.now() >= pairExpiresAt) {
        generateFreshPairing();
      }
      return Promise.resolve(buildStatusPayload());
    }
    generateFreshPairing();

    return new Promise((resolve) => {
      const srv = http.createServer((req, res) => {
        try {
          const clientIp = getClientIp(req);
          if (!isPrivateLanAddress(clientIp)) {
            res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
            res.end("Solo conexiones de red local permitidas.");
            return;
          }

          const parsed = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
          const pathPairMatch = parsed.pathname.match(/^\/go\/([a-f0-9]+)$/i);
          const suppliedPair = parsed.searchParams.get("p") || pathPairMatch?.[1] || "";
          const suppliedApiToken = parsed.searchParams.get("t") || "";

          // --- Endpoints Multi-PC (GlassMesh: PC <-> Laptop con vinculación por PIN + Bearer token 256-bit) ---
          if (parsed.pathname.startsWith("/api/peer/") && glassMesh) {
            if (req.method === "POST" && (parsed.pathname === "/api/peer/pair-request" || parsed.pathname === "/api/peer/pair-confirm")) {
              let body = "";
              req.setEncoding("utf8");
              req.on("data", (c) => {
                if (body.length < 8192) body += c;
              });
              req.on("end", () => {
                try {
                  const parsedBody = JSON.parse(body || "{}");
                  const out =
                    parsed.pathname === "/api/peer/pair-request"
                      ? glassMesh.handleIncomingPairRequest(parsedBody, clientIp)
                      : glassMesh.handleIncomingPairConfirm(parsedBody, clientIp);
                  res.writeHead(out.ok ? 200 : 403, {
                    "Content-Type": "application/json; charset=utf-8",
                    "Cache-Control": "no-store",
                  });
                  res.end(JSON.stringify(out));
                } catch {
                  res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
                  res.end(JSON.stringify({ ok: false, error: "bad_request" }));
                }
              });
              return;
            }

            const peerAuth = glassMesh.verifyIncomingPeerAuth(req.headers.authorization || "");
            if (!peerAuth) {
              res.writeHead(403, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
              res.end(JSON.stringify({ ok: false, error: "peer_unauthorized" }));
              return;
            }

            if (req.method === "GET" && parsed.pathname === "/api/peer/state" && glassDeck) {
              glassDeck
                .buildState("laptop", "")
                .then((payload) => {
                  res.writeHead(200, {
                    "Content-Type": "application/json; charset=utf-8",
                    "Cache-Control": "no-store",
                  });
                  res.end(JSON.stringify(payload));
                })
                .catch(() => {
                  res.writeHead(500);
                  res.end(JSON.stringify({ ok: false }));
                });
              return;
            }

            if (req.method === "POST" && parsed.pathname === "/api/peer/action" && glassDeck) {
              let body = "";
              req.setEncoding("utf8");
              req.on("data", (c) => {
                if (body.length < 500_000) body += c;
              });
              req.on("end", () => {
                try {
                  const parsedBody = JSON.parse(body || "{}");
                  glassDeck
                    .handleAction(parsedBody)
                    .then((out) => {
                      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
                      res.end(JSON.stringify(out));
                    })
                    .catch(() => {
                      res.writeHead(500);
                      res.end(JSON.stringify({ ok: false }));
                    });
                } catch {
                  res.writeHead(400);
                  res.end(JSON.stringify({ ok: false }));
                }
              });
              return;
            }

            if (req.method === "POST" && parsed.pathname === "/api/peer/clip") {
              let body = "";
              req.setEncoding("utf8");
              req.on("data", (c) => {
                if (body.length < 200_000) body += c;
              });
              req.on("end", () => {
                try {
                  const { text } = JSON.parse(body || "{}");
                  if (typeof text === "string" && text.trim()) {
                    onClipReceived?.(text.trim(), peerAuth.name);
                  }
                  res.writeHead(200, { "Content-Type": "application/json" });
                  res.end(JSON.stringify({ ok: true }));
                } catch {
                  res.writeHead(400);
                  res.end(JSON.stringify({ ok: false }));
                }
              });
              return;
            }

            if (req.method === "POST" && parsed.pathname === "/api/peer/upload") {
              const rawName = parsed.searchParams.get("name") || `archivo_${Date.now()}`;
              const rawBase = path.basename(rawName).replace(/[<>:"/\\|?*\x00-\x1f]+/g, "_");
              const rawExt = path.extname(rawBase).slice(0, 16);
              const rawStem = path.basename(rawBase, rawExt).slice(0, Math.max(1, 130 - rawExt.length));
              const safeBase = (rawStem + rawExt) || `archivo_${Date.now()}`;
              const category = getCategoryFolder(safeBase);
              const categoryDir = path.join(downloadDir, category);
              fs.mkdirSync(categoryDir, { recursive: true });
              let dest = path.join(categoryDir, safeBase);
              if (fs.existsSync(dest)) {
                const ext = path.extname(safeBase);
                const stem = path.basename(safeBase, ext);
                dest = path.join(categoryDir, `${stem}_${Date.now().toString().slice(-4)}${ext}`);
              }
              const ws = fs.createWriteStream(dest);
              let totalBytes = 0;
              req.on("data", (chunk) => {
                totalBytes += chunk.length;
              });
              req.pipe(ws);
              ws.on("finish", () => {
                touchDownloadDir();
                const finalName = path.basename(dest);
                onFileReceived?.({
                  path: dest,
                  name: finalName,
                  size_bytes: totalBytes,
                  category,
                  folder: categoryDir,
                  fromPeer: peerAuth.name,
                });
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ ok: true, name: finalName, size_bytes: totalBytes, category }));
              });
              ws.on("error", () => {
                res.writeHead(500);
                res.end(JSON.stringify({ ok: false }));
              });
              return;
            }

            res.writeHead(404);
            res.end("Not found");
            return;
          }

          // Endpoint de verificación de PIN (único endpoint accesible antes de tener sesión)
          if (req.method === "POST" && parsed.pathname === "/api/pair/verify") {
            let body = "";
            req.setEncoding("utf8");
            req.on("data", (c) => {
              if (body.length < 4096) body += c;
            });
            req.on("end", () => {
              const dev = detectDeviceLabel(req.headers["user-agent"]);
              try {
                const payload = JSON.parse(body || "{}");
                const pTok = String(payload.pairToken || "").trim();
                const pPin = String(payload.pin || "").replace(/\D/g, "");
                const nextDest = payload.next === "/go" ? "/go" : "/deck";

                if (!pairActive || !pairToken || Date.now() >= pairExpiresAt) {
                  invalidatePairing();
                  onSecurityEvent?.({ kind: "pin_expired", device: dev, ip: clientIp });
                  res.writeHead(403, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
                  res.end(JSON.stringify({ ok: false, expired: true, message: "🔒 El QR expiró. Genera y escanea uno nuevo en tu laptop." }));
                  return;
                }

                if (!safeEqualStr(pTok, pairToken)) {
                  res.writeHead(403, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
                  res.end(JSON.stringify({ ok: false, locked: true, message: "🔒 Código QR inválido. Escanea el QR actual en tu laptop." }));
                  return;
                }

                if (!safeEqualStr(pPin, pairPin)) {
                  pairAttemptsLeft = Math.max(0, pairAttemptsLeft - 1);
                  if (pairAttemptsLeft <= 0) {
                    invalidatePairing();
                    onSecurityEvent?.({ kind: "pin_locked", device: dev, ip: clientIp });
                    res.writeHead(403, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
                    res.end(JSON.stringify({
                      ok: false,
                      locked: true,
                      attemptsLeft: 0,
                      message: "🔒 3 intentos fallidos. El QR y PIN fueron destruidos; escanea uno nuevo en tu laptop.",
                    }));
                    return;
                  }
                  onSecurityEvent?.({ kind: "pin_failed", device: dev, ip: clientIp, attemptsLeft: pairAttemptsLeft });
                  res.writeHead(401, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
                  res.end(JSON.stringify({
                    ok: false,
                    attemptsLeft: pairAttemptsLeft,
                    message: `PIN incorrecto. Te quedan ${pairAttemptsLeft} intento(s).`,
                  }));
                  return;
                }

                // PIN CORRECTO: destruye QR y PIN de un solo uso y emite sesión HttpOnly exclusiva para este celular
                invalidatePairing();
                const sid = crypto.randomBytes(32).toString("hex");
                const apiToken = crypto.randomBytes(16).toString("hex");
                const ua = String(req.headers["user-agent"] || "").slice(0, 180);
                sessions.set(sid, { apiToken, ip: clientIp, ua, device: dev, createdAt: Date.now() });
                lastDevice = dev;
                onDeviceConnected?.(dev);
                onSecurityEvent?.({ kind: "paired", device: dev, ip: clientIp });

                res.writeHead(200, {
                  "Content-Type": "application/json; charset=utf-8",
                  "Cache-Control": "no-store",
                  "Set-Cookie": `gd_sess=${sid}; HttpOnly; SameSite=Strict; Path=/`,
                });
                res.end(JSON.stringify({ ok: true, redirect: nextDest }));
              } catch {
                res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
                res.end(JSON.stringify({ ok: false, message: "Solicitud inválida" }));
              }
            });
            return;
          }

          // Verificar si el dispositivo ya tiene una sesión HttpOnly autorizada
          const sess = getValidSession(req, parsed.pathname.startsWith("/api/") ? suppliedApiToken : "");

          // Si es entrada por página (/deck, /go, /go/:pairToken, /) sin sesión aún -> mostrar pantalla de PIN si el QR es válido
          const isPageRoute =
            req.method === "GET" &&
            (parsed.pathname === "/deck" || parsed.pathname === "/go" || parsed.pathname === "/" || Boolean(pathPairMatch));

          if (!sess) {
            if (isPageRoute && suppliedPair && pairActive && Date.now() < pairExpiresAt && safeEqualStr(suppliedPair, pairToken)) {
              const expiresInSec = Math.max(1, Math.ceil((pairExpiresAt - Date.now()) / 1000));
              const nextPath = parsed.pathname === "/deck" ? "/deck" : "/go";
              res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
              res.end(buildPinGateHtml({ pairToken: suppliedPair, nextPath, attemptsLeft: pairAttemptsLeft, expiresInSec }));
              return;
            }
            if (isPageRoute) {
              res.writeHead(403, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
              res.end(buildBlockedHtml("Este código QR ya fue usado, expiró o fue bloqueado. Genera y escanea un nuevo QR en GlassIsland."));
              return;
            }
            res.writeHead(403, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
            res.end(JSON.stringify({ ok: false, error: "unauthorized" }));
            return;
          }

          // A partir de aquí: SOLO dispositivos autorizados con cookie HttpOnly + apiToken válido
          if (req.method === "GET" && parsed.pathname === "/deck" && glassDeck) {
            if (sess.device && sess.device !== lastDevice) {
              lastDevice = sess.device;
              onDeviceConnected?.(sess.device);
            }
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
            res.end(glassDeck.buildGlassDeckHtml(sess.apiToken));
            return;
          }

          if (req.method === "GET" && parsed.pathname === "/api/deck/app-icon" && glassDeck) {
            const lnk = parsed.searchParams.get("lnk") || "";
            const tgt = parsed.searchParams.get("target") || "";
            glassDeck
              .resolveAppIcon(lnk, tgt)
              .then((dataUrl) => {
                const m = typeof dataUrl === "string" ? dataUrl.match(/^data:([^;]+);base64,(.+)$/) : null;
                if (!m || m[2].length < 180) {
                  res.writeHead(204, { "Cache-Control": "public, max-age=3600" });
                  res.end();
                  return;
                }
                const buf = Buffer.from(m[2], "base64");
                res.writeHead(200, {
                  "Content-Type": m[1] || "image/png",
                  "Content-Length": buf.length,
                  "Cache-Control": "public, max-age=86400",
                });
                res.end(buf);
              })
              .catch(() => {
                res.writeHead(204);
                res.end();
              });
            return;
          }

          if (req.method === "GET" && parsed.pathname === "/api/deck/installed-apps" && glassDeck) {
            glassDeck
              .listLaptopApps()
              .then((apps) => {
                res.writeHead(200, {
                  "Content-Type": "application/json; charset=utf-8",
                  "Cache-Control": "no-store, no-cache, must-revalidate",
                });
                res.end(JSON.stringify({ ok: true, apps }));
              })
              .catch(() => {
                res.writeHead(500);
                res.end(JSON.stringify({ ok: false, apps: [] }));
              });
            return;
          }

          if (req.method === "GET" && parsed.pathname === "/api/deck/state" && glassDeck) {
            const devParam = parsed.searchParams.get("device") || "";
            const sessionParam = parsed.searchParams.get("session") || "";
            glassDeck
              .buildState(devParam, sessionParam)
              .then((payload) => {
                res.writeHead(200, {
                  "Content-Type": "application/json; charset=utf-8",
                  "Cache-Control": "no-store, no-cache, must-revalidate",
                });
                res.end(JSON.stringify(payload));
              })
              .catch(() => {
                res.writeHead(500);
                res.end(JSON.stringify({ ok: false }));
              });
            return;
          }

          if (req.method === "POST" && (parsed.pathname === "/api/deck/action" || parsed.pathname === "/api/deck/config") && glassDeck) {
            let body = "";
            req.setEncoding("utf8");
            req.on("data", (c) => {
              if (body.length < 500_000) body += c;
            });
            req.on("end", () => {
              try {
                const parsedBody = JSON.parse(body || "{}");
                if (parsed.pathname === "/api/deck/config") {
                  const saved = glassDeck.saveDeckConfig(parsedBody);
                  res.writeHead(200, {
                  "Content-Type": "application/json; charset=utf-8",
                  "Cache-Control": "no-store, no-cache, must-revalidate",
                });
                  res.end(JSON.stringify({ ok: true, config: saved }));
                } else {
                  glassDeck
                    .handleAction(parsedBody)
                    .then((out) => {
                      res.writeHead(200, {
                  "Content-Type": "application/json; charset=utf-8",
                  "Cache-Control": "no-store, no-cache, must-revalidate",
                });
                      res.end(JSON.stringify(out));
                    })
                    .catch(() => {
                      res.writeHead(500);
                      res.end(JSON.stringify({ ok: false }));
                    });
                }
              } catch {
                res.writeHead(400);
                res.end(JSON.stringify({ ok: false }));
              }
            });
            return;
          }

          if (req.method === "GET" && (parsed.pathname === "/" || parsed.pathname === "/go" || Boolean(pathPairMatch))) {
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
            res.end(buildMobileHtml(sess.apiToken));
            return;
          }

          if (req.method === "GET" && parsed.pathname === "/api/files") {
            const files = getShelfFiles().filter((f) => f && f.path && fs.existsSync(f.path));
            res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
            res.end(JSON.stringify({ files: files.map((f) => ({ name: f.name, size_bytes: f.size_bytes || 0 })) }));
            return;
          }

          if (req.method === "GET" && parsed.pathname === "/api/download") {
            const idx = Number(parsed.searchParams.get("idx"));
            const files = getShelfFiles().filter((f) => f && f.path && fs.existsSync(f.path));
            const target = files[idx];
            if (!target) {
              res.writeHead(404);
              res.end("Not found");
              return;
            }
            const stat = fs.statSync(target.path);
            const safeName = path.basename(target.name).replace(/["\r\n]/g, "_");
            res.writeHead(200, {
              "Content-Type": "application/octet-stream",
              "Content-Length": stat.size,
              "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(safeName)}`,
            });
            fs.createReadStream(target.path).pipe(res);
            return;
          }

          if (req.method === "POST" && parsed.pathname === "/api/upload") {
            const rawName = parsed.searchParams.get("name") || `archivo_${Date.now()}`;
            const rawBase = path.basename(rawName).replace(/[<>:"/\\|?*\x00-\x1f]+/g, "_");
            const rawExt = path.extname(rawBase).slice(0, 16);
            const rawStem = path.basename(rawBase, rawExt).slice(0, Math.max(1, 130 - rawExt.length));
            const safeBase = (rawStem + rawExt) || `archivo_${Date.now()}`;
            const category = getCategoryFolder(safeBase);
            const categoryDir = path.join(downloadDir, category);
            fs.mkdirSync(categoryDir, { recursive: true });
            let dest = path.join(categoryDir, safeBase);
            if (fs.existsSync(dest)) {
              const ext = path.extname(safeBase);
              const stem = path.basename(safeBase, ext);
              dest = path.join(categoryDir, `${stem}_${Date.now().toString().slice(-4)}${ext}`);
            }
            const ws = fs.createWriteStream(dest);
            let totalBytes = 0;
            req.on("data", (chunk) => {
              totalBytes += chunk.length;
            });
            req.pipe(ws);
            ws.on("finish", () => {
              touchDownloadDir();
              const finalName = path.basename(dest);
              onFileReceived?.({
                path: dest,
                name: finalName,
                size_bytes: totalBytes,
                category,
                folder: categoryDir,
              });
              res.writeHead(200, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ ok: true, name: finalName, size_bytes: totalBytes, category }));
            });
            ws.on("error", () => {
              res.writeHead(500);
              res.end(JSON.stringify({ ok: false }));
            });
            return;
          }

          if (req.method === "POST" && parsed.pathname === "/api/clip") {
            let body = "";
            req.setEncoding("utf8");
            req.on("data", (c) => {
              if (body.length < 200_000) body += c;
            });
            req.on("end", () => {
              try {
                const { text } = JSON.parse(body || "{}");
                if (typeof text === "string" && text.trim()) {
                  onClipReceived?.(text.trim());
                }
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ ok: true }));
              } catch {
                res.writeHead(400);
                res.end(JSON.stringify({ ok: false }));
              }
            });
            return;
          }

          res.writeHead(404);
          res.end("Not found");
        } catch {
          res.writeHead(500);
          res.end("Error");
        }
      });

      const listenOn = (p) => {
        srv.once("error", () => {
          if (p === 8765) listenOn(0);
          else resolve({ running: false, error: "port_busy" });
        });
        srv.listen(p, "0.0.0.0", () => {
          server = srv;
          const addr = srv.address();
          port = typeof addr === "object" && addr ? addr.port : p;
          resolve(buildStatusPayload());
        });
      };
      listenOn(8765);
    });
  }

  function getDownloadDir() {
    touchDownloadDir();
    return downloadDir;
  }

  function getPort() {
    return server ? port : 0;
  }

  return { start, stop, rotatePairing, getDownloadDir, getPort };
}

module.exports = { createGlassDropServer };
