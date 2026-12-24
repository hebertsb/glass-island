const { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, screen, session, shell } = require("electron");
const { execFile, spawn } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const https = require("https");
const os = require("os");
const path = require("path");
const readline = require("readline");
const { createGlassDropServer } = require("./glassdrop.cjs");
const { createGlassDeckController } = require("./glassdeck.cjs");
const { createGlassMesh } = require("./glassmesh.cjs");

// Permite reproducir el saludo de inicio y audio de N.O.V.A. sin requerir un clic previo del usuario
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");

// Protección anti-cierre / anti-crash: evita que excepciones aisladas cierren la isla
function logRuntimeError(tag, err) {
  try {
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
    const line = `[${new Date().toISOString()}] ${tag}: ${err?.stack || err}\n`;
    fs.appendFileSync(path.join(CONFIG_DIR, "runtime.log"), line, "utf8");
  } catch {
    // ignore
  }
}

process.on("uncaughtException", (err) => {
  logRuntimeError("uncaughtException", err);
});
process.on("unhandledRejection", (reason) => {
  logRuntimeError("unhandledRejection", reason);
});

// Evita instancias duplicadas que compitan por el puerto Wi-Fi (8765) o el micrófono
const gotSingleLock = app.requestSingleInstanceLock();
if (!gotSingleLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.showInactive();
      win.setAlwaysOnTop(true, "screen-saver");
    }
  });
}

const GEMINI_HTTPS_AGENT = new https.Agent({ keepAlive: true, maxSockets: 4 });

const RESOURCES_BASE = app.isPackaged ? process.resourcesPath : path.join(__dirname, "..");
const DIST_INDEX = path.join(__dirname, "..", "ui", "dist", "index.html");
const BRIDGE_PS1 = app.isPackaged
  ? path.join(process.resourcesPath, "electron", "win_bridge.ps1")
  : path.join(__dirname, "win_bridge.ps1");
const VOICE_DAEMON_PY = app.isPackaged
  ? path.join(process.resourcesPath, "electron", "voice_daemon.py")
  : path.join(__dirname, "voice_daemon.py");
const VENV_PYTHON = path.join(RESOURCES_BASE, ".venv", "Scripts", "python.exe");
const ICON_PATH = path.join(RESOURCES_BASE, "assets", "glassisland.ico");
const CONFIG_DIR = path.join(process.env.LOCALAPPDATA || os.homedir(), "GlassIsland");
const CONFIG_FILE = path.join(CONFIG_DIR, "config.json");
const KB_FILE = path.join(CONFIG_DIR, "nova_kb.json");
const VOICE_CACHE_DIR = path.join(CONFIG_DIR, "voice_cache");
const JARVIS_REF_WAV = path.join(CONFIG_DIR, "jarvis_ref.wav");
const PS_EXE = path.join(
  process.env.WINDIR || "C:\\Windows",
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe",
);

let win = null;

// --- Puente persistente PowerShell (GSMTC real + GIKey + Brillo WMI <15ms) ---
let bridgeProc = null;
let bridgeSeq = 1;
const bridgePending = new Map();

function ensureBridge() {
  if (bridgeProc && !bridgeProc.killed && bridgeProc.exitCode === null) return bridgeProc;
  bridgeProc = spawn(
    PS_EXE,
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", BRIDGE_PS1],
    { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] },
  );
  const rl = readline.createInterface({ input: bridgeProc.stdout });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) return;
    try {
      const msg = JSON.parse(trimmed);
      if (msg.id && bridgePending.has(msg.id)) {
        const { resolve, timer } = bridgePending.get(msg.id);
        clearTimeout(timer);
        bridgePending.delete(msg.id);
        resolve(msg.data ?? {});
      }
    } catch {
      // ignore malformed line
    }
  });
  bridgeProc.on("exit", () => {
    for (const [, { resolve, timer }] of bridgePending) {
      clearTimeout(timer);
      resolve({});
    }
    bridgePending.clear();
    bridgeProc = null;
  });
  return bridgeProc;
}

function callBridge(payload, timeoutMs = 3500) {
  return new Promise((resolve) => {
    const proc = ensureBridge();
    if (!proc || !proc.stdin) {
      resolve({});
      return;
    }
    const id = bridgeSeq++;
    const timer = setTimeout(() => {
      bridgePending.delete(id);
      resolve({});
    }, timeoutMs);
    bridgePending.set(id, { resolve, timer });
    try {
      proc.stdin.write(JSON.stringify({ id, ...payload }) + "\n");
    } catch {
      clearTimeout(timer);
      bridgePending.delete(id);
      resolve({});
    }
  });
}

// Debounce suave para brillo al arrastrar el slider
let pendingBrightness = null;
let brightnessTimer = null;
function setBrightnessSmooth(level) {
  const clamped = Math.max(5, Math.min(100, Math.round(Number(level) || 80)));
  pendingBrightness = clamped;
  if (!brightnessTimer) {
    brightnessTimer = setTimeout(() => {
      brightnessTimer = null;
      const val = pendingBrightness;
      if (val != null) {
        callBridge({ cmd: "brightness", level: val }, 2500).catch(() => {});
      }
    }, 30);
  }
  return { ok: true, brightness: clamped };
}

// --- Demonio persistente de voz en español (VAD continuo + Neural TTS es-BO) ---
let voiceProc = null;
let voiceSeq = 1;
const voicePending = new Map();

function ensureVoiceDaemon() {
  if (voiceProc && !voiceProc.killed && voiceProc.exitCode === null) return voiceProc;
  if (!fs.existsSync(VOICE_DAEMON_PY)) return null;
  const pyExe = fs.existsSync(VENV_PYTHON) ? VENV_PYTHON : "python";
  try {
    voiceProc = spawn(pyExe, ["-u", VOICE_DAEMON_PY], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"],
      env: {
        ...process.env,
        PYTHONIOENCODING: "utf-8",
        PYTHONUTF8: "1",
        OMP_NUM_THREADS: "4",
        ONNXRUNTIME_NUM_THREADS: "4",
      },
    });
  } catch {
    voiceProc = null;
    return null;
  }
  const rl = readline.createInterface({ input: voiceProc.stdout });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) return;
    try {
      const msg = JSON.parse(trimmed);
      if (msg.id && voicePending.has(msg.id)) {
        const { resolve, timer } = voicePending.get(msg.id);
        clearTimeout(timer);
        voicePending.delete(msg.id);
        resolve(msg.data ?? {});
      } else if (msg.event && win && !win.isDestroyed()) {
        win.webContents.send("island:voice-event", msg);
      }
    } catch {
      // ignore malformed line
    }
  });
  voiceProc.on("exit", () => {
    for (const [, { resolve, timer }] of voicePending) {
      clearTimeout(timer);
      resolve({});
    }
    voicePending.clear();
    voiceProc = null;
  });
  return voiceProc;
}

function callVoice(payload, timeoutMs = 12000) {
  return new Promise((resolve) => {
    const proc = ensureVoiceDaemon();
    if (!proc || !proc.stdin) {
      resolve({});
      return;
    }
    const id = voiceSeq++;
    const timer = setTimeout(() => {
      voicePending.delete(id);
      resolve({});
    }, timeoutMs);
    voicePending.set(id, { resolve, timer });
    try {
      proc.stdin.write(JSON.stringify({ id, ...payload }) + "\n");
    } catch {
      clearTimeout(timer);
      voicePending.delete(id);
      resolve({});
    }
  });
}

// --- Telemetría CPU / RAM + Caché ligera de extra/media ---
let prevCpu = os.cpus();
function getCpuPercent() {
  const curr = os.cpus();
  let idleDiff = 0;
  let totalDiff = 0;
  for (let i = 0; i < curr.length; i++) {
    const a = prevCpu[i].times;
    const b = curr[i].times;
    const idle = b.idle - a.idle;
    const total =
      b.user - a.user + (b.nice - a.nice) + (b.sys - a.sys) + (b.irq - a.irq) + idle;
    idleDiff += idle;
    totalDiff += total;
  }
  prevCpu = curr;
  if (totalDiff <= 0) return 4;
  return Math.max(1, Math.min(100, Math.round(((totalDiff - idleDiff) / totalDiff) * 100)));
}

let cachedExtra = {
  battery_percent: 80,
  battery_plugged: true,
  disk_c_free_gb: 128,
  disk_c_percent: 74,
  brightness: 80,
};
let lastExtraAt = 0;

async function getExtraFresh() {
  const now = Date.now();
  if (now - lastExtraAt >= 6000) {
    lastExtraAt = now;
    const res = await callBridge({ cmd: "extra" }, 4000);
    if (res && typeof res.battery_percent === "number") {
      cachedExtra = { ...cachedExtra, ...res };
    }
  }
  return cachedExtra;
}

// --- Ventana transparente Electron con click-through perfecto ---
const CANVAS_W = 720;
const CANVAS_H = 520;

