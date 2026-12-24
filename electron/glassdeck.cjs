// GlassDeck v2.1: Panel táctil adaptativo (Celular + Tablet) + Widget Marketplace
// + WinDock App Tiles + Música con Carátula + Monitor IA en Vivo (Antigravity/Claude) + Multi-PC / Servidor MCP
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile, spawn } = require("child_process");

// Helper persistente Win32 para Touchpad y Teclado inalámbrico (<2 ms de latencia)
let inputHelperProc = null;
function ensureInputHelper() {
  if (inputHelperProc && !inputHelperProc.killed && inputHelperProc.exitCode === null) {
    return inputHelperProc;
  }
  const ps = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class GDInput {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT lpPoint);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, int dwData, UIntPtr dwExtraInfo);
}
"@
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $parts = $line.Split(' ', 3)
  $cmd = $parts[0]
  try {
    if ($cmd -eq 'M' -and $parts.Length -ge 3) {
      $pt = New-Object GDInput+POINT
      [GDInput]::GetCursorPos([ref]$pt) | Out-Null
      [GDInput]::SetCursorPos($pt.X + [int]$parts[1], $pt.Y + [int]$parts[2]) | Out-Null
    } elseif ($cmd -eq 'C' -and $parts.Length -ge 2) {
      if ($parts[1] -eq 'left') {
        [GDInput]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
        [GDInput]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
      } elseif ($parts[1] -eq 'dbl') {
        [GDInput]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
        [GDInput]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
        Start-Sleep -Milliseconds 45
        [GDInput]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
        [GDInput]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
      } elseif ($parts[1] -eq 'right') {
        [GDInput]::mouse_event(0x0008, 0, 0, 0, [UIntPtr]::Zero)
        [GDInput]::mouse_event(0x0010, 0, 0, 0, [UIntPtr]::Zero)
      }
    } elseif ($cmd -eq 'W' -and $parts.Length -ge 2) {
      [GDInput]::mouse_event(0x0800, 0, 0, [int]$parts[1], [UIntPtr]::Zero)
    } elseif ($cmd -eq 'K' -and $parts.Length -ge 2) {
      [System.Windows.Forms.SendKeys]::SendWait($parts[1])
    } elseif ($cmd -eq 'T' -and $parts.Length -ge 2) {
      $txt = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($parts[1]))
      [System.Windows.Forms.Clipboard]::SetText($txt)
      Start-Sleep -Milliseconds 25
      [System.Windows.Forms.SendKeys]::SendWait('^v')
    }
  } catch {}
}
`;
  try {
    inputHelperProc = spawn(
      "powershell.exe",
      ["-STA", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", ps],
      { windowsHide: true, stdio: ["pipe", "ignore", "ignore"] },
    );
    inputHelperProc.on("exit", () => {
      inputHelperProc = null;
    });
    inputHelperProc.on("error", () => {
      inputHelperProc = null;
    });
  } catch {
    inputHelperProc = null;
  }
  return inputHelperProc;
}

function sendInputHelperLine(line) {
  const proc = ensureInputHelper();
  if (!proc || !proc.stdin || proc.stdin.destroyed) return false;
  try {
    proc.stdin.write(line + "\n");
    return true;
  } catch {
    return false;
  }
}

const WIDGET_CATALOG = [
  { id: "clock", icon: "🕒", title: "Reloj y Fecha", category: "Sistema", desc: "Hora grande con segundos y fecha actual", defaultSize: "2x1", defaultEnabled: true },
  { id: "media", icon: "🎵", title: "Música y Video", category: "Media", desc: "Carátula real, app activa, progreso y controles", defaultSize: "2x1", defaultEnabled: true },
  { id: "cpu", icon: "⚡", title: "CPU en Vivo", category: "Sistema", desc: "Porcentaje y gráfica sparkline en tiempo real", defaultSize: "1x1", defaultEnabled: true },
  { id: "ram", icon: "🧠", title: "Memoria RAM", category: "Sistema", desc: "GB usados, porcentaje y tendencia en vivo", defaultSize: "1x1", defaultEnabled: true },
  { id: "disk_bat", icon: "🔋", title: "Batería y Disco", category: "Sistema", desc: "Nivel de batería, carga, espacio en C: y red", defaultSize: "1x1", defaultEnabled: true },
  { id: "wifi", icon: "📶", title: "Wi-Fi Laptop", category: "Sistema", desc: "1 toque: conectar/desconectar · Mantener: redes Wi-Fi", defaultSize: "1x1", defaultEnabled: true },
  { id: "bluetooth", icon: "🎧", title: "Bluetooth", category: "Sistema", desc: "1 toque: activar/apagar · Mantener: dispositivos", defaultSize: "1x1", defaultEnabled: true },
  { id: "device", icon: "🖥️", title: "Dispositivos", category: "Sistema", desc: "Cambiar entre tu Laptop, otras PCs vinculadas o Servidor MCP", defaultSize: "1x1", defaultEnabled: true },
  { id: "ai_live", icon: "🤖", title: "Monitor IA en Vivo", category: "Dev e IA", desc: "Feed real de Antigravity / Claude Code + Aprobar/Rechazar", defaultSize: "2x2", defaultEnabled: false },
  { id: "pomodoro", icon: "⏱️", title: "Pomodoro 25:00", category: "Productividad", desc: "Temporizador de enfoque táctil con pausa y reinicio", defaultSize: "1x1", defaultEnabled: false },
  { id: "calendar", icon: "📅", title: "Calendario del Mes", category: "Productividad", desc: "Calendario mensual con día actual resaltado", defaultSize: "2x1", defaultEnabled: false },
  { id: "top_procs", icon: "📊", title: "Top Procesos CPU", category: "Sistema", desc: "Apps que más consumen recursos con cierre rápido", defaultSize: "2x1", defaultEnabled: false },
  { id: "shortcuts", icon: "⌨️", title: "Atajos Rápidos", category: "Dev e IA", desc: "Escritorio, Captura, Admin Tareas, Bloquear y Silenciar", defaultSize: "2x1", defaultEnabled: false },
  { id: "power", icon: "⚡", title: "Energía del PC", category: "Sistema", desc: "Bloquear, Suspender, Hibernar, Reiniciar o Apagar", defaultSize: "2x1", defaultEnabled: false },
  { id: "net_speed", icon: "📡", title: "Velocidad de Red", category: "Sistema", desc: "Tráfico de bajada y subida en KB/s en vivo", defaultSize: "1x1", defaultEnabled: false },
  { id: "notes", icon: "📝", title: "Notas Rápidas", category: "Productividad", desc: "Bloc de notas rápido guardado en tu GlassDeck", defaultSize: "2x1", defaultEnabled: false },
];

const DEFAULT_DECK_CARDS = WIDGET_CATALOG.map((w, i) => ({
  id: w.id,
  title: w.title,
  enabled: w.defaultEnabled,
  size: w.defaultSize,
  order: i,
}));

function findDesktopShortcut(keywords) {
  const dirs = [
    path.join(os.homedir(), "Desktop"),
    path.join(process.env.APPDATA || "", "Microsoft", "Windows", "Start Menu", "Programs", "Aplicaciones de Chrome"),
    path.join(process.env.APPDATA || "", "Microsoft", "Windows", "Start Menu", "Programs", "Chrome Apps"),
    path.join(process.env.APPDATA || "", "Microsoft", "Windows", "Start Menu", "Programs"),
    path.join(process.env.ProgramData || "C:\\ProgramData", "Microsoft", "Windows", "Start Menu", "Programs"),
  ];
  for (const dir of dirs) {
    if (!dir || !fs.existsSync(dir)) continue;
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const e of entries) {
        if (!e.isFile() || !e.name.toLowerCase().endsWith(".lnk")) continue;
        const base = e.name.toLowerCase().replace(/\.lnk$/, "");
        if (keywords.some((k) => base === k || base.includes(k))) {
          return path.join(dir, e.name);
        }
      }
    } catch {
      // ignore
    }
  }
  return "";
}

function detectInstalledDefaultApps() {
  const localApp = process.env.LOCALAPPDATA || "";
  const progFiles = process.env.ProgramFiles || "C:\\Program Files";
  const windir = process.env.WINDIR || "C:\\Windows";
  const ytLnk = findDesktopShortcut(["youtube"]);
  const ytmLnk = findDesktopShortcut(["youtube music"]);

  const candidates = [
    {
      id: "youtube",
      name: "YouTube",
      paths: ytLnk ? [ytLnk] : [],
      fallbackTarget: "https://www.youtube.com",
      defaultDisplay: "secondary",
      svgKey: "youtube",
    },
    {
      id: "ytmusic",
      name: "YouTube Music",
      paths: ytmLnk ? [ytmLnk] : [],
      fallbackTarget: "https://music.youtube.com",
      defaultDisplay: "auto",
      svgKey: "ytmusic",
    },
    {
      id: "vscode",
      name: "VS Code",
      paths: [
        path.join(localApp, "Programs", "Microsoft VS Code", "Code.exe"),
        path.join(progFiles, "Microsoft VS Code", "Code.exe"),
      ],
      fallbackTarget: "code",
      defaultDisplay: "primary",
      svgKey: "vscode",
    },
    {
      id: "antigravity",
      name: "Antigravity",
      paths: [
        path.join(localApp, "Programs", "Antigravity IDE", "Antigravity IDE.exe"),
        path.join(localApp, "Programs", "Antigravity IDE", "Antigravity.exe"),
        path.join(localApp, "Programs", "Antigravity", "Antigravity.exe"),
      ],
      fallbackTarget: "",
      defaultDisplay: "primary",
      svgKey: "antigravity",
    },
    {
      id: "terminal",
      name: "Terminal",
      paths: [
        path.join(localApp, "Microsoft", "WindowsApps", "wt.exe"),
        path.join(windir, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      ],
      fallbackTarget: "wt.exe",
      defaultDisplay: "primary",
      svgKey: "terminal",
    },
    {
      id: "powershell",
      name: "PowerShell",
      paths: [path.join(windir, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")],
      fallbackTarget: "powershell.exe",
      defaultDisplay: "primary",
      svgKey: "powershell",
    },
    {
      id: "chrome",
      name: "Chrome",
      paths: [
        path.join(progFiles, "Google", "Chrome", "Application", "chrome.exe"),
        path.join(localApp, "Google", "Chrome", "Application", "chrome.exe"),
      ],
      fallbackTarget: "",
      defaultDisplay: "auto",
      svgKey: "chrome",
    },
    {
      id: "explorer",
      name: "Archivos",
      paths: [path.join(windir, "explorer.exe")],
      fallbackTarget: "explorer.exe",
      defaultDisplay: "primary",
      svgKey: "explorer",
    },
  ];

  const out = [];
  for (const c of candidates) {
    const found = c.paths.find((p) => p && fs.existsSync(p));
    const target = found || c.fallbackTarget;
    if (!target) continue;
    out.push({
      id: c.id,
      name: c.name,
      target,
      iconDataUrl: "",
      defaultDisplay: c.defaultDisplay,
      svgKey: c.svgKey,
    });
  }
  return out;
}

const DEFAULT_DECK_APPS = detectInstalledDefaultApps();

function inferBrandKey(app) {
  const s = `${app?.svgKey || ""} ${app?.id || ""} ${app?.name || ""} ${app?.target || ""}`.toLowerCase();
  if (s.includes("youtube music") || s.includes("music.youtube") || s.includes("ytm")) return "ytmusic";
  if (s.includes("youtube") || s.includes("yt")) return "youtube";
  if (s.includes("spotify")) return "spotify";
  if (s.includes("vs code") || s.includes("vscode") || s.includes("code.exe")) return "vscode";
  if (s.includes("antigravity")) return "antigravity";
  if (s.includes("claude")) return "claude";
  if (s.includes("discord")) return "discord";
  if (s.includes("chrome")) return "chrome";
  if (s.includes("powershell")) return "powershell";
  if (s.includes("terminal") || s.includes("wt.exe")) return "terminal";
  if (s.includes("archivo") || s.includes("explorer")) return "explorer";
  if (s.includes("github")) return "github";
  if (s.includes("notion")) return "notion";
  return "";
}

function normalizeDeckConfig(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const rawCards = Array.isArray(src.cards) && src.cards.length ? src.cards : DEFAULT_DECK_CARDS;
  const byId = new Map(DEFAULT_DECK_CARDS.map((c) => [c.id, c]));
  const seen = new Set();
  const cards = [];
  for (const item of rawCards) {
    if (!item || !byId.has(item.id) || seen.has(item.id)) continue;
    seen.add(item.id);
    const base = byId.get(item.id);
    const validSize = ["1x1", "2x1", "2x2", "4x2"].includes(item.size) ? item.size : base.size;
    cards.push({
      id: base.id,
      title: String(item.title || base.title),
      enabled: item.enabled !== false,
      size: validSize,
      order: typeof item.order === "number" ? item.order : cards.length,
    });
  }
  for (const base of DEFAULT_DECK_CARDS) {
    if (!seen.has(base.id)) cards.push({ ...base, order: cards.length });
  }
  cards.sort((a, b) => a.order - b.order);
  cards.forEach((c, i) => {
    c.order = i;
  });

  const apps =
    Array.isArray(src.apps) && src.apps.length
      ? src.apps
          .filter((a) => a && a.name && a.target)
          .slice(0, 24)
          .map((a, idx) => {
            const brand = inferBrandKey(a);
            let target = String(a.target);
            // Si el usuario tiene YouTube/YT Music instalado como app de escritorio (.lnk),
            // prioriza la app de escritorio instalada en vez de abrir solo una pestaña URL.
            if (/^shell:AppsFolder\\(steam|com\.epicgames\.launcher|riotclient|uplay|battlenet|epicgames):/i.test(target)) {
              target = target.slice("shell:AppsFolder\\".length);
            } else if (brand === "youtube" && target.startsWith("http")) {
              const lnk = findDesktopShortcut(["youtube"]);
              if (lnk) target = lnk;
            } else if (brand === "ytmusic" && target.startsWith("http")) {
              const lnk = findDesktopShortcut(["youtube music"]);
              if (lnk) target = lnk;
            } else if (!target.startsWith("http") && !target.startsWith("shell:") && !/^(steam|com\.epicgames\.launcher|riotclient|uplay|battlenet|epicgames):/i.test(target) && !fs.existsSync(target)) {
              const lowT = target.toLowerCase();
              const defMatch = DEFAULT_DECK_APPS.find(
                (d) =>
                  d.target &&
                  fs.existsSync(d.target) &&
                  (d.svgKey === brand ||
                    d.id === lowT ||
                    path.basename(d.target).toLowerCase() === lowT ||
                    (lowT === "code" && d.id === "vscode")),
              );
              if (defMatch) target = defMatch.target;
            }
            // Descarta iconos genéricos vacíos de Windows (<1450 chars) para forzar logo oficial de alta resolución
            const rawIcon = typeof a.iconDataUrl === "string" ? a.iconDataUrl : "";
            const cleanIcon = rawIcon.length >= 1450 ? rawIcon : "";
            const rawSize = ["1x1", "2x1", "2x2"].includes(a.size) ? a.size : "1x1";
            const defW = rawSize === "2x1" || rawSize === "2x2" ? 2 : 1;
            const defH = rawSize === "2x2" ? 2 : 1;
            const w = typeof a.w === "number" && a.w >= 1 && a.w <= 6 ? Math.floor(a.w) : defW;
            const h = typeof a.h === "number" && a.h >= 1 && a.h <= 4 ? Math.floor(a.h) : defH;
            return {
              id: String(a.id || `app_${idx}`),
              name: String(a.name).slice(0, 36),
              target,
              iconDataUrl: cleanIcon,
              defaultDisplay: ["auto", "primary", "secondary"].includes(a.defaultDisplay)
                ? a.defaultDisplay
                : "auto",
              size: `${w}x${h}`,
              w,
              h,
              col: typeof a.col === "number" && a.col >= 0 && a.col < 12 ? Math.floor(a.col) : null,
              row: typeof a.row === "number" && a.row >= 0 && a.row < 20 ? Math.floor(a.row) : null,
              slot: typeof a.slot === "number" && a.slot >= 0 && a.slot < 48 ? Math.floor(a.slot) : null,
              svgKey: brand,
            };
          })
      : DEFAULT_DECK_APPS.map((a, idx) => ({ ...a, size: "1x1", w: 1, h: 1, col: null, row: null, slot: idx }));

  const customControls = Array.isArray(src.customControls)
    ? src.customControls
        .filter((c) => c && c.id && c.label && c.actionType)
        .slice(0, 20)
        .map((c) => ({
          id: String(c.id),
          label: String(c.label).slice(0, 32),
          sub: String(c.sub || "").slice(0, 36),
          emoji: String(c.emoji || "⚡").slice(0, 4),
          actionType: String(c.actionType),
          actionArg: String(c.actionArg || ""),
        }))
    : [];

  return {
    cards,
    apps,
    customControls,
    appsScale: ["sm", "md", "lg"].includes(src.appsScale) ? src.appsScale : "md",
    activeDevice: src.activeDevice === "homesoc" ? "homesoc" : "laptop",
    targetMonitor: src.targetMonitor === "secondary" ? "secondary" : "primary",
    quickNote: typeof src.quickNote === "string" ? src.quickNote.slice(0, 800) : "",
  };
}

// Enumera ventanas REALMENTE visibles (PowerPoint, Explorer, Chrome, VS Code, etc.)
function listRealVisibleWindows() {
  return new Promise((resolve) => {
    const ps = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Diagnostics;

public class GDWinEnum {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hWnd, int nIndex);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out int pvAttribute, int cbAttribute);

  public static List<Dictionary<string, object>> GetVisible() {
    var list = new List<Dictionary<string, object>>();
    var skip = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
      "electron", "textinputhost", "applicationframehost", "shellexperiencehost",
      "searchhost", "startmenuexperiencehost", "nahimic", "nahimicsvc64", "nahimicsvc32",
      "systemsettings", "lockapp", "nvidia overlay", "rtkauduservice64"
    };
    EnumWindows((hWnd, lParam) => {
      if (!IsWindowVisible(hWnd)) return true;
      int len = GetWindowTextLength(hWnd);
      if (len <= 0) return true;
      int cloaked = 0;
      DwmGetWindowAttribute(hWnd, 14, out cloaked, 4);
      if (cloaked != 0) return true;
      int exStyle = GetWindowLong(hWnd, -20);
      if ((exStyle & 0x00000080) != 0) return true;
      var sb = new StringBuilder(len + 1);
      GetWindowText(hWnd, sb, sb.Capacity);
      string title = sb.ToString().Trim();
      if (string.IsNullOrEmpty(title) || title == "Program Manager" || title == "Glass Island") return true;
      uint pid = 0;
      GetWindowThreadProcessId(hWnd, out pid);
      string pname = "";
      string exePath = "";
      try {
        var proc = Process.GetProcessById((int)pid);
        pname = proc.ProcessName;
        if (skip.Contains(pname)) return true;
        try { exePath = proc.MainModule.FileName; } catch {}
      } catch { return true; }
      var item = new Dictionary<string, object>();
      item["hwnd"] = hWnd.ToInt64();
      item["pid"] = (int)pid;
      item["processName"] = pname;
      item["title"] = title;
      item["exePath"] = exePath;
      list.Add(item);
      return list.Count < 18;
    }, IntPtr.Zero);
    return list;
  }
}
"@
try {
  $res = [GDWinEnum]::GetVisible()
  ConvertTo-Json -InputObject @($res) -Compress
} catch {
  Write-Output "[]"
}
`;
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", ps],
      { windowsHide: true, timeout: 3000 },
      (_err, stdout) => {
        try {
          const parsed = JSON.parse(String(stdout || "").trim() || "[]");
          resolve(Array.isArray(parsed) ? parsed : []);
        } catch {
          resolve([]);
        }
      },
    );
  });
}

function listTopCpuProcesses() {
  return new Promise((resolve) => {
    const ps =
      `Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.CPU -gt 0 -and $_.ProcessName -notin @('Idle','System','Memory Compression') } | ` +
      `Sort-Object WorkingSet64 -Descending | Select-Object -First 6 @{n='name';e={$_.ProcessName}}, @{n='pid';e={$_.Id}}, @{n='memMb';e={[math]::Round($_.WorkingSet64/1MB,0)}} | ConvertTo-Json -Compress`;
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", ps],
      { windowsHide: true, timeout: 2500 },
      (_err, stdout) => {
        try {
          const p = JSON.parse(String(stdout || "").trim() || "[]");
          resolve(Array.isArray(p) ? p : p ? [p] : []);
        } catch {
          resolve([]);
        }
      },
    );
  });
}

function moveWindowExact(hwndNum, targetDisplay = "secondary") {
  return new Promise((resolve) => {
    const wantSec = String(targetDisplay).toLowerCase() === "secondary" ? "$true" : "$false";
    const hVal = Number(hwndNum) || 0;
    const ps = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class GDMove {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int X, int Y, int W, int H, bool repaint);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
}
"@
$screens = [System.Windows.Forms.Screen]::AllScreens
if ($screens.Length -lt 2 -and ${wantSec}) {
  Write-Output "SINGLE_MONITOR"
  exit 0
}
$target = if (${wantSec}) {
  $screens | Where-Object { -not $_.Primary } | Select-Object -First 1
} else {
  [System.Windows.Forms.Screen]::PrimaryScreen
}
$wa = $target.WorkingArea
$h = [IntPtr]::new([int64]${hVal})
if ($h -eq [IntPtr]::Zero -or -not [GDMove]::IsWindow($h)) {
  $h = [GDMove]::GetForegroundWindow()
}
if ($h -ne [IntPtr]::Zero) {
  [GDMove]::ShowWindow($h, 9) | Out-Null
  Start-Sleep -Milliseconds 50
  [GDMove]::MoveWindow($h, [int]$wa.X, [int]$wa.Y, [int]$wa.Width, [int]$wa.Height, $true) | Out-Null
  Start-Sleep -Milliseconds 90
  [GDMove]::ShowWindow($h, 3) | Out-Null
  [GDMove]::BringWindowToTop($h) | Out-Null
  [GDMove]::SetForegroundWindow($h) | Out-Null
  Write-Output "MOVED"
} else {
  Write-Output "NONE"
}
`;
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", ps],
      { windowsHide: true, timeout: 4000 },
      (_err, stdout) => {
        const out = String(stdout || "").trim();
        if (out.includes("SINGLE_MONITOR")) return resolve({ ok: false, reason: "single_monitor" });
        resolve({ ok: out.includes("MOVED") });
      },
    );
  });
}

function focusOrCloseByHwnd(hwndNum, action) {
  return new Promise((resolve) => {
    const hVal = Number(hwndNum) || 0;
    if (!hVal) return resolve({ ok: false });
    const ps = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class GDAct {
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
}
"@
$h = [IntPtr]::new([int64]${hVal})
if ('${action}' -eq 'close') {
  [GDAct]::PostMessage($h, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null
} else {
  if ([GDAct]::IsIconic($h)) { [GDAct]::ShowWindowAsync($h, 9) | Out-Null }
  [GDAct]::BringWindowToTop($h) | Out-Null
  [GDAct]::SetForegroundWindow($h) | Out-Null
}
Write-Output "OK"
`;
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", ps],
      { windowsHide: true, timeout: 3000 },
      (_err, stdout) => resolve({ ok: String(stdout || "").includes("OK") }),
    );
  });
}

function sendAgentDecisionKey(agentName, decision, projectHint = "", targetHwnd = 0) {
  return new Promise((resolve) => {
    const targetProc = String(agentName || "").toLowerCase().includes("claude") ? "Code|WindowsTerminal|wt" : "Antigravity|Code";
    const keySeq = decision === "approve" ? "%{ENTER}" : "{ESC}";
    const cleanProj = String(projectHint || "").replace(/[^a-zA-Z0-9._ -]/g, "").trim();
    const hVal = Number(targetHwnd) || 0;
    const ps = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class GDKey {
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
}
"@
$h = [IntPtr]::new([int64]${hVal})
if ($h -eq [IntPtr]::Zero -or -not [GDKey]::IsWindow($h)) {
  $proj = $env:GD_AGENT_PROJ
  $procs = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.ProcessName -match '${targetProc}' }
  $p = $null
  if ($proj) {
    $p = $procs | Where-Object { $_.MainWindowTitle -like "*$proj*" } | Select-Object -First 1
  }
  if (-not $p) {
    $p = $procs | Select-Object -First 1
  }
  if ($p) { $h = $p.MainWindowHandle }
}
if ($h -ne [IntPtr]::Zero) {
  [GDKey]::ShowWindowAsync($h, 9) | Out-Null
  [GDKey]::BringWindowToTop($h) | Out-Null
  [GDKey]::SetForegroundWindow($h) | Out-Null
  Start-Sleep -Milliseconds 140
  [System.Windows.Forms.SendKeys]::SendWait('${keySeq}')
  Write-Output "SENT"
} else {
  Write-Output "NOT_FOUND"
}
`;
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", ps],
      { windowsHide: true, timeout: 4000, env: { ...process.env, GD_AGENT_PROJ: cleanProj } },
      (_err, stdout) => resolve({ ok: String(stdout || "").includes("SENT") }),
    );
  });
}

function sendAgentPromptToWindow(agentName, promptText, projectHint = "", targetHwnd = 0) {
  return new Promise((resolve) => {
    const cleanText = String(promptText || "").trim().slice(0, 800);
    if (!cleanText) return resolve({ ok: false, error: "empty_prompt" });
    const targetProc = String(agentName || "").toLowerCase().includes("claude") ? "Code|WindowsTerminal|wt" : "Antigravity|Code";
    const cleanProj = String(projectHint || "").replace(/[^a-zA-Z0-9._ -]/g, "").trim();
    const hVal = Number(targetHwnd) || 0;
    const ps = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class GDPrompt {
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
}
"@
$h = [IntPtr]::new([int64]${hVal})
if ($h -eq [IntPtr]::Zero -or -not [GDPrompt]::IsWindow($h)) {
  $proj = $env:GD_AGENT_PROJ
  $procs = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.ProcessName -match '${targetProc}' }
  $p = if ($proj) { $procs | Where-Object { $_.MainWindowTitle -like "*$proj*" } | Select-Object -First 1 } else { $null }
  if (-not $p) { $p = $procs | Select-Object -First 1 }
  if ($p) { $h = $p.MainWindowHandle }
}
if ($h -ne [IntPtr]::Zero) {
  Set-Clipboard -Value $env:GD_PROMPT_TEXT
  [GDPrompt]::ShowWindowAsync($h, 9) | Out-Null
  [GDPrompt]::BringWindowToTop($h) | Out-Null
  [GDPrompt]::SetForegroundWindow($h) | Out-Null
  Start-Sleep -Milliseconds 160
  [System.Windows.Forms.SendKeys]::SendWait('^v')
  Start-Sleep -Milliseconds 90
  [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
  Write-Output "SENT"
} else {
  Write-Output "NOT_FOUND"
}
`;
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", ps],
      {
        windowsHide: true,
        timeout: 4500,
        env: { ...process.env, GD_AGENT_PROJ: cleanProj, GD_PROMPT_TEXT: cleanText },
      },
      (_err, stdout) => resolve({ ok: String(stdout || "").includes("SENT") }),
    );
  });
}

function toggleWindowsMicMute() {
  return new Promise((resolve) => {
    const ps = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume {
  int _0(); int _1(); int _2(); int _3(); int _4(); int _5(); int _6(); int _7(); int _8(); int _9(); int _10();
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, ref Guid pguidEventContext);
  int GetMute([MarshalAs(UnmanagedType.Bool)] out bool pbMute);
}
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice {
  int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
}
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator {
  int EnumAudioEndpoints(int dataFlow, int dwStateMask, out IntPtr ppDevices);
  int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppEndpoint);
}
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
class MMDeviceEnumerator {}
public class MicHelper {
  public static bool ToggleMic() {
    var en = (IMMDeviceEnumerator)(new MMDeviceEnumerator());
    IMMDevice dev;
    en.GetDefaultAudioEndpoint(1, 1, out dev);
    Guid iid = typeof(IAudioEndpointVolume).GUID;
    object obj;
    dev.Activate(ref iid, 23, IntPtr.Zero, out obj);
    var vol = (IAudioEndpointVolume)obj;
    bool muted;
    vol.GetMute(out muted);
    Guid ctx = Guid.Empty;
    vol.SetMute(!muted, ref ctx);
    return !muted;
  }
}
"@
try {
  $m = [MicHelper]::ToggleMic()
  Write-Output (@{ ok = $true; muted = $m } | ConvertTo-Json -Compress)
} catch {
  Write-Output '{"ok":false,"muted":false}'
}
`;
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", ps],
      { windowsHide: true, timeout: 6000 },
      (err, stdout) => {
        if (err) return resolve({ ok: false, muted: false });
        try {
          const parsed = JSON.parse(String(stdout || "").trim().split(/\r?\n/).pop() || "{}");
          resolve({ ok: Boolean(parsed.ok), muted: Boolean(parsed.muted) });
        } catch {
          resolve({ ok: false, muted: false });
        }
      },
    );
  });
}

function toggleDesktopAllMonitors() {
  const ps = `
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Text;
using System.Runtime.InteropServices;

public class GDDesktop {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hWnd, int nIndex);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out int pvAttribute, int cbAttribute);
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

  public static List<IntPtr> GetOpenAppWindows() {
    var list = new List<IntPtr>();
    var skipClasses = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
      "Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd",
      "Windows.UI.Core.CoreWindow", "ApplicationFrameWindow"
    };
    EnumWindows((hWnd, lParam) => {
      if (!IsWindowVisible(hWnd) || IsIconic(hWnd)) return true;
      int len = GetWindowTextLength(hWnd);
      if (len <= 0) return true;
      int cloaked = 0;
      DwmGetWindowAttribute(hWnd, 14, out cloaked, 4);
      if (cloaked != 0) return true;
      int exStyle = GetWindowLong(hWnd, -20);
      if ((exStyle & 0x00000080) != 0) return true; // WS_EX_TOOLWINDOW
      var cls = new StringBuilder(128);
      GetClassName(hWnd, cls, cls.Capacity);
      string cName = cls.ToString();
      if (skipClasses.Contains(cName) && cName != "ApplicationFrameWindow") return true;
      var sb = new StringBuilder(len + 1);
      GetWindowText(hWnd, sb, sb.Capacity);
      string title = sb.ToString().Trim();
      if (string.IsNullOrEmpty(title) || title == "Program Manager" || title == "Glass Island") return true;
      list.Add(hWnd);
      return true;
    }, IntPtr.Zero);
    return list;
  }

  public static void SendWinD() {
    keybd_event(0x5B, 0, 0, UIntPtr.Zero);       // VK_LWIN down
    keybd_event(0x44, 0, 0, UIntPtr.Zero);       // 'D' down
    keybd_event(0x44, 0, 2, UIntPtr.Zero);       // 'D' up
    keybd_event(0x5B, 0, 2, UIntPtr.Zero);       // VK_LWIN up
  }
}
"@
$open = [GDDesktop]::GetOpenAppWindows()
if ($open.Count -gt 0) {
  [GDDesktop]::SendWinD()
  Start-Sleep -Milliseconds 130
  $still = [GDDesktop]::GetOpenAppWindows()
  foreach ($h in $still) {
    [GDDesktop]::ShowWindowAsync($h, 6) | Out-Null
  }
  @{ ok = $true; action = "minimized"; count = $open.Count } | ConvertTo-Json -Compress
} else {
  [GDDesktop]::SendWinD()
  @{ ok = $true; action = "restored"; count = 0 } | ConvertTo-Json -Compress
}
`;
  return runPsJson(ps, 4500).then((res) => res || { ok: false });
}

function sendWindowsHotkey(kind) {
  if (kind === "win_d") {
    return toggleDesktopAllMonitors();
  }
  return new Promise((resolve) => {
    const map = {
      task_manager: "Start-Process taskmgr.exe",
      lock: "rundll32.exe user32.dll,LockWorkStation",
      snip: "Start-Process ms-screenclip:",
      sleep: "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false)",
      hibernate: "shutdown.exe /h",
      restart: "shutdown.exe /r /t 3",
      shutdown: "shutdown.exe /s /t 3",
    };
    const cmd = map[kind];
    if (!cmd) return resolve({ ok: false });
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", cmd],
      { windowsHide: true, timeout: 6000 },
      (err) => resolve({ ok: !err }),
    );
  });
}

function runPsJson(psScript, timeoutMs = 4500, envExtra = null) {
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", psScript],
      {
        windowsHide: true,
        timeout: timeoutMs,
        maxBuffer: 2 * 1024 * 1024,
        env: envExtra ? { ...process.env, ...envExtra } : process.env,
      },
      (_err, stdout) => {
        try {
          const lines = String(stdout || "")
            .trim()
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter((l) => l.startsWith("{") || l.startsWith("["));
          const raw = lines[lines.length - 1] || "";
          resolve(raw ? JSON.parse(raw) : null);
        } catch {
          resolve(null);
        }
      },
    );
  });
}

function escapeXml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

// Resumen rápido (<350ms) del estado real de Wi-Fi y Bluetooth en la laptop
async function readWirelessSummary() {
  const ps = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$wifiEnabled = $true
$btEnabled = $false
$connectedBt = @()
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $asTaskGen = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
  function AwaitOp($op, $t) {
    $tk = $asTaskGen.MakeGenericMethod($t).Invoke($null, @($op))
    $tk.Wait(2500) | Out-Null
    return $tk.Result
  }
  [Windows.Devices.Radios.Radio,Windows.System.Devices,ContentType=WindowsRuntime] | Out-Null
  $radios = AwaitOp ([Windows.Devices.Radios.Radio]::GetRadiosAsync()) ([System.Collections.Generic.IReadOnlyList[Windows.Devices.Radios.Radio]])
  $wRad = $radios | Where-Object { $_.Kind -eq 'WiFi' } | Select-Object -First 1
  $bRad = $radios | Where-Object { $_.Kind -eq 'Bluetooth' } | Select-Object -First 1
  if ($wRad) { $wifiEnabled = ($wRad.State -eq 'On') }
  if ($bRad) { $btEnabled = ($bRad.State -eq 'On') }
  if ($btEnabled) {
    [Windows.Devices.Enumeration.DeviceInformation,Windows.Devices.Enumeration,ContentType=WindowsRuntime] | Out-Null
    [Windows.Devices.Bluetooth.BluetoothDevice,Windows.Devices.Bluetooth,ContentType=WindowsRuntime] | Out-Null
    [Windows.Devices.Bluetooth.BluetoothLEDevice,Windows.Devices.Bluetooth,ContentType=WindowsRuntime] | Out-Null
    $sel1 = [Windows.Devices.Bluetooth.BluetoothDevice]::GetDeviceSelectorFromPairingState($true)
    $d1 = AwaitOp ([Windows.Devices.Enumeration.DeviceInformation]::FindAllAsync($sel1)) ([Windows.Devices.Enumeration.DeviceInformationCollection])
    foreach ($d in $d1) {
      try {
        $bt = AwaitOp ([Windows.Devices.Bluetooth.BluetoothDevice]::FromIdAsync($d.Id)) ([Windows.Devices.Bluetooth.BluetoothDevice])
        if ($bt -and $bt.ConnectionStatus -eq 'Connected' -and $d.Name) { $connectedBt += $d.Name }
      } catch {}
    }
    $sel2 = [Windows.Devices.Bluetooth.BluetoothLEDevice]::GetDeviceSelectorFromPairingState($true)
    $d2 = AwaitOp ([Windows.Devices.Enumeration.DeviceInformation]::FindAllAsync($sel2)) ([Windows.Devices.Enumeration.DeviceInformationCollection])
    foreach ($d in $d2) {
      try {
        $ble = AwaitOp ([Windows.Devices.Bluetooth.BluetoothLEDevice]::FromIdAsync($d.Id)) ([Windows.Devices.Bluetooth.BluetoothLEDevice])
        if ($ble -and $ble.ConnectionStatus -eq 'Connected' -and $d.Name -and ($connectedBt -notcontains $d.Name)) { $connectedBt += $d.Name }
      } catch {}
    }
  }
} catch {}
$ssid = ""
$sig = 0
$wifiConn = $false
try {
  $lines = netsh wlan show interfaces
  foreach ($ln in $lines) {
    if ($ln -match '^\\s*SSID\\s*:\\s*(.+)$' -and $ln -notmatch 'BSSID') { $ssid = $Matches[1].Trim() }
    elseif ($ln -match '(\\d+)\\s*%') { $sig = [int]$Matches[1] }
    elseif ($ln -match '(Estado|State)\\s*:\\s*(conectado|connected)\\b') { $wifiConn = $true }
  }
  if ($ssid -and -not $wifiConn) { $wifiConn = $true }
} catch {}
@{
  wifi = @{ enabled = [bool]$wifiEnabled; connected = [bool]($wifiEnabled -and $wifiConn -and $ssid); ssid = $ssid; signal = $sig }
  bluetooth = @{ enabled = [bool]$btEnabled; connectedNames = @($connectedBt); connectedCount = $connectedBt.Count }
} | ConvertTo-Json -Compress -Depth 4
`;
  const out = await runPsJson(ps, 3800);
  return (
    out || {
      wifi: { enabled: true, connected: false, ssid: "", signal: 0 },
      bluetooth: { enabled: false, connectedNames: [], connectedCount: 0 },
    }
  );
}