function createWindow() {
  const { width: sw } = screen.getPrimaryDisplay().bounds;
  win = new BrowserWindow({
    width: CANVAS_W,
    height: CANVAS_H,
    x: Math.round((sw - CANVAS_W) / 2),
    y: 0,
    title: "",
    icon: fs.existsSync(ICON_PATH) ? ICON_PATH : undefined,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    backgroundColor: "#00000000",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  win.removeMenu();
  win.setMenuBarVisibility(false);

  win.setAlwaysOnTop(true, "screen-saver");
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.setIgnoreMouseEvents(true, { forward: true });

  // Auto-recuperación si el renderer se cuelga o cae inesperadamente
  win.webContents.on("render-process-gone", (_e, details) => {
    logRuntimeError("render-process-gone", JSON.stringify(details || {}));
    if (win && !win.isDestroyed()) {
      setTimeout(() => {
        if (win && !win.isDestroyed()) win.loadFile(DIST_INDEX).catch(() => {});
      }, 600);
    }
  });
  let unresponsiveTimer = null;
  win.on("unresponsive", () => {
    logRuntimeError("window-unresponsive", "Renderer unresponsive > 6s");
    clearTimeout(unresponsiveTimer);
    unresponsiveTimer = setTimeout(() => {
      if (win && !win.isDestroyed()) win.webContents.reloadIgnoringCache();
    }, 6000);
  });
  win.on("responsive", () => {
    clearTimeout(unresponsiveTimer);
  });
  win.on("closed", () => {
    clearTimeout(unresponsiveTimer);
    win = null;
  });

  win.loadFile(DIST_INDEX);
  ensureBridge();
  ensureVoiceDaemon();
  getExtraFresh().catch(() => {});
}

app.whenReady().then(() => {
  // Permite usar el micrófono para comandos de voz de Subu sin bloqueos
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    if (permission === "media" || permission === "audioCapture") {
      callback(true);
    } else {
      callback(false);
    }
  });

  createWindow();

  ipcMain.handle("island:set-ignore-mouse", (_e, ignore) => {
    if (!win) return false;
    if (ignore) {
      win.setIgnoreMouseEvents(true, { forward: true });
    } else {
      win.setIgnoreMouseEvents(false);
    }
    return true;
  });

  ipcMain.handle("island:set-position", (_e, anchor, customX, customY) => {
    if (!win) return { ok: false };
    const { width: sw, height: sh } = screen.getPrimaryDisplay().bounds;
    const [w, h] = win.getSize();
    let x = Math.round((sw - w) / 2);
    let y = 0;
    if (anchor === "free" && customX != null && customY != null) {
      x = Math.max(0, Math.min(Math.round(customX), sw - w));
      y = Math.max(0, Math.min(Math.round(customY), sh - h));
    } else if (anchor === "top-left") {
      x = 12;
      y = 0;
    } else if (anchor === "top-right") {
      x = sw - w - 12;
      y = 0;
    } else if (anchor === "bottom-center") {
      x = Math.round((sw - w) / 2);
      y = sh - h - 48;
    } else if (anchor === "left-center") {
      x = 8;
      y = Math.round((sh - h) / 2);
    } else if (anchor === "right-center") {
      x = sw - w - 8;
      y = Math.round((sh - h) / 2);
    }
    win.setPosition(x, y);
    return { ok: true, x, y };
  });

  ipcMain.handle("island:move-by", (_e, dx, dy) => {
    if (!win) return { ok: false };
    const { width: sw, height: sh } = screen.getPrimaryDisplay().bounds;
    const [cx, cy] = win.getPosition();
    const [w] = win.getSize();
    const nx = Math.max(-180, Math.min(cx + Math.round(dx), sw - w + 180));
    const ny = Math.max(0, Math.min(cy + Math.round(dy), sh - 80));
    win.setPosition(nx, ny);
    return { ok: true, x: nx, y: ny };
  });

  ipcMain.handle("island:snap-position", () => {
    if (!win) return { anchor: "top-center", x: 0, y: 0 };
    const { width: sw, height: sh } = screen.getPrimaryDisplay().bounds;
    const [x, y] = win.getPosition();
    const [w] = win.getSize();
    const midX = x + w / 2;
    let anchor = "free";
    if (y < 70) {
      if (midX < sw * 0.3) anchor = "top-left";
      else if (midX > sw * 0.7) anchor = "top-right";
      else anchor = "top-center";
    } else if (y > sh - 360) {
      anchor = "bottom-center";
    }
    return { anchor, x, y };
  });

  // Velocidad de red en vivo (↓ KB/s, ↑ KB/s) usando netstat -e sin bloquear
  let lastNetStats = null;
  let cachedNetSpeed = { net_down_kbps: 0, net_up_kbps: 0 };
  let netPollBusy = false;
  function refreshNetSpeedAsync() {
    if (netPollBusy) return;
    netPollBusy = true;
    execFile("netstat.exe", ["-e"], { windowsHide: true, timeout: 1500 }, (err, stdout) => {
      netPollBusy = false;
      if (err || !stdout) return;
      const m = String(stdout).match(/Bytes\s+(\d+)\s+(\d+)/i);
      if (!m) return;
      const rx = Number(m[1]);
      const tx = Number(m[2]);
      const now = Date.now();
      if (lastNetStats && now > lastNetStats.at) {
        const dt = (now - lastNetStats.at) / 1000;
        const down = Math.max(0, (rx - lastNetStats.rx) / 1024 / dt);
        const up = Math.max(0, (tx - lastNetStats.tx) / 1024 / dt);
        cachedNetSpeed = {
          net_down_kbps: Math.round(down * 10) / 10,
          net_up_kbps: Math.round(up * 10) / 10,
        };
      }
      lastNetStats = { rx, tx, at: now };
    });
  }

  ipcMain.handle("island:get-telemetry", async () => {
    refreshNetSpeedAsync();
    const extra = await getExtraFresh();
    const total = os.totalmem();
    const free = os.freemem();
    const used = total - free;
    return {
      cpu_percent: getCpuPercent(),
      ram_percent: Math.round((used / total) * 1000) / 10,
      ram_used_gb: Math.round((used / 1024 ** 3) * 10) / 10,
      ram_total_gb: Math.round((total / 1024 ** 3) * 10) / 10,
      battery_percent: extra.battery_percent,
      battery_plugged: extra.battery_plugged,
      battery_mins_left: null,
      disk_c_free_gb: extra.disk_c_free_gb,
      disk_c_percent: extra.disk_c_percent,
      net_down_kbps: cachedNetSpeed.net_down_kbps,
      net_up_kbps: cachedNetSpeed.net_up_kbps,
    };
  });

  // Trae al frente una ventana existente por nombre de proceso (sin abrir una ventana vacía nueva)
  ipcMain.handle("island:focus-app", async (_e, processHint) => {
    const hint = String(processHint || "").replace(/[^a-z0-9._ -]/gi, "").trim();
    if (!hint) return { ok: false };
    return new Promise((resolve) => {
      const ps = `
        Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class GIFocus { [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int c); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h); [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr hAfter, int X, int Y, int cx, int cy, uint flags); [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h); }'
        $p = Get-Process -Name "${hint}" -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Sort-Object StartTime -Descending | Select-Object -First 1
        if ($null -eq $p) {
          $p = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and ($_.ProcessName -like "*${hint}*" -or $_.MainWindowTitle -like "*${hint}*") } | Select-Object -First 1
        }
        if ($null -ne $p) {
          $h = $p.MainWindowHandle
          if ([GIFocus]::IsIconic($h)) { [GIFocus]::ShowWindowAsync($h, 9) | Out-Null }
          [GIFocus]::SetWindowPos($h, [IntPtr](-1), 0, 0, 0, 0, 0x0043) | Out-Null
          [GIFocus]::SetWindowPos($h, [IntPtr](-2), 0, 0, 0, 0, 0x0043) | Out-Null
          [GIFocus]::BringWindowToTop($h) | Out-Null
          [GIFocus]::SetForegroundWindow($h) | Out-Null
          Write-Output "FOCUSED"
        } else {
          Write-Output "NONE"
        }
      `;
      execFile(
        PS_EXE,
        ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", ps],
        { windowsHide: true, timeout: 4000 },
        (_err, stdout) => {
          resolve({ ok: String(stdout || "").includes("FOCUSED") });
        },
      );
    });
  });

  ipcMain.handle("island:is-fullscreen", async () => {
    const res = await callBridge({ cmd: "fullscreen" }, 1500);
    return { fullscreen: Boolean(res?.fullscreen) };
  });

  ipcMain.handle("island:quick-control", async (_e, action) => {
    const act = String(action || "").toLowerCase();
    try {
      if (act === "wifi") {
        await shell.openExternal("ms-settings:network-wifi");
        return { ok: true };
      }
      if (act === "bluetooth") {
        await shell.openExternal("ms-settings:bluetooth");
        return { ok: true };
      }
      if (act === "nightlight") {
        await shell.openExternal("ms-settings:nightlight");
        return { ok: true };
      }
      if (act === "sound") {
        await shell.openExternal("ms-settings:sound");
        return { ok: true };
      }
      const plans = {
        power_saver: { guid: "a1841308-3541-4fab-bc81-f71556f20b4a", brightness: 45 },
        power_balanced: { guid: "381b4222-f694-41f0-9685-ff5bb260df2e", brightness: 75 },
        power_high: { guid: "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c", brightness: 95 },
      };
      if (plans[act]) {
        const cfg = plans[act];
        await new Promise((resolve) => {
          execFile("powercfg.exe", ["/setactive", cfg.guid], { windowsHide: true, timeout: 3000 }, () =>
            resolve(),
          );
        });
        // Espera 150ms a que Windows aplique el perfil y luego fija el brillo real por WMI para que Windows no lo sobreescriba
        await new Promise((r) => setTimeout(r, 150));
        await callBridge({ cmd: "brightness", level: cfg.brightness }, 2500).catch(() => {});
        return { ok: true, plan: act, brightness: cfg.brightness };
      }
      return { ok: false };
    } catch {
      return { ok: false };
    }
  });

  ipcMain.handle("island:get-now-playing", async () => {
    const res = await callBridge({ cmd: "media_info" }, 3000);
    if (res && res.title) return res;
    return {
      title: "Sin reproducción activa",
      artist: "Abre YouTube, Facebook o Spotify",
      source: "",
      playing: false,
    };
  });

  ipcMain.handle("island:media-control", async (_e, action) => {
    return await callBridge({ cmd: "media", action }, 3000);
  });

  ipcMain.handle("island:get-brightness", async () => {
    const extra = await getExtraFresh();
    return extra.brightness ?? 80;
  });

  ipcMain.handle("island:set-brightness", (_e, level) => setBrightnessSmooth(level));

  ipcMain.handle("island:get-clipboard", async () => {
    try {
      const txt = await clipboard.readText();
      return typeof txt === "string" ? txt.slice(0, 1500) : "";
    } catch {
      return "";
    }
  });

  ipcMain.handle("island:set-clipboard", async (_e, text) => {
    try {
      await clipboard.writeText(String(text || ""));
      return true;
    } catch {
      return false;
    }
  });

  const CLIP_CACHE_DIR = path.join(CONFIG_DIR, "clip_cache");
  let lastClipHash = "";
  let lastClipEntry = null;
  let lastShotAt = 0;

  ipcMain.handle("island:get-displays", () => {
    try {
      const primaryId = screen.getPrimaryDisplay().id;
      return screen.getAllDisplays().map((d, idx) => ({
        id: d.id,
        index: idx,
        primary: d.id === primaryId,
        width: d.bounds.width,
        height: d.bounds.height,
        label: d.id === primaryId ? `P${idx + 1} (Principal)` : `P${idx + 1} (Secundaria)`,
      }));
    } catch {
      return [{ id: 0, index: 0, primary: true, width: 1920, height: 1080, label: "P1 (Principal)" }];
    }
  });

  // Escanea archivos recientes del usuario de forma 100% genérica (Descargas, Escritorio, Documentos, Capturas)
  function scanUserRecentFiles(limit = 12) {
    const home = os.homedir();
    const dirs = [
      { dir: path.join(home, "Downloads"), folder: "Descargas" },
      { dir: path.join(home, "Downloads", "GlassDrop"), folder: "GlassDrop" },
      { dir: path.join(home, "Desktop"), folder: "Escritorio" },
      { dir: path.join(home, "Documents"), folder: "Documentos" },
      { dir: path.join(home, "Pictures", "Screenshots"), folder: "Capturas" },
    ].filter((d) => fs.existsSync(d.dir));

    const found = [];
    const now = Date.now();
    for (const { dir, folder } of dirs) {
      let entries = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        if (!e.isFile()) continue;
        if (e.name.startsWith(".") || /^desktop\.ini$/i.test(e.name) || /\.lnk$/i.test(e.name)) continue;
        const full = path.join(dir, e.name);
        try {
          const st = fs.statSync(full);
          found.push({
            name: e.name,
            path: full,
            folder,
            ext: path.extname(e.name).toLowerCase().replace(/^\./, ""),
            mtime: st.mtimeMs,
            ageMins: Math.max(0, Math.round((now - st.mtimeMs) / 60000)),
          });
        } catch {
          // ignore
        }
      }
    }
    found.sort((a, b) => b.mtime - a.mtime);
    return found.slice(0, limit);
  }

  // Contexto Vivo del Sistema ("Ojos en la PC") para el bucle ReAct: ventanas abiertas + archivos recientes + monitores
  ipcMain.handle("island:get-system-context", async () => {
    const recentFiles = scanUserRecentFiles(10).map(({ name, path: fp, folder, ext, ageMins }) => ({
      name,
      path: fp,
      folder,
      ext,
      ageMins,
    }));
    const displaysCount = screen.getAllDisplays().length;
    const userName = (() => {
      try {
        return os.userInfo().username || "Usuario";
      } catch {
        return "Usuario";
      }
    })();

    const winInfo = await new Promise((resolve) => {
      const ps =
        `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; ` +
        `$wins = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -ne '' -and $_.ProcessName -ne 'electron' } | ` +
        `Select-Object -First 12 @{n='processName';e={$_.ProcessName}}, @{n='title';e={$_.MainWindowTitle}}; ` +
        `@($wins) | ConvertTo-Json -Compress`;
      execFile(
        PS_EXE,
        ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", ps],
        { windowsHide: true, timeout: 2200 },
        (_err, stdout) => {
          try {
            const parsed = JSON.parse((stdout || "").trim() || "[]");
            const arr = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
            resolve(arr);
          } catch {
            resolve([]);
          }
        },
      );
    });

    return {
      userName,
      activeWindow: winInfo[0] || null,
      openWindows: winInfo,
      recentFiles,
      displaysCount,
    };
  });

  // Abre el archivo más reciente que coincida con tipo (pdf, video, foto, captura, word, excel) o nombre parcial
  ipcMain.handle("island:open-recent-file", async (_e, queryHint) => {
    const q = String(queryHint || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .trim();
    const files = scanUserRecentFiles(40);
    if (files.length === 0) return { ok: false };

    let filtered = files;
    if (/\b(captura|screenshot|pantallazo)\b/.test(q)) {
      filtered = files.filter((f) => f.folder === "Capturas" || /^nova/i.test(f.name));
    } else if (/\bpdf\b/.test(q)) {
      filtered = files.filter((f) => f.ext === "pdf");
    } else if (/\b(video|mp4|mkv|mov)\b/.test(q)) {
      filtered = files.filter((f) => ["mp4", "mkv", "mov", "avi", "webm"].includes(f.ext));
    } else if (/\b(foto|imagen|imagenes|png|jpg)\b/.test(q)) {
      filtered = files.filter((f) => ["png", "jpg", "jpeg", "webp", "gif"].includes(f.ext));
    } else if (/\b(word|docx|doc)\b/.test(q)) {
      filtered = files.filter((f) => ["doc", "docx"].includes(f.ext));
    } else if (/\b(excel|xlsx|csv|hoja)\b/.test(q)) {
      filtered = files.filter((f) => ["xls", "xlsx", "csv"].includes(f.ext));
    } else {
      const keywords = q
        .replace(/\b(el|la|los|las|ultimo|ultima|reciente|archivo|documento|que|descargue|baje|hoy|de|en|descargas|escritorio|documentos)\b/g, " ")
        .split(/\s+/)
        .filter((w) => w.length >= 2);
      if (keywords.length > 0) {
        const byName = files.filter((f) => {
          const n = f.name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
          return keywords.some((k) => n.includes(k));
        });
        if (byName.length > 0) filtered = byName;
      }
    }

    const chosen = filtered[0] || files[0];
    if (!chosen) return { ok: false };
    try {
      await shell.openPath(chosen.path);
      return { ok: true, name: chosen.name, path: chosen.path, folder: chosen.folder };
    } catch {
      return { ok: false };
    }
  });

  // Mueve la ventana activa o una app nombrada a la Pantalla Principal (1) o Secundaria (2) y la trae al PRIMER PLANO real
  ipcMain.handle("island:move-window-display", async (_e, appHint, targetDisplay = "secondary") => {
    const hint = String(appHint || "").replace(/[^a-zA-Z0-9 ._-]/g, "").trim();
    const wantSecondary = String(targetDisplay || "").toLowerCase() === "secondary";
    if (win && !win.isDestroyed()) {
      try {
        win.blur();
      } catch {
        // ignore
      }
    }

    return await new Promise((resolve) => {
      const ps = `
        Add-Type -AssemblyName System.Windows.Forms
        Add-Type -TypeDefinition '
          using System;
          using System.Runtime.InteropServices;
          public class GIMove {
            [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
            [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int X, int Y, int W, int H, bool repaint);
            [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
            [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
            [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr hAfter, int X, int Y, int cx, int cy, uint flags);
            [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
            public static void BringFront(IntPtr h) {
              SetWindowPos(h, new IntPtr(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0040);
              SetWindowPos(h, new IntPtr(-2), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0040);
              BringWindowToTop(h);
              SetForegroundWindow(h);
            }
          }
        '
        $targetScreen = if ($${wantSecondary ? "true" : "false"}) {
          $s = [System.Windows.Forms.Screen]::AllScreens | Where-Object { -not $_.Primary } | Select-Object -First 1
          if ($s) { $s } else { [System.Windows.Forms.Screen]::PrimaryScreen }
        } else {
          [System.Windows.Forms.Screen]::PrimaryScreen
        }
        $wa = $targetScreen.WorkingArea
        $bx = [int]$wa.X; $by = [int]$wa.Y
        $bw = [int][Math]::Max(720, $wa.Width); $bh = [int][Math]::Max(520, $wa.Height)
        $hint = '${hint}'
        if ($hint -ne '') {
          $p = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.ProcessName -ne 'electron' -and ($_.ProcessName -like "*$hint*" -or $_.MainWindowTitle -like "*$hint*") } | Sort-Object { if($_.MainWindowTitle -ne ''){0}else{1} } | Select-Object -First 1
        } else {
          $p = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -ne '' -and $_.ProcessName -ne 'electron' } | Select-Object -First 1
        }
        if ($null -ne $p) {
          $h = $p.MainWindowHandle
          [GIMove]::ShowWindow($h, 9) | Out-Null
          Start-Sleep -Milliseconds 60
          [GIMove]::MoveWindow($h, $bx, $by, $bw, $bh, $true) | Out-Null
          Start-Sleep -Milliseconds 120
          [GIMove]::ShowWindow($h, 3) | Out-Null
          [GIMove]::BringFront($h)
          Write-Output ("MOVED|" + $p.MainWindowTitle)
        } else {
          Write-Output "NONE"
        }
      `;
      execFile(
        PS_EXE,
        ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", ps],
        { windowsHide: true, timeout: 4500 },
        (_err, stdout) => {
          const out = String(stdout || "").trim();
          if (out.startsWith("MOVED|")) {
            resolve({
              ok: true,
              title: out.slice(6),
              target: wantSecondary ? "pantalla secundaria" : "pantalla principal",
            });
          } else {
            resolve({ ok: false });
          }
        },
      );
    });
  });

  // Intercambia en 1 paso las ventanas visibles principales de Pantalla 1 y Pantalla 2 (Swap P1 <-> P2)
  ipcMain.handle("island:swap-monitors", async () => {
    if (screen.getAllDisplays().length < 2) {
      return { ok: false, reason: "single_display" };
    }
    if (win && !win.isDestroyed()) {
      try {
        win.blur();
      } catch {
        // ignore
      }
    }
    return await new Promise((resolve) => {
      const ps = `
        Add-Type -AssemblyName System.Windows.Forms
        Add-Type -TypeDefinition '
          using System;
          using System.Runtime.InteropServices;
          public class GISwap {
            [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
            [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
            [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
            [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
            [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int X, int Y, int W, int H, bool repaint);
            [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
            [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
            [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr hAfter, int X, int Y, int cx, int cy, uint flags);
            public static void BringFront(IntPtr h) {
              SetWindowPos(h, new IntPtr(-1), 0, 0, 0, 0, 0x0043);
              SetWindowPos(h, new IntPtr(-2), 0, 0, 0, 0, 0x0043);
              BringWindowToTop(h);
              SetForegroundWindow(h);
            }
          }
        '
        $s1 = [System.Windows.Forms.Screen]::PrimaryScreen
        $s2 = [System.Windows.Forms.Screen]::AllScreens | Where-Object { -not $_.Primary } | Select-Object -First 1
        if ($null -eq $s2) { Write-Output "SINGLE"; exit }
        $w1 = $null; $w2 = $null
        $procs = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -ne '' -and $_.ProcessName -ne 'electron' }
        foreach ($p in $procs) {
          $h = $p.MainWindowHandle
          if ([GISwap]::IsIconic($h)) { continue }
          $r = New-Object GISwap+RECT
          if (-not [GISwap]::GetWindowRect($h, [ref]$r)) { continue }
          $cx = [int](($r.Left + $r.Right) / 2); $cy = [int](($r.Top + $r.Bottom) / 2)
          if ($s1.Bounds.Contains($cx, $cy) -and $null -eq $w1) { $w1 = $p }
          elseif ($s2.Bounds.Contains($cx, $cy) -and $null -eq $w2) { $w2 = $p }
          if ($w1 -and $w2) { break }
        }
        $wa1 = $s1.WorkingArea; $wa2 = $s2.WorkingArea
        if ($w1) {
          [GISwap]::ShowWindow($w1.MainWindowHandle, 9) | Out-Null
          Start-Sleep -Milliseconds 50
          [GISwap]::MoveWindow($w1.MainWindowHandle, [int]$wa2.X, [int]$wa2.Y, [int]$wa2.Width, [int]$wa2.Height, $true) | Out-Null
        }
        if ($w2) {
          [GISwap]::ShowWindow($w2.MainWindowHandle, 9) | Out-Null
          Start-Sleep -Milliseconds 50
          [GISwap]::MoveWindow($w2.MainWindowHandle, [int]$wa1.X, [int]$wa1.Y, [int]$wa1.Width, [int]$wa1.Height, $true) | Out-Null
        }
        Start-Sleep -Milliseconds 120
        if ($w1) { [GISwap]::ShowWindow($w1.MainWindowHandle, 3) | Out-Null; [GISwap]::BringFront($w1.MainWindowHandle) }
        if ($w2) { [GISwap]::ShowWindow($w2.MainWindowHandle, 3) | Out-Null; [GISwap]::BringFront($w2.MainWindowHandle) }
        if ($w1 -or $w2) {
          $n1 = if ($w1) { $w1.ProcessName } else { '' }
          $n2 = if ($w2) { $w2.ProcessName } else { '' }
          Write-Output "SWAPPED|$n1|$n2"
        } else {
          Write-Output "NONE"
        }
      `;
      execFile(
        PS_EXE,
        ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", ps],
        { windowsHide: true, timeout: 5500 },
        (_err, stdout) => {
          const out = String(stdout || "").trim();
          if (out.startsWith("SWAPPED|")) {
            const parts = out.split("|");
            resolve({ ok: true, p1: parts[1] || "", p2: parts[2] || "" });
          } else {
            resolve({ ok: false });
          }
        },
      );
    });
  });

  // Divide pantalla (Izquierda 50% o Derecha 50%) en Pantalla 1 o Pantalla 2
  ipcMain.handle("island:snap-window", async (_e, appHint, side = "left", targetDisplay = "primary") => {
    const hint = String(appHint || "").replace(/[^a-zA-Z0-9 ._-]/g, "").trim();
    const isRight = String(side || "").toLowerCase() === "right";
    const wantSecondary = String(targetDisplay || "").toLowerCase() === "secondary";
    if (win && !win.isDestroyed()) {
      try {
        win.blur();
      } catch {
        // ignore
      }
    }
    return await new Promise((resolve) => {
      const ps = `
        Add-Type -AssemblyName System.Windows.Forms
        Add-Type -TypeDefinition '
          using System;
          using System.Runtime.InteropServices;
          public class GISnap {
            [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
            [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int X, int Y, int W, int H, bool repaint);
            [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
            [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
            [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr hAfter, int X, int Y, int cx, int cy, uint flags);
            public static void BringFront(IntPtr h) {
              SetWindowPos(h, new IntPtr(-1), 0, 0, 0, 0, 0x0043);
              SetWindowPos(h, new IntPtr(-2), 0, 0, 0, 0, 0x0043);
              BringWindowToTop(h);
              SetForegroundWindow(h);
            }
          }
        '
        $s = if ($${wantSecondary ? "true" : "false"}) {
          $sec = [System.Windows.Forms.Screen]::AllScreens | Where-Object { -not $_.Primary } | Select-Object -First 1
          if ($sec) { $sec } else { [System.Windows.Forms.Screen]::PrimaryScreen }
        } else {
          [System.Windows.Forms.Screen]::PrimaryScreen
        }
        $wa = $s.WorkingArea
        $halfW = [int]([Math]::Floor($wa.Width / 2))
        $bx = if ($${isRight ? "true" : "false"}) { [int]($wa.X + $halfW) } else { [int]$wa.X }
        $by = [int]$wa.Y
        $bw = $halfW
        $bh = [int]$wa.Height
        $hint = '${hint}'
        if ($hint -ne '') {
          $p = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.ProcessName -ne 'electron' -and ($_.ProcessName -like "*$hint*" -or $_.MainWindowTitle -like "*$hint*") } | Sort-Object { if($_.MainWindowTitle -ne ''){0}else{1} } | Select-Object -First 1
        } else {
          $p = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -ne '' -and $_.ProcessName -ne 'electron' } | Select-Object -First 1
        }
        if ($null -ne $p) {
          $h = $p.MainWindowHandle
          [GISnap]::ShowWindow($h, 9) | Out-Null
          Start-Sleep -Milliseconds 60
          [GISnap]::MoveWindow($h, $bx, $by, $bw, $bh, $true) | Out-Null
          [GISnap]::BringFront($h)
          Write-Output ("SNAPPED|" + $p.MainWindowTitle)
        } else {
          Write-Output "NONE"
        }
      `;
      execFile(
        PS_EXE,
        ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", ps],
        { windowsHide: true, timeout: 4500 },
        (_err, stdout) => {
          const out = String(stdout || "").trim();
          if (out.startsWith("SNAPPED|")) {
            resolve({ ok: true, title: out.slice(8), side: isRight ? "derecha" : "izquierda" });
          } else {
            resolve({ ok: false });
          }
        },
      );
    });
  });

  // Mueve la propia ventana GlassIsland al borde superior central de Pantalla 1 o Pantalla 2
  ipcMain.handle("island:move-island-display", (_e, targetDisplay = "toggle") => {
    if (!win || win.isDestroyed()) return { ok: false };
    const displays = screen.getAllDisplays();
    const primary = screen.getPrimaryDisplay();
    const secondary = displays.find((d) => d.id !== primary.id);
    if (!secondary) return { ok: false, display: "primary" };
    const [cx, cy] = win.getPosition();
    const [w] = win.getSize();
    const current = screen.getDisplayNearestPoint({ x: cx + Math.round(w / 2), y: cy + 20 });
    let dest = primary;
    if (targetDisplay === "secondary") dest = secondary;
    else if (targetDisplay === "primary") dest = primary;
    else dest = current.id === primary.id ? secondary : primary;

    const nx = Math.round(dest.bounds.x + (dest.bounds.width - w) / 2);
    const ny = dest.bounds.y;
    win.setPosition(nx, ny);
    return { ok: true, display: dest.id === primary.id ? "pantalla principal" : "pantalla secundaria" };
  });

  // Reproduce directamente una playlist real (YouTube, YouTube Music o Spotify) sin búsquedas intermedias
  ipcMain.handle("island:play-playlist", async (_e, rawUrl, rawPlatform) => {
    const url = String(rawUrl || "").trim();
    if (!url || !/^(https?|spotify):/i.test(url)) return { ok: false };
    const plat =
      String(rawPlatform || "").toLowerCase() ||
      (url.includes("spotify")
        ? "spotify"
        : url.includes("music.youtube")
          ? "youtube music"
          : "youtube");
    const installedApp = findInstalledMediaApp(plat);
    try {
      if (plat === "spotify") {
        const spMatch = url.match(/open\.spotify\.com\/(playlist|album|track|artist)\/([a-zA-Z0-9]+)/i);
        if (installedApp && spMatch) {
          await shell.openExternal(`spotify:${spMatch[1]}:${spMatch[2]}`);
          return { ok: true, usedApp: true, platform: "Spotify" };
        }
        await shell.openExternal(url);
        return { ok: true, usedApp: Boolean(installedApp && url.startsWith("spotify:")), platform: "Spotify" };
      }

      if (installedApp && installedApp.kind === "pwa") {
        await new Promise((resolve) => {
          const titleSuffix = plat === "youtube music" ? "YouTube Music" : "YouTube";
          const psClose =
            `Get-Process -Name chrome,msedge -ErrorAction SilentlyContinue | ` +
            `Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -match ' - ${titleSuffix}$' } | ` +
            `ForEach-Object { $_.CloseMainWindow() | Out-Null }`;
          execFile(
            PS_EXE,
            ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", psClose],
            { windowsHide: true, timeout: 1500 },
            () => resolve(),
          );
        });
        const launchArgs = [];
        if (installedApp.profileDir) launchArgs.push(`--profile-directory=${installedApp.profileDir}`);
        launchArgs.push(`--app=${url}`);
        spawn(installedApp.browserExe, launchArgs, { detached: true, stdio: "ignore" }).unref();
        return { ok: true, usedApp: true, platform: plat === "youtube music" ? "YouTube Music" : "YouTube" };
      }
      await shell.openExternal(url);
      return { ok: true, usedApp: false, platform: plat === "youtube music" ? "YouTube Music" : "YouTube" };
    } catch {
      return { ok: false };
    }
  });

  // Helper para normalizar URLs MCP desplegadas (soporta https://, Cloudflare/Tailscale/Caddy y dominios sin esquema)
  const normalizeMcpUrl = (input) => {
    let u = String(input || "").trim();
    if (!u) return "";
    if (!/^https?:\/\//i.test(u)) {
      const isLocal = /^(?:localhost|127\.0\.0\.1|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.)/i.test(u);
      u = `${isLocal ? "http" : "https"}://${u}`;
    }
    return u;
  };

  // Cliente genérico JSON-RPC 2.0 MCP (soporta URLs desplegadas HTTPS/HTTP, redirecciones y Bearer opcional)
  ipcMain.handle("island:mcp-call", async (_e, pregunta, opts = {}) => {
    const cleanQ = String(pregunta || "").trim();
    if (!cleanQ) return { ok: false, error: "empty_question" };

    // Resuelve configuración desde: argumento UI -> config.json -> variables de entorno MCP_SERVER_*
    let cfg = {};
    try {
      if (fs.existsSync(CONFIG_FILE)) {
        cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8").replace(/^\uFEFF/, ""));
      }
    } catch {
      cfg = {};
    }
    const rawUrl = normalizeMcpUrl(
      opts?.endpointUrl || cfg.mcpServerUrl || process.env.MCP_SERVER_URL || "",
    );
    const serverLabel = String(opts?.serverName || cfg.mcpServerName || "").trim() || "tu servidor MCP";
    const toolName = String(opts?.toolName || cfg.mcpToolName || "consultar_asistente_voz").trim();
    const authToken = String(opts?.token || cfg.mcpServerToken || process.env.MCP_SERVER_TOKEN || "").trim();

    if (!rawUrl) {
      return {
        ok: false,
        error: "missing_url",
        textoParaVoz:
          "Todavía no configuraste la URL desplegada de tu servidor MCP. Agrégala en Ajustes, pestaña Conexiones, en Servidor MCP Externo.",
      };
    }

    try {
      new URL(rawUrl);
    } catch {
      return {
        ok: false,
        error: "invalid_url",
        textoParaVoz: "La URL del servidor MCP en Ajustes no es válida.",
      };
    }

    try {
      const toolArgs =
        toolName === "consultar_asistente_voz"
          ? { pregunta: cleanQ }
          : { pregunta: cleanQ, query: cleanQ };
      const headers = {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      };
      if (authToken) headers.Authorization = `Bearer ${authToken}`;

      const res = await fetch(rawUrl, {
        method: "POST",
        redirect: "follow",
        signal: AbortSignal.timeout(12000),
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: Date.now(),
          method: "tools/call",
          params: {
            name: toolName,
            arguments: toolArgs,
          },
        }),
      });
      const statusCode = res.status;
      if (statusCode === 401 || statusCode === 403) {
        return {
          ok: false,
          statusCode,
          error: "unauthorized",
          textoParaVoz:
            statusCode === 403
              ? `Tu token de ${serverLabel} no tiene permiso de escritura para esa acción.`
              : `El token de ${serverLabel} fue rechazado o falta configurarlo en Ajustes, Conexiones.`,
        };
      }
      const raw = await res.text();
      // Soporta tanto JSON directo como Streamable HTTP / SSE (`data: {...}`)
      let jsonStr = raw.trim();
      if (/^event:|^data:/m.test(jsonStr)) {
        const dataLines = jsonStr
          .split(/\r?\n/)
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trim())
          .filter((l) => l && l !== "[DONE]");
        if (dataLines.length > 0) jsonStr = dataLines[dataLines.length - 1];
      }
      let j;
      try {
        j = JSON.parse(jsonStr);
      } catch {
        return {
          ok: false,
          statusCode,
          error: "invalid_json",
          textoParaVoz: `No pude leer la respuesta de ${serverLabel} (HTTP ${statusCode}).`,
        };
      }
      if (j?.error?.message) {
        return {
          ok: false,
          statusCode,
          error: String(j.error.message),
          textoParaVoz: `${serverLabel} respondió con un aviso: ${j.error.message}`,
        };
      }
      const result = j?.result ?? j;
      let spoken = "";
      if (typeof result?.textoParaVoz === "string" && result.textoParaVoz.trim()) {
        spoken = result.textoParaVoz.trim();
      } else if (Array.isArray(result?.content)) {
        const firstTxt = result.content.find((c) => typeof c?.text === "string")?.text || "";
        if (firstTxt.trim().startsWith("{")) {
          try {
            const inner = JSON.parse(firstTxt);
            spoken = String(inner?.textoParaVoz || inner?.respuesta || inner?.message || firstTxt).trim();
          } catch {
            spoken = firstTxt.trim();
          }
        } else {
          spoken = firstTxt.trim();
        }
      } else if (typeof result?.structuredContent?.textoParaVoz === "string") {
        spoken = result.structuredContent.textoParaVoz.trim();
      } else if (typeof result === "string") {
        spoken = result.trim();
      }

      if (spoken) {
        return { ok: true, statusCode, textoParaVoz: spoken };
      }
      return {
        ok: statusCode >= 200 && statusCode < 300,
        statusCode,
        textoParaVoz: `${serverLabel} respondió correctamente, pero no envió texto para leer.`,
      };
    } catch (err) {
      const isTimeout = err?.name === "TimeoutError" || err?.name === "AbortError";
      return {
        ok: false,
        error: isTimeout ? "timeout" : "unreachable",
        textoParaVoz: isTimeout
          ? `${serverLabel} tardó demasiado en responder.`
          : `No pude conectarme con ${serverLabel}. Verifica la URL desplegada y tu conexión.`,
      };
    }
  });

  // Descubrimiento estándar MCP (`tools/list`) para conectar cualquier software externo con MCP
  ipcMain.handle("island:mcp-list-tools", async (_e, opts = {}) => {
    let cfg = {};
    try {
      if (fs.existsSync(CONFIG_FILE)) {
        cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8").replace(/^\uFEFF/, ""));
      }
    } catch {
      cfg = {};
    }
    const rawUrl = normalizeMcpUrl(
      opts?.endpointUrl || cfg.mcpServerUrl || process.env.MCP_SERVER_URL || "",
    );
    const authToken = String(opts?.token || cfg.mcpServerToken || process.env.MCP_SERVER_TOKEN || "").trim();
    if (!rawUrl) return { ok: false, error: "Configura primero la URL desplegada del servidor MCP." };

    try {
      new URL(rawUrl);
    } catch {
      return { ok: false, error: "URL MCP inválida" };
    }

    try {
      const headers = {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      };
      if (authToken) headers.Authorization = `Bearer ${authToken}`;
      const res = await fetch(rawUrl, {
        method: "POST",
        redirect: "follow",
        signal: AbortSignal.timeout(9000),
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: Date.now(),
          method: "tools/list",
          params: {},
        }),
      });
      const raw = await res.text();
      let jsonStr = raw.trim();
      if (/^event:|^data:/m.test(jsonStr)) {
        const dataLines = jsonStr
          .split(/\r?\n/)
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trim())
          .filter((l) => l && l !== "[DONE]");
        if (dataLines.length > 0) jsonStr = dataLines[dataLines.length - 1];
      }
      const j = JSON.parse(jsonStr);
      const list = Array.isArray(j?.result?.tools)
        ? j.result.tools
            .map((t) => ({
              name: String(t?.name || ""),
              description: String(t?.description || ""),
            }))
            .filter((t) => t.name)
        : [];
      return {
        ok: list.length > 0,
        tools: list,
        error: list.length ? undefined : j?.error?.message || `Sin tools (HTTP ${res.status})`,
      };
    } catch (err) {
      const isTimeout = err?.name === "TimeoutError" || err?.name === "AbortError";
      return { ok: false, error: isTimeout ? "Tiempo agotado" : "Servidor MCP inaccesible" };
    }
  });

  // Conector MCP directo para tu Web Hub de proyectos Open Source (permite a Nova publicar/editar sin escribir)
  ipcMain.handle("island:hub-tool", async (_e, toolName, args = {}) => {
    try {
      const cfg = readConfigSafe();
      const candidates = [
        cfg?.webHubDir,
        process.env.OPENDEV_HUB_DIR,
        path.resolve(ROOT_DIR, "..", "opendev-lab-hub"),
      ].filter(Boolean);
      const hubDir = candidates.find((d) => fs.existsSync(path.join(d, "mcp", "hub_engine.mjs")));
      if (!hubDir) {
        return { ok: false, error: "No se encontró la carpeta opendev-lab-hub con mcp/hub_engine.mjs." };
      }
      const { pathToFileURL } = require("url");
      const engineMod = await import(pathToFileURL(path.join(hubDir, "mcp", "hub_engine.mjs")).href);
      const finalArgs = { ...(args || {}) };
      if (toolName === "agregar_proyecto_desde_github" && (!finalArgs.repo_url || finalArgs.repo_url === "clipboard")) {
        const clip = String(clipboard.readText() || "").trim();
        const m = clip.match(/https?:\/\/github\.com\/[^\s]+/i);
        if (!m) {
          return { ok: false, error: "No encontré ningún link de GitHub en el portapapeles." };
        }
        finalArgs.repo_url = m[0];
      }
      return await engineMod.runHubTool(toolName, finalArgs, { mode: "local", hubDir });
    } catch (err) {
      return { ok: false, error: err?.message || "Error ejecutando conector MCP del Hub." };
    }
  });

  // Cierra la ventana activa (excluyendo GlassIsland) para "cierra esta ventana" / "cierra esto"
  ipcMain.handle("island:close-active-window", async () => {
    return await new Promise((resolve) => {
      const ps = `
        $p = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -ne '' -and $_.ProcessName -ne 'electron' } | Select-Object -First 1
        if ($null -ne $p) {
          $t = $p.MainWindowTitle
          $p.CloseMainWindow() | Out-Null
          Write-Output ("CLOSED|" + $t)
        } else {
          Write-Output "NONE"
        }
      `;
      execFile(
        PS_EXE,
        ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", ps],
        { windowsHide: true, timeout: 3000 },
        (_err, stdout) => {
          const out = String(stdout || "").trim();
          if (out.startsWith("CLOSED|")) {
            resolve({ ok: true, title: out.slice(7) });
          } else {
            resolve({ ok: false });
          }
        },
      );
    });
  });

  ipcMain.handle("island:get-clipboard-rich", async () => {
    try {
      const hasPng = await clipboard.has("image/png").catch(() => false);
      if (hasPng) {
        // Si acabamos de tomar una captura con 📸 Captura hace <8s, devuelve esa misma entrada sin duplicar
        if (lastClipEntry && lastClipEntry.kind === "image" && Date.now() - lastShotAt < 8000) {
          return lastClipEntry;
        }
        const items = await clipboard.read().catch(() => []);
        const first = Array.isArray(items) ? items[0] : null;
        if (first && Array.isArray(first.types) && first.types.includes("image/png")) {
          const blob = await first.getType("image/png");
          const png = Buffer.from(await blob.arrayBuffer());
          if (png && png.length > 0) {
            const hash = crypto.createHash("sha1").update(png).digest("hex").slice(0, 12);
            const id = "img:" + hash;
            if (lastClipHash === id && lastClipEntry) {
              return lastClipEntry;
            }
            if (lastClipEntry && lastClipEntry.kind === "image" && lastClipHash.startsWith("img:Nova_")) {
              return lastClipEntry;
            }
            fs.mkdirSync(CLIP_CACHE_DIR, { recursive: true });
            const filePath = path.join(CLIP_CACHE_DIR, `Captura_${hash}.png`);
            if (!fs.existsSync(filePath)) {
              fs.writeFileSync(filePath, png);
              try {
                const files = fs
                  .readdirSync(CLIP_CACHE_DIR)
                  .map((n) => ({
                    p: path.join(CLIP_CACHE_DIR, n),
                    t: fs.statSync(path.join(CLIP_CACHE_DIR, n)).mtimeMs,
                  }))
                  .sort((a, b) => b.t - a.t);
                for (const old of files.slice(25)) {
                  try {
                    fs.unlinkSync(old.p);
                  } catch {
                    // ignore
                  }
                }
              } catch {
                // ignore
              }
            }
            const img = nativeImage.createFromBuffer(png);
            const sz = img.getSize();
            const thumb = sz.width > 160 ? img.resize({ width: 160, quality: "good" }) : img;
            const thumbUrl = `data:image/jpeg;base64,${thumb.toJPEG(78).toString("base64")}`;
            lastClipHash = id;
            lastClipEntry = {
              kind: "image",
              id,
              filePath,
              thumbUrl,
              label: `Captura_${hash.slice(0, 6)}.png · ${sz.width}×${sz.height}`,
            };
            return lastClipEntry;
          }
        }
      }
      const rawTxt = await clipboard.readText().catch(() => "");
      const txt = typeof rawTxt === "string" ? rawTxt.trim() : "";
      if (txt) {
        const clean = txt.slice(0, 1500);
        const id = "txt:" + crypto.createHash("sha1").update(clean).digest("hex").slice(0, 12);
        lastClipHash = id;
        lastClipEntry = { kind: "text", id, text: clean };
        return lastClipEntry;
      }
      return null;
    } catch {
      return null;
    }
  });

  ipcMain.handle("island:set-clipboard-image", async (_e, filePath) => {
    try {
      const fp = String(filePath || "").trim();
      if (!fp || !fs.existsSync(fp)) return false;
      const safe = fp.replace(/'/g, "''");
      return await new Promise((resolve) => {
        execFile(
          PS_EXE,
          [
            "-STA",
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-Command",
            `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $i=[System.Drawing.Image]::FromFile('${safe}'); [System.Windows.Forms.Clipboard]::SetImage($i); $i.Dispose()`,
          ],
          { windowsHide: true, timeout: 4000 },
          (err) => resolve(!err),
        );
      });
    } catch {
      return false;
    }
  });

  ipcMain.on("island:start-file-drag", async (event, filePath) => {
    try {
      const fp = String(filePath || "").trim();
      if (!fp || !fs.existsSync(fp)) return;
      let icon = nativeImage.createFromPath(fp);
      if (!icon.isEmpty()) {
        icon = icon.resize({ width: 64, quality: "good" });
      } else {
        icon = await app.getFileIcon(fp, { size: "normal" }).catch(() => nativeImage.createEmpty());
      }
      event.sender.startDrag({ file: fp, icon });
    } catch {
      // ignore
    }
  });

  ipcMain.handle("island:launch", async (_e, target) => {
    const t = String(target || "").trim();
    if (!t) return { ok: false };
    const localApp = process.env.LOCALAPPDATA || "";
    const progFiles = process.env.ProgramFiles || "C:\\Program Files";
    const windir = process.env.WINDIR || "C:\\Windows";
    const knownCommands = {
      code: [
        path.join(localApp, "Programs", "Microsoft VS Code", "Code.exe"),
        path.join(progFiles, "Microsoft VS Code", "Code.exe"),
      ],
      "wt.exe": [path.join(localApp, "Microsoft", "WindowsApps", "wt.exe")],
      wt: [path.join(localApp, "Microsoft", "WindowsApps", "wt.exe")],
      "explorer.exe": [path.join(windir, "explorer.exe")],
      explorer: [path.join(windir, "explorer.exe")],
      "powershell.exe": [path.join(windir, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")],
      powershell: [path.join(windir, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")],
      antigravity: [
        path.join(localApp, "Programs", "Antigravity", "Antigravity.exe"),
        path.join(localApp, "Programs", "Antigravity IDE", "Antigravity IDE.exe"),
      ],
    };
    try {
      if (/^shell:AppsFolder\\(steam|com\.epicgames\.launcher|riotclient|uplay|battlenet):/i.test(t)) {
        await shell.openExternal(t.slice("shell:AppsFolder\\".length));
        return { ok: true };
      }
      if (t.startsWith("shell:AppsFolder\\")) {
        spawn("explorer.exe", [t], { detached: true, stdio: "ignore" }).unref();
        return { ok: true };
      }
      if (/^(https?|mailto|steam|spotify|ms-settings|com\.epicgames\.launcher|riotclient|uplay|battlenet):/i.test(t)) {
        await shell.openExternal(t);
        return { ok: true };
      }
      let resolvedTarget = t;
      if (!fs.existsSync(resolvedTarget)) {
        const candidates = knownCommands[t.toLowerCase()];
        const hit = candidates?.find((p) => p && fs.existsSync(p));
        if (hit) resolvedTarget = hit;
      }
      if (fs.existsSync(resolvedTarget)) {
        const errMsg = await shell.openPath(resolvedTarget);
        if (!errMsg) return { ok: true };
      }
      // Fallback universal para comandos en PATH (code, wt.exe, explorer.exe) o accesos especiales
      spawn("cmd.exe", ["/c", "start", "", resolvedTarget], {
        detached: true,
        windowsHide: true,
        stdio: "ignore",
      }).unref();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  // Detecta si existe una app de escritorio / PWA instalada para YouTube, YouTube Music o Spotify
  function findInstalledMediaApp(plat) {
    const lnkRoots = [
      path.join(os.homedir(), "Desktop"),
      path.join(process.env.APPDATA || "", "Microsoft", "Windows", "Start Menu", "Programs"),
      path.join(process.env.ProgramData || "C:\\ProgramData", "Microsoft", "Windows", "Start Menu", "Programs"),
    ].filter((d) => d && fs.existsSync(d));

    const matchName =
      plat === "youtube music"
        ? /^youtube\s*music\.lnk$/i
        : plat === "spotify"
          ? /^spotify\.lnk$/i
          : /^youtube\.lnk$/i;

    const searchLnk = (dir, depth = 0) => {
      if (depth > 3) return null;
      let entries = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return null;
      }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          const hit = searchLnk(full, depth + 1);
          if (hit) return hit;
        } else if (e.isFile() && matchName.test(e.name)) {
          return full;
        }
      }
      return null;
    };

    if (plat === "spotify") {
      const spotifyExe = path.join(process.env.APPDATA || "", "Spotify", "Spotify.exe");
      if (fs.existsSync(spotifyExe)) return { kind: "spotify", exe: spotifyExe };
    }

    for (const r of lnkRoots) {
      const lnkPath = searchLnk(r, 0);
      if (!lnkPath) continue;
      try {
        const info = shell.readShortcutLink(lnkPath);
        const target = info?.target || "";
        const args = info?.args || "";
        // PWA de Chrome o Edge (chrome_proxy.exe / msedge_proxy.exe)
        if (/(chrome|msedge)_proxy\.exe$/i.test(target)) {
          const browserExe = target.replace(/_proxy\.exe$/i, ".exe");
          const profMatch = args.match(/--profile-directory=(?:"([^"]+)"|(\S+))/i);
          const profileDir = profMatch ? profMatch[1] || profMatch[2] : "";
          if (fs.existsSync(browserExe)) {
            return { kind: "pwa", browserExe, profileDir, lnkPath };
          }
        }
        return { kind: "lnk", lnkPath };
      } catch {
        return { kind: "lnk", lnkPath };
      }
    }
    return null;
  }

  // Reproduce directamente el primer video oficial en YouTube / YouTube Music (priorizando app instalada)
  ipcMain.handle("island:play-media-query", async (_e, query, platform) => {
    const q = String(query || "").trim();
    const plat = String(platform || "youtube").toLowerCase();
    if (!q) return { ok: false };
    const enc = encodeURIComponent(q);
    const installedApp = findInstalledMediaApp(plat);

    if (plat === "spotify") {
      try {
        if (installedApp) {
          await shell.openExternal(`spotify:search:${enc}`);
          return { ok: true, direct: false, usedApp: true, platform: "Spotify" };
        }
        await shell.openExternal(`https://open.spotify.com/search/${enc}`);
        return { ok: true, direct: false, usedApp: false, platform: "Spotify" };
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    }

    // Busca el primer video real (videoRenderer salta Shorts/memes) y corta apenas encuentra match
    const videoId = await new Promise((resolve) => {
      let settled = false;
      let fallbackId = "";
      const done = (val) => {
        if (settled) return;
        settled = true;
        resolve(val);
      };
      const req = https.get(
        `https://www.youtube.com/results?search_query=${enc}`,
        {
          timeout: 6500,
          headers: {
            "User-Agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
            "Accept-Language": "es-BO,es;q=0.9",
          },
        },
        (res) => {
          let tail = "";
          res.on("data", (chunk) => {
            if (settled) return;
            const text = tail + chunk.toString("utf8");
            const vr = text.match(/"videoRenderer":\{"videoId":"([a-zA-Z0-9_-]{11})"/);
            if (vr) {
              req.destroy();
              done(vr[1]);
              return;
            }
            if (!fallbackId) {
              const anyM = text.match(/"videoId":"([a-zA-Z0-9_-]{11})"/);
              if (anyM) fallbackId = anyM[1];
            }
            tail = text.slice(-96);
          });
          res.on("end", () => done(fallbackId));
        },
      );
      req.on("error", () => done(fallbackId));
      req.on("timeout", () => {
        req.destroy();
        done(fallbackId);
      });
    });

    let url = "";
    if (videoId) {
      url =
        plat === "youtube music"
          ? `https://music.youtube.com/watch?v=${videoId}`
          : `https://www.youtube.com/watch?v=${videoId}`;
    } else {
      url =
        plat === "youtube music"
          ? `https://music.youtube.com/search?q=${enc}`
          : `https://www.youtube.com/results?search_query=${enc}`;
    }
    try {
      // Si tiene la app de escritorio PWA instalada (ej. YouTube de Chrome):
      // cierra la ventana anterior dedicada de YouTube (sin tocar el navegador normal)
      // para reemplazar la canción en una sola ventana y que nunca suenen dos a la vez.
      if (installedApp && installedApp.kind === "pwa") {
        await new Promise((resolve) => {
          const titleSuffix = plat === "youtube music" ? "YouTube Music" : "YouTube";
          const psClose =
            `Get-Process -Name chrome,msedge -ErrorAction SilentlyContinue | ` +
            `Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -match ' - ${titleSuffix}$' } | ` +
            `ForEach-Object { $_.CloseMainWindow() | Out-Null }`;
          execFile(
            PS_EXE,
            ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", psClose],
            { windowsHide: true, timeout: 1500 },
            () => resolve(),
          );
        });
        const launchArgs = [];
        if (installedApp.profileDir) {
          launchArgs.push(`--profile-directory=${installedApp.profileDir}`);
        }
        launchArgs.push(`--app=${url}`);
        spawn(installedApp.browserExe, launchArgs, { detached: true, stdio: "ignore" }).unref();
        return { ok: true, direct: Boolean(videoId), usedApp: true, videoId, url };
      }
      await shell.openExternal(url);
      return { ok: true, direct: Boolean(videoId), usedApp: false, videoId, url };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.handle("island:close-app", async (_e, nameQuery) => {
    const safe = String(nameQuery || "")
      .replace(/[^a-zA-Z0-9 _.-]/g, "")
      .trim();
    if (!safe) return { ok: false };
    return await new Promise((resolve) => {
      const script =
        `$p = Get-Process -ErrorAction SilentlyContinue | Where-Object { ` +
        `  ($_.ProcessName -like '*${safe}*' -or $_.MainWindowTitle -like '*${safe}*') -and $_.MainWindowHandle -ne 0 ` +
        `}; ` +
        `if ($p) { $p | ForEach-Object { $_.CloseMainWindow() | Out-Null }; 'OK' } else { 'NONE' }`;
      execFile(
        PS_EXE,
        ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script],
        { windowsHide: true, timeout: 2500 },
        (_err, stdout) => {
          resolve({ ok: (stdout || "").trim() === "OK" });
        },
      );
    });
  });

  ipcMain.handle("island:kb-load", () => {
    try {
      if (fs.existsSync(KB_FILE)) {
        const raw = fs.readFileSync(KB_FILE, "utf8").replace(/^\uFEFF/, "");
        return JSON.parse(raw);
      }
    } catch {
      // ignore
    }
    return { version: 1, patterns: [], aliases: {}, stats: { totalCommands: 0 } };
  });

  ipcMain.handle("island:kb-save", (_e, data) => {
    try {
      fs.mkdirSync(CONFIG_DIR, { recursive: true });
      fs.writeFileSync(KB_FILE, JSON.stringify(data, null, 2), "utf8");
      return true;
    } catch {
      return false;
    }
  });

  // Tools diarios del sistema operativo para Nova (captura, bloqueo, carpetas)
  ipcMain.handle("island:system-action", async (_e, action) => {
    const act = String(action || "").toLowerCase();
    try {
      if (act === "lock") {
        spawn("rundll32.exe", ["user32.dll,LockWorkStation"], { detached: true, stdio: "ignore" }).unref();
        return { ok: true, message: "Pantalla bloqueada." };
      }
      if (act === "minimize_all") {
        const psMin = `(New-Object -ComObject Shell.Application).MinimizeAll()`;
        execFile(PS_EXE, ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", psMin], { windowsHide: true, timeout: 3000 }, () => {});
        return { ok: true, message: "Todas las ventanas minimizadas." };
      }
      if (act === "empty_recycle_bin") {
        const psBin = `Clear-RecycleBin -Force -ErrorAction SilentlyContinue`;
        execFile(PS_EXE, ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", psBin], { windowsHide: true, timeout: 5000 }, () => {});
        return { ok: true, message: "Papelera de reciclaje vaciada." };
      }
      if (act === "sleep") {
        spawn("rundll32.exe", ["powrprof.dll,SetSuspendState", "0,1,0"], { detached: true, stdio: "ignore" }).unref();
        return { ok: true, message: "Suspendiendo tu laptop." };
      }
      if (act === "hibernate") {
        spawn("shutdown.exe", ["/h"], { detached: true, stdio: "ignore", windowsHide: true }).unref();
        return { ok: true, message: "Hibernando tu laptop." };
      }
      if (act === "dnd") {
        await shell.openExternal("ms-settings:quiethours");
        return { ok: true, message: "Abriendo No Molestar para silenciar notificaciones." };
      }
      if (act === "downloads") {
        await shell.openPath(path.join(os.homedir(), "Downloads"));
        return { ok: true, message: "Abriendo Descargas." };
      }
      if (act === "documents") {
        await shell.openPath(path.join(os.homedir(), "Documents"));
        return { ok: true, message: "Abriendo Documentos." };
      }
      if (act === "desktop") {
        await shell.openPath(path.join(os.homedir(), "Desktop"));
        return { ok: true, message: "Abriendo Escritorio." };
      }
      if (act === "university") {
        const uni = fs.existsSync("D:\\UNIVERSIDAD") ? "D:\\UNIVERSIDAD" : os.homedir();
        await shell.openPath(uni);
        return { ok: true, message: "Abriendo tu carpeta de Universidad." };
      }
      if (act === "screenshot" || act.startsWith("screenshot:")) {
        const mode = act.includes(":") ? act.split(":")[1] : "primary";
        const shotsDir = path.join(os.homedir(), "Pictures", "Screenshots");
        fs.mkdirSync(shotsDir, { recursive: true });
        const suffix = mode === "all" ? "_Todas" : mode === "secondary" ? "_P2" : "";
        const filePath = path.join(shotsDir, `Nova${suffix}_${Date.now()}.png`);
        const safePath = filePath.replace(/'/g, "''");
        // Oculta brevemente la isla para que la captura salga limpia sin el panel encima
        if (win && !win.isDestroyed()) {
          try {
            win.setOpacity(0);
          } catch {
            // ignore
          }
          await new Promise((r) => setTimeout(r, 90));
        }
        try {
          await new Promise((resolve) => {
            const boundsExpr =
              mode === "all"
                ? `$b=[System.Windows.Forms.SystemInformation]::VirtualScreen`
                : mode === "secondary"
                  ? `$sec=([System.Windows.Forms.Screen]::AllScreens | Where-Object { -not $_.Primary } | Select-Object -First 1); $b=if($sec){$sec.Bounds}else{[System.Windows.Forms.Screen]::PrimaryScreen.Bounds}`
                  : `$b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds`;
            const psShot =
              `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; ` +
              `${boundsExpr}; ` +
              `$bmp=New-Object System.Drawing.Bitmap($b.Width,$b.Height); ` +
              `$g=[System.Drawing.Graphics]::FromImage($bmp); ` +
              `$g.CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size); ` +
              `$bmp.Save('${safePath}',[System.Drawing.Imaging.ImageFormat]::Png); ` +
              `[System.Windows.Forms.Clipboard]::SetImage($bmp); ` +
              `$g.Dispose(); $bmp.Dispose()`;
            execFile(
              PS_EXE,
              ["-STA", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", psShot],
              { windowsHide: true, timeout: 4500 },
              () => resolve(),
            );
          });
        } finally {
          if (win && !win.isDestroyed()) {
            try {
              win.setOpacity(1);
            } catch {
              // ignore
            }
          }
        }
        // Construye la tarjeta con miniatura para Clips (Portapapeles) al instante (compatible con Electron 45)
        let clipEntry = null;
        try {
          if (fs.existsSync(filePath)) {
            const shotImg = nativeImage.createFromPath(filePath);
            if (!shotImg.isEmpty()) {
              const sz = shotImg.getSize();
              const thumb = sz.width > 160 ? shotImg.resize({ width: 160, quality: "good" }) : shotImg;
              const thumbUrl = `data:image/jpeg;base64,${thumb.toJPEG(80).toString("base64")}`;
              const id = `img:${path.basename(filePath)}`;
              lastShotAt = Date.now();
              lastClipHash = id;
              lastClipEntry = {
                kind: "image",
                id,
                filePath,
                thumbUrl,
                label: `${path.basename(filePath)} · ${sz.width}×${sz.height}`,
              };
              clipEntry = lastClipEntry;
            }
          }
        } catch {
          // ignore
        }
        return {
          ok: fs.existsSync(filePath),
          path: filePath,
          clipEntry,
          message: "Captura guardada en Imágenes y copiada al portapapeles.",
        };
      }
      return { ok: false };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  // Cerebro IA Híbrido (Opción B): Gemini API (si hay key) o Ollama local (100% offline)
  ipcMain.handle("island:nova-llm-route", async (_e, payload) => {
    const utterance = String(payload?.utterance || "").trim();
    const assistantName = String(payload?.assistantName || "Nova");
    const geminiApiKey = String(payload?.geminiApiKey || "").trim();
    const ollamaModel = String(payload?.ollamaModel || "qwen2.5:7b").trim();
    const contextSummary = String(payload?.contextSummary || "");
    const recentTurns = Array.isArray(payload?.recentTurns) ? payload.recentTurns.slice(-8) : [];
    if (!utterance) return { ok: false };

    const systemPrompt =
      `Eres ${assistantName}, un asistente personal inteligente estilo J.A.R.V.I.S. con arquitectura ReAct (Razonar → Actuar) en Windows. ` +
      `Primero RAZONA internamente usando el Contexto Vivo de la PC (ventanas abiertas, archivos recientes en Descargas/Escritorio/Documentos, monitores, tareas y estado del sistema) para entender exactamente qué quiere el usuario sin pedirle que te entrene. ` +
      `Cuando pregunte por siglas o conceptos técnicos (MCP, BaaS, API, Docker, REST, JWT, etc.), responde SIEMPRE en contexto de ingeniería de software y tecnología actual. ` +
      `Responde SIEMPRE SOLO con un JSON válido (sin markdown ni texto fuera del JSON) con este formato:\n` +
      `{"thought":"<razonamiento breve en 1 frase>","actions":[{"tool":"<tool>","arg":"<valor>","platform":"youtube|youtube music|spotify|primary|secondary","level":50}],"reply":"<respuesta corta, serena y natural en español latino>","learn":true}\n` +
      `Tools disponibles:\n` +
      `- play_music (arg: nombre canción/artista, platform: youtube|youtube music|spotify)\n` +
      `- open_app (arg: nombre de la app)\n` +
      `- close_app (arg: nombre de la app)\n` +
      `- close_active_window (cierra la ventana activa actual cuando dice "cierra esto" o "cierra esta ventana")\n` +
      `- focus_app (arg: nombre de proceso/app ya abierta para traerla al primer plano)\n` +
      `- move_window_display (arg: nombre de app o vacío para ventana activa, platform: primary|secondary)\n` +
      `- open_recent_file (arg: tipo o nombre del archivo reciente, ej. "pdf", "video", "captura", "informe")\n` +
      `- open_project (arg: nombre del proyecto existente)\n` +
      `- create_project (arg: nombre de la carpeta/proyecto nuevo a crear y abrir en VS Code; platform: proyectos_personales|escritorio|universidad|documentos)\n` +
      `- modo_programacion | modo_proyecto | modo_semana | modo_casa | modo_universidad | modo_descanso | briefing\n` +
      `- smart_home (arg: lights_on|lights_off)\n` +
      `- mcp_query (arg: pregunta o acción para el servidor MCP externo configurado: estado del servidor, homelab, contenedores Docker, alertas, despliegues o software conectado vía MCP)\n` +
      `- control_media (arg: play_pause|next|prev|vol_up|vol_down|vol_mute)\n` +
      `- set_brightness (level: 10..100)\n` +
      `- start_focus (level: minutos 5..60)\n` +
      `- add_todo (arg: texto de la NUEVA tarea a crear — NUNCA usar para marcar/completar una tarea existente)\n` +
      `- complete_todo (arg: texto, hora o número de una tarea existente a marcar como realizada/completada)\n` +
      `- web_search (arg: búsqueda en Google)\n` +
      `- system_action (arg: screenshot:primary|screenshot:secondary|screenshot:all|lock|downloads|documents|desktop|university|minimize_all|hibernate|sleep)\n` +
      `- chat (si solo es una pregunta conversacional o duda general; no requiere ejecutar tool, solo responder en reply).\n` +
      `Contexto vivo actual de la PC: ${contextSummary}`;

    const parseJsonLoose = (rawText) => {
      const cleaned = String(rawText || "")
        .replace(/^```json\s*/i, "")
        .replace(/^```\s*/i, "")
        .replace(/\s*```$/i, "")
        .trim();
      const firstBrace = cleaned.indexOf("{");
      const lastBrace = cleaned.lastIndexOf("}");
      if (firstBrace < 0 || lastBrace <= firstBrace) return null;
      try {
        return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
      } catch {
        return null;
      }
    };

    // 1. Intentar Gemini API si el usuario configuró su API Key gratuita (con historial multi-turno real)
    if (geminiApiKey) {
      const gemRes = await new Promise((resolve) => {
        const gemHistory = recentTurns.map((t) => ({
          role: t.role === "assistant" ? "model" : "user",
          parts: [{ text: String(t.text || "") }],
        }));
        const body = JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [
            ...gemHistory,
            { role: "user", parts: [{ text: utterance }] },
          ],
          generationConfig: {
            temperature: 0.2,
            responseMimeType: "application/json",
          },
        });
        const req = https.request(
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(geminiApiKey)}`,
          {
            method: "POST",
            timeout: 8000,
            headers: {
              "Content-Type": "application/json",
              "Content-Length": Buffer.byteLength(body),
            },
          },
          (res) => {
            let data = "";
            res.on("data", (c) => (data += c));
            res.on("end", () => {
              try {
                const j = JSON.parse(data);
                const text = j?.candidates?.[0]?.content?.parts?.[0]?.text || "";
                const parsed = parseJsonLoose(text);
                resolve(parsed ? { ok: true, provider: "gemini", data: parsed } : { ok: false });
              } catch {
                resolve({ ok: false });
              }
            });
          },
        );
        req.on("error", () => resolve({ ok: false }));
        req.on("timeout", () => {
          req.destroy();
          resolve({ ok: false });
        });
        req.write(body);
        req.end();
      });
      if (gemRes.ok) return gemRes;
    }

    // 2. Fallback automático a Ollama local (http://127.0.0.1:11434) con keep_alive=90s
    // para liberar automáticamente el 100% de la VRAM de tu RTX 5050 cuando no le hablas
    const http = require("http");
    const ollamaRes = await new Promise((resolve) => {
      const ollamaHistory = recentTurns.map((t) => ({
        role: t.role === "assistant" ? "assistant" : "user",
        content: String(t.text || ""),
      }));
      const body = JSON.stringify({
        model: ollamaModel,
        stream: false,
        format: "json",
        keep_alive: "90s",
        options: {
          num_ctx: 2048,
          temperature: 0.2,
        },
        messages: [
          { role: "system", content: systemPrompt },
          ...ollamaHistory,
          { role: "user", content: utterance },
        ],
      });
      const req = http.request(
        "http://127.0.0.1:11434/api/chat",
        {
          method: "POST",
          timeout: 18000,
          headers: {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(body),
          },
        },
        (res) => {
          let data = "";
          res.on("data", (c) => (data += c));
          res.on("end", () => {
            try {
              const j = JSON.parse(data);
              const text = j?.message?.content || "";
              const parsed = parseJsonLoose(text);
              resolve(parsed ? { ok: true, provider: "ollama", data: parsed } : { ok: false });
            } catch {
              resolve({ ok: false });
            }
          });
        },
      );
      req.on("error", () => resolve({ ok: false }));
      req.on("timeout", () => {
        req.destroy();
        resolve({ ok: false });
      });
      req.write(body);
      req.end();
    });
    return ollamaRes;
  });

  // Abre una app (ej. Claude/Copilot), suelta foco de GlassIsland, enfoca la ventana real,
  // hace clic en el área de texto y envía Ctrl+V + Enter a nivel Win32
  ipcMain.handle("island:launch-and-paste", async (_e, target, promptText, appLabel) => {
    const t = String(target || "").trim();
    const txt = String(promptText || "").trim();
    const label = String(appLabel || "").replace(/[^a-zA-Z0-9 _.-]/g, "").trim();
    if (!t) return { ok: false };
    try {
      if (txt) clipboard.writeText(txt);
      // Suelta el foco de GlassIsland para que Windows permita enfocar Copilot/Claude
      if (win && !win.isDestroyed()) {
        try {
          win.blur();
        } catch {
          // ignore
        }
      }
      if (t.startsWith("shell:AppsFolder\\")) {
        spawn("explorer.exe", [t], { detached: true, stdio: "ignore" }).unref();
      } else if (/^(https?|mailto|steam|spotify):/i.test(t)) {
        await shell.openExternal(t);
      } else {
        await shell.openPath(t);
      }
      if (txt) {
        const safeLabel = label || "Copilot";
        const psPaste =
          `Add-Type -TypeDefinition '` +
          `using System; using System.Runtime.InteropServices; ` +
          `public class GIPaste { ` +
          `  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; } ` +
          `  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd); ` +
          `  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect); ` +
          `  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y); ` +
          `  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, uint dwData, UIntPtr dwExtraInfo); ` +
          `  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo); ` +
          `  public static void FocusAndSend(IntPtr hWnd) { ` +
          `    SetForegroundWindow(hWnd); System.Threading.Thread.Sleep(450); ` +
          `    keybd_event(0x11,0,0,UIntPtr.Zero); System.Threading.Thread.Sleep(40); ` +
          `    keybd_event(0x4E,0,0,UIntPtr.Zero); System.Threading.Thread.Sleep(40); ` +
          `    keybd_event(0x4E,0,2,UIntPtr.Zero); System.Threading.Thread.Sleep(40); ` +
          `    keybd_event(0x11,0,2,UIntPtr.Zero); System.Threading.Thread.Sleep(700); ` +
          `    RECT r; if (GetWindowRect(hWnd, out r)) { ` +
          `      int cx = r.Left + (int)((r.Right - r.Left) * 0.56); ` +
          `      int cy = r.Top + (int)((r.Bottom - r.Top) * 0.53); ` +
          `      SetCursorPos(cx, cy); System.Threading.Thread.Sleep(80); ` +
          `      mouse_event(0x02, 0, 0, 0, UIntPtr.Zero); mouse_event(0x04, 0, 0, 0, UIntPtr.Zero); ` +
          `      System.Threading.Thread.Sleep(240); ` +
          `    } ` +
          `    keybd_event(0x11,0,0,UIntPtr.Zero); System.Threading.Thread.Sleep(45); ` +
          `    keybd_event(0x56,0,0,UIntPtr.Zero); System.Threading.Thread.Sleep(45); ` +
          `    keybd_event(0x56,0,2,UIntPtr.Zero); System.Threading.Thread.Sleep(45); ` +
          `    keybd_event(0x11,0,2,UIntPtr.Zero); System.Threading.Thread.Sleep(350); ` +
          `    keybd_event(0x0D,0,0,UIntPtr.Zero); System.Threading.Thread.Sleep(45); ` +
          `    keybd_event(0x0D,0,2,UIntPtr.Zero); ` +
          `  } ` +
          `}'; ` +
          `$hwnd = [IntPtr]::Zero; ` +
          `for ($i = 0; $i -lt 16; $i++) { ` +
          `  Start-Sleep -Milliseconds 350; ` +
          `  $p = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like '*${safeLabel}*' } | Select-Object -First 1; ` +
          `  if ($p) { $hwnd = $p.MainWindowHandle; break } ` +
          `}; ` +
          `if ($hwnd -ne [IntPtr]::Zero) { Start-Sleep -Milliseconds 900; [GIPaste]::FocusAndSend($hwnd) }`;
        execFile(
          PS_EXE,
          ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", psPaste],
          { windowsHide: true, timeout: 12000 },
          () => {},
        );
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  function launchFolderInCode(folderPath) {
    const codeCandidates = [
      path.join(process.env.LOCALAPPDATA || "", "Programs", "Microsoft VS Code", "Code.exe"),
      "C:\\Program Files\\Microsoft VS Code\\Code.exe",
    ];
    const codeExe = codeCandidates.find((p) => fs.existsSync(p));
    if (codeExe) {
      spawn(codeExe, [folderPath], { detached: true, stdio: "ignore" }).unref();
      return { ok: true, path: folderPath, folderName: path.basename(folderPath), openedWith: "Visual Studio Code" };
    }
    shell.openPath(folderPath).catch(() => {});
    return { ok: true, path: folderPath, folderName: path.basename(folderPath), openedWith: "Explorador" };
  }

  ipcMain.handle("island:open-path-in-code", async (_e, folderPath) => {
    const fp = String(folderPath || "").trim();
    if (!fp || !fs.existsSync(fp)) return { ok: false, error: "not_found" };
    return launchFolderInCode(fp);
  });

  // Crea una carpeta de proyecto nuevo (por defecto en proyectos_Personales) y la abre directo en VS Code
  ipcMain.handle("island:create-project", async (_e, rawName, locationHint, openInCode = true) => {
    const cleanName = String(rawName || "")
      .replace(/[<>:"/\\|?*]+/g, "")
      .replace(/\s+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 64);
    if (!cleanName) return { ok: false, error: "invalid_name" };

    const loc = String(locationHint || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");
    let baseDir = "D:\\UNIVERSIDAD\\proyectos_Personales";
    if (loc.includes("escritorio") || loc.includes("desktop")) {
      baseDir = path.join(os.homedir(), "Desktop");
    } else if (loc.includes("documento") || loc.includes("document")) {
      baseDir = path.join(os.homedir(), "Documents");
    } else if ((loc.includes("universidad") || loc.includes("uni")) && !loc.includes("personal")) {
      baseDir = "D:\\UNIVERSIDAD";
    }
    if (!fs.existsSync(baseDir)) {
      baseDir = path.join(os.homedir(), "Desktop");
    }
    const targetPath = path.join(baseDir, cleanName);
    const existed = fs.existsSync(targetPath);
    try {
      fs.mkdirSync(targetPath, { recursive: true });
      let opened = null;
      if (openInCode !== false) {
        opened = launchFolderInCode(targetPath);
      }
      return {
        ok: true,
        path: targetPath,
        folderName: cleanName,
        baseName: path.basename(baseDir),
        existed,
        openedWith: opened?.openedWith || "VS Code",
      };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  // Lista los proyectos más recientes del usuario (ordenados por última modificación) para "Modo Proyecto"
  ipcMain.handle("island:list-recent-projects", async () => {
    const roots = [
      "D:\\UNIVERSIDAD\\proyectos_Personales",
      path.join(os.homedir(), "Desktop"),
      "D:\\UNIVERSIDAD",
    ].filter((d) => fs.existsSync(d));
    const skip = new Set(["node_modules", ".git", ".venv", "dist", "build", "__macosx", ".vscode"]);
    const seen = new Set();
    const list = [];
    for (const root of roots) {
      let entries = [];
      try {
        entries = fs.readdirSync(root, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        if (!e.isDirectory() || skip.has(e.name.toLowerCase())) continue;
        const full = path.join(root, e.name);
        const low = full.toLowerCase();
        if (seen.has(low)) continue;
        seen.add(low);
        let mtime = 0;
        try {
          mtime = fs.statSync(full).mtimeMs;
        } catch {
          mtime = 0;
        }
        list.push({
          name: e.name,
          path: full,
          parent: path.basename(root),
          mtime,
        });
      }
    }
    list.sort((a, b) => b.mtime - a.mtime);
    return list.slice(0, 6);
  });

  ipcMain.handle("island:open-project-terminal", async (_e, query) => {
    const list = await ipcMain._events?.["island:find-projects"] ? [] : [];
    void list;
    const normFolder = (s) =>
      String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
    const qNorm = normFolder(query);
    if (!qNorm) return { ok: false };
    const roots = ["D:\\UNIVERSIDAD\\proyectos_Personales", "D:\\UNIVERSIDAD", path.join(os.homedir(), "Desktop")].filter((d) => fs.existsSync(d));
    const skip = new Set(["node_modules", ".git", ".venv", "dist", "build", "__macosx"]);
    let foundPath = "";
    const walk = (dir, depth = 0) => {
      if (depth > 3 || foundPath) return;
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (!e.isDirectory() || skip.has(e.name.toLowerCase())) continue;
        const full = path.join(dir, e.name);
        const n = normFolder(e.name);
        if (n === qNorm || n.includes(qNorm)) { foundPath = full; return; }
        walk(full, depth + 1);
      }
    };
    for (const r of roots) walk(r, 0);
    if (!foundPath) return { ok: false };
    spawn("wt.exe", ["-d", foundPath], { detached: true, stdio: "ignore" }).on("error", () => {
      spawn("cmd.exe", ["/c", "start", "powershell.exe", "-NoExit", "-Command", `Set-Location '${foundPath}'`], { detached: true, stdio: "ignore" }).unref();
    }).unref();
    return { ok: true, folderName: path.basename(foundPath), path: foundPath };
  });

  ipcMain.handle("island:project-git-status", async (_e, query) => {
    const normFolder = (s) =>
      String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
    const qNorm = normFolder(query);
    if (!qNorm) return { ok: false };
    const roots = ["D:\\UNIVERSIDAD\\proyectos_Personales", "D:\\UNIVERSIDAD"].filter((d) => fs.existsSync(d));
    const skip = new Set(["node_modules", ".git", ".venv", "dist", "build", "__macosx"]);
    let foundPath = "";
    const walk = (dir, depth = 0) => {
      if (depth > 3 || foundPath) return;
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (!e.isDirectory() || skip.has(e.name.toLowerCase())) continue;
        const full = path.join(dir, e.name);
        const n = normFolder(e.name);
        if (n === qNorm || n.includes(qNorm)) { foundPath = full; return; }
        walk(full, depth + 1);
      }
    };
    for (const r of roots) walk(r, 0);
    if (!foundPath || !fs.existsSync(path.join(foundPath, ".git"))) {
      return { ok: false, error: "no_git" };
    }
    return await new Promise((resolve) => {
      execFile(
        "git",
        ["-C", foundPath, "status", "--short", "--branch"],
        { windowsHide: true, timeout: 4000 },
        (_err, stdout) => {
          const lines = (stdout || "").trim().split(/\r?\n/).filter(Boolean);
          const branchLine = (lines[0] || "").replace(/^##\s*/, "");
          const changes = Math.max(0, lines.length - 1);
          resolve({
            ok: true,
            folderName: path.basename(foundPath),
            branch: branchLine.split("...")[0] || "main",
            changes,
          });
        },
      );
    });
  });

  ipcMain.handle("island:find-projects", async (_e, query) => {
    const normFolder = (s) =>
      String(s || "")
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/\bprimero?\b/g, "1")
        .replace(/\bsegundo?\b/g, "2")
        .replace(/\btercero?\b/g, "3")
        .replace(/[^a-z0-9]/g, "");
    const qNorm = normFolder(query);
    if (!qNorm) return [];

    const searchRoots = [
      "D:\\UNIVERSIDAD\\proyectos_Personales",
      "D:\\UNIVERSIDAD",
      path.join(os.homedir(), "Desktop"),
      path.join(os.homedir(), "Documents"),
      path.join(os.homedir(), "Projects"),
    ].filter((d) => fs.existsSync(d));

    const skipDirs = new Set([
      "node_modules", ".git", ".venv", "venv", "dist", "build", "bin", "obj", "__pycache__", "__macosx", ".next", ".idea", ".vscode",
    ]);

    const seen = new Set();
    const matches = [];

    const walkDirs = (dir, depth = 0) => {
      if (depth > 3) return;
      let entries = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (skipDirs.has(entry.name.toLowerCase())) continue;
        const full = path.join(dir, entry.name);
        const lowFull = full.toLowerCase();
        if (seen.has(lowFull)) continue;
        seen.add(lowFull);

        const n = normFolder(entry.name);
        if (n && (n === qNorm || n.includes(qNorm) || qNorm.includes(n))) {
          const score =
            n === qNorm
              ? 1.0
              : Math.min(n.length, qNorm.length) / Math.max(n.length, qNorm.length);
          matches.push({
            name: entry.name,
            path: full,
            parent: path.basename(path.dirname(full)),
            score,
          });
        }
        walkDirs(full, depth + 1);
      }
    };

    for (const root of searchRoots) walkDirs(root, 0);
    matches.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    return matches.slice(0, 6);
  });

  ipcMain.handle("island:open-project", async (_e, query) => {
    const normFolder = (s) =>
      String(s || "")
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/\bprimero?\b/g, "1")
        .replace(/\bsegundo?\b/g, "2")
        .replace(/\btercero?\b/g, "3")
        .replace(/[^a-z0-9]/g, "");
    const qNorm = normFolder(query);
    if (!qNorm) return { ok: false, error: "empty" };

    const searchRoots = [
      "D:\\UNIVERSIDAD\\proyectos_Personales",
      "D:\\UNIVERSIDAD",
      path.join(os.homedir(), "Desktop"),
      path.join(os.homedir(), "Documents"),
      path.join(os.homedir(), "Projects"),
    ].filter((d) => fs.existsSync(d));

    const skipDirs = new Set([
      "node_modules", ".git", ".venv", "venv", "dist", "build", "bin", "obj", "__pycache__", "__macosx", ".next", ".idea", ".vscode",
    ]);

    const seen = new Set();
    const matches = [];
    const walkDirs = (dir, depth = 0) => {
      if (depth > 3) return;
      let entries = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (skipDirs.has(entry.name.toLowerCase())) continue;
        const full = path.join(dir, entry.name);
        const lowFull = full.toLowerCase();
        if (seen.has(lowFull)) continue;
        seen.add(lowFull);
        const n = normFolder(entry.name);
        if (n && (n === qNorm || n.includes(qNorm) || qNorm.includes(n))) {
          const score =
            n === qNorm
              ? 1.0
              : Math.min(n.length, qNorm.length) / Math.max(n.length, qNorm.length);
          matches.push({ name: entry.name, path: full, parent: path.basename(path.dirname(full)), score });
        }
        walkDirs(full, depth + 1);
      }
    };
    for (const root of searchRoots) walkDirs(root, 0);
    if (matches.length === 0) return { ok: false, error: "not_found" };
    matches.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    return launchFolderInCode(matches[0].path);
  });

  ipcMain.handle("island:pick-files", async () => {
    if (!win) return [];
    const res = await dialog.showOpenDialog(win, { properties: ["openFile", "multiSelections"] });
    if (res.canceled) return [];
    return res.filePaths.map((p) => {
      let sz = 0;
      try {
        sz = fs.statSync(p).size;
      } catch {
        // ignore
      }
      return { path: p, name: path.basename(p), size_bytes: sz };
    });
  });

  ipcMain.handle("island:pick-folder", async () => {
    if (!win) return "";
    const res = await dialog.showOpenDialog(win, { properties: ["openDirectory"] });
    return res.canceled || !res.filePaths[0] ? "" : res.filePaths[0];
  });

  // Selector nativo de imagen de portada para cualquier tarjeta del Home (optimizada <= 640px)
  ipcMain.handle("island:pick-cover-image", async () => {
    if (!win) return "";
    const res = await dialog.showOpenDialog(win, {
      title: "Elige una imagen de portada para esta tarjeta",
      properties: ["openFile"],
      filters: [{ name: "Imágenes", extensions: ["png", "jpg", "jpeg", "webp"] }],
    });
    if (res.canceled || !res.filePaths[0]) return "";
    try {
      let img = nativeImage.createFromPath(res.filePaths[0]);
      if (img.isEmpty()) return "";
      const sz = img.getSize();
      if (sz.width > 640) {
        img = img.resize({ width: 640, quality: "good" });
      }
      const jpg = img.toJPEG(84);
      return `data:image/jpeg;base64,${jpg.toString("base64")}`;
    } catch {
      return "";
    }
  });

  let cachedInstalledApps = null;

  ipcMain.handle("island:list-installed-apps", async () => {
    if (cachedInstalledApps) return cachedInstalledApps;
    const roots = [
      path.join(process.env.APPDATA || "", "Microsoft", "Windows", "Start Menu", "Programs"),
      path.join(process.env.ProgramData || "C:\\ProgramData", "Microsoft", "Windows", "Start Menu", "Programs"),
      path.join(os.homedir(), "Desktop"),
      path.join("C:\\Users\\Public", "Desktop"),
    ].filter((d) => d && fs.existsSync(d));

    const found = new Map();
    const skipRe = /\b(uninstall|desinstalar|unins\d+|readme|license|help|ayuda|manual|website|update|updater|setup|install)\b/i;

    const walk = (dir, depth = 0) => {
      if (depth > 3) return;
      let entries = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full, depth + 1);
        } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".url")) {
          const displayName = entry.name.replace(/\.url$/i, "").trim();
          if (!displayName || skipRe.test(displayName)) continue;
          try {
            const rawUrl = fs.readFileSync(full, "utf8");
            const urlM = rawUrl.match(/^URL=(.+)$/im);
            const targetUrl = (urlM?.[1] || "").trim().replace(/^"|"$/g, "");
            // Incluye juegos/apps por protocolo (Steam, Epic, Riot, Battle.net, Ubisoft)
            if (!/^(steam|com\.epicgames\.launcher|riotclient|uplay|battlenet|epicgames):/i.test(targetUrl)) continue;
            const key = displayName.toLowerCase();
            if (!found.has(key)) {
              found.set(key, {
                name: displayName,
                exePath: targetUrl,
                lnkPath: full,
                processName: displayName.replace(/[^a-zA-Z0-9]/g, ""),
              });
            }
          } catch {
            // ignore
          }
        } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".lnk")) {
          const displayName = entry.name.replace(/\.lnk$/i, "").trim();
          if (!displayName || skipRe.test(displayName)) continue;
          try {
            const lnk = shell.readShortcutLink(full);
            const target = lnk?.target || "";
            if (!target || !target.toLowerCase().endsWith(".exe")) continue;
            if (!fs.existsSync(target)) continue;
            const procBase = path.basename(target, path.extname(target));
            if (skipRe.test(procBase)) continue;
            const key = displayName.toLowerCase();
            if (!found.has(key)) {
              found.set(key, {
                name: displayName,
                exePath: target,
                lnkPath: full,
                processName: procBase,
              });
            }
          } catch {
            // ignore broken shortcut
          }
        }
      }
    };

    for (const r of roots) walk(r, 0);

    // También incluye TODAS las apps del Menú Inicio de Windows (UWP / Microsoft Store / MSIX)
    await new Promise((resolve) => {
      execFile(
        PS_EXE,
        [
          "-NoProfile",
          "-NonInteractive",
          "-WindowStyle",
          "Hidden",
          "-Command",
          "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; Get-StartApps | Select-Object Name, AppID | ConvertTo-Json -Compress",
        ],
        { windowsHide: true, timeout: 4500, maxBuffer: 2 * 1024 * 1024 },
        (_err, stdout) => {
          try {
            const parsed = JSON.parse((stdout || "").trim());
            const arr = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
            for (const item of arr) {
              const name = String(item?.Name || "").trim();
              const appId = String(item?.AppID || "").trim();
              if (!name || !appId || skipRe.test(name)) continue;
              const key = name.toLowerCase();
              if (!found.has(key)) {
                const isExePath = appId.toLowerCase().endsWith(".exe") && fs.existsSync(appId);
                const isProtoUrl = /^(steam|com\.epicgames\.launcher|riotclient|uplay|battlenet|epicgames):/i.test(appId);
                found.set(key, {
                  name,
                  exePath: isExePath || isProtoUrl ? appId : `shell:AppsFolder\\${appId}`,
                  lnkPath: isExePath || isProtoUrl ? appId : `shell:AppsFolder\\${appId}`,
                  processName: isExePath
                    ? path.basename(appId, ".exe")
                    : name.replace(/[^a-zA-Z0-9]/g, ""),
                });
              }
            }
          } catch {
            // ignore
          }
          resolve();
        },
      );
    });

    cachedInstalledApps = Array.from(found.values()).sort((a, b) =>
      a.name.localeCompare(b.name, "es"),
    );
    return cachedInstalledApps;
  });

  // Extrae logo PNG de alta resolución (150x150) desde VisualElementsManifest.xml si existe junto al .exe
  function tryReadVisualElementsLogo(exeFile) {
    try {
      const dir = path.dirname(exeFile);
      const stem = path.basename(exeFile, path.extname(exeFile));
      const directXml = path.join(dir, `${stem}.VisualElementsManifest.xml`);
      let xmlPath = fs.existsSync(directXml) ? directXml : "";
      if (!xmlPath && fs.existsSync(dir)) {
        const foundXml = fs.readdirSync(dir).find((f) => f.toLowerCase().endsWith(".visualelementsmanifest.xml"));
        if (foundXml) xmlPath = path.join(dir, foundXml);
      }
      // Si es Antigravity.exe sin manifest propio, reutiliza el logo oficial 150x150 de Antigravity IDE si existe
      if (!xmlPath && /antigravity/i.test(stem)) {
        const siblingIdeXml = path.join(
          process.env.LOCALAPPDATA || "",
          "Programs",
          "Antigravity IDE",
          "Antigravity IDE.VisualElementsManifest.xml",
        );
        if (fs.existsSync(siblingIdeXml)) {
          const ideDir = path.dirname(siblingIdeXml);
          const xml = fs.readFileSync(siblingIdeXml, "utf8");
          const m = xml.match(/Square150x150Logo="([^"]+)"/i) || xml.match(/Square70x70Logo="([^"]+)"/i);
          if (m?.[1]) {
            const logoFull = path.join(ideDir, m[1]);
            if (fs.existsSync(logoFull)) {
              const ni = nativeImage.createFromPath(logoFull);
              if (!ni.isEmpty()) return ni.toDataURL();
            }
          }
        }
      }
      if (xmlPath && fs.existsSync(xmlPath)) {
        const xml = fs.readFileSync(xmlPath, "utf8");
        const m = xml.match(/Square150x150Logo="([^"]+)"/i) || xml.match(/Square70x70Logo="([^"]+)"/i);
        if (m?.[1]) {
          const logoFull = path.join(path.dirname(xmlPath), m[1]);
          if (fs.existsSync(logoFull)) {
            const ni = nativeImage.createFromPath(logoFull);
            if (!ni.isEmpty()) return ni.toDataURL();
          }
        }
      }
    } catch {
      // ignore
    }
    return "";
  }

  async function loadIconFileAsDataUrl(iconFilePath) {
    const clean = String(iconFilePath || "").trim().replace(/^"|"$/g, "");
    if (!clean || !fs.existsSync(clean)) return "";
    try {
      const ni = nativeImage.createFromPath(clean);
      if (!ni.isEmpty()) {
        const u = ni.toDataURL();
        if (u.length >= 400) return u;
      }
    } catch {
      // fallback
    }
    try {
      const fi = await app.getFileIcon(clean, { size: "large" });
      if (!fi.isEmpty()) {
        const u = fi.toDataURL();
        if (u.length >= 1450) return u;
      }
    } catch {
      // ignore
    }
    return "";
  }

  function findUrlShortcutIconByTarget(protocolUrl) {
    const want = String(protocolUrl || "").trim().toLowerCase();
    if (!want) return "";
    const roots = [
      path.join(os.homedir(), "Desktop"),
      path.join("C:\\Users\\Public", "Desktop"),
      path.join(process.env.APPDATA || "", "Microsoft", "Windows", "Start Menu", "Programs"),
      path.join(process.env.ProgramData || "C:\\ProgramData", "Microsoft", "Windows", "Start Menu", "Programs"),
    ].filter((d) => d && fs.existsSync(d));

    const scan = (dir, depth = 0) => {
      if (depth > 3) return "";
      let entries = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return "";
      }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          const hit = scan(full, depth + 1);
          if (hit) return hit;
        } else if (e.isFile() && e.name.toLowerCase().endsWith(".url")) {
          try {
            const raw = fs.readFileSync(full, "utf8");
            const urlM = raw.match(/^URL=(.+)$/im);
            const u = (urlM?.[1] || "").trim().replace(/^"|"$/g, "").toLowerCase();
            if (u === want) {
              const icoM = raw.match(/^IconFile=(.+)$/im);
              const icoPath = (icoM?.[1] || "").trim().replace(/^"|"$/g, "");
              if (icoPath && fs.existsSync(icoPath)) return icoPath;
            }
          } catch {
            // ignore
          }
        }
      }
      return "";
    };

    for (const r of roots) {
      const hit = scan(r, 0);
      if (hit) return hit;
    }
    return "";
  }

  ipcMain.handle("island:get-app-icon", async (_e, exePath) => {
    const p = String(exePath || "").trim();
    if (!p) return "";
    // 1) Acceso directo .url (juegos de Steam, Epic, etc.)
    if (p.toLowerCase().endsWith(".url") && fs.existsSync(p)) {
      try {
        const raw = fs.readFileSync(p, "utf8");
        const icoM = raw.match(/^IconFile=(.+)$/im);
        if (icoM?.[1]) {
          const dataUrl = await loadIconFileAsDataUrl(icoM[1]);
          if (dataUrl) return dataUrl;
        }
      } catch {
        // ignore
      }
    }
    // 2) Protocolo de juego (steam://rungameid/730 o shell:AppsFolder\steam://rungameid/730)
    const protoClean = p.replace(/^shell:AppsFolder\\/i, "");
    if (/^(steam|com\.epicgames\.launcher|riotclient|uplay|battlenet|epicgames):/i.test(protoClean)) {
      const icoPath = findUrlShortcutIconByTarget(protoClean);
      if (icoPath) {
        const dataUrl = await loadIconFileAsDataUrl(icoPath);
        if (dataUrl) return dataUrl;
      }
      const steamIdM = protoClean.match(/steam:\/\/rungameid\/(\d+)/i);
      if (steamIdM?.[1]) {
        const appId = steamIdM[1];
        const steamCandidates = [
          `C:\\Program Files (x86)\\Steam\\appcache\\librarycache\\${appId}_icon.jpg`,
          `C:\\Program Files (x86)\\Steam\\appcache\\librarycache\\${appId}\\logo.png`,
        ];
        for (const sc of steamCandidates) {
          const dataUrl = await loadIconFileAsDataUrl(sc);
          if (dataUrl) return dataUrl;
        }
      }
      return "";
    }
    // 3) Si es un acceso directo .lnk con IconLocation personalizado (ej. PWAs de Chrome, Personal - Brave, DiscoClaro)
    if (p.toLowerCase().endsWith(".lnk") && fs.existsSync(p)) {
      try {
        const lnk = shell.readShortcutLink(p);
        const iconLoc = String(lnk?.icon || "").split(",")[0].trim();
        if (iconLoc && fs.existsSync(iconLoc) && !iconLoc.toLowerCase().endsWith(".exe")) {
          const ni = nativeImage.createFromPath(iconLoc);
          if (!ni.isEmpty()) return ni.toDataURL();
        }
        if (lnk?.target && fs.existsSync(lnk.target)) {
          const manifestLogo = tryReadVisualElementsLogo(lnk.target);
          if (manifestLogo) return manifestLogo;
        }
        const lnkIcon = await app.getFileIcon(p, { size: "large" });
        if (!lnkIcon.isEmpty()) {
          const dUrl = lnkIcon.toDataURL();
          if (dUrl.length >= 1450) return dUrl;
        }
      } catch {
        // fallback al .exe
      }
    }
    if (!p.startsWith("shell:") && fs.existsSync(p)) {
      const manifestLogo = tryReadVisualElementsLogo(p);
      if (manifestLogo) return manifestLogo;
      try {
        const img = await app.getFileIcon(p, { size: "large" });
        const dUrl = img.toDataURL();
        // Descarta el icono genérico vacío de Windows (~850-1200 chars) para permitir SVG oficial o avatar limpio
        return dUrl.length >= 1450 ? dUrl : "";
      } catch {
        return "";
      }
    }
    if (p.startsWith("shell:AppsFolder\\")) {
      const appId = p.slice("shell:AppsFolder\\".length);
      const pfn = appId.split("!")[0].replace(/[^a-zA-Z0-9._-]/g, "");
      if (!pfn) return "";
      return await new Promise((resolve) => {
        const script =
          `$pkg = Get-AppxPackage | Where-Object { $_.PackageFamilyName -eq '${pfn}' } | Select-Object -First 1; ` +
          `if ($pkg -and $pkg.InstallLocation) { ` +
          `  $imgs = Get-ChildItem -Path $pkg.InstallLocation -Recurse -Include *Logo*.png,*icon*.png,*.png -ErrorAction SilentlyContinue | ` +
          `    Where-Object { $_.Name -notmatch 'Splash|Wide|Badge|contrast' -and $_.Length -gt 800 } | ` +
          `    Sort-Object { if($_.Name -match 'Square150|Square44|StoreLogo|AppIcon|icon'){0}else{1} }, Length -Descending | Select-Object -First 1; ` +
          `  if ($imgs) { [Convert]::ToBase64String([IO.File]::ReadAllBytes($imgs.FullName)) } ` +
          `}`;
        execFile(
          PS_EXE,
          ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script],
          { windowsHide: true, timeout: 4000, maxBuffer: 4 * 1024 * 1024 },
          (_err, stdout) => {
            const b64 = (stdout || "").trim();
            resolve(b64 ? `data:image/png;base64,${b64}` : "");
          },
        );
      });
    }
    return "";
  });

  ipcMain.handle("island:pick-app", async () => {
    if (!win) return null;
    const res = await dialog.showOpenDialog(win, {
      title: "Selecciona un programa oficial (.exe o acceso directo .lnk)",
      properties: ["openFile"],
      filters: [{ name: "Aplicaciones de Windows", extensions: ["exe", "lnk"] }],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    let targetPath = res.filePaths[0];
    if (targetPath.toLowerCase().endsWith(".lnk")) {
      try {
        const resolved = shell.readShortcutLink(targetPath);
        if (resolved && resolved.target && fs.existsSync(resolved.target)) {
          targetPath = resolved.target;
        }
      } catch {
        // conservar .lnk
      }
    }
    let iconDataUrl = "";
    try {
      const iconImg = await app.getFileIcon(targetPath, { size: "large" });
      iconDataUrl = iconImg.toDataURL();
    } catch {
      iconDataUrl = "";
    }
    const base = path.basename(targetPath, path.extname(targetPath));
    const prettyName = base.charAt(0).toUpperCase() + base.slice(1);
    return {
      name: prettyName,
      exePath: targetPath,
      processName: base,
      iconDataUrl,
    };
  });

  ipcMain.handle("island:get-app-statuses", (_e, processNames) => {
    return new Promise((resolve) => {
      if (!Array.isArray(processNames) || processNames.length === 0) {
        resolve({});
        return;
      }
      const safe = processNames
        .map((n) => String(n || "").replace(/[^a-zA-Z0-9 _.-]/g, ""))
        .filter(Boolean);
      if (safe.length === 0) {
        resolve({});
        return;
      }
      const listLiteral = safe.map((n) => `'${n}'`).join(",");
      const script =
        `[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; ` +
        `$out=@{}; foreach($n in @(${listLiteral})){ ` +
        `$ps=Get-Process -Name $n -ErrorAction SilentlyContinue; ` +
        `if($ps){ ` +
        `  $mb=[math]::Round((($ps|Measure-Object WorkingSet64 -Sum).Sum)/1MB,0); ` +
        `  $title=($ps | Where-Object { $_.MainWindowTitle } | Select-Object -First 1 -ExpandProperty MainWindowTitle); ` +
        `  $start=($ps | Where-Object { $_.StartTime } | Sort-Object StartTime | Select-Object -First 1 -ExpandProperty StartTime); ` +
        `  $up=if($start){[int]((Get-Date)-$start).TotalSeconds}else{0}; ` +
        `  $out[$n]=@{running=$true;ram_mb=$mb;count=$ps.Count;window_title=[string]$title;uptime_sec=$up} ` +
        `} else { $out[$n]=@{running=$false;ram_mb=0;count=0;window_title='';uptime_sec=0} } }; ` +
        `$out | ConvertTo-Json -Compress`;
      execFile(
        PS_EXE,
        ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script],
        { windowsHide: true, timeout: 3000 },
        (_err, stdout) => {
          try {
            const parsed = JSON.parse((stdout || "").trim());
            resolve(parsed && typeof parsed === "object" ? parsed : {});
          } catch {
            resolve({});
          }
        },
      );
    });
  });

  const weatherCacheByCity = new Map();
  const WEATHER_ES_MAP = [
    [/thundery outbreaks/i, "posibles tormentas eléctricas"],
    [/partly cloudy/i, "parcialmente nublado"],
    [/mostly cloudy/i, "mayormente nublado"],
    [/overcast/i, "nublado"],
    [/clear/i, "despejado"],
    [/sunny/i, "soleado"],
    [/light rain|patchy rain/i, "lluvia ligera"],
    [/moderate rain/i, "lluvia moderada"],
    [/heavy rain/i, "lluvia fuerte"],
    [/mist|fog/i, "neblina"],
  ];

  function translateWeatherCondition(raw) {
    const s = String(raw || "").trim();
    if (!s) return "despejado";
    for (const [re, es] of WEATHER_ES_MAP) {
      if (re.test(s)) return es;
    }
    return s;
  }

  ipcMain.handle("island:get-weather", (_e, cityArg) => {
    const requestedCity = String(cityArg || "Santa Cruz de la Sierra,Bolivia").trim();
    const cacheKey = requestedCity.toLowerCase();
    const now = Date.now();
    const hit = weatherCacheByCity.get(cacheKey);
    if (hit && now - hit.at < 10 * 60 * 1000) {
      return Promise.resolve(hit.data);
    }
    return new Promise((resolve) => {
      const url = `https://wttr.in/${encodeURIComponent(requestedCity)}?format=j1&lang=es`;
      const req = https.get(
        url,
        { timeout: 5500, headers: { "User-Agent": "GlassIsland/1.0", "Accept-Language": "es-BO,es;q=0.9" } },
        (res) => {
          let body = "";
          res.on("data", (chunk) => (body += chunk));
          res.on("end", () => {
            try {
              const j = JSON.parse(body);
              const cur = j.current_condition?.[0];
              const area = j.nearest_area?.[0];
              const rawCond = cur?.lang_es?.[0]?.value || cur?.weatherDesc?.[0]?.value || "despejado";
              const forecast = Array.isArray(j.weather)
                ? j.weather.slice(0, 3).map((d) => {
                    const midday = d?.hourly?.[4] || d?.hourly?.[0];
                    const dCond =
                      midday?.lang_es?.[0]?.value || midday?.weatherDesc?.[0]?.value || "despejado";
                    return {
                      date: String(d?.date || ""),
                      max_c: Number(d?.maxtempC ?? 30),
                      min_c: Number(d?.mintempC ?? 22),
                      condition: translateWeatherCondition(dCond),
                    };
                  })
                : [];
              const data = {
                temp_c: cur ? Number(cur.temp_C) : 28,
                feels_like_c: cur ? Number(cur.FeelsLikeC) : 28,
                humidity: cur ? Number(cur.humidity) : 60,
                condition: translateWeatherCondition(rawCond),
                city:
                  requestedCity.split(",")[0].trim() ||
                  area?.areaName?.[0]?.value ||
                  "Santa Cruz de la Sierra",
                forecast,
              };
              weatherCacheByCity.set(cacheKey, { data, at: Date.now() });
              resolve(data);
            } catch {
              resolve(
                hit?.data || {
                  temp_c: 28,
                  feels_like_c: 28,
                  humidity: 60,
                  condition: "despejado",
                  city: requestedCity.split(",")[0].trim() || "Santa Cruz de la Sierra",
                },
              );
            }
          });
        },
      );
      req.on("error", () =>
        resolve(
          hit?.data || {
            temp_c: 28,
            feels_like_c: 28,
            humidity: 60,
            condition: "sin conexión",
            city: requestedCity.split(",")[0].trim() || "Santa Cruz de la Sierra",
          },
        ),
      );
      req.on("timeout", () => {
        req.destroy();
        resolve(
          hit?.data || {
            temp_c: 28,
            feels_like_c: 28,
            humidity: 60,
            condition: "despejado",
            city: requestedCity.split(",")[0].trim() || "Santa Cruz de la Sierra",
          },
        );
      });
    });
  });

  ipcMain.handle("island:load-config", () => {
    try {
      if (fs.existsSync(CONFIG_FILE)) {
        const raw = fs.readFileSync(CONFIG_FILE, "utf8").replace(/^\uFEFF/, "");
        return JSON.parse(raw);
      }
    } catch {
      // ignore
    }
    return {};
  });

  ipcMain.handle("island:save-config", (_e, data) => {
    try {
      fs.mkdirSync(CONFIG_DIR, { recursive: true });
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(data, null, 2), "utf8");
      return true;
    } catch {
      return false;
    }
  });

  function pcm24kToWavBuffer(pcmBuf) {
    const sampleRate = 24000;
    const numChannels = 1;
    const bitsPerSample = 16;
    const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
    const blockAlign = numChannels * (bitsPerSample / 8);
    const header = Buffer.alloc(44);
    header.write("RIFF", 0);
    header.writeUInt32LE(36 + pcmBuf.length, 4);
    header.write("WAVE", 8);
    header.write("fmt ", 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(numChannels, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(byteRate, 28);
    header.writeUInt16LE(blockAlign, 32);
    header.writeUInt16LE(bitsPerSample, 34);
    header.write("data", 36);
    header.writeUInt32LE(pcmBuf.length, 40);
    return Buffer.concat([header, pcmBuf]);
  }

  function synthesizeGeminiTts(text, geminiVoice, apiKey) {
    return new Promise((resolve) => {
      if (!apiKey || !text) {
        resolve(null);
        return;
      }
      // Instrucción vocal 100% uniforme para que la voz de Nova jamás cambie de timbre, acento ni ritmo entre respuestas
      const body = JSON.stringify({
        contents: [
          {
            parts: [
              {
                text: `Lee exactamente en voz alta en español latino neutro con voz serena, clara y natural (no agregues ni cambies ninguna palabra): "${text}"`,
              },
            ],
          },
        ],
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: geminiVoice || "Charon" },
            },
          },
        },
      });
      const req = https.request(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: "POST",
          agent: GEMINI_HTTPS_AGENT,
          headers: {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(body),
          },
          timeout: 18000,
        },
        (res) => {
          const statusCode = res.statusCode || 0;
          let raw = "";
          res.setEncoding("utf8");
          res.on("data", (chunk) => {
            raw += chunk;
          });
          res.on("end", () => {
            try {
              const parsed = JSON.parse(raw);
              const part = parsed?.candidates?.[0]?.content?.parts?.find(
                (p) => p?.inlineData?.data,
              );
              const b64 = part?.inlineData?.data;
              const mime = String(part?.inlineData?.mimeType || "");
              if (!b64) {
                resolve({ dataUrl: "", wavBuf: null, statusCode });
                return;
              }
              if (mime.includes("wav")) {
                const wavBuf = Buffer.from(b64, "base64");
                resolve({ dataUrl: `data:audio/wav;base64,${b64}`, wavBuf, statusCode });
                return;
              }
              if (mime.includes("mpeg") || mime.includes("mp3")) {
                resolve({ dataUrl: `data:${mime};base64,${b64}`, wavBuf: null, statusCode });
                return;
              }
              const pcmBuf = Buffer.from(b64, "base64");
              const wavBuf = pcm24kToWavBuffer(pcmBuf);
              resolve({
                dataUrl: "data:audio/wav;base64," + wavBuf.toString("base64"),
                wavBuf,
                statusCode,
              });
            } catch {
              resolve({ dataUrl: "", wavBuf: null, statusCode });
            }
          });
        },
      );
      req.on("error", () => resolve(null));
      req.on("timeout", () => {
        req.destroy();
        resolve(null);
      });
      req.write(body);
      req.end();
    });
  }

  function resolveGeminiKey(providedKey) {
    let key = String(providedKey || "").trim();
    if (!key) {
      try {
        if (fs.existsSync(CONFIG_FILE)) {
          const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
          key = String(cfg?.geminiApiKey || "").trim();
        }
      } catch {
        // ignore
      }
    }
    return key;
  }

  function readVoiceCache(voice, text) {
    try {
      const hash = crypto
        .createHash("sha1")
        .update(`${voice}|${text.toLowerCase().trim()}`)
        .digest("hex");
      const wavPath = path.join(VOICE_CACHE_DIR, `${hash}.wav`);
      if (fs.existsSync(wavPath)) {
        const buf = fs.readFileSync(wavPath);
        if (buf.length > 44) {
          return "data:audio/wav;base64," + buf.toString("base64");
        }
      }
    } catch {
      // ignore
    }
    return "";
  }

  function writeVoiceCache(voice, text, wavBuf) {
    if (!wavBuf || wavBuf.length <= 44) return;
    try {
      fs.mkdirSync(VOICE_CACHE_DIR, { recursive: true });
      const hash = crypto
        .createHash("sha1")
        .update(`${voice}|${text.toLowerCase().trim()}`)
        .digest("hex");
      fs.writeFileSync(path.join(VOICE_CACHE_DIR, `${hash}.wav`), wavBuf);
    } catch {
      // ignore
    }
  }

  ipcMain.handle("island:clone-jarvis-ref", async (_e, geminiVoice, geminiApiKey) => {
    const gVoice = String(geminiVoice || "Charon").replace(/^gemini:/, "").trim() || "Charon";
    const key = resolveGeminiKey(geminiApiKey);
    if (!key) {
      return { ok: false, error: "Pega primero tu Gemini API Key en Ajustes." };
    }
    const sampleText =
      "Buenas noches, Jefe. Soy tu asistente personal operativo. Todos los sistemas están en línea, la temperatura es agradable y tus proyectos están listos para continuar cuando tú indiques.";
    const res = await synthesizeGeminiTts(sampleText, gVoice, key);
    if (!res?.wavBuf) {
      return { ok: false, error: "No se pudo generar el clip de referencia con Gemini TTS." };
    }
    try {
      fs.mkdirSync(CONFIG_DIR, { recursive: true });
      fs.writeFileSync(JARVIS_REF_WAV, res.wavBuf);
      return { ok: true, path: JARVIS_REF_WAV, voice: gVoice, bytes: res.wavBuf.length };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  let geminiTtsCooldownUntil = 0;
  let kokoroDownloadPromise = null;

  function ensureKokoroModelsInBackground() {
    const kdir = path.join(CONFIG_DIR, "kokoro");
    const onnxPath = path.join(kdir, "kokoro-v1.0.onnx");
    const voicesPath = path.join(kdir, "voices-v1.0.bin");
    if (fs.existsSync(onnxPath) && fs.existsSync(voicesPath)) return true;
    if (!kokoroDownloadPromise) {
      kokoroDownloadPromise = (async () => {
        try {
          fs.mkdirSync(kdir, { recursive: true });
          const downloadFile = async (url, dest) => {
            if (fs.existsSync(dest) && fs.statSync(dest).size > 1000000) return;
            const res = await fetch(url, { redirect: "follow" });
            if (!res.ok) return;
            const buf = Buffer.from(await res.arrayBuffer());
            const tmp = `${dest}.part`;
            fs.writeFileSync(tmp, buf);
            fs.renameSync(tmp, dest);
          };
          await downloadFile(
            "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx",
            onnxPath,
          );
          await downloadFile(
            "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin",
            voicesPath,
          );
        } catch {
          // ignore network errors; fallback stays active
        } finally {
          kokoroDownloadPromise = null;
        }
      })();
    }
    return false;
  }

  ipcMain.handle("island:voice-speak", async (_e, text, voice, geminiApiKey) => {
    const cleanText = String(text || "").trim();
    const requestedVoice = String(voice || "es-MX-JorgeNeural");
    if (!cleanText) return { audio: "", voice: requestedVoice };

    // 1) Caché instantánea en disco (0 ms, 0 cuota API, 0% GPU)
    const cachedUrl = readVoiceCache(requestedVoice, cleanText);
    if (cachedUrl) {
      callVoice({ cmd: "mute_for", seconds: Math.max(2.0, cleanText.length * 0.07) }, 1200).catch(
        () => {},
      );
      return { audio: cachedUrl, voice: requestedVoice, engine: "cache-0ms" };
    }

    // 1.5) Kokoro-82M ONNX 100% offline rápido en CPU (0% GPU; autodescarga ligera en 1er uso)
    if (requestedVoice.startsWith("kokoro:")) {
      const kVoice = requestedVoice.slice("kokoro:".length).trim() || "em_alex";
      const ready = ensureKokoroModelsInBackground();
      if (ready) {
        const kok = await callVoice({ cmd: "speak_kokoro", text: cleanText, voice: kVoice }, 35000);
        if (kok?.audio) {
          try {
            const b64 = String(kok.audio).replace(/^data:audio\/wav;base64,/, "");
            writeVoiceCache(requestedVoice, cleanText, Buffer.from(b64, "base64"));
          } catch {
            // ignore
          }
          return { audio: kok.audio, voice: requestedVoice, engine: "kokoro-offline" };
        }
      }
      const fallbackVoice = kVoice.startsWith("ef_") ? "es-BO-SofiaNeural" : "es-MX-JorgeNeural";
      return await callVoice({ cmd: "speak", text: cleanText, voice: fallbackVoice }, 12000);
    }

    // 2) Voz clonada 100% offline en GPU local (usando jarvis_ref.wav)
    if (requestedVoice === "clone:jarvis") {
      if (fs.existsSync(JARVIS_REF_WAV)) {
        const cloned = await callVoice(
          { cmd: "speak_clone", text: cleanText, ref_wav: JARVIS_REF_WAV },
          25000,
        );
        if (cloned?.audio) {
          try {
            const b64 = String(cloned.audio).replace(/^data:audio\/wav;base64,/, "");
            writeVoiceCache(requestedVoice, cleanText, Buffer.from(b64, "base64"));
          } catch {
            // ignore
          }
          return { audio: cloned.audio, voice: requestedVoice, engine: "clone-offline" };
        }
      }
      return await callVoice(
        { cmd: "speak", text: cleanText, voice: "es-MX-JorgeNeural" },
        12000,
      );
    }

    // 3) Gemini 2.5 Flash Pro TTS con Circuit-Breaker instantáneo ante cuota agotada (429)
    // Si la cuota gratuita diaria de Gemini (15 req/día) se agotó, pasa en 0 ms a la voz Jarvis grave sin demoras ni cortes
    if (requestedVoice.startsWith("gemini:")) {
      const gVoice = requestedVoice.slice("gemini:".length).trim() || "Charon";
      const key = resolveGeminiKey(geminiApiKey);
      if (key && Date.now() >= geminiTtsCooldownUntil) {
        callVoice({ cmd: "mute_for", seconds: Math.max(2.5, cleanText.length * 0.08) }, 1500).catch(
          () => {},
        );
        const result = await synthesizeGeminiTts(cleanText, gVoice, key);
        if (result?.statusCode === 429) {
          // Cuota de Gemini TTS agotada: activa circuit-breaker por 10 min para responder al instante sin pausas
          geminiTtsCooldownUntil = Date.now() + 10 * 60 * 1000;
        } else if (result?.dataUrl) {
          if (result.wavBuf) {
            writeVoiceCache(requestedVoice, cleanText, result.wavBuf);
            if (!fs.existsSync(JARVIS_REF_WAV) && gVoice === "Charon" && result.wavBuf.length > 48000) {
              try {
                fs.writeFileSync(JARVIS_REF_WAV, result.wavBuf);
              } catch {
                // ignore
              }
            }
          }
          return { audio: result.dataUrl, voice: requestedVoice, engine: "gemini-tts" };
        }
      }
      // Respaldo instantáneo (250 ms) con timbre grave estilo J.A.R.V.I.S. en español latino puro
      const isMale = /charon|fenrir|puck|orus/i.test(gVoice);
      const fallbackVoice = isMale ? "es-MX-JorgeNeural" : "es-BO-SofiaNeural";
      return await callVoice({ cmd: "speak", text: cleanText, voice: fallbackVoice }, 12000);
    }

    return await callVoice(
      { cmd: "speak", text: cleanText, voice: requestedVoice },
      12000,
    );
  });

  ipcMain.handle("island:get-disk-summary", () => {
    return new Promise((resolve) => {
      const http = require("http");
      const req = http.get("http://127.0.0.1:8347/summary", { timeout: 1800 }, (res) => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (c) => {
          raw += c;
        });
        res.on("end", () => {
          try {
            const parsed = JSON.parse(raw);
            const vols = Array.isArray(parsed?.volumes)
              ? parsed.volumes.map((v) => ({
                  name: v?.volume?.name || "C:",
                  freeGb: Math.round(((v?.volume?.free_bytes || 0) / 1e9) * 10) / 10,
                  totalGb: Math.round(((v?.volume?.total_bytes || 0) / 1e9) * 10) / 10,
                  usedPct: v?.volume?.total_bytes
                    ? Math.round(((v.volume.used_bytes || 0) / v.volume.total_bytes) * 100)
                    : 0,
                }))
              : [];
            resolve({ ok: vols.length > 0, volumes: vols });
          } catch {
            resolve({ ok: false, volumes: [] });
          }
        });
      });
      req.on("error", () => resolve({ ok: false, volumes: [] }));
      req.on("timeout", () => {
        req.destroy();
        resolve({ ok: false, volumes: [] });
      });
    });
  });

  ipcMain.handle("island:smart-home", (_e, webhookUrl, action) => {
    return new Promise((resolve) => {
      const target = String(webhookUrl || "").trim();
      if (!target || !/^https?:\/\//i.test(target)) {
        resolve({ ok: false, reason: "no_webhook" });
        return;
      }
      try {
        const parsedUrl = new URL(target);
        const mod = parsedUrl.protocol === "https:" ? https : require("http");
        const body = JSON.stringify({
          action: String(action || "toggle"),
          source: "glass-island-nova",
          timestamp: new Date().toISOString(),
        });
        const req = mod.request(
          parsedUrl,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Content-Length": Buffer.byteLength(body),
            },
            timeout: 4500,
          },
          (res) => {
            res.resume();
            resolve({ ok: (res.statusCode || 0) >= 200 && (res.statusCode || 0) < 400 });
          },
        );
        req.on("error", () => resolve({ ok: false, reason: "network" }));
        req.on("timeout", () => {
          req.destroy();
          resolve({ ok: false, reason: "timeout" });
        });
        req.write(body);
        req.end();
      } catch {
        resolve({ ok: false, reason: "invalid_url" });
      }
    });
  });

  ipcMain.handle("island:voice-set-listen", async (_e, enabled) => {
    return await callVoice({ cmd: "set_listen", enabled: Boolean(enabled) }, 3000);
  });

  ipcMain.handle("island:voice-mute-for", async (_e, seconds) => {
    return await callVoice({ cmd: "mute_for", seconds: Number(seconds) || 3 }, 2000);
  });

  ipcMain.handle("island:voice-set-engine", async (_e, useWhisper) => {
    return await callVoice({ cmd: "set_engine", whisper: Boolean(useWhisper) }, 5000);
  });

  ipcMain.handle("island:get-auto-start", () => {
    try {
      const settings = app.getLoginItemSettings();
      return { enabled: Boolean(settings.openAtLogin) };
    } catch {
      return { enabled: false };
    }
  });

  ipcMain.handle("island:set-auto-start", (_e, enabled) => {
    try {
      const openAtLogin = Boolean(enabled);
      if (app.isPackaged) {
        app.setLoginItemSettings({ openAtLogin });
      } else {
        app.setLoginItemSettings({
          openAtLogin,
          path: process.execPath,
          args: [path.resolve(path.join(__dirname, ".."))],
        });
      }
      return { ok: true, enabled: openAtLogin };
    } catch (err) {
      return { ok: false, enabled: false, error: String(err) };
    }
  });

  // --- GlassDeck + GlassDrop: panel táctil multi-dispositivo y transferencia Wi-Fi ---
  function readSavedConfigSafe() {
    try {
      if (fs.existsSync(CONFIG_FILE)) {
        return JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8").replace(/^\uFEFF/, ""));
      }
    } catch {
      // ignore
    }
    return {};
  }

  function saveGlassDeckConfigSafe(deckCfg) {
    try {
      fs.mkdirSync(CONFIG_DIR, { recursive: true });
      const cur = readSavedConfigSafe();
      cur.glassDeck = deckCfg;
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(cur, null, 2), "utf8");
    } catch {
      // ignore
    }
  }

  async function invokeLocalHandler(channel, ...args) {
    const fn = ipcMain._invokeHandlers?.get(channel);
    if (typeof fn === "function") {
      return await fn({}, ...args);
    }
    return null;
  }

  function saveGlassMeshConfigSafe(meshCfg) {
    try {
      fs.mkdirSync(CONFIG_DIR, { recursive: true });
      const cur = readSavedConfigSafe();
      cur.glassMesh = meshCfg;
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(cur, null, 2), "utf8");
    } catch {
      // ignore
    }
  }

  let glassDrop = null;
  const glassMesh = createGlassMesh({
    getConfig: readSavedConfigSafe,
    saveMeshConfig: saveGlassMeshConfigSafe,
    getServerPort: () => glassDrop?.getPort?.() || 8765,
    onPairingPinEvent: (evt) => {
      if (win && !win.isDestroyed()) {
        win.webContents.send("island:glassdrop-event", evt);
      }
    },
  });

  const glassDeck = createGlassDeckController({
    getConfig: readSavedConfigSafe,
    saveGlassDeckConfig: saveGlassDeckConfigSafe,
    glassMesh,
    getTelemetry: () => invokeLocalHandler("island:get-telemetry"),
    getNowPlaying: () => invokeLocalHandler("island:get-now-playing"),
    getSystemContext: () => invokeLocalHandler("island:get-system-context"),
    getDisplays: () => {
      try {
        const primaryId = screen.getPrimaryDisplay().id;
        return screen.getAllDisplays().map((d, idx) => ({
          id: d.id,
          index: idx,
          primary: d.id === primaryId,
          width: d.bounds.width,
          height: d.bounds.height,
          label: d.id === primaryId ? `P${idx + 1} (Principal)` : `P${idx + 1} (Secundaria)`,
        }));
      } catch {
        return [{ id: 0, index: 0, primary: true, width: 1920, height: 1080, label: "P1 (Principal)" }];
      }
    },
    mediaControl: (action) => invokeLocalHandler("island:media-control", action),
    launchTarget: (target) => invokeLocalHandler("island:launch", target),
    moveWindowDisplay: (appHint, targetDisplay) =>
      invokeLocalHandler("island:move-window-display", appHint, targetDisplay),
    swapMonitors: () => invokeLocalHandler("island:swap-monitors"),
    focusApp: (hint) => invokeLocalHandler("island:focus-app", hint),
    closeApp: (hint) => invokeLocalHandler("island:close-app", hint),
    getAppIcon: (exePath) => invokeLocalHandler("island:get-app-icon", exePath),
    listInstalledApps: () => invokeLocalHandler("island:list-installed-apps"),
    getBrightness: () => invokeLocalHandler("island:get-brightness"),
    setBrightness: (level) => invokeLocalHandler("island:set-brightness", level),
    quickControl: (action) => invokeLocalHandler("island:quick-control", action),
  });

  ipcMain.handle("island:glassdeck-get-config", () => glassDeck.getDeckConfig());
  ipcMain.handle("island:glassdeck-save-config", (_e, deckCfg) => {
    const saved = glassDeck.saveDeckConfig(deckCfg);
    return { ok: true, config: saved };
  });

  let shelfFilesCache = [];
  glassDrop = createGlassDropServer({
    glassDeck,
    glassMesh,
    getShelfFiles: () => shelfFilesCache,
    onDeviceConnected: (device) => {
      if (win && !win.isDestroyed()) {
        win.webContents.send("island:glassdrop-event", { kind: "connected", device });
      }
    },
    onSecurityEvent: (evt) => {
      if (win && !win.isDestroyed()) {
        win.webContents.send("island:glassdrop-event", evt);
      }
    },
    onFileReceived: (fileItem) => {
      if (win && !win.isDestroyed()) {
        win.webContents.send("island:glassdrop-event", { kind: "file", file: fileItem });
      }
    },
    onClipReceived: (text) => {
      try {
        clipboard.writeText(text);
      } catch {
        // ignore
      }
      if (win && !win.isDestroyed()) {
        win.webContents.send("island:glassdrop-event", { kind: "clip", text });
      }
    },
  });

  ipcMain.handle("island:glassdrop-open-folder", async (_e, subFolder) => {
    try {
      const target =
        subFolder && fs.existsSync(String(subFolder))
          ? String(subFolder)
          : glassDrop.getDownloadDir();
      await shell.openPath(target);
      return { ok: true, path: target };
    } catch {
      return { ok: false };
    }
  });

  ipcMain.handle("island:glassdrop-sync", (_e, files) => {
    shelfFilesCache = Array.isArray(files) ? files : [];
    return true;
  });

  // Filtra automáticamente de la lista del Estante los archivos que ya fueron movidos, renombrados, borrados o caducaron (>24h)
  ipcMain.handle("island:prune-shelf-files", (_e, files) => {
    const arr = Array.isArray(files) ? files : [];
    const maxAgeMs = 24 * 3600 * 1000;
    const now = Date.now();
    return arr
      .filter((f) => {
        if (!f || !f.path) return false;
        if (typeof f.addedAt === "number" && now - f.addedAt > maxAgeMs) return false;
        try {
          return fs.existsSync(f.path);
        } catch {
          return false;
        }
      })
      .slice(0, 15);
  });

  ipcMain.handle("island:glassdrop-start", async (_e, files) => {
    if (Array.isArray(files)) shelfFilesCache = files;
    const res = await glassDrop.start();
    if (res?.running) glassMesh.startDiscovery();
    return res;
  });

  ipcMain.handle("island:glassdrop-rotate", () => {
    return glassDrop.rotatePairing();
  });

  ipcMain.handle("island:glassdrop-stop", () => {
    glassMesh.stopDiscovery();
    return glassDrop.stop();
  });

  // --- GlassMesh Multi-PC IPC (Open Source: PC <-> Laptop en red local) ---
  ipcMain.handle("island:glassmesh-list", () => ({
    peers: glassMesh.getPeers().map(({ id, name, ip, port, pairedAt }) => ({ id, name, ip, port, pairedAt })),
    discovered: glassMesh.getDiscoveredPeers(),
  }));
  ipcMain.handle("island:glassmesh-pair-request", async (_e, ip, port) => {
    await glassDrop.start();
    glassMesh.startDiscovery();
    return await glassMesh.requestPairWithPeer(ip, port || 8765);
  });
  ipcMain.handle("island:glassmesh-pair-confirm", async (_e, ip, port, challengeId, pin) => {
    return await glassMesh.confirmPairWithPeer(ip, port || 8765, challengeId, pin);
  });
  ipcMain.handle("island:glassmesh-remove", (_e, peerId) => {
    return { ok: true, peers: glassMesh.removePeer(peerId) };
  });
  ipcMain.handle("island:glassmesh-send-file", async (_e, peerId, filePath) => {
    return await glassMesh.sendFileToPeer(peerId, filePath);
  });
  ipcMain.handle("island:glassmesh-send-clip", async (_e, peerId, text) => {
    const content = String(text || clipboard.readText() || "").trim();
    if (!content) return { ok: false, error: "empty_clipboard" };
    return await glassMesh.sendClipToPeer(peerId, content);
  });

  // --- Conector 1-clic del hook oficial statusLine de Claude Code ---
  const CLAUDE_HOOK_SCRIPT = app.isPackaged
    ? path.join(process.resourcesPath, "app.asar.unpacked", "electron", "claude_status_hook.cjs")
    : path.join(__dirname, "claude_status_hook.cjs");
  const CLAUDE_SETTINGS_PATH = path.join(os.homedir(), ".claude", "settings.json");

  function readClaudeHookInstalled() {
    try {
      if (!fs.existsSync(CLAUDE_SETTINGS_PATH)) return false;
      const raw = JSON.parse(fs.readFileSync(CLAUDE_SETTINGS_PATH, "utf8"));
      return String(raw?.statusLine?.command || "").includes("claude_status_hook.cjs");
    } catch {
      return false;
    }
  }

  ipcMain.handle("island:claude-hook-status", () => ({
    installed: readClaudeHookInstalled(),
    settingsPath: CLAUDE_SETTINGS_PATH,
  }));

  ipcMain.handle("island:claude-hook-toggle", (_e, enable) => {
    try {
      const dir = path.dirname(CLAUDE_SETTINGS_PATH);
      fs.mkdirSync(dir, { recursive: true });
      let cur = {};
      if (fs.existsSync(CLAUDE_SETTINGS_PATH)) {
        try {
          cur = JSON.parse(fs.readFileSync(CLAUDE_SETTINGS_PATH, "utf8"));
        } catch {
          cur = {};
        }
      }
      if (enable) {
        cur.statusLine = {
          type: "command",
          command: `node "${CLAUDE_HOOK_SCRIPT}"`,
        };
      } else if (String(cur?.statusLine?.command || "").includes("claude_status_hook.cjs")) {
        delete cur.statusLine;
      }
      fs.writeFileSync(CLAUDE_SETTINGS_PATH, JSON.stringify(cur, null, 2), "utf8");
      return { ok: true, installed: readClaudeHookInstalled() };
    } catch (err) {
      return { ok: false, installed: readClaudeHookInstalled(), error: String(err) };
    }
  });

  ipcMain.handle("island:quit", () => {
    glassMesh.stopDiscovery();
    glassDrop.stop();
    app.quit();
  });
});

app.on("window-all-closed", () => {
  if (bridgeProc) {
    try {
      bridgeProc.kill();
    } catch {
      // ignore
    }
  }
  if (voiceProc) {
    try {
      voiceProc.kill();
    } catch {
      // ignore
    }
  }
  app.quit();
});