// Escaneo completo en vivo de las redes Wi-Fi disponibles que detecta la laptop
async function scanLaptopWifiNetworks() {
  const ps = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$wifiEnabled = $true
$curSsid = ""
$curSig = 0
$saved = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
try {
  $pLines = netsh wlan show profiles
  foreach ($ln in $pLines) {
    if ($ln -match ':\\s*(.+)$' -and $ln -notmatch '(Perfiles|Profiles| Directiva|Policy|---)') {
      $nm = $Matches[1].Trim()
      if ($nm) { [void]$saved.Add($nm) }
    }
  }
  $iLines = netsh wlan show interfaces
  foreach ($ln in $iLines) {
    if ($ln -match '^\\s*SSID\\s*:\\s*(.+)$' -and $ln -notmatch 'BSSID') { $curSsid = $Matches[1].Trim() }
    elseif ($ln -match '(\\d+)\\s*%') { $curSig = [int]$Matches[1] }
  }
} catch {}
$byMap = @{}
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $asTaskGen = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
  $asTaskAct = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' })[0]
  function AwaitOp($op, $t) {
    $tk = $asTaskGen.MakeGenericMethod($t).Invoke($null, @($op))
    $tk.Wait(3500) | Out-Null
    return $tk.Result
  }
  [Windows.Devices.Radios.Radio,Windows.System.Devices,ContentType=WindowsRuntime] | Out-Null
  $radios = AwaitOp ([Windows.Devices.Radios.Radio]::GetRadiosAsync()) ([System.Collections.Generic.IReadOnlyList[Windows.Devices.Radios.Radio]])
  $wRad = $radios | Where-Object { $_.Kind -eq 'WiFi' } | Select-Object -First 1
  if ($wRad) { $wifiEnabled = ($wRad.State -eq 'On') }
  if ($wifiEnabled) {
    [Windows.Devices.WiFi.WiFiAdapter,Windows.Devices.WiFi,ContentType=WindowsRuntime] | Out-Null
    $ads = AwaitOp ([Windows.Devices.WiFi.WiFiAdapter]::FindAllAdaptersAsync()) ([System.Collections.Generic.IReadOnlyList[Windows.Devices.WiFi.WiFiAdapter]])
    if ($ads.Count -gt 0) {
      $ad = $ads[0]
      try { $asTaskAct.Invoke($null, @($ad.ScanAsync())).Wait(2600) | Out-Null } catch {}
      foreach ($n in $ad.NetworkReport.AvailableNetworks) {
        $s = [string]$n.Ssid
        if (-not $s) { continue }
        $rssi = [int]$n.NetworkRssiInDecibelMilliwatts
        $pct = [Math]::Max(5, [Math]::Min(100, 2 * ($rssi + 100)))
        $isOpen = ($n.SecuritySettings.NetworkAuthenticationType -eq 'Open80211')
        if (-not $byMap.ContainsKey($s) -or $pct -gt $byMap[$s].signal) {
          $byMap[$s] = @{
            ssid = $s
            bars = [int]$n.SignalBars
            signal = [int]$pct
            open = [bool]$isOpen
            saved = [bool]$saved.Contains($s)
            connected = [bool]($curSsid -and ($s -ieq $curSsid))
          }
        }
      }
    }
  }
} catch {}
if ($curSsid -and -not $byMap.ContainsKey($curSsid)) {
  $byMap[$curSsid] = @{ ssid = $curSsid; bars = 4; signal = $(if($curSig -gt 0){$curSig}else{95}); open = $false; saved = $true; connected = $true }
}
$arr = @($byMap.Values | Sort-Object @{e={-([int]$_.connected)}}, @{e={-([int]$_.saved)}}, @{e={-([int]$_.signal)}})
@{ ok = $true; enabled = [bool]$wifiEnabled; currentSsid = $curSsid; signal = $curSig; networks = $arr } | ConvertTo-Json -Compress -Depth 4
`;
  return (await runPsJson(ps, 6500)) || { ok: false, enabled: true, currentSsid: "", signal: 0, networks: [] };
}

// Alternar Wi-Fi con 1 clic (conectar / desconectar)
async function toggleLaptopWifi(preferredSsid = "") {
  const ps = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$pref = $env:GD_PREF_SSID
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGen = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function AwaitOp($op, $t) {
  $tk = $asTaskGen.MakeGenericMethod($t).Invoke($null, @($op))
  $tk.Wait(3000) | Out-Null
  return $tk.Result
}
$curSsid = ""
foreach ($ln in (netsh wlan show interfaces)) {
  if ($ln -match '^\\s*SSID\\s*:\\s*(.+)$' -and $ln -notmatch 'BSSID') { $curSsid = $Matches[1].Trim() }
}
if ($curSsid) {
  netsh wlan disconnect | Out-Null
  @{ ok = $true; connected = $false; prevSsid = $curSsid; action = "disconnected" } | ConvertTo-Json -Compress
  exit 0
}
try {
  [Windows.Devices.Radios.Radio,Windows.System.Devices,ContentType=WindowsRuntime] | Out-Null
  $radios = AwaitOp ([Windows.Devices.Radios.Radio]::GetRadiosAsync()) ([System.Collections.Generic.IReadOnlyList[Windows.Devices.Radios.Radio]])
  $wRad = $radios | Where-Object { $_.Kind -eq 'WiFi' } | Select-Object -First 1
  if ($wRad -and $wRad.State -ne 'On') {
    [void](AwaitOp ($wRad.SetStateAsync([Windows.Devices.Radios.RadioState]::On)) ([Windows.Devices.Radios.RadioAccessStatus]))
    Start-Sleep -Milliseconds 700
  }
} catch {}
$target = $pref
if (-not $target) {
  foreach ($ln in (netsh wlan show profiles)) {
    if ($ln -match ':\\s*(.+)$' -and $ln -notmatch '(Perfiles|Profiles|Directiva|Policy|---)') {
      $target = $Matches[1].Trim()
      if ($target) { break }
    }
  }
}
if ($target) {
  netsh wlan connect name="$target" | Out-Null
  @{ ok = $true; connected = $true; ssid = $target; action = "connected" } | ConvertTo-Json -Compress
} else {
  @{ ok = $true; connected = $false; action = "radio_on" } | ConvertTo-Json -Compress
}
`;
  return (await runPsJson(ps, 6000, { GD_PREF_SSID: String(preferredSsid || "") })) || { ok: false };
}

// Conectar a una red Wi-Fi específica (guardada, abierta o con contraseña nueva)
async function connectLaptopWifiSsid(ssid, password = "", isOpen = false) {
  const cleanSsid = String(ssid || "").trim();
  if (!cleanSsid) return { ok: false, error: "missing_ssid" };
  let tempProfilePath = "";
  if (password || isOpen) {
    const hexSsid = Buffer.from(cleanSsid, "utf8").toString("hex").toUpperCase();
    const escName = escapeXml(cleanSsid);
    const authBlock = password
      ? `<authentication>WPA2PSK</authentication><encryption>AES</encryption><useOneX>false</useOneX>`
      : `<authentication>open</authentication><encryption>none</encryption><useOneX>false</useOneX>`;
    const keyBlock = password
      ? `<sharedKey><keyType>passPhrase</keyType><protected>false</protected><keyMaterial>${escapeXml(password)}</keyMaterial></sharedKey>`
      : "";
    const xml = `<?xml version="1.0"?>
<WLANProfile xmlns="http://www.microsoft.com/networking/WLAN/profile/v1">
  <name>${escName}</name>
  <SSIDConfig><SSID><hex>${hexSsid}</hex><name>${escName}</name></SSID></SSIDConfig>
  <connectionType>ESS</connectionType>
  <connectionMode>auto</connectionMode>
  <MSM><security><authEncryption>${authBlock}</authEncryption>${keyBlock}</security></MSM>
</WLANProfile>`;
    tempProfilePath = path.join(os.tmpdir(), `gd_wifi_${Date.now()}.xml`);
    try {
      fs.writeFileSync(tempProfilePath, xml, "utf8");
    } catch {
      tempProfilePath = "";
    }
  }

  const ps = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ssid = $env:GD_WIFI_SSID
$xml = $env:GD_WIFI_XML
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $asTaskGen = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
  [Windows.Devices.Radios.Radio,Windows.System.Devices,ContentType=WindowsRuntime] | Out-Null
  $tk = $asTaskGen.MakeGenericMethod([System.Collections.Generic.IReadOnlyList[Windows.Devices.Radios.Radio]]).Invoke($null, @([Windows.Devices.Radios.Radio]::GetRadiosAsync()))
  $tk.Wait(2500) | Out-Null
  $wRad = $tk.Result | Where-Object { $_.Kind -eq 'WiFi' } | Select-Object -First 1
  if ($wRad -and $wRad.State -ne 'On') {
    $t2 = $asTaskGen.MakeGenericMethod([Windows.Devices.Radios.RadioAccessStatus]).Invoke($null, @($wRad.SetStateAsync([Windows.Devices.Radios.RadioState]::On)))
    $t2.Wait(2500) | Out-Null
    Start-Sleep -Milliseconds 600
  }
} catch {}
if ($xml -and (Test-Path $xml)) {
  netsh wlan add profile filename="$xml" user=current | Out-Null
  Remove-Item $xml -Force -ErrorAction SilentlyContinue
}
$out = (netsh wlan connect name="$ssid") -join " "
@{ ok = $true; ssid = $ssid; detail = $out } | ConvertTo-Json -Compress
`;
  const res = await runPsJson(ps, 6500, { GD_WIFI_SSID: cleanSsid, GD_WIFI_XML: tempProfilePath });
  if (tempProfilePath && fs.existsSync(tempProfilePath)) {
    try {
      fs.unlinkSync(tempProfilePath);
    } catch {
      // ignore
    }
  }
  return res || { ok: false };
}

// Alternar radio Bluetooth ON/OFF con 1 clic
async function toggleLaptopBluetooth(explicitState = null) {
  const ps = `
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGen = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function AwaitOp($op, $t) {
  $tk = $asTaskGen.MakeGenericMethod($t).Invoke($null, @($op))
  $tk.Wait(3500) | Out-Null
  return $tk.Result
}
[Windows.Devices.Radios.Radio,Windows.System.Devices,ContentType=WindowsRuntime] | Out-Null
$radios = AwaitOp ([Windows.Devices.Radios.Radio]::GetRadiosAsync()) ([System.Collections.Generic.IReadOnlyList[Windows.Devices.Radios.Radio]])
$bRad = $radios | Where-Object { $_.Kind -eq 'Bluetooth' } | Select-Object -First 1
if (-not $bRad) {
  @{ ok = $false; enabled = $false; error = "no_bt_radio" } | ConvertTo-Json -Compress
  exit 0
}
$want = $env:GD_BT_WANT
$nextOn = if ($want -eq 'on') { $true } elseif ($want -eq 'off') { $false } else { $bRad.State -ne 'On' }
$targetEnum = if ($nextOn) { [Windows.Devices.Radios.RadioState]::On } else { [Windows.Devices.Radios.RadioState]::Off }
$status = AwaitOp ($bRad.SetStateAsync($targetEnum)) ([Windows.Devices.Radios.RadioAccessStatus])
@{ ok = ($status -eq 'Allowed'); enabled = [bool]$nextOn; status = [string]$status } | ConvertTo-Json -Compress
`;
  const want = explicitState === true ? "on" : explicitState === false ? "off" : "";
  return (await runPsJson(ps, 5000, { GD_BT_WANT: want })) || { ok: false, enabled: false };
}

// Lista dispositivos Bluetooth emparejados y cuáles están conectados actualmente
async function listLaptopBluetoothDevices() {
  const ps = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGen = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function AwaitOp($op, $t) {
  $tk = $asTaskGen.MakeGenericMethod($t).Invoke($null, @($op))
  $tk.Wait(3000) | Out-Null
  return $tk.Result
}
$btEnabled = $false
try {
  [Windows.Devices.Radios.Radio,Windows.System.Devices,ContentType=WindowsRuntime] | Out-Null
  $radios = AwaitOp ([Windows.Devices.Radios.Radio]::GetRadiosAsync()) ([System.Collections.Generic.IReadOnlyList[Windows.Devices.Radios.Radio]])
  $bRad = $radios | Where-Object { $_.Kind -eq 'Bluetooth' } | Select-Object -First 1
  if ($bRad) { $btEnabled = ($bRad.State -eq 'On') }
} catch {}
$map = @{}
try {
  [Windows.Devices.Enumeration.DeviceInformation,Windows.Devices.Enumeration,ContentType=WindowsRuntime] | Out-Null
  [Windows.Devices.Bluetooth.BluetoothDevice,Windows.Devices.Bluetooth,ContentType=WindowsRuntime] | Out-Null
  [Windows.Devices.Bluetooth.BluetoothLEDevice,Windows.Devices.Bluetooth,ContentType=WindowsRuntime] | Out-Null
  $s1 = [Windows.Devices.Bluetooth.BluetoothDevice]::GetDeviceSelectorFromPairingState($true)
  $d1 = AwaitOp ([Windows.Devices.Enumeration.DeviceInformation]::FindAllAsync($s1)) ([Windows.Devices.Enumeration.DeviceInformationCollection])
  foreach ($d in $d1) {
    $nm = [string]$d.Name
    if (-not $nm) { continue }
    $conn = $false
    $cat = "classic"
    if ($btEnabled) {
      try {
        $bt = AwaitOp ([Windows.Devices.Bluetooth.BluetoothDevice]::FromIdAsync($d.Id)) ([Windows.Devices.Bluetooth.BluetoothDevice])
        if ($bt) {
          $conn = ($bt.ConnectionStatus -eq 'Connected')
          $cat = [string]$bt.ClassOfDevice.MajorCategory
        }
      } catch {}
    }
    $map[$nm] = @{ name = $nm; connected = [bool]$conn; category = $cat; kind = "classic" }
  }
  $s2 = [Windows.Devices.Bluetooth.BluetoothLEDevice]::GetDeviceSelectorFromPairingState($true)
  $d2 = AwaitOp ([Windows.Devices.Enumeration.DeviceInformation]::FindAllAsync($s2)) ([Windows.Devices.Enumeration.DeviceInformationCollection])
  foreach ($d in $d2) {
    $nm = [string]$d.Name
    if (-not $nm) { continue }
    $conn = $false
    if ($btEnabled) {
      try {
        $ble = AwaitOp ([Windows.Devices.Bluetooth.BluetoothLEDevice]::FromIdAsync($d.Id)) ([Windows.Devices.Bluetooth.BluetoothLEDevice])
        if ($ble) { $conn = ($ble.ConnectionStatus -eq 'Connected') }
      } catch {}
    }
    if (-not $map.ContainsKey($nm)) {
      $map[$nm] = @{ name = $nm; connected = [bool]$conn; category = "Peripheral"; kind = "ble" }
    } elseif ($conn) {
      $map[$nm].connected = $true
    }
  }
} catch {}
$arr = @($map.Values | Sort-Object @{e={-([int]$_.connected)}}, name)
@{ ok = $true; enabled = [bool]$btEnabled; devices = $arr } | ConvertTo-Json -Compress -Depth 4
`;
  return (await runPsJson(ps, 5500)) || { ok: false, enabled: false, devices: [] };
}

// Conecta o desconecta un dispositivo de audio Bluetooth emparejado mediante CoreAudio KSPROPSETID_BtAudio
async function connectOrDisconnectBtAudioDevice(deviceName, wantConnect = true) {
  const cleanName = String(deviceName || "").trim();
  if (!cleanName) return { ok: false };
  if (wantConnect) {
    await toggleLaptopBluetooth(true).catch(() => {});
  }
  const ps = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$targetName = $env:GD_BT_DEV
$propId = [uint32]$(if ($env:GD_BT_ACT -eq 'disconnect') { 1 } else { 0 })
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public class GDBtKs {
  [StructLayout(LayoutKind.Sequential)] public struct PROPERTYKEY { public Guid fmtid; public uint pid; }
  [StructLayout(LayoutKind.Sequential)] public struct PROPVARIANT { public ushort vt, r1, r2, r3; public IntPtr p; public int p2; }
  [StructLayout(LayoutKind.Sequential)] public struct KSPROPERTY { public Guid Set; public uint Id; public uint Flags; }

  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator {}
  [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator {
    int EnumAudioEndpoints(int dataFlow, uint dwStateMask, out IMMDeviceCollection ppDevices);
    int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppEndpoint);
    int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string pwstrId, out IMMDevice ppDevice);
  }
  [Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceCollection { int GetCount(out uint pcDevices); int Item(uint nDevice, out IMMDevice ppDevice); }
  [Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPropertyStore { int GetCount(out uint cProps); int GetAt(uint iProp, out PROPERTYKEY pkey); int GetValue(ref PROPERTYKEY key, out PROPVARIANT pv); }
  [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice {
    int Activate(ref Guid iid, uint dwClsCtx, IntPtr pParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
    int OpenPropertyStore(uint stgmAccess, out IPropertyStore ppProperties);
    int GetId([MarshalAs(UnmanagedType.LPWStr)] out string ppstrId);
    int GetState(out uint pdwState);
  }
  [Guid("2A07407E-6497-4A18-9787-32F79BD0D98F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IDeviceTopology { int GetConnectorCount(out uint pCount); int GetConnector(uint nIndex, out IConnector ppConnector); }
  [Guid("9c2c4058-23f5-41de-877a-df3af236a09e"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IConnector {
    int GetType(out int pType); int GetDataFlow(out int pFlow); int ConnectTo(IConnector pConnectTo); int Disconnect();
    int IsConnected(out bool pbConnected); int GetConnectedTo(out IConnector ppConTo);
    int GetConnectorIdConnectedTo([MarshalAs(UnmanagedType.LPWStr)] out string ppwstrConnectorId);
    int GetDeviceIdConnectedTo([MarshalAs(UnmanagedType.LPWStr)] out string ppwstrDeviceId);
  }
  [Guid("28F54685-06FD-11D2-B27A-00A0C9223196"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IKsControl { int KsProperty(ref KSPROPERTY Property, uint PropertyLength, IntPtr PropertyData, uint DataLength, out uint BytesReturned); }

  public static int Trigger(string matchSub, uint ksId) {
    int hits = 0;
    var en = (IMMDeviceEnumerator)(new MMDeviceEnumerator());
    IMMDeviceCollection col;
    en.EnumAudioEndpoints(2, 0x00000009, out col); // eAll=2, ACTIVE(1)|UNPLUGGED(8)
    uint count; col.GetCount(out count);
    var pkeyName = new PROPERTYKEY { fmtid = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"), pid = 14 };
    Guid iidTopo = typeof(IDeviceTopology).GUID;
    Guid iidKs = typeof(IKsControl).GUID;
    Guid btSet = new Guid("7FA06C40-B8F6-4C7E-8556-E8C33A12E54D");
    for (uint i = 0; i < count; i++) {
      try {
        IMMDevice dev; col.Item(i, out dev);
        IPropertyStore store; dev.OpenPropertyStore(0, out store);
        PROPVARIANT pv; store.GetValue(ref pkeyName, out pv);
        string nm = pv.vt == 31 && pv.p != IntPtr.Zero ? Marshal.PtrToStringUni(pv.p) : "";
        if (string.IsNullOrEmpty(nm) || nm.IndexOf(matchSub, StringComparison.OrdinalIgnoreCase) < 0) continue;
        object oTopo; dev.Activate(ref iidTopo, 1, IntPtr.Zero, out oTopo);
        var topo = (IDeviceTopology)oTopo;
        IConnector c0; topo.GetConnector(0, out c0);
        string devId; c0.GetDeviceIdConnectedTo(out devId);
        if (!string.IsNullOrEmpty(devId)) {
          IMMDevice btDev; en.GetDevice(devId, out btDev);
          object oKs; btDev.Activate(ref iidKs, 1, IntPtr.Zero, out oKs);
          var ks = (IKsControl)oKs;
          var prop = new KSPROPERTY { Set = btSet, Id = ksId, Flags = 1 }; // KSPROPERTY_TYPE_GET = 1
          uint ret = 0;
          ks.KsProperty(ref prop, (uint)Marshal.SizeOf(prop), IntPtr.Zero, 0, out ret);
          hits++;
        }
      } catch {}
    }
    return hits;
  }
}
"@
try {
  $h = [GDBtKs]::Trigger($targetName, $propId)
  @{ ok = ($h -gt 0); hits = $h } | ConvertTo-Json -Compress
} catch {
  @{ ok = $false; hits = 0 } | ConvertTo-Json -Compress
}
`;
  const res = await runPsJson(ps, 6000, {
    GD_BT_DEV: cleanName,
    GD_BT_ACT: wantConnect ? "connect" : "disconnect",
  });
  return res || { ok: false, hits: 0 };
}

function formatModelLabel(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  return s
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (m) => m.toUpperCase());
}

function cleanAgentMarkdown(txt) {
  return String(txt || "")
    .replace(/<\/?USER_REQUEST>/g, "")
    .replace(/<ADDITIONAL_METADATA>[\s\S]*/g, "")
    .replace(/\[([^\]]+)\]\(file:\/\/\/[^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, "$1")
    .trim();
}

// Lee la cola real de eventos recientes + checklist de pasos + focus + última respuesta legible
function tailJsonlEvents(filePath, maxLines = 10) {
  const events = [];
  let latestStatus = "idle";
  let latestModel = "";
  let latestSteps = [];
  let latestFocus = "";
  let latestReply = "";
  let needsApproval = false;
  const modifiedSet = new Set();
  const trackFile = (pStr) => {
    const clean = String(pStr || "").trim().replace(/^["']|["']$/g, "");
    if (!clean || clean.length < 3 || clean.includes(".system_generated")) return;
    const base = path.basename(clean);
    if (base && /\.[a-z0-9]{1,8}$/i.test(base)) {
      modifiedSet.delete(base);
      modifiedSet.add(base);
    }
  };
  try {
    const stat = fs.statSync(filePath);
    const readSize = Math.min(stat.size, 256 * 1024);
    const fd = fs.openSync(filePath, "r");
    const buf = Buffer.alloc(readSize);
    fs.readSync(fd, buf, 0, readSize, Math.max(0, stat.size - readSize));
    fs.closeSync(fd);
    const lines = buf.toString("utf8").split(/\r?\n/).filter(Boolean).slice(-60);
    for (const ln of lines) {
      try {
        const obj = JSON.parse(ln);
        const foundModel = obj.model || obj.message?.model || obj.data?.model || "";
        if (foundModel) latestModel = String(foundModel);
        if (typeof obj.content === "string" && obj.content.includes("Model Selection")) {
          const mm = obj.content.match(/Model Selection[`'"\s]+from\s+.+?\s+to\s+([^.\r\n<]+)/i);
          if (mm?.[1]) latestModel = mm[1].trim();
        }
        if (obj.status === "RUNNING" || obj.status === "PENDING" || obj.status === "WAITING") {
          latestStatus = "running";
          if (obj.status === "WAITING" || obj.status === "PENDING") needsApproval = true;
        } else if (obj.status === "DONE") {
          latestStatus = "done";
          needsApproval = false;
        }
        const rawStr = ln;
        if (rawStr.includes('"update_steps"') && rawStr.includes('"steps"')) {
          const m = rawStr.match(/"steps"\s*:\s*(\[[\s\S]*?\])/);
          if (m) {
            try {
              const arr = JSON.parse(m[1]);
              if (Array.isArray(arr) && arr.length) latestSteps = arr.slice(0, 8);
            } catch {
              // ignore
            }
          }
        }
        if (rawStr.includes('"update_focus"') && rawStr.includes('"focus"')) {
          const m = rawStr.match(/"focus"\s*:\s*"([^"]{3,120})"/);
          if (m) latestFocus = m[1];
        }
        if (typeof obj.content === "string") {
          const apM = obj.content.match(/(?:Applied \d+ edits?|Made \d+ replacements?)[^]*?\bin\s+([^\r\n(]+?\.[a-z0-9]{1,8})/i);
          if (apM?.[1]) trackFile(apM[1]);
        }
        if (Array.isArray(obj.tool_calls)) {
          for (const tc of obj.tool_calls) {
            const tName = String(tc?.name || tc?.tool || "");
            if (/edit_file|write_file|^Edit$|^Write$/i.test(tName)) {
              const pCand = tc?.args?.Path || tc?.args?.path || tc?.arguments?.Path || tc?.arguments?.path || tc?.path || "";
              if (pCand) trackFile(pCand);
              if (typeof tc?.arguments === "string") {
                const pm = tc.arguments.match(/"(?:Path|path|file_path)"\s*:\s*"([^"]+)"/);
                if (pm?.[1]) trackFile(pm[1].replace(/\\\\/g, "\\"));
              }
            }
          }
        }
        const typ = String(obj.type || "");
        if (typ === "USER_INPUT" && typeof obj.content === "string") {
          const clean = cleanAgentMarkdown(obj.content).replace(/\s+/g, " ").trim();
          if (clean) events.push({ kind: "user", label: "Tú", detail: clean.slice(0, 140) });
        } else if (typ === "PLANNER_RESPONSE") {
          const respText = cleanAgentMarkdown(obj.response || obj.content || "");
          if (respText) {
            latestReply = respText.slice(0, 900);
            events.push({ kind: "ai", label: "Respuesta", detail: respText.replace(/\s+/g, " ").slice(0, 140) });
          }
          if (Array.isArray(obj.tool_calls)) {
            for (const tc of obj.tool_calls.slice(-3)) {
              const nm = String(tc.name || tc.tool || "tool");
              events.push({ kind: "tool", label: nm, detail: String(tc.summary || tc.path || "").slice(0, 90) });
            }
          }
        } else if (typ && typ !== "GENERIC" && typ !== "SYSTEM") {
          const det = String(obj.tool_summary || obj.command || obj.path || "").replace(/\s+/g, " ").trim();
          events.push({ kind: "tool", label: typ.toLowerCase(), detail: det.slice(0, 100) });
        } else if (obj.type === "tool_use" && obj.name) {
          events.push({ kind: "tool", label: String(obj.name), detail: JSON.stringify(obj.input || {}).slice(0, 90) });
        } else if (obj.role === "user" && typeof obj.content === "string" && obj.content.trim()) {
          events.push({ kind: "user", label: "Tú", detail: cleanAgentMarkdown(obj.content).slice(0, 120) });
        } else if (obj.role === "assistant" && typeof obj.content === "string" && obj.content.trim()) {
          const clean = cleanAgentMarkdown(obj.content);
          latestReply = clean.slice(0, 900);
          events.push({ kind: "ai", label: "IA", detail: clean.replace(/\s+/g, " ").slice(0, 140) });
        }
      } catch {
        // ignore partial line
      }
    }
  } catch {
    // ignore
  }
  return {
    events: events.slice(-maxLines),
    latestStatus,
    latestModel: formatModelLabel(latestModel),
    latestSteps,
    latestFocus,
    latestReply,
    needsApproval,
    modifiedFiles: Array.from(modifiedSet).slice(-6).reverse(),
  };
}

function readClaudeOfficialUsage() {
  try {
    const fp = path.join(os.homedir(), ".claude", "glassdeck_usage.json");
    if (!fs.existsSync(fp)) return null;
    const raw = JSON.parse(fs.readFileSync(fp, "utf8"));
    if (!raw || typeof raw !== "object") return null;
    const ageSec = Math.max(0, Math.round((Date.now() - Number(raw.updatedAt || 0)) / 1000));
    return { ...raw, ageSec, fresh: ageSec < 1800 };
  } catch {
    return null;
  }
}

let cachedAiUsage = { at: 0, data: null };
const transcriptUsageCache = new Map(); // fp -> { mtimeMs, entries: [{ ts, fam, inp, out, cache }] }

// Calcula el consumo 100% REAL (turnos y tokens exactos) desde los logs locales de Antigravity/Claude (sin datos inventados)
function readAiUsageStats(force = false, activeLogPath = "") {
  const now = Date.now();
  if (!force && cachedAiUsage.data && now - cachedAiUsage.at < 1500) {
    return cachedAiUsage.data;
  }
  const home = os.homedir();
  const win5h = now - 5 * 3600 * 1000;
  const win7d = now - 7 * 24 * 3600 * 1000;
  const stats = {
    gemini: { turns5h: 0, out5h: 0, in5h: 0, turns7d: 0, out7d: 0, in7d: 0 },
    claude: { turns5h: 0, out5h: 0, in5h: 0, turns7d: 0, out7d: 0, in7d: 0 },
    session: { turns: 0, lastContextTokens: 0, totalOut: 0, totalCache: 0, contextCap: 1_000_000, contextPct: 0 },
  };

  try {
    const brainDir = path.join(home, ".gemini", "antigravity", "brain");
    if (fs.existsSync(brainDir)) {
      for (const d of fs.readdirSync(brainDir, { withFileTypes: true })) {
        if (!d.isDirectory()) continue;
        const fp = path.join(brainDir, d.name, ".system_generated", "logs", "transcript.jsonl");
        if (!fs.existsSync(fp)) continue;
        let st;
        try {
          st = fs.statSync(fp);
        } catch {
          continue;
        }
        if (st.mtimeMs < win7d && fp !== activeLogPath) continue;

        let cached = transcriptUsageCache.get(fp);
        if (!cached || cached.mtimeMs !== st.mtimeMs) {
          const entries = [];
          try {
            const lines = fs.readFileSync(fp, "utf8").split(/\r?\n/);
            for (const ln of lines) {
              if (!ln.includes('"PLANNER_RESPONSE"')) continue;
              try {
                const obj = JSON.parse(ln);
                const ts = Date.parse(obj.created_at || "") || 0;
                const m = String(obj.model || "").toLowerCase();
                const fam = m.includes("claude") || m.includes("gpt") ? "claude" : "gemini";
                entries.push({
                  ts,
                  fam,
                  inp: Number(obj.input_tokens || 0),
                  out: Number(obj.output_tokens || 0),
                  cache: Number(obj.cache_read_tokens || 0),
                });
              } catch {
                // ignore line
              }
            }
          } catch {
            // ignore file
          }
          cached = { mtimeMs: st.mtimeMs, entries };
          transcriptUsageCache.set(fp, cached);
        }

        const isActiveSession = Boolean(activeLogPath && fp === activeLogPath);
        for (const e of cached.entries) {
          if (isActiveSession) {
            stats.session.turns += 1;
            stats.session.totalOut += e.out;
            stats.session.totalCache += e.cache;
            const ctxNow = e.inp + e.cache;
            if (ctxNow > 0) stats.session.lastContextTokens = ctxNow;
          }
          if (e.ts < win7d) continue;
          const b = stats[e.fam];
          b.turns7d += 1;
          b.in7d += e.inp;
          b.out7d += e.out;
          if (e.ts >= win5h) {
            b.turns5h += 1;
            b.in5h += e.inp;
            b.out5h += e.out;
          }
        }
      }
    }
  } catch {
    // ignore
  }

  stats.session.contextPct = Math.min(100, Math.round((stats.session.lastContextTokens / stats.session.contextCap) * 100));
  const data = {
    gemini: stats.gemini,
    claude: stats.claude,
    session: stats.session,
    updatedAt: now,
  };
  cachedAiUsage = { at: now, data };
  return data;
}

function inferSessionMeta(filePath, fallbackProject = "") {
  let project = fallbackProject || "";
  let topic = "";
  try {
    const stat = fs.statSync(filePath);
    const fd = fs.openSync(filePath, "r");
    const headSize = Math.min(stat.size, 14 * 1024);
    const headBuf = Buffer.alloc(headSize);
    fs.readSync(fd, headBuf, 0, headSize, 0);
    const tailSize = Math.min(stat.size, 96 * 1024);
    const tailBuf = Buffer.alloc(tailSize);
    fs.readSync(fd, tailBuf, 0, tailSize, Math.max(0, stat.size - tailSize));
    fs.closeSync(fd);

    const headStr = headBuf.toString("utf8");
    const tailStr = tailBuf.toString("utf8");
    const combined = tailStr + "\n" + headStr;

    const counts = new Map();
    const skipNames = new Set([
      "usuario", "users", "appdata", "local", "roaming", "programs", "windows",
      "gemini", "antigravity", "brain", "skills", "config", "temp", "downloads",
      "documents", "desktop", "electron", "node_modules", "dist", "src", "logs",
    ]);
    const reList = [
      /(?:proyectos_Personales|projects|repos|workspace|code|dev)[\\/]+([A-Za-z0-9._-]{2,40})/gi,
      /[A-Za-z]:[\\/]+UNIVERSIDAD[\\/]+[^\\/]+[\\/]+([A-Za-z0-9._-]{2,40})/gi,
    ];
    for (const re of reList) {
      let m;
      while ((m = re.exec(combined)) !== null) {
        const nm = m[1];
        if (!nm || skipNames.has(nm.toLowerCase())) continue;
        counts.set(nm, (counts.get(nm) || 0) + 1);
      }
    }
    if (counts.size > 0) {
      project = Array.from(counts.entries()).sort((a, b) => b[1] - a[1])[0][0];
    }

    // Extrae el primer pedido del usuario como tema corto para distinguir sesiones del mismo proyecto
    const firstLines = headStr.split(/\r?\n/).slice(0, 12);
    for (const ln of firstLines) {
      if (!ln.includes("USER_INPUT") && !ln.includes('"role":"user"')) continue;
      try {
        const obj = JSON.parse(ln);
        const raw = typeof obj.content === "string" ? obj.content : "";
        const clean = cleanAgentMarkdown(raw).replace(/\s+/g, " ").trim();
        if (clean) {
          topic = clean.slice(0, 56);
          break;
        }
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }
  return { project, topic };
}

function readAiAgentsStatus(selectedSessionId = "") {
  const home = os.homedir();
  const candidates = [];

  try {
    const agyDir = path.join(home, ".gemini", "antigravity", "brain");
    if (fs.existsSync(agyDir)) {
      const dirs = fs
        .readdirSync(agyDir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => {
          const full = path.join(agyDir, d.name);
          const logPath = path.join(full, ".system_generated", "logs", "transcript.jsonl");
          if (!fs.existsSync(logPath)) return null;
          let mtime = 0;
          try {
            mtime = fs.statSync(logPath).mtimeMs;
          } catch {
            // ignore
          }
          return { agent: "Antigravity", agentKey: "antigravity", id: d.name.slice(0, 8), logPath, mtime, fallbackProject: "" };
        })
        .filter(Boolean)
        .sort((a, b) => b.mtime - a.mtime)
        .slice(0, 4);
      candidates.push(...dirs);
    }
  } catch {
    // ignore
  }

  try {
    const claudeDir = path.join(home, ".claude", "projects");
    if (fs.existsSync(claudeDir)) {
      const dirs = fs
        .readdirSync(claudeDir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => {
          const full = path.join(claudeDir, d.name);
          let logPath = "";
          let mtime = 0;
          try {
            const files = fs
              .readdirSync(full)
              .filter((f) => f.endsWith(".jsonl"))
              .map((f) => {
                const fp = path.join(full, f);
                return { fp, mtime: fs.statSync(fp).mtimeMs };
              })
              .sort((a, b) => b.mtime - a.mtime);
            if (files[0]) {
              logPath = files[0].fp;
              mtime = files[0].mtime;
            } else {
              return null;
            }
          } catch {
            return null;
          }
          const parts = d.name.split("-").filter(Boolean);
          const fallbackProject = parts[parts.length - 1] || d.name.slice(-18);
          return { agent: "Claude Code", agentKey: "claude", id: d.name.slice(-10), logPath, mtime, fallbackProject };
        })
        .filter(Boolean)
        .sort((a, b) => b.mtime - a.mtime)
        .slice(0, 3);
      candidates.push(...dirs);
    }
  } catch {
    // ignore
  }

  candidates.sort((a, b) => b.mtime - a.mtime);
  const topCandidates = candidates.slice(0, 4).map((c) => {
    const meta = inferSessionMeta(c.logPath, c.fallbackProject);
    return { ...c, project: meta.project || c.fallbackProject || "Proyecto", topic: meta.topic || "" };
  });

  const chosen =
    (selectedSessionId && topCandidates.find((c) => c.id === selectedSessionId)) ||
    topCandidates[0] ||
    null;

  let liveFeed = [];
  let liveAgent = "";
  let liveAgentKey = "";
  let liveProject = "";
  let liveTopic = "";
  let liveSessionId = "";
  let liveRunning = false;
  let liveModel = "";
  let liveAgeSec = 9999;
  let liveSteps = [];
  let liveFocus = "";
  let liveReply = "";
  let needsApproval = false;
  let modifiedFiles = [];

  if (chosen && chosen.logPath && fs.existsSync(chosen.logPath)) {
    const parsed = tailJsonlEvents(chosen.logPath, 10);
    liveFeed = parsed.events;
    liveAgent = chosen.agent;
    liveAgentKey = chosen.agentKey;
    liveProject = chosen.project;
    liveTopic = chosen.topic;
    liveSessionId = chosen.id;
    liveAgeSec = Math.max(0, Math.round((Date.now() - chosen.mtime) / 1000));
    liveRunning = (liveAgeSec < 25 && parsed.latestStatus !== "done") || parsed.latestStatus === "running";
    liveModel = parsed.latestModel;
    liveSteps = parsed.latestSteps || [];
    liveFocus = parsed.latestFocus || "";
    liveReply = parsed.latestReply || "";
    needsApproval = Boolean(parsed.needsApproval);
    modifiedFiles = parsed.modifiedFiles || [];
  }

  const sessions = topCandidates.map((c) => {
    const ageSec = Math.max(0, Math.round((Date.now() - c.mtime) / 1000));
    return {
      agent: c.agent,
      agentKey: c.agentKey,
      id: c.id,
      project: c.project,
      topic: c.topic,
      status: ageSec < 25 ? "Trabajando ahora" : ageSec < 3600 ? `Hace ${Math.round(ageSec / 60)}m` : "En espera",
      active: ageSec < 25,
      ageSec,
    };
  });

  return {
    sessions,
    liveSessionId,
    liveProject,
    liveTopic,
    liveAgent,
    liveAgentKey,
    liveFeed,
    liveRunning,
    liveModel,
    liveAgeSec,
    liveSteps,
    liveFocus,
    liveReply,
    needsApproval,
    modifiedFiles,
    claudeOfficial: readClaudeOfficialUsage(),
    usage: readAiUsageStats(false, chosen?.logPath || ""),
  };
}

function createGlassDeckController(deps) {
  let micMuted = false;
  let lastLaunch = { target: "", at: 0 };
  let cachedHomeSoc = { at: 0, data: null };
  let cachedWindows = { at: 0, list: [] };
  let cachedProcs = { at: 0, list: [] };
  let cachedWireless = {
    at: 0,
    data: {
      wifi: { enabled: true, connected: false, ssid: "", signal: 0 },
      bluetooth: { enabled: false, connectedNames: [], connectedCount: 0 },
    },
  };
  let lastKnownWifiSsid = "";
  const iconCache = new Map();
  const cpuHistory = [];
  const ramHistory = [];
  const hsCpuHistory = [];
  const hsRamHistory = [];
  const hsLatencyHistory = [];

  async function resolveIconDataUrl(targetPath) {
    let p = String(targetPath || "").trim();
    if (!p || p.startsWith("http://") || p.startsWith("https://")) return "";
    const isVirtual =
      p.startsWith("shell:AppsFolder\\") ||
      /^(steam|com\.epicgames\.launcher|riotclient|uplay|battlenet|epicgames):/i.test(p);
    if (!isVirtual && !fs.existsSync(p)) {
      const low = p.toLowerCase();
      const matched = DEFAULT_DECK_APPS.find(
        (d) =>
          d.target &&
          fs.existsSync(d.target) &&
          (d.id === low ||
            d.name.toLowerCase() === low ||
            path.basename(d.target).toLowerCase() === low ||
            (low === "code" && d.id === "vscode") ||
            (low === "wt.exe" && d.id === "terminal")),
      );
      if (matched) p = matched.target;
    }
    if (iconCache.has(p)) return iconCache.get(p);
    let url = "";
    try {
      if ((isVirtual || fs.existsSync(p)) && deps.getAppIcon) {
        url = (await deps.getAppIcon(p).catch(() => "")) || "";
      }
    } catch {
      url = "";
    }
    if (url) iconCache.set(p, url);
    return url;
  }

  async function readHomeSocStatus(force = false) {
    const now = Date.now();
    if (!force && cachedHomeSoc.data && now - cachedHomeSoc.at < 2_500) {
      return cachedHomeSoc.data;
    }
    const cfg = deps.getConfig?.() || {};
    const rawUrl = String(cfg.mcpServerUrl || process.env.MCP_SERVER_URL || "").trim();
    const serverName = String(cfg.mcpServerName || "Servidor MCP").trim() || "Servidor MCP";
    const token = String(cfg.mcpServerToken || process.env.MCP_SERVER_TOKEN || "").trim();
    if (!rawUrl) {
      return {
        configured: false,
        name: serverName,
        online: false,
        summary: "Configura la URL de tu servidor MCP en Glass Island → Ajustes → Conexiones.",
      };
    }

    async function callMcpTool(toolName, args = {}) {
      const headers = {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      };
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch(rawUrl, {
        method: "POST",
        redirect: "follow",
        signal: AbortSignal.timeout(7000),
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: Date.now(),
          method: "tools/call",
          params: { name: toolName, arguments: args },
        }),
      });
      const text = await res.text();
      let payload = null;
      if (text.trim().startsWith("{")) {
        payload = JSON.parse(text);
      } else {
        const dataLines = text
          .split(/\r?\n/)
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trim())
          .filter(Boolean);
        for (let i = dataLines.length - 1; i >= 0; i -= 1) {
          try {
            payload = JSON.parse(dataLines[i]);
            break;
          } catch {
            // continue
          }
        }
      }
      const content = payload?.result?.content;
      if (Array.isArray(content) && content[0]?.text) {
        try {
          return JSON.parse(content[0].text);
        } catch {
          return { raw: content[0].text };
        }
      }
      return payload?.result || null;
    }

    try {
      const t0 = Date.now();
      const [estado, contenedoresRaw] = await Promise.all([
        callMcpTool("obtener_estado_servidor").catch(() => null),
        callMcpTool("listar_contenedores").catch(() => null),
      ]);
      const latencyMs = Math.max(1, Date.now() - t0);
      const e = estado || {};
      const cpuPct = Number(e.cpuPorcentaje ?? e.cpu_percent ?? e.cpu ?? 0);
      const ramPct = Number(e.ramPorcentaje ?? e.ram_percent ?? e.ram ?? 0);
      const ramUsedGb = e.ramUsadaMb != null ? Math.round((Number(e.ramUsadaMb) / 1024) * 10) / 10 : null;
      const ramTotalGb = e.ramTotalMb != null ? Math.round((Number(e.ramTotalMb) / 1024) * 10) / 10 : null;
      const mainDisk = Array.isArray(e.discos) && e.discos[0] ? e.discos[0] : null;
      const contSummary = e.contenedores && typeof e.contenedores === "object" ? e.contenedores : null;
      const contList = Array.isArray(contenedoresRaw)
        ? contenedoresRaw
        : Array.isArray(contenedoresRaw?.contenedores)
          ? contenedoresRaw.contenedores
          : Array.isArray(contenedoresRaw?.containers)
            ? contenedoresRaw.containers
            : [];

      if (Number.isFinite(cpuPct)) {
        hsCpuHistory.push(Math.round(cpuPct * 10) / 10);
        if (hsCpuHistory.length > 28) hsCpuHistory.shift();
      }
      if (Number.isFinite(ramPct)) {
        hsRamHistory.push(Math.round(ramPct * 10) / 10);
        if (hsRamHistory.length > 28) hsRamHistory.shift();
      }
      hsLatencyHistory.push(latencyMs);
      if (hsLatencyHistory.length > 28) hsLatencyHistory.shift();

      const data = {
        configured: true,
        name: serverName,
        online: Boolean(estado || contenedoresRaw),
        latencyMs,
        cpuPercent: Math.round(cpuPct * 10) / 10,
        ramPercent: Math.round(ramPct * 10) / 10,
        ramUsedGb,
        ramTotalGb,
        tempC: e.temperaturaC ?? e.temperatura_c ?? e.temperatura ?? null,
        disk: mainDisk
          ? {
              label: mainDisk.etiqueta || mainDisk.puntoMontaje || "/",
              usedGb: mainDisk.usadoGb,
              freeGb: mainDisk.libreGb,
              totalGb: mainDisk.totalGb,
              percent: mainDisk.porcentajeUso,
            }
          : null,
        containersSummary: contSummary || {
          total: contList.length,
          activos: contList.filter((c) => /up|run|activ/i.test(String(c.estado || c.status || ""))).length,
          detenidos: 0,
          conProblemas: 0,
        },
        containers: contList.slice(0, 18).map((c) => ({
          name: String(c.nombre || c.name || c.Names || "contenedor").replace(/^\//, ""),
          status: String(c.estado || c.status || c.State || ""),
          running: /up|run|activ|healthy/i.test(String(c.estado || c.status || c.State || "")),
        })),
        cpuHistory: [...hsCpuHistory],
        ramHistory: [...hsRamHistory],
        latencyHistory: [...hsLatencyHistory],
        updatedAt: now,
      };
      cachedHomeSoc = { at: now, data };
      return data;
    } catch (err) {
      return {
        configured: true,
        name: serverName,
        online: false,
        summary: `Sin respuesta de ${serverName}: ${err?.message || "timeout"}`,
      };
    }
  }

  async function getDeckConfigWithIcons() {
    const cfg = deps.getConfig?.() || {};
    const deck = normalizeDeckConfig(cfg.glassDeck);
    let updatedAny = false;
    for (const app of deck.apps) {
      if (!app.iconDataUrl && app.target && !app.target.startsWith("http")) {
        const resolved = await resolveIconDataUrl(app.target);
        if (resolved) {
          app.iconDataUrl = resolved;
          updatedAny = true;
        }
      }
    }
    if (updatedAny) {
      deps.saveGlassDeckConfig?.(deck);
    }
    return deck;
  }

  function getDeckConfig() {
    const cfg = deps.getConfig?.() || {};
    return normalizeDeckConfig(cfg.glassDeck);
  }

  function saveDeckConfig(nextDeck) {
    const normalized = normalizeDeckConfig(nextDeck);
    deps.saveGlassDeckConfig?.(normalized);
    return normalized;
  }

  async function buildState(deviceOverride, selectedSessionId = "") {
    const deck = await getDeckConfigWithIcons();
    const isPeerTarget = typeof deviceOverride === "string" && deviceOverride.startsWith("peer:");
    const activeDevice =
      deviceOverride === "homesoc" || deviceOverride === "laptop" || isPeerTarget ? deviceOverride : deck.activeDevice;
    const peers = (deps.glassMesh?.getPeers?.() || []).map(({ id, name, ip, port }) => ({ id, name, ip, port }));
    const peerRemote = isPeerTarget && deps.glassMesh
      ? await deps.glassMesh.fetchPeerState(deviceOverride.slice(5))
      : null;

    const now = Date.now();
    const needWins = now - cachedWindows.at > 4000;
    const needProcs = now - cachedProcs.at > 6000;
    const needWireless = now - cachedWireless.at > 5000;
    const [telemetry, media, displays, openWins, topProcs, brightnessRaw, wireless] = await Promise.all([
      deps.getTelemetry?.().catch(() => ({})) || Promise.resolve({}),
      deps.getNowPlaying?.().catch(() => ({})) || Promise.resolve({}),
      Promise.resolve(deps.getDisplays?.() || []),
      needWins ? listRealVisibleWindows() : Promise.resolve(cachedWindows.list),
      needProcs ? listTopCpuProcesses() : Promise.resolve(cachedProcs.list),
      deps.getBrightness?.().catch(() => null) || Promise.resolve(null),
      needWireless ? readWirelessSummary() : Promise.resolve(cachedWireless.data),
    ]);
    if (needWireless && wireless) {
      cachedWireless = { at: now, data: wireless };
      if (wireless.wifi?.ssid) lastKnownWifiSsid = wireless.wifi.ssid;
    }
    const brightness =
      typeof brightnessRaw === "number"
        ? brightnessRaw
        : typeof brightnessRaw?.brightness === "number"
          ? brightnessRaw.brightness
          : 70;

    if (needWins) {
      for (const w of openWins) {
        if (w.exePath) {
          w.iconDataUrl = await resolveIconDataUrl(w.exePath);
        }
      }
      cachedWindows = { at: now, list: openWins };
    }
    if (needProcs) cachedProcs = { at: now, list: topProcs };

    const cpuVal = Math.round(telemetry?.cpu_percent || 0);
    const ramVal = Math.round(telemetry?.ram_percent || 0);
    cpuHistory.push(cpuVal);
    if (cpuHistory.length > 28) cpuHistory.shift();
    ramHistory.push(ramVal);
    if (ramHistory.length > 28) ramHistory.shift();

    const homesoc =
      activeDevice === "homesoc"
        ? await readHomeSocStatus(false)
        : cachedHomeSoc.data || {
            configured: Boolean((deps.getConfig?.() || {}).mcpServerUrl),
            name: (deps.getConfig?.() || {}).mcpServerName || "Servidor MCP",
            online: false,
          };

    return {
      ok: true,
      hostname: os.hostname(),
      activeDevice,
      catalog: WIDGET_CATALOG,
      config: deck,
      displays,
      micMuted,
      brightness,
      wireless: cachedWireless.data,
      ai: readAiAgentsStatus(selectedSessionId),
      laptop: {
        telemetry: telemetry || {},
        cpuHistory: [...cpuHistory],
        ramHistory: [...ramHistory],
        media: media || {},
        openWindows: openWins,
        topProcs,
      },
      homesoc,
      peers,
      peerRemote,
    };
  }

  async function resolveAppIcon(lnkPath, targetPath) {
    const lnk = String(lnkPath || "").trim();
    const tgt = String(targetPath || "").trim();
    let url = await resolveIconDataUrl(lnk || tgt);
    if (!url && lnk && tgt && lnk !== tgt) {
      url = await resolveIconDataUrl(tgt);
    }
    return url || "";
  }

  // Precalienta en segundo plano la lista de apps instaladas para que "+ App de Laptop" abra en <50 ms
  setTimeout(() => {
    deps.listInstalledApps?.().catch(() => {});
  }, 3500);

  async function listLaptopApps() {
    const raw = (await deps.listInstalledApps?.().catch(() => [])) || [];
    const items = Array.isArray(raw) ? raw.slice(0, 300) : [];
    const list = [];
    for (const item of items) {
      const name = String(item?.name || "").trim();
      const target = String(item?.exePath || item?.target || "").trim();
      const lnkPath = String(item?.lnkPath || "").trim();
      if (!name || !target) continue;
      // Usa únicamente iconos ya cacheados en memoria (0 ms); los faltantes se cargan bajo demanda (lazy)
      const cachedIcon = iconCache.get(lnkPath) || iconCache.get(target) || "";
      list.push({
        name,
        target,
        lnkPath,
        iconDataUrl: cachedIcon,
        svgKey: inferBrandKey({ name, target }),
      });
    }
    return list;
  }

  async function handleAction(body) {
    if (body?.targetPeerId && deps.glassMesh) {
      const forwarded = { ...body };
      delete forwarded.targetPeerId;
      return await deps.glassMesh.sendPeerAction(String(body.targetPeerId), forwarded);
    }
    const type = String(body?.type || "");
    if (type === "pin_installed_app") {
      const name = String(body?.name || "").trim();
      const target = String(body?.target || "").trim();
      const lnkPath = String(body?.lnkPath || "").trim();
      if (!name || !target) return { ok: false };
      const cur = await getDeckConfigWithIcons();
      let iconDataUrl = await resolveIconDataUrl(lnkPath || target);
      if (!iconDataUrl && lnkPath && lnkPath !== target) {
        iconDataUrl = await resolveIconDataUrl(target);
      }
      const nextApp = {
        id: `app_${Date.now()}`,
        name: name.slice(0, 36),
        target,
        iconDataUrl,
        defaultDisplay: "auto",
        svgKey: inferBrandKey({ name, target }),
      };
      const saved = saveDeckConfig({ ...cur, apps: [...cur.apps, nextApp] });
      return { ok: true, config: saved };
    }
    if (type === "wifi_toggle") {
      const res = await toggleLaptopWifi(lastKnownWifiSsid);
      if (res?.prevSsid) lastKnownWifiSsid = res.prevSsid;
      if (res?.ssid) lastKnownWifiSsid = res.ssid;
      cachedWireless.at = 0;
      return res;
    }
    if (type === "wifi_scan") {
      const res = await scanLaptopWifiNetworks();
      if (res?.currentSsid) lastKnownWifiSsid = res.currentSsid;
      return res;
    }
    if (type === "wifi_connect") {
      const res = await connectLaptopWifiSsid(body?.ssid, body?.password || "", Boolean(body?.open));
      if (res?.ssid) lastKnownWifiSsid = res.ssid;
      cachedWireless.at = 0;
      return res;
    }
    if (type === "bt_toggle") {
      const explicit = typeof body?.enabled === "boolean" ? body.enabled : null;
      const res = await toggleLaptopBluetooth(explicit);
      cachedWireless.at = 0;
      return res;
    }
    if (type === "bt_list") {
      return await listLaptopBluetoothDevices();
    }
    if (type === "bt_device_toggle") {
      const wantConnect = body?.connect !== false;
      const res = await connectOrDisconnectBtAudioDevice(body?.name, wantConnect);
      cachedWireless.at = 0;
      if (!res?.ok) {
        await deps.quickControl?.("bluetooth").catch(() => {});
        return { ok: false, openedSettings: true };
      }
      return { ok: true, connected: wantConnect };
    }
    if (type === "media") {
      const res = await deps.mediaControl?.(String(body?.action || ""));
      return { ok: true, res };
    }
    if (type === "mic_toggle") {
      const res = await toggleWindowsMicMute();
      if (res.ok) micMuted = res.muted;
      return { ok: res.ok, micMuted };
    }
    if (type === "launch_app") {
      const target = String(body?.target || "").trim();
      const display = String(body?.display || "auto");
      const appName = String(body?.name || "").trim();
      if (!target) return { ok: false, error: "missing_target" };
      const now = Date.now();
      if (now - lastLaunch.at < 2500) {
        return { ok: true, debounced: true };
      }
      lastLaunch = { target, at: now };
      await deps.launchTarget?.(target);
      if (display === "primary" || display === "secondary") {
        setTimeout(() => {
          const hint = appName || path.basename(target, path.extname(target));
          deps.moveWindowDisplay?.(hint, display).catch(() => {});
        }, 1400);
      }
      return { ok: true, launched: target, display };
    }
    if (type === "move_window") {
      const targetDisplay = body?.targetDisplay === "primary" ? "primary" : "secondary";
      return await moveWindowExact(body?.hwnd, targetDisplay);
    }
    if (type === "swap_monitors") {
      const res = await deps.swapMonitors?.();
      return { ok: Boolean(res?.ok ?? true), res };
    }
    if (type === "focus_window") {
      if (body?.hwnd) return await focusOrCloseByHwnd(body.hwnd, "focus");
      const res = await deps.focusApp?.(String(body?.processName || ""));
      return { ok: Boolean(res?.ok ?? true), res };
    }
    if (type === "close_window") {
      if (body?.hwnd) {
        const res = await focusOrCloseByHwnd(body.hwnd, "close");
        cachedWindows.at = 0;
        return res;
      }
      const res = await deps.closeApp?.(String(body?.processName || ""));
      cachedWindows.at = 0;
      cachedProcs.at = 0;
      return { ok: Boolean(res?.ok ?? true), res };
    }
    if (type === "agent_decision") {
      return await sendAgentDecisionKey(body?.agent, body?.decision, body?.project || "", body?.hwnd || 0);
    }
    if (type === "agent_prompt") {
      return await sendAgentPromptToWindow(body?.agent, body?.text, body?.project || "", body?.hwnd || 0);
    }
    if (type === "brightness_delta") {
      const curRaw = await deps.getBrightness?.().catch(() => 70);
      const cur = typeof curRaw === "number" ? curRaw : (curRaw?.brightness ?? 70);
      const next = Math.max(5, Math.min(100, cur + Number(body?.delta || 0)));
      await deps.setBrightness?.(next);
      return { ok: true, brightness: next };
    }
    if (type === "quick_control") {
      const act = String(body?.action || "");
      const res = await deps.quickControl?.(act);
      return { ok: Boolean(res?.ok ?? true), res };
    }
    if (type === "touchpad_move") {
      const dx = Math.max(-240, Math.min(240, Math.round(Number(body?.dx || 0))));
      const dy = Math.max(-240, Math.min(240, Math.round(Number(body?.dy || 0))));
      return { ok: sendInputHelperLine(`M ${dx} ${dy}`) };
    }
    if (type === "touchpad_click") {
      const btn = ["left", "right", "dbl"].includes(body?.button) ? body.button : "left";
      return { ok: sendInputHelperLine(`C ${btn}`) };
    }
    if (type === "touchpad_scroll") {
      const delta = Math.max(-720, Math.min(720, Math.round(Number(body?.delta || 0))));
      return { ok: sendInputHelperLine(`W ${delta}`) };
    }
    if (type === "keyboard_type") {
      const txt = String(body?.text || "").slice(0, 600);
      if (!txt) return { ok: false };
      const b64 = Buffer.from(txt, "utf8").toString("base64");
      return { ok: sendInputHelperLine(`T ${b64}`) };
    }
    if (type === "keyboard_key") {
      const allowed = {
        enter: "{ENTER}",
        backspace: "{BACKSPACE}",
        esc: "{ESC}",
        tab: "{TAB}",
        space: " ",
        up: "{UP}",
        down: "{DOWN}",
        left: "{LEFT}",
        right: "{RIGHT}",
      };
      const seq = allowed[String(body?.key || "").toLowerCase()];
      if (!seq) return { ok: false };
      return { ok: sendInputHelperLine(`K ${seq}`) };
    }
    if (type === "run_scene") {
      const scene = String(body?.scene || "");
      const [wins, media] = await Promise.all([
        listRealVisibleWindows().catch(() => []),
        deps.getNowPlaying?.().catch(() => ({})) || Promise.resolve({}),
      ]);
      const isAppAlreadyOpen = (hints) => {
        const list = Array.isArray(hints) ? hints : [hints];
        return wins.some((w) => {
          const hay = `${w.processName || ""} ${w.title || ""}`.toLowerCase();
          return list.some((h) => hay.includes(h));
        });
      };
      const smartLaunch = async (id, hints, label, notes) => {
        if (isAppAlreadyOpen(hints)) {
          notes.push(`${label} ya abierto`);
          return;
        }
        const found = DEFAULT_DECK_APPS.find((a) => a.id === id);
        if (found?.target) {
          await deps.launchTarget?.(found.target).catch(() => {});
          notes.push(`abrió ${label}`);
        }
      };
      const notes = [];
      if (scene === "dev") {
        await deps.setBrightness?.(75).catch(() => {});
        notes.push("brillo 75%");
        await smartLaunch("vscode", ["code"], "VS Code", notes);
        await smartLaunch("terminal", ["windowsterminal", "powershell", "cmd"], "Terminal", notes);
        return { ok: true, scene: "Modo Programar", summary: notes.join(" · ") };
      }
      if (scene === "study") {
        await deps.setBrightness?.(82).catch(() => {});
        notes.push("brillo 82%");
        await smartLaunch("chrome", ["chrome"], "Chrome", notes);
        await smartLaunch("explorer", ["explorer"], "Archivos", notes);
        return { ok: true, scene: "Modo Estudio", summary: notes.join(" · ") };
      }
      if (scene === "game") {
        await deps.setBrightness?.(100).catch(() => {});
        notes.push("brillo 100%");
        return { ok: true, scene: "Modo Juego", summary: notes.join(" · ") };
      }
      if (scene === "relax") {
        await deps.setBrightness?.(35).catch(() => {});
        notes.push("brillo 35%");
        if (media?.playing) {
          notes.push("música ya sonando");
        } else {
          await smartLaunch("ytmusic", ["youtube music", "spotify"], "YT Music", notes);
        }
        return { ok: true, scene: "Modo Relax", summary: notes.join(" · ") };
      }
      if (scene === "uni") {
        await deps.setBrightness?.(85).catch(() => {});
        notes.push("brillo 85%");
        await smartLaunch("chrome", ["chrome"], "Chrome", notes);
        await smartLaunch("explorer", ["explorer"], "Archivos", notes);
        return { ok: true, scene: "Modo Universidad", summary: notes.join(" · ") };
      }
      if (scene === "night") {
        await deps.setBrightness?.(25).catch(() => {});
        notes.push("brillo 25%");
        if (!media?.playing) {
          await smartLaunch("ytmusic", ["youtube music", "spotify"], "YT Music", notes);
        } else {
          notes.push("música ya sonando");
        }
        return { ok: true, scene: "Modo Casa / Noche", summary: notes.join(" · ") };
      }
      if (scene === "present") {
        await deps.setBrightness?.(100).catch(() => {});
        notes.push("brillo 100%");
        if (!micMuted) {
          const mr = await toggleWindowsMicMute();
          if (mr.ok) micMuted = mr.muted;
          notes.push("mic silenciado");
        } else {
          notes.push("mic ya silenciado");
        }
        return { ok: true, scene: "Modo Presentación", summary: notes.join(" · ") };
      }
      return { ok: false, error: "unknown_scene" };
    }
    if (type === "hotkey") {
      return await sendWindowsHotkey(String(body?.key || ""));
    }
    if (type === "homesoc_refresh") {
      const homesoc = await readHomeSocStatus(true);
      return { ok: true, homesoc };
    }
    return { ok: false, error: "unknown_action" };
  }

  return {
    getDeckConfig,
    saveDeckConfig,
    buildState,
    handleAction,
    listLaptopApps,
    resolveAppIcon,
    buildGlassDeckHtml,
  };
}

function buildGlassDeckHtml(token) {
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,interactive-widget=resizes-content" />
<meta name="apple-mobile-web-app-capable" content="yes" />
<meta name="mobile-web-app-capable" content="yes" />
<title>GlassDeck</title>
<style>
  :root {
    --bg: #07090f;
    --surface: rgba(17, 22, 34, 0.84);
    --surface-2: rgba(24, 31, 48, 0.72);
    --line: rgba(255, 255, 255, 0.08);
    --line-strong: rgba(255, 255, 255, 0.18);
    --text: #f1f5f9;
    --muted: #8b95a8;
    --cyan: #38bdf8;
    --emerald: #34d399;
    --violet: #a78bfa;
    --amber: #f59e0b;
    --rose: #fb7185;
  }
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; font-family: "Inter", "Segoe UI Variable", system-ui, -apple-system, sans-serif; }
  html, body { margin: 0; height: 100%; background: var(--bg); color: var(--text); overflow: hidden; }
  body {
    display: flex; flex-direction: column;
    background:
      radial-gradient(60% 50% at 15% 10%, rgba(56, 189, 248, 0.09), transparent 70%),
      radial-gradient(50% 45% at 88% 85%, rgba(167, 139, 250, 0.08), transparent 70%),
      var(--bg);
  }

  .bar {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    padding: 10px 16px 6px; flex-shrink: 0;
  }
  .status-dot { display: inline-flex; align-items: center; gap: 8px; font-size: 12px; color: var(--muted); font-weight: 500; }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--emerald); box-shadow: 0 0 10px rgba(52,211,153,.7); }
  .bar-actions { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
  .chip {
    border: 1px solid var(--line); background: var(--surface); color: var(--text);
    border-radius: 999px; padding: 6px 12px; font-size: 12px; font-weight: 600; cursor: pointer;
    text-decoration: none; display: inline-flex; align-items: center; gap: 5px;
    transition: background .18s ease, border-color .18s ease, transform .12s ease;
  }
  .chip:active { transform: scale(.96); }
  .chip.on { background: var(--text); color: #07090f; border-color: transparent; }

  .stage { flex: 1; min-height: 0; position: relative; overflow: hidden; transition: opacity .22s ease, transform .22s ease; }
  .stage.switching { opacity: 0; transform: translateY(8px) scale(.99); }

  .carousel {
    display: flex; height: 100%; overflow-x: auto; overflow-y: hidden;
    scroll-snap-type: x mandatory; scroll-behavior: smooth; scrollbar-width: none;
  }
  .carousel::-webkit-scrollbar { display: none; }
  .page { flex: 0 0 100%; width: 100%; height: 100%; scroll-snap-align: start; overflow-y: auto; padding: 10px 16px 18px; }

  .grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 14px; max-width: 1180px; margin: 0 auto; }
  @media (max-width: 680px) {
    .bar { padding: 8px 12px 4px; gap: 6px; }
    .chip { padding: 5px 10px; font-size: 11.5px; }
    .page { padding: 8px 11px 14px; }
    .grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
    .s-4x2, .s-2x2, .s-2x1 { grid-column: span 2 !important; }
    .s-1x1 { grid-column: span 1 !important; }
    .card { padding: 13px 14px; border-radius: 17px; min-height: 110px; }
    .metric-val { font-size: 26px; }
    .deck-grid { grid-template-columns: repeat(auto-fill, minmax(100px, 1fr)); gap: 10px; }
    .app-card { padding: 15px 8px 12px; border-radius: 16px; }
    .ctrl-grid { grid-template-columns: repeat(auto-fill, minmax(108px, 1fr)); gap: 9px; }
    .ctrl-tile { padding: 14px 8px; border-radius: 15px; font-size: 12px; }
  }
  @media (max-height: 460px) {
    .bar { padding: 6px 14px 4px; }
    .pager { padding: 5px 10px 8px; }
    .page { padding: 6px 14px 10px; }
  }
  .s-1x1 { grid-column: span 1; }
  .s-2x1 { grid-column: span 2; }
  .s-2x2 { grid-column: span 2; grid-row: span 2; }
  .s-4x2 { grid-column: span 4; }

  .card {
    background: var(--surface); border: 1px solid var(--line); border-radius: 20px;
    padding: 16px 18px; backdrop-filter: blur(22px); position: relative; overflow: hidden;
    display: flex; flex-direction: column; justify-content: flex-start; min-height: 122px;
    transition: border-color .2s ease, transform .18s ease;
  }
  .card.editing { border-color: rgba(56,189,248,.55); cursor: grab; }
  .card.dragging { opacity: .65; transform: scale(.98); border-color: var(--cyan); }
  .card-label { font-size: 12px; color: var(--muted); font-weight: 500; margin-bottom: 8px; display: flex; align-items: center; justify-content: space-between; position: relative; z-index: 2; }

  .clock-time { font-size: clamp(42px, 6.2vw, 64px); font-weight: 300; letter-spacing: -0.04em; line-height: 1; font-variant-numeric: tabular-nums; }
  .clock-sec { font-size: .36em; color: var(--muted); margin-left: 6px; vertical-align: top; }
  .clock-date { font-size: 14px; color: var(--muted); margin-top: 8px; }

  .metric-val { font-size: 31px; font-weight: 600; letter-spacing: -0.03em; font-variant-numeric: tabular-nums; line-height: 1.05; }
  .metric-sub { font-size: 12px; color: var(--muted); margin-top: 4px; }
  .spark { width: 100%; height: 42px; margin-top: 10px; overflow: visible; }

  .dev-list { display: flex; flex-direction: column; gap: 8px; margin-top: 2px; }
  .dev-pill {
    border: 1px solid var(--line); background: var(--surface-2); color: var(--text);
    border-radius: 12px; padding: 10px 12px; font-size: 13px; font-weight: 600; cursor: pointer;
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
  }
  .dev-pill.active { background: rgba(56,189,248,.16); border-color: rgba(56,189,248,.65); color: #e0f2fe; }

  /* Tarjeta Musical Elegante con carátula difuminada, app fuente y ecualizador */
  .card--music {
    background: linear-gradient(135deg, rgba(30, 27, 75, 0.85), rgba(15, 23, 42, 0.92));
    border-color: rgba(167, 139, 250, 0.25);
  }
  .music-bg {
    position: absolute; inset: -16px; background-size: cover; background-position: center;
    filter: blur(26px) saturate(1.4) brightness(0.42); opacity: 0.72; z-index: 0; pointer-events: none;
  }
  .music-inner { position: relative; z-index: 2; display: flex; flex-direction: column; gap: 10px; }
  .music-top { display: flex; align-items: center; gap: 12px; }
  .music-cover {
    width: 56px; height: 56px; border-radius: 13px; object-fit: cover; flex-shrink: 0;
    background: linear-gradient(135deg, #6366f1, #ec4899); display: grid; place-items: center;
    font-size: 24px; box-shadow: 0 8px 20px rgba(0,0,0,.45);
  }
  .music-meta { min-width: 0; flex: 1; }
  .music-source {
    display: inline-flex; align-items: center; gap: 6px; font-size: 10.5px; font-weight: 700;
    padding: 2px 8px; border-radius: 999px; background: rgba(255,255,255,0.12); color: #e0e7ff; margin-bottom: 4px;
  }
  .music-title { font-size: 15.5px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .music-artist { font-size: 12px; color: rgba(241,245,249,0.72); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .eq-bars { display: inline-flex; align-items: flex-end; gap: 2px; height: 12px; }
  .eq-bars i { width: 2.5px; background: #34d399; border-radius: 2px; animation: eqBounce 0.8s ease-in-out infinite alternate; }
  .eq-bars i:nth-child(2) { animation-delay: .2s; }
  .eq-bars i:nth-child(3) { animation-delay: .4s; }
  @keyframes eqBounce { from { height: 3px; } to { height: 12px; } }
  .music-prog { height: 4px; border-radius: 999px; background: rgba(255,255,255,0.14); overflow: hidden; }
  .music-prog > i { display: block; height: 100%; background: linear-gradient(90deg, #38bdf8, #c084fc); }
  .media-controls { display: flex; align-items: center; gap: 10px; }
  .m-btn {
    border: 1px solid rgba(255,255,255,0.14); background: rgba(255,255,255,0.08); color: var(--text);
    width: 40px; height: 40px; border-radius: 50%; display: grid; place-items: center; cursor: pointer; font-size: 14px;
  }
  .m-btn.play { width: 46px; height: 46px; background: #fff; color: #07090f; border: none; font-size: 16px; }
  .m-btn:active { transform: scale(.92); }
  .vol-group { display: flex; align-items: center; gap: 6px; margin-left: auto; }

  /* WinDock-style App Tiles con tintes de marca sutiles e iconos oficiales */
  .deck-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(128px, 1fr)); gap: 14px; max-width: 1180px; margin: 0 auto; }
  .app-card {
    background: var(--tile-bg, var(--surface)); border: 1px solid var(--tile-bd, var(--line));
    border-radius: 20px; padding: 20px 12px 15px; display: flex; flex-direction: column;
    align-items: center; gap: 10px; cursor: pointer; position: relative; color: var(--text);
    transition: transform .14s ease, border-color .16s ease;
  }
  .app-card:active { transform: scale(.94); border-color: var(--cyan); }
  .app-card img, .app-card svg { width: 44px; height: 44px; object-fit: contain; border-radius: 11px; }
  .app-card span.nm { font-size: 13px; font-weight: 600; text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; width: 100%; }
  .mon-badge {
    position: absolute; top: 9px; right: 10px; font-size: 10px; font-weight: 700;
    color: rgba(255,255,255,0.75); background: rgba(0,0,0,0.32); padding: 2px 7px; border-radius: 999px;
  }
  @keyframes appJiggle {
    0% { transform: rotate(-1.6deg) scale(0.99); }
    50% { transform: rotate(1.6deg) scale(1.01); }
    100% { transform: rotate(-1.6deg) scale(0.99); }
  }
  .app-card.jiggle {
    animation: appJiggle 0.28s ease-in-out infinite;
    border-color: rgba(56, 189, 248, 0.58) !important;
    cursor: grab;
    touch-action: none;
    user-select: none;
  }
  .app-card.jiggle:nth-child(2n) { animation-delay: -0.11s; }
  .app-card.jiggle:nth-child(3n) { animation-delay: -0.2s; }
  .app-card.dragging-app {
    animation: none !important;
    opacity: 0.55;
    transform: scale(1.06) !important;
    border-color: var(--cyan) !important;
    box-shadow: 0 12px 30px rgba(56, 189, 248, 0.35);
    z-index: 10;
  }
  .app-card.drop-target {
    animation: none !important;
    transform: scale(1.04) !important;
    border: 2px dashed var(--cyan) !important;
    background: rgba(56, 189, 248, 0.2) !important;
  }
  .app-del-badge {
    position: absolute; top: 7px; left: 8px; width: 22px; height: 22px; border-radius: 999px;
    background: rgba(244, 63, 94, 0.92); color: #fff; font-size: 11px; font-weight: 800;
    display: grid; place-items: center; z-index: 4; box-shadow: 0 3px 10px rgba(0,0,0,.4);
  }

  .toolbar-row { display: flex; flex-wrap: wrap; align-items: center; gap: 9px; max-width: 1180px; margin: 0 auto 16px; }
  .act-btn {
    border: 1px solid var(--line); background: var(--surface); color: var(--text);
    border-radius: 14px; padding: 10px 15px; font-size: 12.5px; font-weight: 600; cursor: pointer;
    display: inline-flex; align-items: center; gap: 7px;
  }
  .act-btn.on { background: rgba(56,189,248,.18); border-color: rgba(56,189,248,.6); color: #e0f2fe; }
  .act-btn.danger { background: rgba(251,113,133,.16); border-color: rgba(251,113,133,.5); color: #fecdd3; }
  .act-btn.ok { background: rgba(52,211,153,.15); border-color: rgba(52,211,153,.45); color: #a7f3d0; }

  .win-grid { display: flex; flex-direction: column; gap: 9px; }
  .win-item {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    background: var(--surface-2); border: 1px solid var(--line); border-radius: 14px; padding: 10px 12px;
  }
  .win-left { display: flex; align-items: center; gap: 10px; min-width: 0; flex: 1; }
  .win-left img { width: 26px; height: 26px; border-radius: 6px; object-fit: contain; flex-shrink: 0; }
  .win-name { font-size: 13px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .win-proc { font-size: 11px; color: var(--muted); }
  .win-btns { display: flex; gap: 6px; flex-shrink: 0; }
  .w-btn {
    border: 1px solid var(--line); background: rgba(255,255,255,.07); color: var(--text);
    border-radius: 10px; padding: 7px 10px; font-size: 11.5px; font-weight: 600; cursor: pointer;
  }

  /* Terminal en vivo de Agentes IA + Aprobar/Rechazar */
  .ai-term {
    background: rgba(5, 8, 16, 0.85); border: 1px solid rgba(56,189,248,0.22);
    border-radius: 13px; padding: 10px 12px; font-family: ui-monospace, Consolas, monospace;
    font-size: 11.5px; line-height: 1.48; display: flex; flex-direction: column; gap: 5px;
    max-height: 165px; overflow-y: auto;
  }
  .ai-line { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .ai-tag { font-weight: 700; margin-right: 6px; }
  .ai-actions { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 10px; }
  .ai-approve {
    border: none; background: linear-gradient(135deg, #2563eb, #38bdf8); color: #fff;
    border-radius: 12px; padding: 11px; font-size: 13px; font-weight: 700; cursor: pointer;
  }
  .ai-deny {
    border: 1px solid rgba(255,255,255,0.18); background: rgba(255,255,255,0.06); color: var(--text);
    border-radius: 12px; padding: 11px; font-size: 13px; font-weight: 700; cursor: pointer;
  }

  /* Marketplace Modal */
  .modal-bg {
    position: fixed; inset: 0; background: rgba(3, 6, 14, 0.78); backdrop-filter: blur(12px);
    display: none; align-items: center; justify-content: center; padding: 16px; z-index: 100;
  }
  .modal-bg.open { display: flex; }
  .modal-box {
    width: 100%; max-width: 720px; max-height: 85vh; overflow-y: auto;
    background: #0d121f; border: 1px solid var(--line-strong); border-radius: 22px; padding: 18px 20px;
  }
  .mkt-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 10px; margin-top: 12px; }
  .mkt-item {
    background: var(--surface-2); border: 1px solid var(--line); border-radius: 14px; padding: 12px;
    display: flex; flex-direction: column; justify-content: space-between; gap: 8px;
  }

  .docker-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 10px; margin-top: 8px; }
  .docker-card {
    background: var(--surface-2); border: 1px solid var(--line); border-radius: 13px; padding: 10px 12px;
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
  }
  .docker-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }

  .resize-handle {
    position: absolute; right: 6px; bottom: 6px; width: 28px; height: 28px; z-index: 5;
    border-radius: 8px; background: rgba(56,189,248,.22); border: 1px solid rgba(56,189,248,.6);
    display: grid; place-items: center; font-size: 13px; color: #e0f2fe; cursor: nwse-resize; touch-action: none;
  }
  .drag-handle {
    font-size: 12px; padding: 2px 8px; border-radius: 8px; background: rgba(255,255,255,.1);
    color: var(--cyan); cursor: grab; touch-action: none;
  }
  /* Modal de Energía en cajitas modernas con icono propio */
  .power-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(110px, 1fr)); gap: 10px; }
  .power-tile {
    border: 1px solid var(--p-bd, var(--line)); background: var(--p-bg, var(--surface-2));
    color: var(--text); border-radius: 16px; padding: 18px 10px 14px;
    display: flex; flex-direction: column; align-items: center; gap: 9px; cursor: pointer;
    font-size: 13px; font-weight: 700; transition: transform .13s ease;
  }
  .power-tile:active { transform: scale(.94); }
  .power-tile span.pi { font-size: 26px; line-height: 1; }

  /* Panel de Controles Rápidos (Página 2 dedicada) */
  .ctrl-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(136px, 1fr)); gap: 12px; max-width: 1180px; margin: 0 auto; }
  .ctrl-tile {
    border: 1px solid var(--c-bd, var(--line)); background: var(--c-bg, var(--surface));
    color: var(--text); border-radius: 18px; padding: 18px 12px; cursor: pointer;
    display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px;
    font-size: 13px; font-weight: 600; text-align: center; transition: transform .13s ease;
  }
  .ctrl-tile:active { transform: scale(.95); }
  .ctrl-tile .ci { font-size: 24px; line-height: 1; }
  .ctrl-tile .cs { font-size: 11px; color: var(--muted); font-weight: 500; }

  /* Consola Hacker / Dev de Agentes IA (Página 5 dedicada) */
  .agent-shell {
    max-width: 1060px; margin: 0 auto; background: rgba(7, 11, 20, 0.92);
    border: 1px solid rgba(56, 189, 248, 0.28); border-radius: 20px; padding: 18px 20px;
    box-shadow: 0 18px 46px rgba(0, 0, 0, 0.55); display: flex; flex-direction: column; gap: 14px;
  }
  .agent-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
  .agent-id { display: flex; align-items: center; gap: 10px; }
  .agent-id svg { width: 28px; height: 28px; }
  .agent-badge {
    font-size: 11.5px; font-weight: 700; padding: 4px 11px; border-radius: 999px;
    display: inline-flex; align-items: center; gap: 6px;
  }
  .step-box {
    background: rgba(15, 23, 42, 0.66); border: 1px solid var(--line); border-radius: 14px;
    padding: 12px 14px; display: flex; flex-direction: column; gap: 8px;
  }
  .step-row { display: flex; align-items: center; gap: 10px; font-size: 13px; }
  .step-ic { width: 18px; text-align: center; font-weight: 800; flex-shrink: 0; }
  .focus-bar { font-size: 12.5px; color: var(--cyan); font-family: ui-monospace, Consolas, monospace; padding-left: 2px; }
  .ai-approve-neon {
    border: none; background: linear-gradient(135deg, #10b981, #34d399); color: #022c22;
    border-radius: 12px; padding: 12px 18px; font-size: 13.5px; font-weight: 800; cursor: pointer;
  }
  .ai-deny-dark {
    border: 1px solid rgba(251, 113, 133, 0.4); background: rgba(251, 113, 133, 0.12); color: #fecdd3;
    border-radius: 12px; padding: 12px 18px; font-size: 13.5px; font-weight: 700; cursor: pointer;
  }

  /* Monitor de Uso estilo PhoneBox (Tanque Líquido) + Anillos de Cuota */
  .usage-grid {
    display: grid; grid-template-columns: minmax(185px, 0.9fr) minmax(0, 1.35fr); gap: 12px;
  }
  @media (max-width: 620px) {
    .usage-grid { grid-template-columns: 1fr; }
  }
  .tank-card {
    background: linear-gradient(165deg, rgba(10, 16, 30, 0.96), rgba(7, 11, 20, 0.94));
    border: 1px solid rgba(56, 189, 248, 0.25); border-radius: 16px; padding: 12px 14px;
    display: flex; flex-direction: column; align-items: center; gap: 6px;
  }
  .tank-meta {
    width: 100%; display: flex; justify-content: space-between; align-items: center;
    font-size: 10px; font-weight: 700; letter-spacing: 0.06em; color: var(--muted); text-transform: uppercase;
  }
  .tank-pct { font-size: 34px; font-weight: 800; letter-spacing: -0.04em; line-height: 1; font-variant-numeric: tabular-nums; }
  .tank-status { font-size: 10px; font-weight: 800; letter-spacing: 0.09em; text-transform: uppercase; margin-bottom: 4px; }
  .tank-wrap { display: flex; align-items: stretch; gap: 7px; width: 100%; justify-content: center; }
  .tank-vessel {
    position: relative; width: 112px; height: 128px; border-radius: 16px;
    border: 1.5px solid rgba(148, 163, 184, 0.34); background: rgba(2, 6, 23, 0.78);
    overflow: hidden; box-shadow: inset 0 0 18px rgba(0, 0, 0, 0.65);
  }
  .tank-fill {
    position: absolute; left: 0; right: 0; bottom: 0;
    transition: height 0.7s cubic-bezier(0.22, 1, 0.36, 1);
  }
  .tank-fill::before {
    content: ""; position: absolute; left: -30%; right: -30%; top: -8px; height: 16px;
    background: rgba(255, 255, 255, 0.34); border-radius: 45%;
    animation: tankWave 3.2s ease-in-out infinite alternate;
  }
  @keyframes tankWave {
    from { transform: translateX(-8%) rotate(-1.5deg); }
    to { transform: translateX(8%) rotate(1.5deg); }
  }
  .tank-bub {
    position: absolute; border-radius: 50%; border: 1px solid rgba(255,255,255,0.55);
    animation: bubRise 3.4s ease-in infinite;
  }
  @keyframes bubRise {
    0% { transform: translateY(18px) scale(0.7); opacity: 0; }
    25% { opacity: 0.75; }
    100% { transform: translateY(-64px) scale(1.1); opacity: 0; }
  }
  .tank-ticks {
    display: flex; flex-direction: column; justify-content: space-between;
    font-size: 9.5px; font-family: ui-monospace, Consolas, monospace; color: rgba(148,163,184,0.65);
    padding: 3px 0;
  }
  .quota-card {
    background: rgba(15, 23, 42, 0.66); border: 1px solid var(--line); border-radius: 16px;
    padding: 12px 14px; display: flex; flex-direction: column; gap: 9px; justify-content: space-between;
  }
  .quota-group-title { font-size: 12px; font-weight: 800; color: #f8fafc; margin-bottom: 2px; }
  .quota-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .quota-left { display: flex; flex-direction: column; gap: 1px; }
  .quota-lbl { font-size: 12px; color: #cbd5e1; font-weight: 600; }
  .quota-rst { font-size: 10.5px; color: var(--muted); }
  .quota-right { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
  .quota-pct { font-size: 12px; font-weight: 700; color: #e2e8f0; font-variant-numeric: tabular-nums; }

  /* Barras horizontales para telemetría de servidor MCP */
  .hs-bar-row { display: flex; flex-direction: column; gap: 5px; margin-top: 8px; }
  .hs-bar-meta { display: flex; justify-content: space-between; font-size: 12px; color: var(--muted); }
  .hs-track { height: 7px; border-radius: 999px; background: rgba(255,255,255,0.08); overflow: hidden; }
  .hs-fill { height: 100%; border-radius: 999px; transition: width .4s ease; }

  /* Canvas libre estilo Android/iOS para Apps: permite dejar huecos donde quieras */
  .deck-canvas {
    display: grid; grid-template-columns: repeat(6, minmax(0, 1fr));
    grid-auto-rows: minmax(110px, auto); gap: 14px; max-width: 1220px; margin: 0 auto;
  }
  .deck-canvas.scale-sm { grid-template-columns: repeat(7, minmax(0, 1fr)); grid-auto-rows: minmax(92px, auto); gap: 10px; }
  .deck-canvas.scale-md { grid-template-columns: repeat(6, minmax(0, 1fr)); grid-auto-rows: minmax(112px, auto); gap: 14px; }
  .deck-canvas.scale-lg { grid-template-columns: repeat(4, minmax(0, 1fr)); grid-auto-rows: minmax(145px, auto); gap: 16px; }
  @media (max-width: 720px) {
    .deck-canvas, .deck-canvas.scale-sm, .deck-canvas.scale-md { grid-template-columns: repeat(4, minmax(0, 1fr)); grid-auto-rows: minmax(92px, auto); gap: 10px; }
    .deck-canvas.scale-lg { grid-template-columns: repeat(3, minmax(0, 1fr)); grid-auto-rows: minmax(118px, auto); gap: 12px; }
  }
  .deck-canvas.scale-lg .app-card span.nm { font-size: 14.5px; }
  .empty-slot {
    border-radius: 20px; min-height: 92px; border: 1.5px dashed transparent;
    background: transparent; transition: all .15s ease;
  }
  .empty-slot.editing {
    background: rgba(255, 255, 255, 0.045); border-color: rgba(148, 163, 184, 0.22);
  }
  .empty-slot.drop-target {
    background: rgba(56, 189, 248, 0.24) !important; border: 2px dashed var(--cyan) !important;
    transform: scale(1.02);
  }
  .empty-slot.drop-blocked {
    background: rgba(251, 113, 133, 0.22) !important; border: 2px dashed var(--rose) !important;
  }
  .app-resize-handle {
    position: absolute; right: 6px; bottom: 6px; width: 28px; height: 28px; z-index: 6;
    border-radius: 9px; background: rgba(56,189,248,.26); border: 1.5px solid rgba(56,189,248,.75);
    display: grid; place-items: center; font-size: 13px; color: #e0f2fe; cursor: nwse-resize; touch-action: none;
  }
  .app-card { justify-content: center; z-index: 2; }
  .app-card.as-wide { flex-direction: row; justify-content: flex-start; padding: 18px 20px; gap: 14px; }
  .app-card.as-wide span.nm { text-align: left; font-size: 15px; }
  .app-card.as-big { padding: 26px 16px; gap: 12px; }
  .app-card.as-big span.nm { font-size: 16px; }

  /* Escenas de 1 toque + Touchpad y Teclado inalámbrico */
  .scenes-strip {
    display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
    gap: 10px; max-width: 1180px; margin: 0 auto 14px;
  }
  .scene-btn {
    border: 1px solid var(--s-bd, var(--line)); background: var(--s-bg, var(--surface));
    color: var(--text); border-radius: 16px; padding: 12px 14px; cursor: pointer;
    display: flex; align-items: center; gap: 10px; text-align: left; transition: transform .13s ease;
  }
  .scene-btn:active { transform: scale(.96); }
  .scene-ic { font-size: 22px; line-height: 1; flex-shrink: 0; }
  .scene-nm { font-size: 13px; font-weight: 700; display: block; }
  .scene-sub { font-size: 10.5px; color: var(--muted); display: block; }

  .tpad-wrap { max-width: 960px; margin: 0 auto; display: flex; flex-direction: column; gap: 12px; height: 100%; }
  .tpad-surface {
    flex: 1; min-height: 190px; border-radius: 22px;
    background: radial-gradient(circle at 50% 45%, rgba(56,189,248,0.11), rgba(15,23,42,0.88));
    border: 1.5px solid rgba(56,189,248,0.28); touch-action: none; user-select: none;
    display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px;
    color: var(--muted); font-size: 12.5px; cursor: crosshair;
  }
  .tpad-btns { display: grid; grid-template-columns: 1fr auto auto 1fr; gap: 8px; }
  .kbd-row { display: flex; gap: 8px; align-items: center; }
  .kbd-input {
    flex: 1; min-width: 0; padding: 11px 14px; border-radius: 14px;
    border: 1px solid var(--line-strong); background: var(--surface-2); color: var(--text);
    font-size: 13.5px; outline: none;
  }
  .kbd-keys { display: flex; flex-wrap: wrap; gap: 6px; }

  .pager { display: flex; align-items: center; justify-content: center; gap: 7px; padding: 8px 12px 12px; flex-shrink: 0; flex-wrap: wrap; }
  .p-dot {
    border: 1px solid var(--line); background: rgba(255,255,255,.05); color: var(--muted);
    border-radius: 999px; padding: 4px 11px; font-size: 11px; font-weight: 600; cursor: pointer; transition: all .2s ease;
  }
  .p-dot.active { background: var(--text); color: #07090f; border-color: transparent; }
  .toast {
    position: fixed; bottom: 44px; left: 50%; transform: translateX(-50%);
    background: rgba(17,22,34,.96); border: 1px solid var(--line-strong); color: var(--text);
    padding: 9px 16px; border-radius: 999px; font-size: 12.5px; font-weight: 600; display: none; z-index: 120;
  }
</style>
</head>
<body>
  <header class="bar">
    <div class="status-dot">
      <span class="dot"></span>
      <span id="hostLabel">Conectando...</span>
    </div>
    <div class="bar-actions">
      <button class="chip" id="btnDevQuick" style="display:none" onclick="toggleDeviceQuick()">🖥️ Dispositivos</button>
      <button class="chip on" id="btnAddControlTop" style="display:none" onclick="toggleControlPicker(true)">+ Control / Modo</button>
      <button class="chip" id="btnOrderApps" style="display:none" onclick="toggleAppsEditMode()">↕ Ordenar</button>
      <button class="chip" id="btnAppsScale" style="display:none" onclick="cycleAppsScale()">⊞ Tamaño</button>
      <button class="chip on" id="btnAddAppTop" style="display:none" onclick="toggleAppPicker(true)">+ App de Laptop</button>
      <button class="chip" id="btnMarket" onclick="toggleMarket(true)">+ Widgets</button>
      <a class="chip" href="/go/${token}">📁 Archivos</a>
      <button class="chip" id="btnEdit">Editar</button>
      <button class="chip" id="btnAlerts" onclick="toggleAlertsEnabled()" title="Alertas con vibración y sonido para Agentes IA y HomeSOC">🔔</button>
      <button class="chip" id="btnFs">⛶</button>
    </div>
  </header>

  <main class="stage" id="stage">
    <div class="carousel" id="carousel"></div>
  </main>

  <footer class="pager" id="pager"></footer>

  <div class="modal-bg" id="marketModal" onclick="if(event.target===this)toggleMarket(false)">
    <div class="modal-box">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <div>
          <strong style="font-size:16px">Marketplace de Widgets</strong>
          <div class="metric-sub">Activa o desactiva tarjetas en tu panel de Inicio</div>
        </div>
        <button class="chip" onclick="toggleMarket(false)">Cerrar</button>
      </div>
      <div class="mkt-grid" id="marketGrid"></div>
    </div>
  </div>

  <div class="modal-bg" id="controlPickerModal" onclick="if(event.target===this)toggleControlPicker(false)">
    <div class="modal-box">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
        <div>
          <strong style="font-size:16px">Añadir Controles y Modos de Nova</strong>
          <div class="metric-sub">Agrega modos inteligentes o accesos rápidos a tu panel de Controles</div>
        </div>
        <button class="chip" onclick="toggleControlPicker(false)">Cerrar</button>
      </div>
      <div class="mkt-grid" id="controlPickerGrid" style="margin-top:12px"></div>
    </div>
  </div>

  <div class="modal-bg" id="appPickerModal" onclick="if(event.target===this)toggleAppPicker(false)">
    <div class="modal-box">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
        <div>
          <strong style="font-size:16px">Añadir App de tu Laptop a la Consola</strong>
          <div class="metric-sub">Elige cualquier programa instalado para crear un botón táctil directo</div>
        </div>
        <button class="chip" onclick="toggleAppPicker(false)">Cerrar</button>
      </div>
      <input id="appSearchInput" type="search" placeholder="Buscar app (OBS, Discord, Word, PowerPoint, Steam...)" oninput="renderAppPickerList()" style="width:100%;margin-top:10px;padding:10px 12px;border-radius:12px;border:1px solid var(--line-strong);background:var(--surface-2);color:var(--text);font-size:13px;outline:none" />
      <div class="mkt-grid" id="appPickerGrid" style="margin-top:10px"></div>
    </div>
  </div>

  <div class="modal-bg" id="appOptionsModal" onclick="if(event.target===this)closeAppOptions()">
    <div class="modal-box" style="max-width:420px">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
        <strong id="appOptTitle" style="font-size:16px">Opciones de App</strong>
        <button class="chip" onclick="closeAppOptions()">Cerrar</button>
      </div>
      <div id="appOptBody" style="display:flex;flex-direction:column;gap:8px"></div>
    </div>
  </div>

  <div class="modal-bg" id="powerModal" onclick="if(event.target===this)togglePowerModal(false)">
    <div class="modal-box" style="max-width:480px">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px">
        <div>
          <strong style="font-size:16px">⚡ Energía de la Laptop</strong>
          <div class="metric-sub">Elige una acción de energía remota</div>
        </div>
        <button class="chip" onclick="togglePowerModal(false)">Cerrar</button>
      </div>
      <div class="power-grid">
        <button class="power-tile" style="--p-bg:rgba(37,99,235,.22);--p-bd:rgba(96,165,250,.4)" onclick="runPowerAction('lock', false)"><span class="pi">🔒</span><span>Bloquear</span></button>
        <button class="power-tile" style="--p-bg:rgba(79,70,229,.22);--p-bd:rgba(129,140,248,.4)" onclick="runPowerAction('sleep', true)"><span class="pi">🌙</span><span>Suspender</span></button>
        <button class="power-tile" style="--p-bg:rgba(8,145,178,.22);--p-bd:rgba(56,189,248,.4)" onclick="runPowerAction('hibernate', true)"><span class="pi">❄️</span><span>Hibernar</span></button>
        <button class="power-tile" style="--p-bg:rgba(180,83,9,.24);--p-bd:rgba(251,191,36,.42)" onclick="runPowerAction('restart', true)"><span class="pi">🔄</span><span>Reiniciar</span></button>
        <button class="power-tile" style="--p-bg:rgba(190,18,60,.26);--p-bd:rgba(251,113,133,.46)" onclick="runPowerAction('shutdown', true)"><span class="pi"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#fb7185" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.77.04"/></svg></span><span>Apagar</span></button>
      </div>
    </div>
  </div>

  <div class="modal-bg" id="wifiModal" onclick="if(event.target===this)closeWifiModal()">
    <div class="modal-box" style="max-width:480px">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:12px">
        <div>
          <strong style="font-size:16px">📶 Redes Wi-Fi de la Laptop</strong>
          <div class="metric-sub" id="wifiModalSub">Escaneando redes disponibles...</div>
        </div>
        <div style="display:flex;gap:6px">
          <button class="chip" onclick="refreshWifiModal()">↻</button>
          <button class="chip" onclick="closeWifiModal()">Cerrar</button>
        </div>
      </div>
      <div id="wifiPassBox" style="display:none;margin-bottom:10px;padding:11px;border-radius:14px;background:rgba(56,189,248,.1);border:1px solid rgba(56,189,248,.4)">
        <div style="font-size:12.5px;font-weight:700;margin-bottom:7px" id="wifiPassTitle">Contraseña Wi-Fi</div>
        <div style="display:flex;gap:7px">
          <input id="wifiPassInput" type="password" placeholder="Contraseña de la red..." style="flex:1;padding:9px 11px;border-radius:10px;border:1px solid var(--line-strong);background:var(--surface);color:var(--text);font-size:13px;outline:none" />
          <button class="chip on" onclick="submitWifiPassword()">Conectar</button>
        </div>
      </div>
      <div class="win-grid" id="wifiListBody" style="max-height:56vh;overflow-y:auto"></div>
    </div>
  </div>

  <div class="modal-bg" id="btModal" onclick="if(event.target===this)closeBtModal()">
    <div class="modal-box" style="max-width:480px">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:12px">
        <div>
          <strong style="font-size:16px">🎧 Bluetooth de la Laptop</strong>
          <div class="metric-sub" id="btModalSub">Consultando dispositivos...</div>
        </div>
        <div style="display:flex;gap:6px">
          <button class="chip" id="btRadioBtn" onclick="toggleBtFromModal()">Alternar</button>
          <button class="chip" onclick="refreshBtModal()">↻</button>
          <button class="chip" onclick="closeBtModal()">Cerrar</button>
        </div>
      </div>
      <div class="win-grid" id="btListBody" style="max-height:54vh;overflow-y:auto"></div>
      <div style="margin-top:10px;display:flex;justify-content:flex-end">
        <button class="w-btn" onclick="apiAction({type:'quick_control',action:'bluetooth'})">⚙️ Abrir ajustes Bluetooth en PC</button>
      </div>
    </div>
  </div>

  <div class="toast" id="toast"></div>

  <div id="sessionLockOverlay" style="display:none;position:fixed;inset:0;z-index:999;background:rgba(5,8,16,0.97);backdrop-filter:blur(18px);padding:24px;align-items:center;justify-content:center;text-align:center">
    <div style="max-width:360px;width:100%;background:rgba(15,23,42,0.92);border:1px solid rgba(251,113,133,0.45);border-radius:22px;padding:26px 20px;box-shadow:0 20px 50px rgba(0,0,0,.6)">
      <div style="font-size:38px;margin-bottom:8px">🔒</div>
      <div style="font-size:18px;font-weight:800;color:#f8fafc;margin-bottom:8px" id="lockTitle">Sesión finalizada</div>
      <div style="font-size:13px;color:#94a3b8;line-height:1.5;margin-bottom:18px" id="lockMsg">La conexión con GlassIsland se cerró o se reinició. Escanea un nuevo código QR e ingresa el PIN en tu laptop para volver a conectarte.</div>
      <button class="chip on" style="justify-content:center;width:100%;padding:10px 14px" onclick="window.location.href='/deck'">Verificar / Cerrar sesión</button>
    </div>
  </div>

<script>
const T = ${JSON.stringify(token)};
let state = null;
let activeDevice = "laptop";
let targetMonitor = "primary";
let editMode = false;
let appsEditMode = false;
let usageTankFamily = "auto";
let selectedAgentSessionId = "";
let selectedIdeHwnd = 0;
let agentPromptDraft = "";
let currentPage = 0;
let isUserTouching = false;
let lastScrollAt = 0;
let prevPagesCache = [];
let prevDeviceRendered = "";
let pomoSec = 25 * 60;
let pomoRunning = false;

setInterval(() => {
  if (pomoRunning && pomoSec > 0) {
    pomoSec -= 1;
    const el = document.getElementById("pomoTime");
    if (el) el.textContent = fmtClock(pomoSec);
  }
}, 1000);

function fmtClock(sec) {
  const m = String(Math.floor(sec / 60)).padStart(2, "0");
  const s = String(sec % 60).padStart(2, "0");
  return m + ":" + s;
}

document.addEventListener("pointerdown", () => { isUserTouching = true; }, { passive: true });
document.addEventListener("pointerup", () => { setTimeout(() => { isUserTouching = false; }, 900); }, { passive: true });
document.addEventListener("pointercancel", () => { isUserTouching = false; }, { passive: true });
document.addEventListener("scroll", (ev) => {
  if (ev.target && ev.target.id !== "carousel") {
    lastScrollAt = Date.now();
  }
}, { capture: true, passive: true });

const BRAND_STYLE = {
  youtube: { bg: "rgba(185, 28, 28, 0.24)", bd: "rgba(248, 113, 113, 0.35)" },
  ytmusic: { bg: "rgba(190, 18, 60, 0.24)", bd: "rgba(251, 113, 133, 0.36)" },
  spotify: { bg: "rgba(21, 128, 61, 0.24)", bd: "rgba(52, 211, 153, 0.36)" },
  vscode: { bg: "rgba(3, 105, 161, 0.24)", bd: "rgba(56, 189, 248, 0.36)" },
  chrome: { bg: "rgba(37, 99, 235, 0.22)", bd: "rgba(96, 165, 250, 0.34)" },
  claude: { bg: "rgba(180, 83, 9, 0.25)", bd: "rgba(251, 191, 36, 0.38)" },
  antigravity: { bg: "rgba(14, 116, 144, 0.25)", bd: "rgba(56, 189, 248, 0.4)" },
  discord: { bg: "rgba(79, 70, 229, 0.24)", bd: "rgba(129, 140, 248, 0.38)" },
  terminal: { bg: "rgba(15, 118, 110, 0.24)", bd: "rgba(45, 212, 191, 0.34)" },
  powershell: { bg: "rgba(30, 64, 175, 0.24)", bd: "rgba(96, 165, 250, 0.34)" },
  explorer: { bg: "rgba(161, 98, 7, 0.22)", bd: "rgba(250, 204, 21, 0.32)" },
};

const BRAND_SVG = {
  youtube: '<svg viewBox="0 0 24 24" fill="none"><rect width="24" height="24" rx="6" fill="#FF0000"/><path d="M9.6 8.2v7.6l6.6-3.8-6.6-3.8z" fill="#fff"/></svg>',
  ytmusic: '<svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="11" fill="#FF0033"/><circle cx="12" cy="12" r="6.8" stroke="#fff" stroke-width="1.4"/><path d="M10.2 9v6l5.2-3-5.2-3z" fill="#fff"/></svg>',
  spotify: '<svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="11" fill="#1DB954"/><path d="M7 9.5c3.5-1 7.2-.8 10 .8M7.8 12.8c2.8-.8 5.9-.6 8.2.7M8.6 15.8c2.2-.5 4.6-.4 6.4.6" stroke="#07120a" stroke-width="1.8" stroke-linecap="round"/></svg>',
  claude: '<svg viewBox="0 0 24 24" fill="none"><rect width="24" height="24" rx="6" fill="#3a2315"/><path d="M12 4v16M4 12h16M6.3 6.3l11.4 11.4M17.7 6.3L6.3 17.7" stroke="#f59e0b" stroke-width="2" stroke-linecap="round"/></svg>',
  terminal: '<svg viewBox="0 0 24 24" fill="none"><rect width="24" height="24" rx="6" fill="#0f172a"/><path d="M6 8l4 4-4 4M12 16h6" stroke="#38BDF8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  powershell: '<svg viewBox="0 0 24 24" fill="none"><rect width="24" height="24" rx="6" fill="#012456"/><path d="M6.5 8l4.5 4-4.5 4M12.5 16h5" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  vscode: '<svg viewBox="0 0 24 24" fill="none"><rect width="24" height="24" rx="6" fill="#007ACC"/><path d="M17 5l-9 7 9 7V5zM7 9l-2 3 2 3" stroke="#fff" stroke-width="1.8" stroke-linejoin="round"/></svg>',
  antigravity: '<svg viewBox="0 0 96 96" fill="none"><rect width="96" height="96" rx="22" fill="#0b101b"/><defs><linearGradient id="agGrad" x1="12" y1="10" x2="84" y2="88" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#FFE432"/><stop offset="0.28" stop-color="#FC413D"/><stop offset="0.62" stop-color="#3186FF"/><stop offset="1" stop-color="#00B95C"/></linearGradient></defs><path d="M78.5 79.8c4.2 3.1 10.5 1 4.7-4.7-17.3-16.8-13.6-63-35.2-63-21.5 0-17.8 46.2-35.2 63-6.3 6.3.5 7.9 4.7 4.7 16.3-11 15.2-30.4 30.5-30.4 15.2 0 14.2 19.4 30.5 30.4Z" fill="url(#agGrad)"/></svg>',
  explorer: '<svg viewBox="0 0 24 24" fill="none"><rect width="24" height="24" rx="6" fill="#F59E0B"/><path d="M5 8h5l2 2h7v8H5V8z" fill="#FEF3C7"/></svg>',
  chrome: '<svg viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="10" fill="#4285F4"/><circle cx="12" cy="12" r="4.5" fill="#fff"/></svg>',
};

function escHtml(s) {
  return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function renderAppVisual(app, sizePx = 44) {
  const bKey = app?.svgKey || "";
  const dUrl = typeof app?.iconDataUrl === "string" && app.iconDataUrl.length >= 1450 ? app.iconDataUrl : "";
  // Para Antigravity priorizamos su logo vectorial oficial o el PNG 150x150 limpio (nunca un icono .exe genérico)
  if (bKey === "antigravity" && (!dUrl || dUrl.length < 3000)) {
    return BRAND_SVG.antigravity;
  }
  if (dUrl) {
    return '<img src="' + dUrl + '" alt="" style="width:' + sizePx + 'px;height:' + sizePx + 'px;object-fit:contain;border-radius:11px" />';
  }
  if (BRAND_SVG[bKey]) return BRAND_SVG[bKey];
  const words = String(app?.name || "A").trim().split(/\\s+/).filter(Boolean);
  const initials = (words.length >= 2 ? words[0][0] + words[1][0] : String(app?.name || "A").slice(0, 2)).toUpperCase();
  return '<div style="width:' + sizePx + 'px;height:' + sizePx + 'px;border-radius:11px;display:grid;place-items:center;font-weight:800;font-size:' + Math.round(sizePx * 0.38) + 'px;background:linear-gradient(135deg,rgba(56,189,248,.28),rgba(99,102,241,.28));border:1px solid rgba(56,189,248,.4);color:#e0f2fe;flex-shrink:0">' + escHtml(initials) + '</div>';
}

function showToast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.style.display = "block";
  clearTimeout(window.__tt);
  window.__tt = setTimeout(() => { el.style.display = "none"; }, 2400);
}

function sparkSvg(points, color, autoScale = false) {
  const arr = Array.isArray(points) && points.length > 1 ? points : (Array.isArray(points) && points.length === 1 ? [points[0], points[0]] : [0, 0]);
  const maxRaw = Math.max(...arr, 1);
  const minRaw = autoScale ? Math.max(0, Math.min(...arr) * 0.65) : 0;
  const max = autoScale ? Math.max(minRaw + 5, maxRaw * 1.25) : Math.max(100, maxRaw);
  const span = Math.max(1, max - minRaw);
  const w = 240, h = 44;
  const step = w / Math.max(1, arr.length - 1);
  const coords = arr.map((v, i) => [
    Math.round(i * step),
    Math.round(h - ((Math.min(max, Math.max(minRaw, v)) - minRaw) / span) * (h - 10) - 4),
  ]);
  const d = coords.map((p, i) => (i === 0 ? "M" : "L") + p[0] + "," + p[1]).join(" ");
  const area = d + " L" + w + "," + h + " L0," + h + " Z";
  const last = coords[coords.length - 1];
  return '<svg class="spark" viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none">' +
    '<path d="' + area + '" fill="' + color + '" fill-opacity="0.16"/>' +
    '<path d="' + d + '" fill="none" stroke="' + color + '" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<circle cx="' + last[0] + '" cy="' + last[1] + '" r="3" fill="' + color + '"/>' +
    '</svg>';
}

async function apiAction(payload) {
  try {
    const r = await fetch("/api/deck/action?t=" + encodeURIComponent(T), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (r.status === 401 || r.status === 403) {
      lockSessionScreen(
        "Sesión revocada por seguridad",
        "GlassIsland se reinició o cerró tu sesión. Escanea un nuevo QR + PIN en tu laptop.",
      );
      return;
    }
    const d = await r.json();
    if (payload.type === "mic_toggle") showToast(d.micMuted ? "Micrófono silenciado" : "Micrófono activo");
    else if (payload.type === "launch_app") showToast("Abriendo " + (payload.name || "app"));
    else if (payload.type === "move_window") {
      if (d.reason === "single_monitor") showToast("Solo se detectó 1 monitor conectado");
      else if (d.ok) showToast("Ventana movida a " + (payload.targetDisplay === "secondary" ? "Monitor 2" : "Monitor 1"));
      else showToast("Selecciona una ventana abierta");
    }
    else if (payload.type === "agent_decision") showToast(d.ok ? (payload.decision === "approve" ? "Permiso aprobado en PC" : "Acción rechazada en PC") : "No se encontró ventana del agente");
    else if (payload.type === "swap_monitors") showToast("Pantallas intercambiadas");
    else if (payload.type === "focus_window") showToast("Ventana al frente");
    else if (payload.type === "close_window") showToast("Proceso / ventana cerrada");
    else if (payload.type === "hotkey" && payload.key === "win_d") {
      showToast(d.action === "restored" ? "🪟 Ventanas restauradas" : "🪟 Todas las pantallas minimizadas");
    }
    fetchState();
  } catch {
    showToast("Sin conexión con la laptop");
  }
}

async function saveConfig(nextCfg) {
  await fetch("/api/deck/config?t=" + encodeURIComponent(T), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(nextCfg),
  });
  await fetchState();
}

function toggleMarket(open) {
  document.getElementById("marketModal").classList.toggle("open", open);
  if (open) renderMarket();
}

function toggleWidgetFromMarket(id) {
  if (!state) return;
  const cards = state.config.cards.map((c) => (c.id === id ? { ...c, enabled: !c.enabled } : c));
  saveConfig({ ...state.config, cards }).then(() => renderMarket());
}

function renderMarket() {
  if (!state) return;
  const enabledMap = new Map(state.config.cards.map((c) => [c.id, c.enabled]));
  document.getElementById("marketGrid").innerHTML = (state.catalog || []).map((w) => {
    const on = Boolean(enabledMap.get(w.id));
    return '<div class="mkt-item">' +
      '<div><div style="display:flex;align-items:center;justify-content:space-between;gap:6px"><span style="font-size:20px">' + (w.icon || "🧩") + '</span><span style="font-size:10.5px;color:var(--cyan);font-weight:700">' + w.category + '</span></div>' +
      '<div style="font-size:14px;font-weight:700;margin-top:4px">' + w.title + '</div>' +
      '<div class="metric-sub">' + w.desc + '</div></div>' +
      '<button class="chip ' + (on ? "on" : "") + '" style="justify-content:center" onclick="toggleWidgetFromMarket(\\'' + w.id + '\\')">' + (on ? "✓ Activo (Quitar)" : "+ Añadir al panel") + '</button>' +
    '</div>';
  }).join("");
}

function switchDevice(dev) {
  if (dev === activeDevice) return;
  const stage = document.getElementById("stage");
  stage.classList.add("switching");
  setTimeout(() => {
    activeDevice = dev;
    currentPage = 0;
    render();
    fetchState();
    stage.classList.remove("switching");
  }, 170);
}
function toggleDeviceQuick() {
  const peers = Array.isArray(state?.peers) ? state.peers : [];
  const hasHs = Boolean(state?.homesoc?.configured);
  const cycle = ["laptop", ...peers.map((p) => "peer:" + p.id), ...(hasHs ? ["homesoc"] : [])];
  if (cycle.length <= 1) return;
  const idx = cycle.indexOf(activeDevice);
  const next = cycle[(idx + 1) % cycle.length];
  switchDevice(next);
}
function setTargetMonitor(m) { targetMonitor = m; showToast(m === "secondary" ? "Destino: Monitor 2" : "Destino: Monitor 1"); render(); }
let lastClientLaunchAt = 0;
function launchApp(appId, disp) {
  const now = Date.now();
  if (now - lastClientLaunchAt < 1500) return;
  lastClientLaunchAt = now;
  const app = (state?.config?.apps || []).find((a) => a.id === appId);
  if (!app) return;
  apiAction({ type: "launch_app", name: app.name, target: app.target, display: disp });
}

function renderAiLiveCardContent() {
  const ai = state?.ai || {};
  const feed = Array.isArray(ai.liveFeed) ? ai.liveFeed : [];
  return '<div class="ai-term" data-scroll-id="home-ai-term">' +
    (feed.length
      ? feed.map((ev) => {
          const col = ev.kind === "tool" ? "#38bdf8" : ev.kind === "user" ? "#34d399" : "#c084fc";
          return '<div class="ai-line"><span class="ai-tag" style="color:' + col + '">● ' + ev.label + '</span><span>' + (ev.detail || "") + '</span></div>';
        }).join("")
      : '<div style="color:var(--muted)">Esperando actividad de Antigravity o Claude Code...</div>') +
  '</div>' +
  '<div class="ai-actions">' +
    '<button class="ai-approve" onclick="apiAction({type:\\'agent_decision\\',agent:\\'' + (ai.liveAgent || "Antigravity") + '\\',decision:\\'approve\\'})">✓ Aprobar</button>' +
    '<button class="ai-deny" onclick="apiAction({type:\\'agent_decision\\',agent:\\'' + (ai.liveAgent || "Antigravity") + '\\',decision:\\'deny\\'})">✕ Rechazar</button>' +
  '</div>';
}

function renderHomeCard(c) {
  const tel = state?.laptop?.telemetry || {};
  const med = state?.laptop?.media || {};
  const hs = state?.homesoc || {};
  const editBtns = editMode ? '<span class="drag-handle" data-drag="' + c.id + '">⠿ Mover</span>' : "";
  const resizeEl = editMode ? '<div class="resize-handle" data-resize="' + c.id + '">⤡</div>' : "";

  if (c.id === "media") {
    const pct = med.dur_sec > 0 ? Math.min(100, Math.round((med.pos_sec / med.dur_sec) * 100)) : 0;
    const eq = med.playing ? '<span class="eq-bars"><i></i><i></i><i></i></span>' : '';
    const coverBg = med.cover ? '<div class="music-bg" style="background-image:url(' + med.cover + ')"></div>' : '';
    const coverImg = med.cover ? '<img class="music-cover" src="' + med.cover + '" alt="" />' : '<div class="music-cover">🎵</div>';
    const srcName = med.source || (med.playing ? "Reproduciendo" : "Sin reproducción");
    return '<section class="card card--music s-' + c.size + (editMode ? " editing" : "") + '" data-card-id="' + c.id + '">' +
      coverBg +
      '<div class="card-label"><span>Música y Video</span>' + editBtns + '</div>' +
      '<div class="music-inner">' +
        '<div class="music-top">' + coverImg +
          '<div class="music-meta">' +
            '<div class="music-source">' + eq + '<span>' + srcName + '</span></div>' +
            '<div class="music-title">' + (med.title || "Sin reproducción activa") + '</div>' +
            '<div class="music-artist">' + (med.artist || "Abre YouTube, YouTube Music o Spotify") + '</div>' +
          '</div>' +
        '</div>' +
        '<div class="music-prog"><i style="width:' + pct + '%"></i></div>' +
        '<div class="media-controls">' +
          '<button class="m-btn" onclick="apiAction({type:\\'media\\',action:\\'prev\\'})">⏮</button>' +
          '<button class="m-btn play" onclick="apiAction({type:\\'media\\',action:\\'play_pause\\'})">' + (med.playing ? "⏸" : "▶") + '</button>' +
          '<button class="m-btn" onclick="apiAction({type:\\'media\\',action:\\'next\\'})">⏭</button>' +
          '<div class="vol-group">' +
            '<button class="m-btn" onclick="apiAction({type:\\'media\\',action:\\'vol_down\\'})">🔉</button>' +
            '<button class="m-btn" onclick="apiAction({type:\\'media\\',action:\\'vol_mute\\'})">🔇</button>' +
            '<button class="m-btn" onclick="apiAction({type:\\'media\\',action:\\'vol_up\\'})">🔊</button>' +
          '</div>' +
        '</div>' +
      '</div>' + resizeEl +
    '</section>';
  }

  let body = "";
  if (c.id === "clock") {
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, "0");
    const mm = String(now.getMinutes()).padStart(2, "0");
    const ss = String(now.getSeconds()).padStart(2, "0");
    const fecha = now.toLocaleDateString("es-ES", { weekday: "long", day: "numeric", month: "long" });
    body = '<div class="clock-time">' + hh + ':' + mm + '<span class="clock-sec">' + ss + '</span></div><div class="clock-date">' + fecha + '</div>';
  } else if (c.id === "cpu") {
    const cpu = Math.round(tel.cpu_percent || 0);
    body = '<div class="metric-val">' + cpu + '<span style="font-size:16px;color:var(--muted)">%</span></div><div class="metric-sub">Procesador laptop</div>' + sparkSvg(state?.laptop?.cpuHistory, "#38bdf8");
  } else if (c.id === "ram") {
    const ram = Math.round(tel.ram_percent || 0);
    body = '<div class="metric-val">' + (tel.ram_used_gb || 0) + '<span style="font-size:15px;color:var(--muted)"> GB</span></div><div class="metric-sub">' + ram + '% de ' + (tel.ram_total_gb || 0) + ' GB</div>' + sparkSvg(state?.laptop?.ramHistory, "#a78bfa");
  } else if (c.id === "disk_bat") {
    const bat = tel.battery_percent != null ? Math.round(tel.battery_percent) + "%" : "AC";
    const disk = tel.disk_c_free_gb != null ? tel.disk_c_free_gb + " GB libres" : "--";
    body = '<div class="metric-val">' + bat + '</div><div class="metric-sub">' + (tel.battery_plugged ? "Conectada · " : "En batería · ") + 'C: ' + disk + '</div><div class="metric-sub" style="margin-top:8px">Red ↓ ' + Math.round(tel.net_down_kbps || 0) + ' KB/s</div>';
  } else if (c.id === "wifi") {
    const wf = state?.wireless?.wifi || {};
    const on = Boolean(wf.connected && wf.ssid);
    return '<section class="card s-' + c.size + (editMode ? " editing" : "") + '" data-card-id="' + c.id + '" data-wireless-kind="wifi" style="cursor:pointer;' + (on ? 'border-color:rgba(56,189,248,.5);background:linear-gradient(145deg,rgba(14,116,144,.26),var(--surface))' : '') + '">' +
      '<div class="card-label"><span>📶 Wi-Fi Laptop</span>' + (editBtns || '<span style="color:' + (on ? 'var(--emerald)' : 'var(--muted)') + '">' + (on ? (wf.signal ? wf.signal + '%' : 'ON') : 'OFF') + '</span>') + '</div>' +
      '<div style="font-size:18px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + escHtml(on ? wf.ssid : (wf.enabled === false ? "Wi-Fi apagado" : "Desconectado")) + '</div>' +
      '<div class="metric-sub" style="margin-top:6px">1 toque: ' + (on ? 'desconectar' : 'conectar') + ' · Mantén: redes</div>' + resizeEl +
    '</section>';
  } else if (c.id === "bluetooth") {
    const bt = state?.wireless?.bluetooth || {};
    const btOn = Boolean(bt.enabled);
    const names = Array.isArray(bt.connectedNames) ? bt.connectedNames : [];
    const mainTxt = !btOn ? "Apagado" : (names.length ? names[0] : "Encendido");
    return '<section class="card s-' + c.size + (editMode ? " editing" : "") + '" data-card-id="' + c.id + '" data-wireless-kind="bluetooth" style="cursor:pointer;' + (btOn ? 'border-color:rgba(99,102,241,.52);background:linear-gradient(145deg,rgba(67,56,202,.26),var(--surface))' : '') + '">' +
      '<div class="card-label"><span>🎧 Bluetooth</span>' + (editBtns || '<span style="color:' + (names.length ? 'var(--emerald)' : (btOn ? 'var(--cyan)' : 'var(--muted)')) + '">' + (names.length ? '● ' + names.length : (btOn ? 'ON' : 'OFF')) + '</span>') + '</div>' +
      '<div style="font-size:18px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + escHtml(mainTxt) + '</div>' +
      '<div class="metric-sub" style="margin-top:6px">1 toque: ' + (btOn ? 'apagar' : 'activar') + ' · Mantén: dispositivos</div>' + resizeEl +
    '</section>';
  } else if (c.id === "device") {
    const peers = Array.isArray(state?.peers) ? state.peers : [];
    const peerPills = peers.map((p) =>
      '<button class="dev-pill ' + (activeDevice === "peer:" + p.id ? "active" : "") + '" onclick="switchDevice(\\'peer:' + escHtml(p.id) + '\\')"><span>🖥️ ' + escHtml(p.name) + '</span><span>→</span></button>'
    ).join("");
    const hsPill = hs.configured
      ? '<button class="dev-pill ' + (activeDevice === "homesoc" ? "active" : "") + '" onclick="switchDevice(\\'homesoc\\')"><span>🛡️ ' + escHtml(hs.name || "Servidor MCP") + '</span><span>→</span></button>'
      : '';
    body = '<div class="dev-list">' +
      '<button class="dev-pill ' + (activeDevice === "laptop" ? "active" : "") + '" onclick="switchDevice(\\'laptop\\')"><span>💻 ' + escHtml(state?.hostname || "Mi Laptop") + '</span><span>●</span></button>' +
      peerPills +
      hsPill +
      (!peerPills && !hsPill ? '<div class="metric-sub">Vincula otra PC desde GlassIsland para controlarla aquí.</div>' : '') +
      '</div>';
  } else if (c.id === "ai_live") {
    body = renderAiLiveCardContent();
  } else if (c.id === "pomodoro") {
    body = '<div class="metric-val" id="pomoTime">' + fmtClock(pomoSec) + '</div>' +
      '<div style="display:flex;gap:6px;margin-top:10px">' +
        '<button class="w-btn" onclick="pomoRunning=!pomoRunning;render()">' + (pomoRunning ? "Pausar" : "Iniciar") + '</button>' +
        '<button class="w-btn" onclick="pomoRunning=false;pomoSec=25*60;render()">↻</button>' +
      '</div>';
  } else if (c.id === "calendar") {
    const now = new Date();
    const y = now.getFullYear(), m = now.getMonth(), today = now.getDate();
    const firstDow = (new Date(y, m, 1).getDay() + 6) % 7;
    const daysInMonth = new Date(y, m + 1, 0).getDate();
    const mName = now.toLocaleDateString("es-ES", { month: "long", year: "numeric" });
    let cells = ["L","M","X","J","V","S","D"].map((d) => '<div style="font-size:10px;color:var(--muted);text-align:center">' + d + '</div>').join("");
    for (let i = 0; i < firstDow; i++) cells += '<div></div>';
    for (let d = 1; d <= daysInMonth; d++) {
      const isT = d === today;
      cells += '<div style="text-align:center;font-size:11.5px;padding:3px 0;border-radius:6px;' + (isT ? 'background:var(--cyan);color:#041222;font-weight:800' : '') + '">' + d + '</div>';
    }
    body = '<div style="font-size:12px;font-weight:700;text-transform:capitalize;margin-bottom:6px">' + mName + '</div>' +
      '<div style="display:grid;grid-template-columns:repeat(7,1fr);gap:2px">' + cells + '</div>';
  } else if (c.id === "top_procs") {
    const procs = state?.laptop?.topProcs || [];
    body = '<div class="win-grid">' + procs.map((pr) =>
      '<div class="win-item" style="padding:6px 10px"><div class="win-name">' + pr.name + ' <span style="color:var(--muted);font-weight:400">' + pr.memMb + ' MB</span></div>' +
      '<button class="w-btn" style="color:var(--rose);padding:4px 8px" onclick="apiAction({type:\\'close_window\\',processName:\\'' + pr.name + '\\'})">✕</button></div>'
    ).join("") + '</div>';
  } else if (c.id === "shortcuts") {
    body = '<div style="display:flex;flex-wrap:wrap;gap:7px">' +
      '<button class="w-btn" onclick="apiAction({type:\\'hotkey\\',key:\\'win_d\\'})">Escritorio</button>' +
      '<button class="w-btn" onclick="apiAction({type:\\'hotkey\\',key:\\'snip\\'})">Captura</button>' +
      '<button class="w-btn" onclick="apiAction({type:\\'hotkey\\',key:\\'task_manager\\'})">Admin Tareas</button>' +
      '<button class="w-btn" onclick="apiAction({type:\\'hotkey\\',key:\\'lock\\'})">🔒 Bloquear</button>' +
      '<button class="w-btn" onclick="apiAction({type:\\'mic_toggle\\'})">🎙️ Mic</button>' +
    '</div>';
  } else if (c.id === "power") {
    body = '<button class="power-tile" style="width:100%;padding:16px 10px;--p-bg:rgba(37,99,235,.18);--p-bd:rgba(96,165,250,.38)" onclick="togglePowerModal(true)"><span class="pi">⚡</span><span>Control de Energía</span><span class="metric-sub" style="margin:0">Bloquear · Suspender · Hibernar · Apagar</span></button>';
  } else if (c.id === "net_speed") {
    body = '<div class="metric-val">↓ ' + Math.round(tel.net_down_kbps || 0) + ' <span style="font-size:14px;color:var(--muted)">KB/s</span></div>' +
      '<div class="metric-sub">Subida ↑ ' + Math.round(tel.net_up_kbps || 0) + ' KB/s</div>';
  } else if (c.id === "notes") {
    const txt = (state?.config?.quickNote || "").replace(/</g, "&lt;");
    body = '<textarea style="width:100%;min-height:74px;background:rgba(0,0,0,.3);border:1px solid var(--line);border-radius:10px;color:var(--text);padding:8px;font-size:12.5px;resize:none" placeholder="Escribe una nota rápida..." onblur="saveConfig({...state.config,quickNote:this.value})">' + txt + '</textarea>';
  }

  return '<section class="card s-' + c.size + (editMode ? " editing" : "") + '" data-card-id="' + c.id + '">' +
    '<div class="card-label"><span>' + c.title + '</span>' + editBtns + '</div>' +
    body + resizeEl +
    '</section>';
}

function renderRemotePeerPages() {
  const peerId = activeDevice.slice(5);
  const pr = state?.peerRemote || {};
  const tel = pr?.laptop?.telemetry || {};
  const apps = Array.isArray(pr?.config?.apps) ? pr.config.apps : [];
  const wins = Array.isArray(pr?.laptop?.openWindows) ? pr.laptop.openWindows : [];
  const name = pr.peerName || pr.hostname || "Otra PC";
  const online = Boolean(pr.online);

  const p1 = '<div class="page"><div class="grid">' +
    '<section class="card s-2x1">' +
      '<div class="card-label"><span>Procesador · ' + escHtml(name) + '</span><span style="color:' + (online ? "var(--emerald)" : "var(--rose)") + '">' + (online ? "● En línea" : "● Sin conexión") + '</span></div>' +
      '<div class="metric-val">' + (online ? Math.round(tel.cpu_percent || 0) : "--") + '<span style="font-size:16px;color:var(--muted)">%</span></div>' +
      '<div class="metric-sub">RAM: ' + (tel.ram_used_gb ?? "--") + ' / ' + (tel.ram_total_gb ?? "--") + ' GB · C: ' + (tel.disk_c_free_gb ?? "--") + ' GB libres</div>' +
      sparkSvg(pr?.laptop?.cpuHistory, "#38bdf8") +
    '</section>' +
    '<section class="card s-2x1">' +
      '<div class="card-label"><span>Dispositivos</span></div>' +
      '<div class="dev-list">' +
        '<button class="dev-pill active"><span>🖥️ ' + escHtml(name) + '</span><span>' + (online ? "● Online" : "Offline") + '</span></button>' +
        '<button class="dev-pill" onclick="switchDevice(\\'laptop\\')"><span>💻 Volver a ' + escHtml(state?.hostname || "Mi Laptop") + '</span><span>→</span></button>' +
      '</div>' +
    '</section>' +
    '<section class="card s-4x2"><div class="card-label"><span>Apps en ' + escHtml(name) + ' (' + apps.length + ')</span></div>' +
      (online && apps.length
        ? '<div class="deck-grid">' + apps.map((a) =>
            '<button class="app-card" onclick="apiAction({targetPeerId:\\'' + escHtml(peerId) + '\\',type:\\'launch_app\\',name:\\'' + escHtml(a.name).replace(/'/g, "") + '\\',target:\\'' + escHtml(a.target).replace(/\\\\/g, "\\\\\\\\").replace(/'/g, "") + '\\',display:\\'primary\\'})">' +
              renderAppVisual(a, 40) + '<span class="nm">' + escHtml(a.name) + '</span>' +
            '</button>'
          ).join("") + '</div>'
        : '<div class="metric-sub">' + (online ? "Sin apps configuradas en esta PC." : "Asegúrate de que GlassIsland esté abierto y con Wi-Fi activo en " + escHtml(name) + ".") + '</div>') +
    '</section>' +
    (online && wins.length
      ? '<section class="card s-4x2"><div class="card-label"><span>Ventanas abiertas en ' + escHtml(name) + ' (' + wins.length + ')</span></div>' +
          '<div class="win-grid">' + wins.slice(0, 10).map((w) =>
            '<div class="win-item"><div class="win-left"><div style="min-width:0"><div class="win-name">' + escHtml(w.title) + '</div><div class="win-proc">' + escHtml(w.processName) + '</div></div></div>' +
            '<div class="win-btns">' +
              '<button class="w-btn" onclick="apiAction({targetPeerId:\\'' + escHtml(peerId) + '\\',type:\\'focus_window\\',hwnd:' + w.hwnd + '})">Abrir</button>' +
              '<button class="w-btn" style="color:var(--rose)" onclick="apiAction({targetPeerId:\\'' + escHtml(peerId) + '\\',type:\\'close_window\\',hwnd:' + w.hwnd + '})">✕</button>' +
            '</div></div>'
          ).join("") + '</div></section>'
      : '') +
  '</div></div>';
  return [p1];
}

function renderHomeSocPages() {
  const hs = state?.homesoc || {};
  const disk = hs.disk || {};
  const cs = hs.containersSummary || {};
  const list = Array.isArray(hs.containers) ? hs.containers : [];
  const ramPct = hs.ramPercent != null ? Math.min(100, Math.round(hs.ramPercent)) : 0;
  const diskPct = disk.percent != null ? Math.min(100, Math.round(disk.percent)) : 0;
  const lat = hs.latencyMs != null ? hs.latencyMs + " ms" : "--";
  const p1 = '<div class="page"><div class="grid">' +
    '<section class="card s-2x1">' +
      '<div class="card-label"><span>Procesador · ' + (hs.name || "Servidor MCP") + '</span><span style="color:' + (hs.online ? "var(--emerald)" : "var(--rose)") + '">' + (hs.online ? "● En línea" : "● Sin conexión") + '</span></div>' +
      '<div class="metric-val">' + (hs.cpuPercent != null ? hs.cpuPercent : "--") + '<span style="font-size:16px;color:var(--muted)">%</span></div>' +
      '<div class="metric-sub">' + (hs.tempC != null ? "Temperatura: " + hs.tempC + "°C · " : "") + 'Muestreo en vivo cada 3s</div>' +
      sparkSvg(hs.cpuHistory, "#38bdf8", true) +
    '</section>' +
    '<section class="card s-2x1">' +
      '<div class="card-label"><span>Red y Latencia</span><button class="w-btn" style="padding:3px 9px" onclick="apiAction({type:\\'homesoc_refresh\\'})">↻ Actualizar</button></div>' +
      '<div class="metric-val" style="color:var(--amber)">' + lat + '</div>' +
      '<div class="metric-sub">Ping MCP · Contenedores: ' + (cs.activos ?? "--") + '/' + (cs.total ?? "--") + ' activos (Detenidos: ' + (cs.detenidos ?? 0) + ')</div>' +
      sparkSvg(hs.latencyHistory, "#f59e0b", true) +
    '</section>' +
    '<section class="card s-2x1">' +
      '<div class="card-label"><span>Memoria y Disco</span></div>' +
      '<div class="hs-bar-row"><div class="hs-bar-meta"><span>RAM</span><span>' + (hs.ramUsedGb ?? "--") + ' / ' + (hs.ramTotalGb ?? "--") + ' GB (' + ramPct + '%)</span></div><div class="hs-track"><div class="hs-fill" style="width:' + ramPct + '%;background:linear-gradient(90deg,#8b5cf6,#a78bfa)"></div></div></div>' +
      '<div class="hs-bar-row"><div class="hs-bar-meta"><span>Disco (' + (disk.label || "/") + ')</span><span>' + (disk.freeGb ?? "--") + ' GB libres (' + diskPct + '%)</span></div><div class="hs-track"><div class="hs-fill" style="width:' + diskPct + '%;background:linear-gradient(90deg,#0ea5e9,#38bdf8)"></div></div></div>' +
    '</section>' +
    '<section class="card s-2x1">' +
      '<div class="card-label"><span>Dispositivos</span></div>' +
      '<div class="dev-list">' +
        '<button class="dev-pill active" onclick="apiAction({type:\\'homesoc_refresh\\'})"><span>🖥️ ' + (hs.name || "Servidor MCP") + '</span><span>● ' + lat + '</span></button>' +
        '<button class="dev-pill" onclick="switchDevice(\\'laptop\\')"><span>💻 Volver a ' + (state?.hostname || "Mi Laptop") + '</span><span>→</span></button>' +
      '</div>' +
    '</section>' +
    '<section class="card s-4x2"><div class="card-label"><span>Contenedores Docker (' + list.length + ')</span></div>' +
      (list.length
        ? '<div class="docker-grid">' + list.map((ct) => '<div class="docker-card"><span style="font-size:12.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + ct.name + '</span><span class="docker-dot" style="background:' + (ct.running ? "var(--emerald)" : "var(--rose)") + '"></span></div>').join("") + '</div>'
        : '<div class="metric-sub">' + (hs.summary || "Sin contenedores listados") + '</div>') +
    '</section>' +
  '</div></div>';
  return [p1];
}

function formatReadableReply(txt) {
  return String(txt || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\\*\\*([^*]+)\\*\\*/g, "<strong>$1</strong>")
    .replace(/\\x60([^\\x60]+)\\x60/g, '<code style="background:rgba(56,189,248,.14);padding:1px 5px;border-radius:5px;color:#bae6fd">$1</code>')
    .replace(/\\n/g, "<br/>");
}

function fmtTokensShort(n) {
  const v = Number(n || 0);
  if (v >= 1_000_000) return (v / 1_000_000).toFixed(1) + "M";
  if (v >= 1_000) return Math.round(v / 1_000) + "k";
  return String(v);
}

function usageRingSvg(leftPct) {
  const pct = Math.max(0, Math.min(100, Math.round(Number(leftPct) || 0)));
  const r = 9;
  const c = 2 * Math.PI * r;
  const off = c * (1 - pct / 100);
  const col = pct <= 18 ? "#fb7185" : pct <= 40 ? "#f59e0b" : "#34d399";
  return '<svg width="22" height="22" viewBox="0 0 24 24">' +
    '<circle cx="12" cy="12" r="' + r + '" fill="none" stroke="rgba(255,255,255,0.12)" stroke-width="2.6"/>' +
    '<circle cx="12" cy="12" r="' + r + '" fill="none" stroke="' + col + '" stroke-width="2.6" stroke-linecap="round" ' +
      'stroke-dasharray="' + c.toFixed(1) + '" stroke-dashoffset="' + off.toFixed(1) + '" transform="rotate(-90 12 12)"/>' +
    '</svg>';
}

function setUsageTankFamily(fam) {
  usageTankFamily = fam;
  render();
}

function sendQuickAgentPrompt(text, agent, project, hwnd) {
  const msg = String(text || "").trim();
  if (!msg) return;
  showToast("📨 Enviando a " + (project || agent || "agente") + "...");
  apiAction({ type: "agent_prompt", agent: agent || "Antigravity", project: project || "", hwnd: Number(hwnd) || 0, text: msg });
}

function submitAgentPromptForm(agent, project, hwnd) {
  const inp = document.getElementById("agentPromptInput");
  const msg = String(inp?.value || agentPromptDraft || "").trim();
  if (!msg) {
    showToast("Escribe un mensaje para el agente");
    return;
  }
  agentPromptDraft = "";
  if (inp) inp.value = "";
  sendQuickAgentPrompt(msg, agent, project, hwnd);
}

function fmtClaudeReset(isoOrSec) {
  if (!isoOrSec) return "Activo";
  const ts = typeof isoOrSec === "number" ? (isoOrSec > 1e12 ? isoOrSec : isoOrSec * 1000) : Date.parse(isoOrSec);
  if (!Number.isFinite(ts) || ts <= Date.now()) return "Pronto";
  const mins = Math.max(1, Math.round((ts - Date.now()) / 60000));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h > 0 ? (h + "h " + m + "m") : (m + "m");
}

function renderAiUsageSection(ai) {
  const u = ai?.usage || {};
  const sess = u.session || { turns: 0, lastContextTokens: 0, totalOut: 0, contextCap: 1_000_000, contextPct: 0 };
  const clOff = ai?.claudeOfficial || null;
  const useClaudeOfficial = Boolean(
    clOff &&
    clOff.fresh &&
    (ai?.liveAgentKey === "claude" || clOff.fiveHourPct != null) &&
    clOff.fiveHourPct != null,
  );

  // Tanque líquido (Izquierda): Límite oficial de Claude Code si está activo; si es Antigravity, Memoria Real del Chat
  const tankPct = useClaudeOfficial
    ? Math.max(0, Math.min(100, Number(clOff.fiveHourPct || 0)))
    : Math.max(0, Math.min(100, Number(sess.contextPct || 0)));
  const fillH = Math.max(6, tankPct);
  const grad = tankPct >= 80
    ? "linear-gradient(180deg,#fda4af 0%,#fb7185 40%,#be123c 100%)"
    : tankPct >= 55
      ? "linear-gradient(180deg,#fde68a 0%,#f59e0b 45%,#b45309 100%)"
      : "linear-gradient(180deg,#bae6fd 0%,#38bdf8 42%,#2563eb 100%)";
  const stColor = tankPct >= 80 ? "#fb7185" : tankPct >= 55 ? "#fbbf24" : "#38bdf8";
  const tankTopLeft = useClaudeOfficial ? "LÍMITE · CLAUDE" : "MEMORIA DEL CHAT";
  const tankTopRight = useClaudeOfficial
    ? ("RESET " + fmtClaudeReset(clOff.fiveHourResetAt))
    : (fmtTokensShort(sess.lastContextTokens) + " / 1M");
  const stLabel = useClaudeOfficial
    ? (tankPct >= 85 ? "⚠️ CERCA DEL LÍMITE" : tankPct >= 65 ? "USO ALTO (5H)" : "CUOTA CLAUDE (5H)")
    : (tankPct >= 75 ? "⚠️ PESADO · USA /compact" : tankPct >= 50 ? "CONTEXTO MEDIO" : "ÓPTIMO EN VIVO");
  const tankFoot = useClaudeOfficial
    ? (clOff.costUsd != null ? ("Costo sesión: $" + Number(clOff.costUsd).toFixed(2) + " USD") : "Hook oficial Claude Code")
    : (fmtTokensShort(sess.totalOut) + " tokens generados");

  // Panel derecho: Actividad Real de la Sesión (Progreso de pasos + Archivos modificados + Estado conector Claude)
  const steps = Array.isArray(ai?.liveSteps) ? ai.liveSteps : [];
  const doneSteps = steps.filter((s) => s.status === "done").length;
  const stepPct = steps.length ? Math.round((doneSteps / steps.length) * 100) : 0;
  const modFiles = Array.isArray(ai?.modifiedFiles) ? ai.modifiedFiles : [];

  const filesHtml = modFiles.length
    ? '<div style="display:flex;flex-wrap:wrap;gap:5px;margin-top:6px">' +
        modFiles.map((f) => '<span style="font-size:11px;font-family:ui-monospace,Consolas,monospace;padding:3px 8px;border-radius:8px;background:rgba(56,189,248,.12);border:1px solid rgba(56,189,248,.32);color:#bae6fd">📝 ' + escHtml(f) + '</span>').join("") +
      '</div>'
    : '<div class="quota-rst" style="margin-top:4px">Sin archivos editados recientemente en este chat.</div>';

  const claudeBadge = clOff?.fresh
    ? '<span style="font-size:10.5px;color:var(--emerald);font-weight:700">● Claude Code conectado' + (clOff.sevenDayPct != null ? (' · 7d: ' + clOff.sevenDayPct + '%') : '') + '</span>'
    : '<span style="font-size:10.5px;color:var(--muted)">Hook Claude Code listo (claude_status_hook.cjs)</span>';

  return '<div class="usage-grid">' +
    '<div class="tank-card">' +
      '<div class="tank-meta">' +
        '<span>' + tankTopLeft + '</span>' +
        '<span>' + escHtml(tankTopRight) + '</span>' +
      '</div>' +
      '<div class="tank-pct">' + tankPct + '<span style="font-size:18px;color:var(--muted)">%</span></div>' +
      '<div class="tank-status" style="color:' + stColor + '">' + stLabel + '</div>' +
      '<div class="tank-wrap">' +
        '<div class="tank-vessel">' +
          '<div class="tank-fill" style="height:' + fillH + '%;background:' + grad + '">' +
            '<span class="tank-bub" style="left:22%;bottom:14%;width:6px;height:6px;animation-delay:0s"></span>' +
            '<span class="tank-bub" style="left:58%;bottom:8%;width:8px;height:8px;animation-delay:1.1s"></span>' +
            '<span class="tank-bub" style="left:42%;bottom:20%;width:5px;height:5px;animation-delay:2.1s"></span>' +
          '</div>' +
        '</div>' +
        '<div class="tank-ticks"><span>100</span><span>75</span><span>50</span><span>25</span></div>' +
      '</div>' +
      '<div style="font-size:10.5px;color:var(--muted);margin-top:3px">' + escHtml(tankFoot) + '</div>' +
    '</div>' +
    '<div class="quota-card">' +
      '<div>' +
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:5px">' +
          '<span class="quota-group-title">Progreso de la tarea</span>' +
          '<span style="font-size:11px;color:var(--cyan);font-weight:700">' + (steps.length ? (doneSteps + '/' + steps.length + ' pasos') : (ai.liveRunning ? 'Trabajando' : 'En espera')) + '</span>' +
        '</div>' +
        '<div class="hs-track"><div class="hs-fill" style="width:' + (steps.length ? stepPct : (ai.liveRunning ? 60 : 100)) + '%;background:linear-gradient(90deg,#38bdf8,#34d399)"></div></div>' +
        (ai.liveFocus ? '<div class="quota-rst" style="margin-top:5px;color:#7dd3fc">▸ ' + escHtml(ai.liveFocus) + '</div>' : '') +
      '</div>' +
      '<div style="height:1px;background:var(--line)"></div>' +
      '<div>' +
        '<div class="quota-group-title">Archivos modificados</div>' +
        filesHtml +
      '</div>' +
      '<div style="height:1px;background:var(--line)"></div>' +
      '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap">' +
        claudeBadge +
      '</div>' +
    '</div>' +
  '</div>';
}

function selectAgentSession(id) {
  selectedAgentSessionId = id || "";
  showToast("Cambiando a sesión #" + id);
  fetchState(true);
}

function selectIdeWindow(hwnd, label) {
  selectedIdeHwnd = Number(hwnd) || 0;
  showToast("🪟 Ventana activa: " + (label || "VS Code"));
  render();
}

function parseIdeWorkspace(winTitle) {
  const parts = String(winTitle || "").split(" - ").map((s) => s.trim()).filter(Boolean);
  if (parts.length >= 2) {
    const last = parts[parts.length - 1];
    if (/visual studio code|antigravity|cursor|kiro|windsurf/i.test(last)) {
      return parts[parts.length - 2];
    }
  }
  return String(winTitle || "VS Code").slice(0, 32);
}

function renderAgentConsolePage() {
  const ai = state?.ai || {};
  const sessions = Array.isArray(ai.sessions) ? ai.sessions : [];
  const allWins = Array.isArray(state?.laptop?.openWindows) ? state.laptop.openWindows : [];
  const ideWins = allWins
    .filter((w) => /^(code|antigravity|cursor|kiro|windsurf)$/i.test(String(w.processName || "")) || /visual studio code|antigravity/i.test(String(w.title || "")))
    .map((w) => ({
      hwnd: w.hwnd,
      proc: w.processName,
      title: w.title,
      workspace: parseIdeWorkspace(w.title),
    }));
  const hasAgent = Boolean(ai.liveAgent);
  const agentName = hasAgent ? ai.liveAgent : "Agentes IA";
  const agentIcon = BRAND_SVG[ai.liveAgentKey] || BRAND_SVG.terminal;
  const isRunning = Boolean(ai.liveRunning);
  const showApproval = Boolean(ai.needsApproval || isRunning);
  const badgeBg = isRunning ? "rgba(52,211,153,.18)" : "rgba(148,163,184,.14)";
  const badgeCol = isRunning ? "#6ee7b7" : "#94a3b8";
  const badgeTxt = isRunning ? "● Trabajando ahora" : (hasAgent ? "✓ Completado" : "● Sin sesiones activas");
  const steps = Array.isArray(ai.liveSteps) ? ai.liveSteps : [];
  const feed = Array.isArray(ai.liveFeed) ? ai.liveFeed : [];
  const projLabel = ai.liveProject || "";

  // Emparejar ventana de VS Code abierta (si el usuario eligió una manualmente, respetar esa; sino buscar la que coincida con el proyecto)
  const matchedIde =
    (selectedIdeHwnd && ideWins.find((w) => w.hwnd === selectedIdeHwnd)) ||
    (projLabel && ideWins.find((w) => w.title.toLowerCase().includes(projLabel.toLowerCase()))) ||
    ideWins[0] ||
    null;

  const sessionTabsHtml = sessions.length > 1
    ? '<div style="display:flex;gap:7px;overflow-x:auto;padding-bottom:2px;scrollbar-width:none">' +
        sessions.map((s) => {
          const isSel = s.id === ai.liveSessionId;
          const dotCol = s.active ? "#34d399" : "#64748b";
          return '<button class="chip ' + (isSel ? "on" : "") + '" style="flex-shrink:0;font-size:11.5px;padding:6px 11px" onclick="selectAgentSession(\\'' + escHtml(s.id) + '\\')">' +
            '<span style="width:7px;height:7px;border-radius:50%;background:' + dotCol + ';display:inline-block"></span>' +
            '<span>📁 ' + escHtml(s.project || s.agent) + '</span>' +
            '<span style="opacity:.65;font-size:10px">#' + escHtml(s.id.slice(0, 4)) + '</span>' +
          '</button>';
        }).join("") +
      '</div>'
    : '';

  const ideBarHtml = ideWins.length
    ? '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;background:rgba(15,23,42,.55);border:1px solid var(--line);border-radius:12px;padding:7px 10px">' +
        '<span style="font-size:11px;color:var(--muted);font-weight:700">🪟 Ventana VS Code:</span>' +
        ideWins.map((w) => {
          const isAct = matchedIde && w.hwnd === matchedIde.hwnd;
          return '<button class="w-btn" style="padding:4px 9px;font-size:11px;' + (isAct ? 'border-color:var(--cyan);color:#e0f2fe;background:rgba(56,189,248,.18)' : '') + '" onclick="selectIdeWindow(' + w.hwnd + ',\\'' + escHtml(w.workspace).replace(/'/g, "") + '\\')">' +
            (isAct ? '● ' : '') + escHtml(w.workspace) +
          '</button>';
        }).join("") +
        (matchedIde ? '<button class="w-btn" style="margin-left:auto;padding:4px 8px;font-size:10.5px" onclick="apiAction({type:\\'focus_window\\',hwnd:' + matchedIde.hwnd + '})">👁️ Ver en PC</button>' : '') +
      '</div>'
    : '';

  const topicHtml = ai.liveTopic
    ? '<div style="font-size:11.5px;color:#cbd5e1;background:rgba(255,255,255,.04);border:1px solid var(--line);border-radius:10px;padding:6px 10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">💬 <strong>Chat:</strong> ' + escHtml(ai.liveTopic) + '</div>'
    : '';

  const geminiSpark = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none"><path d="M12 2L14.8 9.2L22 12L14.8 14.8L12 22L9.2 14.8L2 12L9.2 9.2L12 2Z" fill="url(#gsp)"/><defs><linearGradient id="gsp" x1="2" y1="2" x2="22" y2="22"><stop stop-color="#38bdf8"/><stop offset=".5" stop-color="#34d399"/><stop offset="1" stop-color="#f59e0b"/></linearGradient></defs></svg>';
  const projectPill = projLabel
    ? '<span style="display:inline-flex;align-items:center;gap:4px;font-size:11.5px;font-weight:700;color:#7dd3fc;background:rgba(56,189,248,.14);border:1px solid rgba(56,189,248,.38);padding:3px 9px;border-radius:999px">📁 ' + escHtml(projLabel) + (ai.liveSessionId ? ' · #' + escHtml(ai.liveSessionId.slice(0, 4)) : '') + '</span>'
    : '';
  const modelPill = ai.liveModel
    ? '<span style="display:inline-flex;align-items:center;gap:5px;font-size:11.5px;color:#e2e8f0;background:rgba(255,255,255,.07);border:1px solid var(--line);padding:3px 10px;border-radius:999px">' + geminiSpark + '<span>' + escHtml(ai.liveModel) + '</span></span>'
    : '';
  const metaPillsRow = (projectPill || modelPill)
    ? '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:4px">' + projectPill + modelPill + '</div>'
    : '';

  const stepsHtml = steps.length
    ? '<div class="step-box">' + steps.map((st) => {
        const ic = st.status === "done" ? "✓" : st.status === "in_progress" ? "◌" : "○";
        const col = st.status === "done" ? "var(--emerald)" : st.status === "in_progress" ? "var(--cyan)" : "var(--muted)";
        return '<div class="step-row"><span class="step-ic" style="color:' + col + '">' + ic + '</span><span style="color:' + (st.status === "pending" ? "var(--muted)" : "var(--text)") + '">' + (st.title || "") + '</span></div>';
      }).join("") + '</div>'
    : '';

  const focusHtml = isRunning && ai.liveFocus
    ? '<div class="focus-bar">▸ ' + ai.liveFocus + '</div>'
    : '';

  const replyBox = ai.liveReply
    ? '<div data-scroll-id="agent-reply" style="background:rgba(15,23,42,.72);border:1px solid var(--line);border-radius:14px;padding:13px 15px;font-size:13px;line-height:1.58;color:#e2e8f0;word-break:break-word">' + formatReadableReply(ai.liveReply) + '</div>'
    : '';

  const toolFeed = feed.filter((e) => e.kind === "tool").slice(-8);
  const feedHtml = toolFeed.length
    ? '<div class="ai-term" data-scroll-id="agent-feed" style="max-height:160px">' + toolFeed.map((ev) =>
        '<div class="ai-line"><span class="ai-tag" style="color:#38bdf8">● ' + ev.label + '</span><span>' + (ev.detail || "") + '</span></div>'
      ).join("") + '</div>'
    : '';

  const targetLabel = matchedIde?.workspace || projLabel || "";
  const projArg = escHtml(targetLabel).replace(/'/g, "");
  const agentArg = escHtml(ai.liveAgent || "Antigravity").replace(/'/g, "");
  const targetHwnd = matchedIde ? matchedIde.hwnd : 0;

  const quickBarHtml =
    '<div style="display:flex;flex-direction:column;gap:8px;background:rgba(15,23,42,.62);border:1px solid var(--line);border-radius:14px;padding:10px 12px">' +
      '<div style="display:flex;gap:6px;flex-wrap:wrap">' +
        '<button class="w-btn" onclick="sendQuickAgentPrompt(\\'Continúa\\',\\'' + agentArg + '\\',\\'' + projArg + '\\',' + targetHwnd + ')">▶ Continúa</button>' +
        '<button class="w-btn" onclick="sendQuickAgentPrompt(\\'/compact\\',\\'' + agentArg + '\\',\\'' + projArg + '\\',' + targetHwnd + ')">🧹 /compact</button>' +
        '<button class="w-btn" onclick="sendQuickAgentPrompt(\\'Ejecuta las pruebas y verifica que todo funcione\\',\\'' + agentArg + '\\',\\'' + projArg + '\\',' + targetHwnd + ')">🧪 Probar</button>' +
        '<button class="w-btn" style="color:var(--rose)" onclick="apiAction({type:\\'agent_decision\\',agent:\\'' + agentArg + '\\',project:\\'' + projArg + '\\',hwnd:' + targetHwnd + ',decision:\\'deny\\'})">⏹ Detener</button>' +
      '</div>' +
      '<div style="display:flex;gap:7px">' +
        '<input id="agentPromptInput" type="text" value="' + escHtml(agentPromptDraft) + '" oninput="agentPromptDraft=this.value" onkeydown="if(event.key===\\'Enter\\')submitAgentPromptForm(\\'' + agentArg + '\\',\\'' + projArg + '\\',' + targetHwnd + ')" placeholder="Escribe una instrucción para ' + escHtml(targetLabel || "el agente") + '..." style="flex:1;padding:9px 11px;border-radius:10px;border:1px solid var(--line-strong);background:rgba(2,6,23,.72);color:var(--text);font-size:12.5px;outline:none" />' +
        '<button class="chip on" style="padding:8px 14px;font-size:12px" onclick="submitAgentPromptForm(\\'' + agentArg + '\\',\\'' + projArg + '\\',' + targetHwnd + ')">Enviar ➤</button>' +
      '</div>' +
    '</div>';

  const actionsHtml = showApproval
    ? '<div class="ai-actions">' +
        '<button class="ai-deny-dark" onclick="apiAction({type:\\'agent_decision\\',agent:\\'' + agentArg + '\\',project:\\'' + projArg + '\\',hwnd:' + targetHwnd + ',decision:\\'deny\\'})">✕ Denegar' + (targetLabel ? ' (' + escHtml(targetLabel) + ')' : '') + '</button>' +
        '<button class="ai-approve-neon" onclick="apiAction({type:\\'agent_decision\\',agent:\\'' + agentArg + '\\',project:\\'' + projArg + '\\',hwnd:' + targetHwnd + ',decision:\\'approve\\'})">✓ Aprobar' + (targetLabel ? ' (' + escHtml(targetLabel) + ')' : '') + '</button>' +
      '</div>'
    : '';

  const usageHtml = renderAiUsageSection(ai);

  return '<div class="page"><div class="agent-shell">' +
    sessionTabsHtml +
    ideBarHtml +
    '<div class="agent-head">' +
      '<div class="agent-id">' + agentIcon +
        '<div><div style="font-size:15.5px;font-weight:800">' + agentName + '</div>' + metaPillsRow + '</div>' +
      '</div>' +
      '<span class="agent-badge" style="background:' + badgeBg + ';color:' + badgeCol + '">' + badgeTxt + '</span>' +
    '</div>' +
    topicHtml +
    usageHtml +
    quickBarHtml +
    stepsHtml +
    focusHtml +
    replyBox +
    feedHtml +
    actionsHtml +
  '</div></div>';
}

function renderLaptopPages() {
  // Página 1: Widgets personalizables
  const cards = [...(state?.config?.cards || [])].sort((a, b) => a.order - b.order).filter((c) => editMode || c.enabled);
  const p1 = '<div class="page"><div class="grid" id="homeGrid">' + cards.map(renderHomeCard).join("") + '</div></div>';

  // Página 2: Controles Rápidos (Monitores, Brillo, Wi-Fi, Bluetooth, Mic, Energía)
  const muted = Boolean(state?.micMuted);
  const displays = state?.displays || [];
  const bri = Math.round(state?.brightness ?? 70);
  const wf = state?.wireless?.wifi || {};
  const bt = state?.wireless?.bluetooth || {};
  const wfOn = Boolean(wf.connected && wf.ssid);
  const btOn = Boolean(bt.enabled);
  const btNames = Array.isArray(bt.connectedNames) ? bt.connectedNames : [];
  const wfSub = wfOn ? (wf.ssid + (wf.signal ? " · " + wf.signal + "%" : "")) : "Desconectado · Mantén: redes";
  const btSub = !btOn ? "Apagado · Mantén: lista" : (btNames.length ? btNames[0] : "Encendido · Mantén: lista");
  const p2 = '<div class="page">' +
    '<div class="scenes-strip">' +
      '<button class="scene-btn" style="--s-bg:rgba(3,105,161,.22);--s-bd:rgba(56,189,248,.42)" onclick="runScene(\\'dev\\')"><span class="scene-ic">💻</span><span><span class="scene-nm">Modo Programar</span><span class="scene-sub">VS Code · Terminal · 75%</span></span></button>' +
      '<button class="scene-btn" style="--s-bg:rgba(79,70,229,.22);--s-bd:rgba(129,140,248,.42)" onclick="runScene(\\'study\\')"><span class="scene-ic">📚</span><span><span class="scene-nm">Modo Estudio</span><span class="scene-sub">Chrome · Archivos · 82%</span></span></button>' +
      '<button class="scene-btn" style="--s-bg:rgba(190,18,60,.22);--s-bd:rgba(251,113,133,.42)" onclick="runScene(\\'game\\')"><span class="scene-ic">🎮</span><span><span class="scene-nm">Modo Juego</span><span class="scene-sub">Brillo 100% · Limpiar</span></span></button>' +
      '<button class="scene-btn" style="--s-bg:rgba(15,118,110,.22);--s-bd:rgba(45,212,191,.42)" onclick="runScene(\\'relax\\')"><span class="scene-ic">🌙</span><span><span class="scene-nm">Modo Relax</span><span class="scene-sub">YT Music · Brillo 35%</span></span></button>' +
    '</div>' +
    '<div class="ctrl-grid">' +
    '<button class="ctrl-tile" style="' + (targetMonitor === "primary" ? "--c-bg:rgba(56,189,248,.18);--c-bd:rgba(56,189,248,.6)" : "") + '" onclick="setTargetMonitor(\\'primary\\')"><span class="ci">💻</span><span>Monitor 1</span><span class="cs">Laptop</span></button>' +
    '<button class="ctrl-tile" style="' + (targetMonitor === "secondary" ? "--c-bg:rgba(56,189,248,.18);--c-bd:rgba(56,189,248,.6)" : "") + '" onclick="setTargetMonitor(\\'secondary\\')"><span class="ci">🖥️</span><span>Monitor 2</span><span class="cs">' + (displays.length < 2 ? "1 conectado" : "Externo") + '</span></button>' +
    '<button class="ctrl-tile" onclick="apiAction({type:\\'move_window\\',targetDisplay:targetMonitor})"><span class="ci">↗️</span><span>Mover ventana</span><span class="cs">Al destino elegido</span></button>' +
    '<button class="ctrl-tile" onclick="apiAction({type:\\'swap_monitors\\'})"><span class="ci">⇄</span><span>Intercambiar</span><span class="cs">Pantallas 1 ↔ 2</span></button>' +
    '<button class="ctrl-tile" style="' + (muted ? "--c-bg:rgba(251,113,133,.18);--c-bd:rgba(251,113,133,.5)" : "--c-bg:rgba(52,211,153,.15);--c-bd:rgba(52,211,153,.45)") + '" onclick="apiAction({type:\\'mic_toggle\\'})"><span class="ci">🎙️</span><span>' + (muted ? "Mic OFF" : "Mic Activo") + '</span><span class="cs">Toca para alternar</span></button>' +
    '<button class="ctrl-tile" onclick="apiAction({type:\\'brightness_delta\\',delta:-15})"><span class="ci">🔅</span><span>Brillo −</span><span class="cs">Actual: ' + bri + '%</span></button>' +
    '<button class="ctrl-tile" onclick="apiAction({type:\\'brightness_delta\\',delta:15})"><span class="ci">🔆</span><span>Brillo +</span><span class="cs">Actual: ' + bri + '%</span></button>' +
    '<button class="ctrl-tile" data-wireless-kind="wifi" style="' + (wfOn ? "--c-bg:rgba(14,116,144,.28);--c-bd:rgba(56,189,248,.58)" : "") + '"><span class="ci">📶</span><span>' + (wfOn ? "Wi-Fi ON" : "Wi-Fi OFF") + '</span><span class="cs" style="max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + escHtml(wfSub) + '</span></button>' +
    '<button class="ctrl-tile" data-wireless-kind="bluetooth" style="' + (btOn ? "--c-bg:rgba(67,56,202,.28);--c-bd:rgba(129,140,248,.58)" : "") + '"><span class="ci">🎧</span><span>' + (btOn ? "Bluetooth ON" : "Bluetooth OFF") + '</span><span class="cs" style="max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + escHtml(btSub) + '</span></button>' +
    '<button class="ctrl-tile" onclick="apiAction({type:\\'hotkey\\',key:\\'win_d\\'})"><span class="ci">🪟</span><span>Escritorio</span><span class="cs">Minimizar todo</span></button>' +
    '<button class="ctrl-tile" onclick="apiAction({type:\\'hotkey\\',key:\\'snip\\'})"><span class="ci">✂️</span><span>Captura</span><span class="cs">Recorte de pantalla</span></button>' +
    '<button class="ctrl-tile" style="--c-bg:rgba(180,83,9,.2);--c-bd:rgba(251,191,36,.4)" onclick="togglePowerModal(true)"><span class="ci">⚡</span><span>Energía</span><span class="cs">Bloquear / Apagar</span></button>' +
    (state?.config?.customControls || []).map((cc) =>
      '<button class="ctrl-tile" style="position:relative;--c-bg:rgba(56,189,248,.12);--c-bd:rgba(56,189,248,.32)" onclick="runCustomControl(\\'' + cc.id + '\\')">' +
        '<span onclick="event.stopPropagation();removeCustomControl(\\'' + cc.id + '\\')" style="position:absolute;top:6px;right:8px;font-size:11px;opacity:.6;padding:2px 5px">✕</span>' +
        '<span class="ci">' + escHtml(cc.emoji || "⚡") + '</span>' +
        '<span>' + escHtml(cc.label) + '</span>' +
        '<span class="cs">' + escHtml(cc.sub || "Control dinámico") + '</span>' +
      '</button>'
    ).join("") +
  '</div></div>';

  // Página 3: Canvas libre 2D exacto (sin huecos saltados, highlight multi-celda y estiramiento desde esquina)
  const apps = state?.config?.apps || [];
  const aScale = state?.config?.appsScale || "md";
  const isNarrow = window.innerWidth <= 720;
  const cols = isNarrow
    ? (aScale === "lg" ? 3 : 4)
    : (aScale === "lg" ? 4 : aScale === "sm" ? 7 : 6);
  const baseIcoPx = aScale === "lg" ? 54 : aScale === "sm" ? 36 : 44;

  // Empaqueta o respeta coordenadas (col, row, w, h) sin colisiones ni huecos saltados
  const occ = new Set();
  const markOcc = (c, r, w, h) => {
    for (let rr = r; rr < r + h; rr += 1) {
      for (let cc = c; cc < c + w; cc += 1) occ.add(cc + "," + rr);
    }
  };
  const fitsAt = (c, r, w, h) => {
    if (c < 0 || r < 0 || c + w > cols) return false;
    for (let rr = r; rr < r + h; rr += 1) {
      for (let cc = c; cc < c + w; cc += 1) {
        if (occ.has(cc + "," + rr)) return false;
      }
    }
    return true;
  };
  const placed = [];
  let maxRow = 4;
  for (const a of apps) {
    const w = Math.min(cols, Math.max(1, Number(a.w) || (a.size === "2x1" || a.size === "2x2" ? 2 : 1)));
    const h = Math.min(4, Math.max(1, Number(a.h) || (a.size === "2x2" ? 2 : 1)));
    let c = typeof a.col === "number" ? Math.min(cols - w, Math.max(0, a.col)) : null;
    let r = typeof a.row === "number" ? Math.max(0, a.row) : null;
    if (c === null || r === null || !fitsAt(c, r, w, h)) {
      let found = false;
      for (let rr = 0; rr < 30 && !found; rr += 1) {
        for (let cc = 0; cc <= cols - w && !found; cc += 1) {
          if (fitsAt(cc, rr, w, h)) { c = cc; r = rr; found = true; }
        }
      }
      if (!found) { c = 0; r = maxRow; }
    }
    markOcc(c, r, w, h);
    a.col = c; a.row = r; a.w = w; a.h = h;
    if (r + h > maxRow) maxRow = r + h;
    placed.push({ a, c, r, w, h });
  }
  const totalRows = Math.max(appsEditMode ? 5 : 4, maxRow + (appsEditMode ? 1 : 0));

  const bgCells = [];
  if (appsEditMode) {
    for (let r = 0; r < totalRows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        bgCells.push(
          '<div class="empty-slot editing" data-cell-c="' + c + '" data-cell-r="' + r + '" style="grid-column:' + (c + 1) + ';grid-row:' + (r + 1) + '"></div>',
        );
      }
    }
  }
  const appCardsHtml = placed.map(({ a, c, r, w, h }) => {
    const disp = a.defaultDisplay === "auto" ? targetMonitor : a.defaultDisplay;
    const badge = disp === "secondary" ? "M2" : "M1";
    const icoPx = h >= 2 ? baseIcoPx + 18 : w >= 2 ? baseIcoPx + 6 : baseIcoPx;
    const shapeCls = h >= 2 ? " as-big" : w >= 2 ? " as-wide" : "";
    const bKey = a.svgKey || "";
    const st = BRAND_STYLE[bKey] || {};
    const styleStr =
      'grid-column:' + (c + 1) + ' / span ' + w + ';grid-row:' + (r + 1) + ' / span ' + h + ';' +
      (st.bg ? '--tile-bg:' + st.bg + ';--tile-bd:' + st.bd + ';' : '');
    const ico = renderAppVisual(a, icoPx);
    const delBadge = appsEditMode ? '<span class="app-del-badge" data-del-app="' + a.id + '">✕</span>' : "";
    const resizeBadge = appsEditMode ? '<span class="app-resize-handle" data-resize-app="' + a.id + '" title="Arrastra para estirar">⤡</span>' : "";
    return '<button class="app-card' + shapeCls + (appsEditMode ? " jiggle" : "") + '" data-app-id="' + a.id + '" data-c="' + c + '" data-r="' + r + '" data-w="' + w + '" data-h="' + h + '" data-app-disp="' + disp + '" style="' + styleStr + '">' +
      delBadge +
      '<span class="mon-badge">' + badge + '</span>' + ico +
      '<span class="nm">' + escHtml(a.name) + '</span>' +
      resizeBadge +
    '</button>';
  }).join("");

  const p3 = '<div class="page">' +
    '<div class="deck-canvas scale-' + aScale + '" id="consoleAppsGrid" data-cols="' + cols + '" data-rows="' + totalRows + '">' +
      bgCells.join("") + appCardsHtml +
    '</div>' +
  '</div>';

  // Página 4: SOLO Ventanas Abiertas
  const wins = state?.laptop?.openWindows || [];
  const p4 = '<div class="page"><div class="grid"><section class="card s-4x2">' +
    '<div class="card-label"><span>Ventanas abiertas (' + wins.length + ')</span></div>' +
    (wins.length
      ? '<div class="win-grid">' + wins.map((w) => {
          const ico = w.iconDataUrl ? '<img src="' + w.iconDataUrl + '" alt="" />' : '';
          return '<div class="win-item">' +
            '<div class="win-left">' + ico + '<div style="min-width:0"><div class="win-name">' + w.title + '</div><div class="win-proc">' + w.processName + '</div></div></div>' +
            '<div class="win-btns">' +
              '<button class="w-btn" onclick="apiAction({type:\\'focus_window\\',hwnd:' + w.hwnd + '})">Abrir</button>' +
              '<button class="w-btn" onclick="apiAction({type:\\'move_window\\',hwnd:' + w.hwnd + ',targetDisplay:targetMonitor})">⇄ M' + (targetMonitor === "secondary" ? "2" : "1") + '</button>' +
              '<button class="w-btn" style="color:var(--rose)" onclick="apiAction({type:\\'close_window\\',hwnd:' + w.hwnd + '})">✕</button>' +
            '</div>' +
          '</div>';
        }).join("") + '</div>'
      : '<div class="metric-sub">No hay ventanas visibles.</div>') +
  '</section></div></div>';

  // Página 5: Consola dedicada de Agentes IA
  const p5 = renderAgentConsolePage();

  // Página 6: Teclado en Vivo (arriba, siempre visible sobre el teclado táctil) + Touchpad
  const p6 = '<div class="page"><div class="tpad-wrap">' +
    '<div class="kbd-row">' +
      '<input id="remoteKbdInput" class="kbd-input" type="text" autocomplete="off" autocorrect="off" placeholder="' + (liveTypingMode ? "Escribe aquí y aparece en vivo en tu PC..." : "Escribe texto y pulsa Enviar...") + '" oninput="handleLiveTyping(this)" onkeydown="handleRemoteKbdKeydown(event,this)" />' +
      '<button class="chip ' + (liveTypingMode ? "on" : "") + '" id="btnLiveType" style="padding:10px 12px" onclick="toggleLiveTyping()">' + (liveTypingMode ? "⚡ En vivo" : "Enviar") + '</button>' +
      (liveTypingMode ? '' : '<button class="chip on" style="padding:10px 14px" onclick="sendRemoteText()">↗</button>') +
    '</div>' +
    '<div class="kbd-keys">' +
      '<button class="w-btn" onclick="sendRemoteKey(\\'enter\\')">↵ Enter</button>' +
      '<button class="w-btn" onclick="sendRemoteKey(\\'backspace\\')">⌫</button>' +
      '<button class="w-btn" onclick="sendRemoteKey(\\'space\\')">Espacio</button>' +
      '<button class="w-btn" onclick="sendRemoteKey(\\'tab\\')">⇥ Tab</button>' +
      '<button class="w-btn" onclick="sendRemoteKey(\\'esc\\')">Esc</button>' +
      '<button class="w-btn" onclick="sendRemoteKey(\\'up\\')">↑</button>' +
      '<button class="w-btn" onclick="sendRemoteKey(\\'down\\')">↓</button>' +
      '<button class="w-btn" onclick="sendRemoteKey(\\'left\\')">←</button>' +
      '<button class="w-btn" onclick="sendRemoteKey(\\'right\\')">→</button>' +
    '</div>' +
    '<div class="tpad-surface" id="tpadSurface">' +
      '<div style="font-size:26px;opacity:.75">🖱️</div>' +
      '<div><strong>Touchpad inalámbrico</strong></div>' +
      '<div style="font-size:11px;opacity:.75">Arrastra para mover · Toca para clic · 2 dedos = clic derecho</div>' +
    '</div>' +
    '<div class="tpad-btns">' +
      '<button class="act-btn" style="justify-content:center" onclick="sendTouchClick(\\'left\\')">Clic Izq</button>' +
      '<button class="act-btn" onclick="sendTouchScroll(240)">↑</button>' +
      '<button class="act-btn" onclick="sendTouchScroll(-240)">↓</button>' +
      '<button class="act-btn" style="justify-content:center" onclick="sendTouchClick(\\'right\\')">Clic Der</button>' +
    '</div>' +
  '</div></div>';

  return [p1, p2, p3, p4, p5, p6];
}

let installedAppsCache = [];

function togglePowerModal(open) {
  document.getElementById("powerModal").classList.toggle("open", open);
}

function runPowerAction(key, needsConfirm) {
  const labels = {
    lock: "Bloquear pantalla",
    sleep: "Suspender la laptop",
    hibernate: "Hibernar la laptop",
    restart: "Reiniciar la laptop en 3 segundos",
    shutdown: "Apagar la laptop en 3 segundos",
  };
  if (needsConfirm && !window.confirm("¿Confirmas " + (labels[key] || key) + "?")) return;
  togglePowerModal(false);
  apiAction({ type: "hotkey", key });
  showToast("⚡ Ejecutando: " + (labels[key] || key));
}

let installedAppsLoading = false;

async function toggleAppPicker(open) {
  document.getElementById("appPickerModal").classList.toggle("open", open);
  if (open) {
    const inp = document.getElementById("appSearchInput");
    if (installedAppsCache.length) {
      renderAppPickerList();
      if (inp) setTimeout(() => inp.focus(), 40);
      return;
    }
    installedAppsLoading = true;
    document.getElementById("appPickerGrid").innerHTML = '<div class="metric-sub">Cargando programas instalados de tu laptop...</div>';
    try {
      const r = await fetch("/api/deck/installed-apps?t=" + encodeURIComponent(T));
      const d = await r.json();
      installedAppsCache = Array.isArray(d.apps) ? d.apps : [];
    } catch {
      installedAppsCache = [];
    } finally {
      installedAppsLoading = false;
    }
    renderAppPickerList();
    if (inp) setTimeout(() => inp.focus(), 40);
  }
}

function renderPickerIcon(app) {
  if (app.iconDataUrl && app.iconDataUrl.length >= 1450) {
    return renderAppVisual(app, 32);
  }
  const fallback = renderAppVisual(app, 32);
  const src = "/api/deck/app-icon?t=" + encodeURIComponent(T) +
    "&lnk=" + encodeURIComponent(app.lnkPath || "") +
    "&target=" + encodeURIComponent(app.target || "");
  return '<span style="position:relative;display:inline-flex;width:32px;height:32px;flex-shrink:0">' +
    fallback +
    '<img loading="lazy" src="' + src + '" alt="" style="position:absolute;inset:0;width:32px;height:32px;object-fit:contain;border-radius:8px;opacity:0;transition:opacity .15s" onload="this.style.opacity=1;if(this.previousElementSibling)this.previousElementSibling.style.opacity=0" onerror="this.remove()" />' +
  '</span>';
}

function renderAppPickerList() {
  const grid = document.getElementById("appPickerGrid");
  if (installedAppsLoading && !installedAppsCache.length) {
    grid.innerHTML = '<div class="metric-sub">Cargando programas instalados de tu laptop...</div>';
    return;
  }
  const q = (document.getElementById("appSearchInput")?.value || "").trim().toLowerCase();
  const filtered = installedAppsCache.filter((a) => !q || a.name.toLowerCase().includes(q)).slice(0, 36);
  if (!filtered.length) {
    grid.innerHTML = '<div class="metric-sub">No se encontraron apps con ese filtro.</div>';
    return;
  }
  grid.innerHTML = filtered.map((a, idx) =>
    '<div class="mkt-item">' +
      '<div style="display:flex;align-items:center;gap:10px;min-width:0">' + renderPickerIcon(a) + '<div style="font-size:13.5px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + escHtml(a.name) + '</div></div>' +
      '<button class="chip on" style="justify-content:center" onclick="pinLaptopApp(' + idx + ')">+ Añadir a Consola</button>' +
    '</div>'
  ).join("");
  window.__filteredApps = filtered;
}

async function pinLaptopApp(idx) {
  const item = (window.__filteredApps || [])[idx];
  if (!item) return;
  showToast("Añadiendo " + item.name + "...");
  await apiAction({ type: "pin_installed_app", name: item.name, target: item.target, lnkPath: item.lnkPath || "" });
  toggleAppPicker(false);
}

function openAppOptions(appId) {
  const app = (state?.config?.apps || []).find((a) => a.id === appId);
  if (!app) return;
  if (navigator.vibrate) navigator.vibrate(25);
  document.getElementById("appOptTitle").textContent = app.name;
  const body = document.getElementById("appOptBody");
  const procGuess = app.name.split(" ")[0].replace(/[^a-zA-Z0-9]/g, "");
  const curSize = app.size || "1x1";
  body.innerHTML =
    '<div style="font-size:11.5px;color:var(--muted);font-weight:600">Tamaño de esta app</div>' +
    '<div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px">' +
      '<button class="w-btn' + (curSize === "1x1" ? " on" : "") + '" style="' + (curSize === "1x1" ? "background:rgba(56,189,248,.22);border-color:rgba(56,189,248,.65)" : "") + '" onclick="setAppTileSize(\\'' + app.id + '\\',\\'1x1\\')">▪ 1×1</button>' +
      '<button class="w-btn' + (curSize === "2x1" ? " on" : "") + '" style="' + (curSize === "2x1" ? "background:rgba(56,189,248,.22);border-color:rgba(56,189,248,.65)" : "") + '" onclick="setAppTileSize(\\'' + app.id + '\\',\\'2x1\\')">▬ 2×1 Ancho</button>' +
      '<button class="w-btn' + (curSize === "2x2" ? " on" : "") + '" style="' + (curSize === "2x2" ? "background:rgba(56,189,248,.22);border-color:rgba(56,189,248,.65)" : "") + '" onclick="setAppTileSize(\\'' + app.id + '\\',\\'2x2\\')">⬛ 2×2 Grande</button>' +
    '</div>' +
    '<button class="act-btn on" style="justify-content:center;margin-top:4px" onclick="closeAppOptions();launchApp(\\'' + app.id + '\\',\\'primary\\')">💻 Abrir en Monitor 1 (Laptop)</button>' +
    '<button class="act-btn on" style="justify-content:center" onclick="closeAppOptions();launchApp(\\'' + app.id + '\\',\\'secondary\\')">🖥️ Abrir en Monitor 2 (Externo)</button>' +
    '<button class="act-btn" style="justify-content:center" onclick="closeAppOptions();apiAction({type:\\'focus_window\\',processName:\\'' + procGuess + '\\'})">👁️ Traer ventana al frente</button>' +
    '<button class="act-btn danger" style="justify-content:center" onclick="closeAppOptions();apiAction({type:\\'close_window\\',processName:\\'' + procGuess + '\\'})">✕ Cerrar aplicación</button>' +
    '<div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;margin-top:4px">' +
      '<button class="w-btn" onclick="setAppDefaultDisplay(\\'' + app.id + '\\',\\'auto\\')">Auto</button>' +
      '<button class="w-btn" onclick="setAppDefaultDisplay(\\'' + app.id + '\\',\\'primary\\')">Fijar M1</button>' +
      '<button class="w-btn" onclick="setAppDefaultDisplay(\\'' + app.id + '\\',\\'secondary\\')">Fijar M2</button>' +
    '</div>' +
    '<button class="act-btn" style="justify-content:center" onclick="closeAppOptions();toggleAppsEditMode(true)">↕ Ordenar apps (arrastrar)</button>' +
    '<button class="act-btn danger" style="justify-content:center;margin-top:4px" onclick="removeConsoleApp(\\'' + app.id + '\\')">🗑️ Quitar de la consola</button>';
  document.getElementById("appOptionsModal").classList.add("open");
}

function setAppTileSize(appId, size) {
  if (!state) return;
  const [wStr, hStr] = String(size || "1x1").split("x");
  const w = Math.max(1, Number(wStr) || 1);
  const h = Math.max(1, Number(hStr) || 1);
  const apps = state.config.apps.map((a) => (a.id === appId ? { ...a, size, w, h } : a));
  closeAppOptions();
  showToast("Tamaño de app: " + w + "×" + h);
  saveConfig({ ...state.config, apps });
}

function cycleAppsScale() {
  if (!state) return;
  const order = ["sm", "md", "lg"];
  const cur = state.config.appsScale || "md";
  const next = order[(order.indexOf(cur) + 1) % order.length];
  const names = { sm: "Compacto", md: "Normal", lg: "Grande (Tablet)" };
  showToast("⊞ Tamaño de apps: " + names[next]);
  saveConfig({ ...state.config, appsScale: next });
}

function closeAppOptions() {
  document.getElementById("appOptionsModal").classList.remove("open");
}

function setAppDefaultDisplay(appId, disp) {
  if (!state) return;
  const apps = state.config.apps.map((a) => (a.id === appId ? { ...a, defaultDisplay: disp } : a));
  closeAppOptions();
  showToast("Monitor predeterminado actualizado");
  saveConfig({ ...state.config, apps });
}

function removeConsoleApp(appId) {
  if (!state) return;
  const apps = state.config.apps.filter((a) => a.id !== appId);
  closeAppOptions();
  showToast("Botón quitado de la consola");
  saveConfig({ ...state.config, apps });
}

function toggleAppsEditMode(forceVal) {
  appsEditMode = typeof forceVal === "boolean" ? forceVal : !appsEditMode;
  const btn = document.getElementById("btnOrderApps");
  if (btn) {
    btn.classList.toggle("on", appsEditMode);
    btn.textContent = appsEditMode ? "✓ Listo" : "↕ Ordenar";
  }
  if (appsEditMode) {
    if (navigator.vibrate) navigator.vibrate(20);
    showToast("Arrastra cualquier app sobre otra para cambiar su posición");
  }
  render();
}

function attachConsoleAppHandlers() {
  const grid = document.getElementById("consoleAppsGrid");
  if (!grid) return;

  if (appsEditMode) {
    const cols = Number(grid.getAttribute("data-cols") || 6);
    const rows = Number(grid.getAttribute("data-rows") || 5);
    const cellMetrics = () => {
      const gr = grid.getBoundingClientRect();
      const firstCell = grid.querySelector(".empty-slot[data-cell-c='0'][data-cell-r='0']");
      const cr = firstCell ? firstCell.getBoundingClientRect() : { width: gr.width / cols, height: 112 };
      const gapX = cols > 1 ? Math.max(0, (gr.width - cr.width * cols) / (cols - 1)) : 0;
      const stepX = cr.width + gapX;
      const stepY = cr.height + 14;
      return { gr, cr, stepX, stepY };
    };
    const isAreaFree = (dragId, c, r, w, h) => {
      if (c < 0 || r < 0 || c + w > cols || r + h > rows + 2) return false;
      for (const other of (state?.config?.apps || [])) {
        if (other.id === dragId) continue;
        const oc = Number(other.col ?? 0), or_ = Number(other.row ?? 0);
        const ow = Number(other.w ?? 1), oh = Number(other.h ?? 1);
        const overlap = c < oc + ow && c + w > oc && r < or_ + oh && r + h > or_;
        if (overlap) return false;
      }
      return true;
    };
    const clearFootprint = () => {
      grid.querySelectorAll(".empty-slot.drop-target, .empty-slot.drop-blocked").forEach((el) => {
        el.classList.remove("drop-target", "drop-blocked");
      });
    };
    const paintFootprint = (c, r, w, h, ok) => {
      clearFootprint();
      const cls = ok ? "drop-target" : "drop-blocked";
      for (let rr = r; rr < r + h; rr += 1) {
        for (let cc = c; cc < c + w; cc += 1) {
          const cell = grid.querySelector('.empty-slot[data-cell-c="' + cc + '"][data-cell-r="' + rr + '"]');
          if (cell) cell.classList.add(cls);
        }
      }
    };

    // 1) Estirar desde la esquina inferior derecha (⤡) hasta el tamaño w×h deseado
    grid.querySelectorAll("[data-resize-app]").forEach((handle) => {
      handle.addEventListener("pointerdown", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const appId = handle.getAttribute("data-resize-app");
        const card = handle.closest(".app-card[data-app-id]");
        if (!card) return;
        const c0 = Number(card.getAttribute("data-c") || 0);
        const r0 = Number(card.getAttribute("data-r") || 0);
        let curW = Number(card.getAttribute("data-w") || 1);
        let curH = Number(card.getAttribute("data-h") || 1);
        const car = document.getElementById("carousel");
        if (car) car.style.overflowX = "hidden";
        const { gr, stepX, stepY } = cellMetrics();
        paintFootprint(c0, r0, curW, curH, true);

        const onMove = (mvEv) => {
          mvEv.preventDefault();
          const relX = mvEv.clientX - (gr.left + c0 * stepX);
          const relY = mvEv.clientY - (gr.top + r0 * stepY);
          const nextW = Math.max(1, Math.min(cols - c0, Math.ceil(relX / stepX)));
          const nextH = Math.max(1, Math.min(3, Math.ceil(relY / stepY)));
          const ok = isAreaFree(appId, c0, r0, nextW, nextH);
          paintFootprint(c0, r0, nextW, nextH, ok);
          if (ok) { curW = nextW; curH = nextH; }
        };
        const onUp = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          window.removeEventListener("pointercancel", onUp);
          if (car) car.style.overflowX = "";
          clearFootprint();
          if (!state?.config?.apps) return;
          const apps = state.config.apps.map((a) =>
            a.id === appId ? { ...a, w: curW, h: curH, size: curW + "x" + curH } : a,
          );
          if (navigator.vibrate) navigator.vibrate(20);
          state.config.apps = apps;
          render();
          showToast("✓ Tamaño ajustado: " + curW + "×" + curH);
          saveConfig({ ...state.config, apps });
        };
        window.addEventListener("pointermove", onMove, { passive: false });
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
      });
    });

    // 2) Arrastrar cualquier app marcando TODOS los cuadros (w×h) que ocupa
    grid.querySelectorAll(".app-card[data-app-id]").forEach((btn) => {
      btn.addEventListener("pointerdown", (ev) => {
        if (ev.target.closest("[data-resize-app]")) return;
        const delBtn = ev.target.closest("[data-del-app]");
        if (delBtn) {
          ev.stopPropagation();
          ev.preventDefault();
          removeConsoleApp(delBtn.getAttribute("data-del-app"));
          return;
        }
        ev.preventDefault();
        ev.stopPropagation();
        const dragId = btn.getAttribute("data-app-id");
        const w = Number(btn.getAttribute("data-w") || 1);
        const h = Number(btn.getAttribute("data-h") || 1);
        const origC = Number(btn.getAttribute("data-c") || 0);
        const origR = Number(btn.getAttribute("data-r") || 0);
        const rect = btn.getBoundingClientRect();
        const offsetX = ev.clientX - rect.left;
        const offsetY = ev.clientY - rect.top;
        const car = document.getElementById("carousel");
        if (car) car.style.overflowX = "hidden";
        const { gr, stepX, stepY } = cellMetrics();

        const ghost = btn.cloneNode(true);
        ghost.style.position = "fixed";
        ghost.style.left = rect.left + "px";
        ghost.style.top = rect.top + "px";
        ghost.style.width = rect.width + "px";
        ghost.style.height = rect.height + "px";
        ghost.style.margin = "0";
        ghost.style.zIndex = "9999";
        ghost.style.pointerEvents = "none";
        ghost.style.animation = "none";
        ghost.style.transform = "scale(1.04)";
        ghost.style.boxShadow = "0 18px 42px rgba(0,0,0,.6), 0 0 0 2px #38bdf8";
        document.body.appendChild(ghost);
        btn.classList.add("dragging-app");
        if (navigator.vibrate) navigator.vibrate(15);

        let dropC = origC, dropR = origR, dropOk = true;
        paintFootprint(origC, origR, w, h, true);

        const onMove = (mvEv) => {
          mvEv.preventDefault();
          const gx = mvEv.clientX - offsetX;
          const gy = mvEv.clientY - offsetY;
          ghost.style.left = gx + "px";
          ghost.style.top = gy + "px";
          const candC = Math.max(0, Math.min(cols - w, Math.round((gx - gr.left) / stepX)));
          const candR = Math.max(0, Math.min(rows - 1, Math.round((gy - gr.top) / stepY)));
          const ok = isAreaFree(dragId, candC, candR, w, h);
          dropC = candC; dropR = candR; dropOk = ok;
          paintFootprint(candC, candR, w, h, ok);
        };
        const onUp = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          window.removeEventListener("pointercancel", onUp);
          if (car) car.style.overflowX = "";
          ghost.remove();
          btn.classList.remove("dragging-app");
          clearFootprint();
          if (!dropOk || (dropC === origC && dropR === origR) || !state?.config?.apps) return;
          const apps = state.config.apps.map((a) =>
            a.id === dragId ? { ...a, col: dropC, row: dropR } : a,
          );
          if (navigator.vibrate) navigator.vibrate(25);
          state.config.apps = apps;
          render();
          showToast("✓ Ubicación guardada");
          saveConfig({ ...state.config, apps });
        };
        window.addEventListener("pointermove", onMove, { passive: false });
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
      });
    });
    return;
  }

  grid.querySelectorAll(".app-card[data-app-id]").forEach((btn) => {
    let holdTimer = null;
    let didLongPress = false;
    let didMove = false;
    let isPressed = false;
    let startX = 0;
    let startY = 0;
    const cancelHold = () => {
      if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
    };
    btn.addEventListener("pointerdown", (e) => {
      isPressed = true;
      didLongPress = false;
      didMove = false;
      startX = e.clientX;
      startY = e.clientY;
      const appId = btn.getAttribute("data-app-id");
      holdTimer = setTimeout(() => {
        if (!isPressed || didMove) return;
        didLongPress = true;
        openAppOptions(appId);
      }, 480);
    });
    btn.addEventListener("pointermove", (e) => {
      if (!isPressed) return;
      if (Math.abs(e.clientX - startX) > 10 || Math.abs(e.clientY - startY) > 10) {
        didMove = true;
        cancelHold();
      }
    });
    btn.addEventListener("pointercancel", () => {
      isPressed = false;
      didMove = true;
      cancelHold();
    });
    btn.addEventListener("pointerup", () => {
      cancelHold();
      const shouldLaunch = isPressed && !didLongPress && !didMove;
      isPressed = false;
      if (shouldLaunch) {
        launchApp(btn.getAttribute("data-app-id"), btn.getAttribute("data-app-disp"));
      }
    });
    btn.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      cancelHold();
      isPressed = false;
      openAppOptions(btn.getAttribute("data-app-id"));
    });
  });
}

function attachTouchEditHandlers() {
  if (!editMode) return;
  const grid = document.getElementById("homeGrid");
  if (!grid) return;

  grid.querySelectorAll("[data-resize]").forEach((handle) => {
    handle.addEventListener("pointerdown", (ev) => {
      ev.stopPropagation();
      const id = handle.getAttribute("data-resize");
      const startX = ev.clientX, startY = ev.clientY;
      handle.setPointerCapture(ev.pointerId);
      const onUp = (upEv) => {
        handle.removeEventListener("pointerup", onUp);
        const dx = upEv.clientX - startX, dy = upEv.clientY - startY;
        const sizes = ["1x1", "2x1", "2x2", "4x2"];
        const cur = state.config.cards.find((c) => c.id === id)?.size || "1x1";
        let idx = sizes.indexOf(cur);
        if (dx > 28 || dy > 28) idx = Math.min(sizes.length - 1, idx + 1);
        else if (dx < -28 || dy < -28) idx = Math.max(0, idx - 1);
        else idx = (idx + 1) % sizes.length;
        const cards = state.config.cards.map((c) => (c.id === id ? { ...c, size: sizes[idx] } : c));
        showToast("Tamaño: " + sizes[idx]);
        saveConfig({ ...state.config, cards });
      };
      handle.addEventListener("pointerup", onUp);
    });
  });

  grid.querySelectorAll("[data-drag]").forEach((handle) => {
    handle.addEventListener("pointerdown", (ev) => {
      ev.stopPropagation();
      const dragId = handle.getAttribute("data-drag");
      const cardEl = handle.closest(".card");
      cardEl?.classList.add("dragging");
      handle.setPointerCapture(ev.pointerId);
      const onUp = (upEv) => {
        handle.removeEventListener("pointerup", onUp);
        cardEl?.classList.remove("dragging");
        const targetEl = document.elementFromPoint(upEv.clientX, upEv.clientY)?.closest(".card[data-card-id]");
        const targetId = targetEl?.getAttribute("data-card-id");
        if (!targetId || targetId === dragId) return;
        const cards = [...state.config.cards].sort((a, b) => a.order - b.order);
        const fromIdx = cards.findIndex((c) => c.id === dragId);
        const toIdx = cards.findIndex((c) => c.id === targetId);
        if (fromIdx < 0 || toIdx < 0) return;
        const [moved] = cards.splice(fromIdx, 1);
        cards.splice(toIdx, 0, moved);
        cards.forEach((c, i) => (c.order = i));
        showToast("Orden guardado");
        saveConfig({ ...state.config, cards });
      };
      handle.addEventListener("pointerup", onUp);
    });
  });
}

let pendingWifiSsid = "";
let wifiNetsCache = [];
let btDevsCache = [];

async function callActionRaw(payload) {
  const r = await fetch("/api/deck/action?t=" + encodeURIComponent(T), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return await r.json();
}

async function quickToggleWireless(kind) {
  if (editMode) return;
  if (kind === "bluetooth") {
    const curOn = Boolean(state?.wireless?.bluetooth?.enabled);
    showToast(curOn ? "🎧 Desactivando Bluetooth..." : "🎧 Activando Bluetooth...");
    try {
      const d = await callActionRaw({ type: "bt_toggle" });
      showToast(d.enabled ? "🎧 Bluetooth activado" : "🎧 Bluetooth desactivado");
      await fetchState(true);
    } catch {
      showToast("Error al alternar Bluetooth");
    }
    return;
  }
  if (kind === "wifi") {
    const wf = state?.wireless?.wifi || {};
    if (wf.connected && wf.ssid) {
      if (!window.confirm("¿Desconectar Wi-Fi (" + wf.ssid + ") en la laptop?\\nNota: tu celular perderá conexión con GlassDeck hasta que la laptop vuelva a conectarse.")) {
        return;
      }
      showToast("📶 Desconectando Wi-Fi...");
    } else {
      showToast("📶 Conectando Wi-Fi...");
    }
    try {
      const d = await callActionRaw({ type: "wifi_toggle" });
      showToast(d.connected ? ("📶 Conectado a " + (d.ssid || "Wi-Fi")) : "📶 Wi-Fi desconectado");
      await fetchState(true);
    } catch {
      showToast("Wi-Fi desconectado en la laptop");
    }
  }
}

function openWifiModal() {
  if (editMode) return;
  if (navigator.vibrate) navigator.vibrate(28);
  document.getElementById("wifiPassBox").style.display = "none";
  document.getElementById("wifiModal").classList.add("open");
  refreshWifiModal();
}

function closeWifiModal() {
  document.getElementById("wifiModal").classList.remove("open");
  document.getElementById("wifiPassBox").style.display = "none";
}

async function refreshWifiModal() {
  const listEl = document.getElementById("wifiListBody");
  const subEl = document.getElementById("wifiModalSub");
  subEl.textContent = "Escaneando redes disponibles en la laptop...";
  if (!wifiNetsCache.length) {
    listEl.innerHTML = '<div class="metric-sub">Buscando redes Wi-Fi cercanas...</div>';
  }
  try {
    const d = await callActionRaw({ type: "wifi_scan" });
    wifiNetsCache = Array.isArray(d.networks) ? d.networks : [];
    subEl.textContent = d.currentSsid
      ? ("Conectada a " + d.currentSsid + (d.signal ? " (" + d.signal + "%)" : ""))
      : (d.enabled === false ? "Wi-Fi apagado en la laptop" : "Sin red conectada");
    if (!wifiNetsCache.length) {
      listEl.innerHTML = '<div class="metric-sub">No se detectaron redes. Toca ↻ para volver a escanear.</div>';
      return;
    }
    listEl.innerHTML = wifiNetsCache.map((n, idx) => {
      const badge = n.connected
        ? '<span style="color:var(--emerald);font-weight:700;font-size:11.5px">● Conectada</span>'
        : (n.saved ? '<span style="color:var(--cyan);font-size:11px">Guardada</span>' : (n.open ? '<span style="color:var(--amber);font-size:11px">Abierta</span>' : '<span style="color:var(--muted);font-size:11px">🔒 Clave</span>'));
      const btnLabel = n.connected ? "Desconectar" : "Conectar";
      const btnStyle = n.connected ? ' style="color:var(--rose)"' : '';
      return '<div class="win-item">' +
        '<div class="win-left"><span style="font-size:18px">📶</span><div style="min-width:0"><div class="win-name">' + escHtml(n.ssid) + '</div><div class="win-proc">Señal ' + (n.signal || 0) + '% · ' + badge + '</div></div></div>' +
        '<button class="w-btn"' + btnStyle + ' onclick="selectWifiFromModal(' + idx + ')">' + btnLabel + '</button>' +
      '</div>';
    }).join("");
  } catch {
    subEl.textContent = "No se pudo escanear Wi-Fi";
  }
}

async function selectWifiFromModal(idx) {
  const n = wifiNetsCache[idx];
  if (!n) return;
  if (n.connected) {
    closeWifiModal();
    await quickToggleWireless("wifi");
    return;
  }
  if (!n.saved && !n.open) {
    pendingWifiSsid = n.ssid;
    document.getElementById("wifiPassTitle").textContent = "Clave para " + n.ssid;
    document.getElementById("wifiPassInput").value = "";
    document.getElementById("wifiPassBox").style.display = "block";
    document.getElementById("wifiPassInput").focus();
    return;
  }
  showToast("📶 Conectando a " + n.ssid + "...");
  try {
    await callActionRaw({ type: "wifi_connect", ssid: n.ssid, open: Boolean(n.open && !n.saved) });
    showToast("📶 Solicitud enviada a " + n.ssid);
    setTimeout(() => { refreshWifiModal(); fetchState(true); }, 1800);
  } catch {
    showToast("Cambiando de red Wi-Fi...");
  }
}

async function submitWifiPassword() {
  const pwd = document.getElementById("wifiPassInput").value;
  if (!pendingWifiSsid || !pwd) {
    showToast("Escribe la contraseña de la red");
    return;
  }
  document.getElementById("wifiPassBox").style.display = "none";
  showToast("📶 Conectando a " + pendingWifiSsid + "...");
  try {
    await callActionRaw({ type: "wifi_connect", ssid: pendingWifiSsid, password: pwd });
    showToast("📶 Conectando a " + pendingWifiSsid);
    setTimeout(() => { refreshWifiModal(); fetchState(true); }, 2200);
  } catch {
    showToast("Cambiando de red Wi-Fi...");
  }
}

function openBtModal() {
  if (editMode) return;
  if (navigator.vibrate) navigator.vibrate(28);
  document.getElementById("btModal").classList.add("open");
  refreshBtModal();
}

function closeBtModal() {
  document.getElementById("btModal").classList.remove("open");
}

async function toggleBtFromModal() {
  await quickToggleWireless("bluetooth");
  setTimeout(refreshBtModal, 500);
}

async function refreshBtModal() {
  const listEl = document.getElementById("btListBody");
  const subEl = document.getElementById("btModalSub");
  const radBtn = document.getElementById("btRadioBtn");
  subEl.textContent = "Consultando Bluetooth de la laptop...";
  try {
    const d = await callActionRaw({ type: "bt_list" });
    btDevsCache = Array.isArray(d.devices) ? d.devices : [];
    const connCount = btDevsCache.filter((x) => x.connected).length;
    radBtn.textContent = d.enabled ? "ON (Apagar)" : "OFF (Activar)";
    radBtn.classList.toggle("on", Boolean(d.enabled));
    subEl.textContent = !d.enabled
      ? "Bluetooth apagado · Actívalo arriba para conectar"
      : (connCount ? (connCount + " dispositivo(s) conectado(s)") : "Encendido · Sin dispositivos activos");
    if (!btDevsCache.length) {
      listEl.innerHTML = '<div class="metric-sub">No hay dispositivos emparejados en la laptop.</div>';
      return;
    }
    listEl.innerHTML = btDevsCache.map((dv, idx) => {
      const icon = /Audio|Head|Buds|WH-|MX-|Speaker/i.test(dv.name + " " + (dv.category || "")) ? "🎧" : (/Phone|Pro|Galaxy|iPhone/i.test(dv.name) ? "📱" : "🔹");
      const stTxt = dv.connected
        ? '<span style="color:var(--emerald);font-weight:700">● Conectado</span>'
        : '<span style="color:var(--muted)">Emparejado</span>';
      return '<div class="win-item">' +
        '<div class="win-left"><span style="font-size:19px">' + icon + '</span><div style="min-width:0"><div class="win-name">' + escHtml(dv.name) + '</div><div class="win-proc">' + stTxt + '</div></div></div>' +
        '<button class="w-btn" style="' + (dv.connected ? 'color:var(--rose)' : 'color:var(--cyan)') + '" onclick="toggleBtDeviceFromModal(' + idx + ')">' + (dv.connected ? "Desconectar" : "Conectar") + '</button>' +
      '</div>';
    }).join("");
  } catch {
    subEl.textContent = "No se pudo consultar Bluetooth";
  }
}

async function toggleBtDeviceFromModal(idx) {
  const dv = btDevsCache[idx];
  if (!dv) return;
  const wantConn = !dv.connected;
  showToast((wantConn ? "🎧 Conectando " : "🎧 Desconectando ") + dv.name + "...");
  try {
    const res = await callActionRaw({ type: "bt_device_toggle", name: dv.name, connect: wantConn });
    if (res.ok) {
      showToast((wantConn ? "✓ Conectado: " : "✓ Desconectado: ") + dv.name);
    } else {
      showToast("Panel Bluetooth abierto en tu laptop para " + dv.name);
    }
    setTimeout(() => { refreshBtModal(); fetchState(true); }, 1400);
  } catch {
    showToast("Error al comunicar con Bluetooth");
  }
}

function attachWirelessHoldHandlers() {
  document.querySelectorAll("[data-wireless-kind]").forEach((el) => {
    if (el.__gdWirelessBound) return;
    el.__gdWirelessBound = true;
    let holdTimer = null;
    let didLongPress = false;
    let didMove = false;
    let isPressed = false;
    let sx = 0, sy = 0;
    const kind = el.getAttribute("data-wireless-kind");
    const clearHold = () => { if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; } };
    el.addEventListener("pointerdown", (e) => {
      if (editMode || e.target.closest("[data-drag],[data-resize]")) return;
      isPressed = true;
      didLongPress = false;
      didMove = false;
      sx = e.clientX;
      sy = e.clientY;
      holdTimer = setTimeout(() => {
        if (!isPressed || didMove || editMode) return;
        didLongPress = true;
        if (kind === "wifi") openWifiModal();
        else openBtModal();
      }, 450);
    });
    el.addEventListener("pointermove", (e) => {
      if (!isPressed) return;
      if (Math.abs(e.clientX - sx) > 10 || Math.abs(e.clientY - sy) > 10) {
        didMove = true;
        clearHold();
      }
    });
    el.addEventListener("pointercancel", () => { isPressed = false; didMove = true; clearHold(); });
    el.addEventListener("pointerup", () => {
      clearHold();
      const tap = isPressed && !didLongPress && !didMove && !editMode;
      isPressed = false;
      if (tap) quickToggleWireless(kind);
    });
    el.addEventListener("contextmenu", (e) => {
      if (editMode) return;
      e.preventDefault();
      clearHold();
      isPressed = false;
      if (kind === "wifi") openWifiModal();
      else openBtModal();
    });
  });
}

function syncTopBarByPage() {
  const isLaptop = activeDevice === "laptop";
  document.getElementById("btnEdit").style.display = isLaptop && currentPage === 0 ? "" : "none";
  document.getElementById("btnMarket").style.display = isLaptop && currentPage === 0 ? "" : "none";
  const addCtrlBtn = document.getElementById("btnAddControlTop");
  if (addCtrlBtn) addCtrlBtn.style.display = isLaptop && currentPage === 1 ? "" : "none";
  document.getElementById("btnAddAppTop").style.display = isLaptop && currentPage === 2 ? "" : "none";
  const ordBtn = document.getElementById("btnOrderApps");
  if (ordBtn) {
    ordBtn.style.display = isLaptop && currentPage === 2 ? "" : "none";
    ordBtn.classList.toggle("on", appsEditMode);
    ordBtn.textContent = appsEditMode ? "✓ Listo" : "↕ Ordenar";
  }
  const scBtn = document.getElementById("btnAppsScale");
  if (scBtn) {
    scBtn.style.display = isLaptop && currentPage === 2 ? "" : "none";
    const sc = state?.config?.appsScale || "md";
    const lbl = sc === "lg" ? "⊞ Grande" : sc === "sm" ? "⊞ Compacto" : "⊞ Normal";
    scBtn.textContent = lbl;
  }
}

function render() {
  if (!state) return;
  const peers = Array.isArray(state?.peers) ? state.peers : [];
  const hasHs = Boolean(state?.homesoc?.configured);
  const isPeer = activeDevice.startsWith("peer:");
  const activePeerObj = isPeer ? peers.find((p) => "peer:" + p.id === activeDevice) : null;

  document.getElementById("hostLabel").textContent =
    activeDevice === "homesoc"
      ? (state.homesoc?.name || "Servidor MCP") + " · Servidor"
      : isPeer
        ? (activePeerObj?.name || state.peerRemote?.peerName || "Otra PC") + " · Red local"
        : (state.hostname || "Laptop") + " · Wi-Fi";

  const devBtn = document.getElementById("btnDevQuick");
  if (devBtn) {
    const canSwitch = hasHs || peers.length > 0;
    devBtn.style.display = canSwitch ? "" : "none";
    if (canSwitch) {
      if (activeDevice !== "laptop") {
        devBtn.textContent = "💻 " + (state.hostname || "Mi Laptop");
      } else if (peers.length > 0) {
        devBtn.textContent = "🖥️ " + peers[0].name;
      } else {
        devBtn.textContent = "🛡️ " + (state.homesoc?.name || "Servidor MCP");
      }
    }
  }

  const pages = activeDevice === "homesoc"
    ? renderHomeSocPages()
    : isPeer
      ? renderRemotePeerPages()
      : renderLaptopPages();
  const car = document.getElementById("carousel");
  const existingPages = Array.from(car.querySelectorAll(":scope > .page"));

  // Guardar scroll exacto de cada página y de cada contenedor interno (ej. consola de Agentes)
  const innerScrollMap = new Map();
  car.querySelectorAll("[data-scroll-id]").forEach((box) => {
    innerScrollMap.set(box.getAttribute("data-scroll-id"), box.scrollTop);
  });

  if (prevDeviceRendered !== activeDevice || existingPages.length !== pages.length) {
    const savedScrolls = existingPages.map((p) => p.scrollTop);
    car.innerHTML = pages.join("");
    prevPagesCache = [...pages];
    prevDeviceRendered = activeDevice;
    if (currentPage >= pages.length) currentPage = 0;
    car.scrollLeft = currentPage * car.clientWidth;
    Array.from(car.querySelectorAll(":scope > .page")).forEach((p, idx) => {
      if (savedScrolls[idx]) p.scrollTop = savedScrolls[idx];
    });
  } else {
    // Actualización diferencial página por página: si el HTML de la página no cambió, NO se toca el DOM ni el scroll
    const tmp = document.createElement("div");
    pages.forEach((pHtml, idx) => {
      if (prevPagesCache[idx] === pHtml) return;
      const oldPage = existingPages[idx];
      const prevTop = oldPage ? oldPage.scrollTop : 0;
      tmp.innerHTML = pHtml;
      const newPage = tmp.firstElementChild;
      if (newPage && oldPage) {
        oldPage.innerHTML = newPage.innerHTML;
        oldPage.scrollTop = prevTop;
      }
      prevPagesCache[idx] = pHtml;
    });
  }

  // Restaurar scroll de contenedores internos (Agentes / Terminal IA)
  car.querySelectorAll("[data-scroll-id]").forEach((box) => {
    const sid = box.getAttribute("data-scroll-id");
    if (innerScrollMap.has(sid)) {
      box.scrollTop = innerScrollMap.get(sid);
    }
  });

  const pager = document.getElementById("pager");
  const labels = activeDevice === "homesoc"
    ? [state.homesoc?.name || "Servidor"]
    : isPeer
      ? [activePeerObj?.name || "Otra PC"]
      : ["Widgets", "Controles", "Apps", "Ventanas", "Agentes", "Touchpad"];
  pager.innerHTML = pages.map((_, i) =>
    '<button class="p-dot ' + (i === currentPage ? "active" : "") + '" onclick="goPage(' + i + ')">' + (labels[i] || (i + 1)) + '</button>'
  ).join("");
  syncTopBarByPage();
  attachTouchEditHandlers();
  attachConsoleAppHandlers();
  attachWirelessHoldHandlers();
  attachTouchpadHandlers();
}

function goPage(i) {
  currentPage = i;
  const car = document.getElementById("carousel");
  car.scrollTo({ left: i * car.clientWidth, behavior: "smooth" });
  document.querySelectorAll(".p-dot").forEach((d, idx) => d.classList.toggle("active", idx === i));
  syncTopBarByPage();
}

document.getElementById("carousel").addEventListener("scroll", () => {
  const car = document.getElementById("carousel");
  if (!car.clientWidth) return;
  const idx = Math.round(car.scrollLeft / car.clientWidth);
  if (idx !== currentPage) {
    currentPage = idx;
    document.querySelectorAll(".p-dot").forEach((d, i) => d.classList.toggle("active", i === idx));
    syncTopBarByPage();
  }
});

let alertsEnabled = true;
let prevAiRunningState = null;
let prevAiNeedsApprovalState = false;
let prevHsProblemsState = 0;

function playAlertChime(urgent = false) {
  if (!alertsEnabled) return;
  try {
    if (navigator.vibrate) navigator.vibrate(urgent ? [160, 70, 160, 70, 160] : [110, 50, 110]);
  } catch {}
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = window.__gdAudioCtx || (window.__gdAudioCtx = new AudioCtx());
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    const now = ctx.currentTime;
    const freqs = urgent ? [660, 880, 660] : [587.33, 880];
    freqs.forEach((f, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(f, now + idx * 0.12);
      gain.gain.setValueAtTime(0.001, now + idx * 0.12);
      gain.gain.exponentialRampToValueAtTime(0.14, now + idx * 0.12 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.12 + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.12);
      osc.stop(now + idx * 0.12 + 0.24);
    });
  } catch {}
}

function toggleAlertsEnabled() {
  alertsEnabled = !alertsEnabled;
  const btn = document.getElementById("btnAlerts");
  if (btn) btn.textContent = alertsEnabled ? "🔔" : "🔕";
  if (alertsEnabled) {
    playAlertChime(false);
    showToast("🔔 Alertas táctiles y de sonido activas");
  } else {
    showToast("🔕 Alertas silenciadas");
  }
}

const DYNAMIC_CONTROLS_CATALOG = [
  { id: "mode_uni", emoji: "🎓", label: "Modo Universidad", sub: "Chrome · Archivos · 85%", actionType: "run_scene", actionArg: "uni" },
  { id: "mode_night", emoji: "🌆", label: "Modo Casa / Noche", sub: "Brillo 25% · Música", actionType: "run_scene", actionArg: "night" },
  { id: "mode_present", emoji: "📽️", label: "Modo Presentación", sub: "Brillo 100% · Mic OFF", actionType: "run_scene", actionArg: "present" },
  { id: "media_pause", emoji: "⏯️", label: "Pausar / Play", sub: "Control multimedia", actionType: "media", actionArg: "play_pause" },
  { id: "media_next", emoji: "⏭️", label: "Siguiente pista", sub: "Saltar canción", actionType: "media", actionArg: "next" },
  { id: "vol_mute", emoji: "🔇", label: "Silenciar Audio", sub: "Mute rápido PC", actionType: "media", actionArg: "vol_mute" },
  { id: "vol_up", emoji: "🔊", label: "Subir Volumen", sub: "Audio +", actionType: "media", actionArg: "vol_up" },
  { id: "vol_down", emoji: "🔉", label: "Bajar Volumen", sub: "Audio −", actionType: "media", actionArg: "vol_down" },
  { id: "task_mgr", emoji: "📊", label: "Admin. Tareas", sub: "Procesos Windows", actionType: "hotkey", actionArg: "task_manager" },
  { id: "open_github", emoji: "🐙", label: "GitHub", sub: "Abrir repositorios", actionType: "launch_url", actionArg: "https://github.com" },
  { id: "open_chatgpt", emoji: "💬", label: "ChatGPT Web", sub: "Abrir en navegador", actionType: "launch_url", actionArg: "https://chatgpt.com" },
];

function toggleControlPicker(open) {
  document.getElementById("controlPickerModal").classList.toggle("open", open);
  if (open) renderControlPicker();
}

function renderControlPicker() {
  if (!state) return;
  const activeIds = new Set((state.config.customControls || []).map((c) => c.id));
  document.getElementById("controlPickerGrid").innerHTML = DYNAMIC_CONTROLS_CATALOG.map((c) => {
    const on = activeIds.has(c.id);
    return '<div class="mkt-item">' +
      '<div><div style="font-size:20px">' + c.emoji + '</div>' +
      '<div style="font-size:13.5px;font-weight:700;margin-top:4px">' + c.label + '</div>' +
      '<div class="metric-sub">' + c.sub + '</div></div>' +
      '<button class="chip ' + (on ? "on" : "") + '" style="justify-content:center" onclick="toggleDynamicControl(\\'' + c.id + '\\')">' + (on ? "✓ En Controles (Quitar)" : "+ Añadir a Controles") + '</button>' +
    '</div>';
  }).join("");
}

function toggleDynamicControl(id) {
  if (!state) return;
  const list = [...(state.config.customControls || [])];
  const idx = list.findIndex((c) => c.id === id);
  if (idx >= 0) {
    list.splice(idx, 1);
  } else {
    const item = DYNAMIC_CONTROLS_CATALOG.find((c) => c.id === id);
    if (item) list.push({ ...item });
  }
  saveConfig({ ...state.config, customControls: list }).then(() => renderControlPicker());
}

function removeCustomControl(id) {
  if (!state) return;
  const list = (state.config.customControls || []).filter((c) => c.id !== id);
  showToast("Control quitado");
  saveConfig({ ...state.config, customControls: list });
}

function runCustomControl(id) {
  const item = (state?.config?.customControls || []).find((c) => c.id === id);
  if (!item) return;
  if (item.actionType === "run_scene") runScene(item.actionArg);
  else if (item.actionType === "media") apiAction({ type: "media", action: item.actionArg });
  else if (item.actionType === "hotkey") apiAction({ type: "hotkey", key: item.actionArg });
  else if (item.actionType === "launch_url") apiAction({ type: "launch_app", name: item.label, target: item.actionArg, display: targetMonitor });
}

async function runScene(sceneId) {
  showToast("✨ Ajustando escena...");
  try {
    const r = await fetch("/api/deck/action?t=" + encodeURIComponent(T), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "run_scene", scene: sceneId }),
    });
    const d = await r.json();
    if (d?.ok) showToast("✓ " + (d.scene || "Escena") + (d.summary ? ": " + d.summary : ""));
    fetchState(true);
  } catch {
    showToast("Error al ejecutar escena");
  }
}

function fireInputAction(payload) {
  fetch("/api/deck/action?t=" + encodeURIComponent(T), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  }).catch(() => {});
}
function sendTouchClick(button) { fireInputAction({ type: "touchpad_click", button }); }
function sendTouchScroll(delta) { fireInputAction({ type: "touchpad_scroll", delta }); }
function sendRemoteKey(key) { fireInputAction({ type: "keyboard_key", key }); }
let liveTypingMode = true;
let lastLiveKbdVal = "";

// Ajusta el alto real de la pantalla en modo pantalla completa cuando sale el teclado táctil
if (window.visualViewport) {
  const syncViewportHeight = () => {
    document.body.style.height = Math.round(window.visualViewport.height) + "px";
  };
  window.visualViewport.addEventListener("resize", syncViewportHeight);
  window.visualViewport.addEventListener("scroll", syncViewportHeight);
  syncViewportHeight();
}

function toggleLiveTyping() {
  liveTypingMode = !liveTypingMode;
  lastLiveKbdVal = "";
  showToast(liveTypingMode ? "⚡ Teclado en vivo activado" : "Modo enviar por bloque");
  render();
}

function handleLiveTyping(inp) {
  if (!liveTypingMode) return;
  const cur = inp.value || "";
  if (cur.length > lastLiveKbdVal.length && cur.startsWith(lastLiveKbdVal)) {
    const added = cur.slice(lastLiveKbdVal.length);
    if (added) fireInputAction({ type: "keyboard_type", text: added });
  } else if (cur.length < lastLiveKbdVal.length && lastLiveKbdVal.startsWith(cur)) {
    const removed = lastLiveKbdVal.length - cur.length;
    for (let i = 0; i < Math.min(removed, 8); i += 1) {
      fireInputAction({ type: "keyboard_key", key: "backspace" });
    }
  } else if (cur !== lastLiveKbdVal) {
    // Reemplazo por autocorrector del teclado móvil
    let common = 0;
    while (common < cur.length && common < lastLiveKbdVal.length && cur[common] === lastLiveKbdVal[common]) {
      common += 1;
    }
    const delCount = lastLiveKbdVal.length - common;
    for (let i = 0; i < Math.min(delCount, 12); i += 1) {
      fireInputAction({ type: "keyboard_key", key: "backspace" });
    }
    const added = cur.slice(common);
    if (added) fireInputAction({ type: "keyboard_type", text: added });
  }
  lastLiveKbdVal = cur;
}

function handleRemoteKbdKeydown(ev, inp) {
  if (ev.key === "Enter") {
    ev.preventDefault();
    if (liveTypingMode) {
      fireInputAction({ type: "keyboard_key", key: "enter" });
      inp.value = "";
      lastLiveKbdVal = "";
    } else {
      sendRemoteText();
    }
  } else if (ev.key === "Backspace" && liveTypingMode && !inp.value) {
    fireInputAction({ type: "keyboard_key", key: "backspace" });
  }
}

function sendRemoteText() {
  const inp = document.getElementById("remoteKbdInput");
  if (!inp) return;
  const text = inp.value;
  if (!text) return;
  fireInputAction({ type: "keyboard_type", text });
  inp.value = "";
  lastLiveKbdVal = "";
  showToast("⌨️ Texto enviado");
}

function attachTouchpadHandlers() {
  const pad = document.getElementById("tpadSurface");
  if (!pad || pad.dataset.bound) return;
  pad.dataset.bound = "1";
  let lastX = 0, lastY = 0, startX = 0, startY = 0, downAt = 0, moved = false;
  let pendingDx = 0, pendingDy = 0, flushTimer = null;
  const activePointers = new Set();

  const flushMove = () => {
    flushTimer = null;
    if (pendingDx || pendingDy) {
      fireInputAction({ type: "touchpad_move", dx: Math.round(pendingDx * 1.9), dy: Math.round(pendingDy * 1.9) });
      pendingDx = 0;
      pendingDy = 0;
    }
  };

  pad.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    activePointers.add(e.pointerId);
    pad.setPointerCapture(e.pointerId);
    lastX = startX = e.clientX;
    lastY = startY = e.clientY;
    downAt = Date.now();
    moved = false;
  });
  pad.addEventListener("pointermove", (e) => {
    if (!activePointers.has(e.pointerId)) return;
    e.stopPropagation();
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    if (Math.abs(e.clientX - startX) > 5 || Math.abs(e.clientY - startY) > 5) moved = true;
    if (activePointers.size >= 2) {
      if (Math.abs(dy) > 2) sendTouchScroll(Math.round(dy * -14));
      return;
    }
    pendingDx += dx;
    pendingDy += dy;
    if (!flushTimer) flushTimer = setTimeout(flushMove, 32);
  });
  const endPointer = (e) => {
    const count = activePointers.size;
    activePointers.delete(e.pointerId);
    if (!moved && Date.now() - downAt < 260) {
      sendTouchClick(count >= 2 ? "right" : "left");
    }
  };
  pad.addEventListener("pointerup", endPointer);
  pad.addEventListener("pointercancel", (e) => activePointers.delete(e.pointerId));
}

let lastSeenAiModel = "";
let sessionTerminated = false;
let consecutiveFetchErrors = 0;

function lockSessionScreen(title, msg) {
  if (sessionTerminated) return;
  sessionTerminated = true;
  state = null;
  try {
    document.querySelectorAll(".modal-bg.open").forEach((m) => m.classList.remove("open"));
    const car = document.getElementById("carousel");
    if (car) car.innerHTML = "";
    const pager = document.getElementById("pager");
    if (pager) pager.innerHTML = "";
    const host = document.getElementById("hostLabel");
    if (host) host.textContent = "Desconectado";
    const dot = document.querySelector(".status-dot .dot");
    if (dot) {
      dot.style.background = "#fb7185";
      dot.style.boxShadow = "0 0 10px rgba(251,113,133,.75)";
    }
    const tEl = document.getElementById("lockTitle");
    const mEl = document.getElementById("lockMsg");
    if (tEl && title) tEl.textContent = title;
    if (mEl && msg) mEl.textContent = msg;
    const ov = document.getElementById("sessionLockOverlay");
    if (ov) ov.style.display = "flex";
  } catch {}
}

async function fetchState(force = false) {
  if (sessionTerminated) return;
  if (!force && (isUserTouching || Date.now() - lastScrollAt < 2200)) return;
  try {
    const r = await fetch(
      "/api/deck/state?t=" + encodeURIComponent(T) +
        "&device=" + encodeURIComponent(activeDevice) +
        (selectedAgentSessionId ? "&session=" + encodeURIComponent(selectedAgentSessionId) : "") +
        "&_=" + Date.now(),
      { cache: "no-store" },
    );
    if (r.status === 401 || r.status === 403) {
      lockSessionScreen(
        "Sesión revocada por seguridad",
        "GlassIsland se reinició o tu sesión expiró. Cierra esta ventana y escanea un nuevo QR + PIN desde tu laptop.",
      );
      return;
    }
    if (!r.ok) {
      consecutiveFetchErrors += 1;
      if (consecutiveFetchErrors >= 2) {
        lockSessionScreen(
          "Conexión finalizada",
          "No hay respuesta de GlassIsland. Escanea un nuevo QR desde tu laptop para volver a conectarte.",
        );
      }
      return;
    }
    consecutiveFetchErrors = 0;
    const nextState = await r.json();
    const nextModel = String(nextState?.ai?.liveModel || "");
    const modelChanged = Boolean(nextModel && lastSeenAiModel && nextModel !== lastSeenAiModel);
    if (nextModel) lastSeenAiModel = nextModel;

    // Alertas táctiles + sonido cuando termina un Agente IA, pide permiso o HomeSOC reporta problemas
    const curAiRunning = Boolean(nextState?.ai?.liveRunning);
    const curNeedsApp = Boolean(nextState?.ai?.needsApproval);
    const curHsProbs = Number(nextState?.homesoc?.containersSummary?.conProblemas || 0);
    if (prevAiRunningState === true && !curAiRunning) {
      playAlertChime(false);
      showToast("✓ " + (nextState?.ai?.liveAgent || "Agente IA") + " terminó su tarea");
    } else if (!prevAiNeedsApprovalState && curNeedsApp) {
      playAlertChime(true);
      showToast("⚠️ " + (nextState?.ai?.liveAgent || "Agente IA") + " espera tu confirmación");
    }
    if (curHsProbs > prevHsProblemsState) {
      playAlertChime(true);
      showToast("🚨 HomeSOC: " + curHsProbs + " contenedor(es) con problemas");
    }
    prevAiRunningState = curAiRunning;
    prevAiNeedsApprovalState = curNeedsApp;
    prevHsProblemsState = curHsProbs;

    state = nextState;
    if (modelChanged) {
      showToast("✨ Modelo cambiado a " + nextModel);
    }
    if (!force && !modelChanged && (isUserTouching || Date.now() - lastScrollAt < 2200)) return;
    render();
  } catch {
    consecutiveFetchErrors += 1;
    if (consecutiveFetchErrors >= 2) {
      lockSessionScreen(
        "Conexión finalizada",
        "GlassIsland se cerró o se perdió la red local. Escanea un nuevo código QR en tu laptop para reconectar.",
      );
    }
  }
}

document.getElementById("btnEdit").addEventListener("click", () => {
  editMode = !editMode;
  document.getElementById("btnEdit").classList.toggle("on", editMode);
  document.getElementById("btnEdit").textContent = editMode ? "Listo" : "Editar";
  if (editMode) showToast("Arrastra ⠿ para mover o ⤡ para cambiar tamaño");
  render();
});
document.getElementById("btnFs").addEventListener("click", () => {
  if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
  else document.exitFullscreen?.().catch(() => {});
});

fetchState(true);
let pollTick = 0;
setInterval(() => {
  pollTick += 1;
  // En la pestaña Agentes (página 4) actualiza cada 1 segundo en vivo; en las demás cada 2 segundos
  if (currentPage !== 4 && pollTick % 2 !== 0) return;
  if (!sessionTerminated && !editMode && !appsEditMode && !isUserTouching && Date.now() - lastScrollAt >= 1800 && document.activeElement?.id !== "agentPromptInput" && document.activeElement?.id !== "remoteKbdInput") {
    fetchState(false);
  }
}, 1000);
</script>
</body>
</html>`;
}

module.exports = { createGlassDeckController, WIDGET_CATALOG, DEFAULT_DECK_CARDS, DEFAULT_DECK_APPS, normalizeDeckConfig };
