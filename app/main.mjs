import { app, BrowserWindow, Tray, Menu, nativeImage, shell } from "electron";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isPackaged = app.isPackaged;
const DESKTOP_LOG_MAX_BYTES = 5 * 1024 * 1024;

function resolveDist(file) {
  if (isPackaged) {
    const unpacked = path.join(process.resourcesPath, "app.asar.unpacked", "dist", file);
    if (fs.existsSync(unpacked)) return unpacked;
    return path.join(process.resourcesPath, "dist", file);
  }
  return path.join(__dirname, "..", "dist", file);
}

function resolveNodeBin() {
  if (process.env.AGENT_PLATFORM_NODE) return process.env.AGENT_PLATFORM_NODE;
  if (isPackaged) {
    const bundled = path.join(process.resourcesPath, "node", "node.exe");
    if (fs.existsSync(bundled)) return bundled;
  }
  return "node";
}

function platformHome() {
  try {
    if (process.env.AGENT_PLATFORM_HOME) return process.env.AGENT_PLATFORM_HOME;
    let userHome = os.homedir();
    try {
      userHome = app.getPath("home") || userHome;
    } catch {
      // app paths may be unavailable before ready
    }
    if (process.platform === "win32") {
      return path.join(process.env.LOCALAPPDATA ?? path.join(userHome, "AppData", "Local"), "quarterdeck");
    }
    return path.join(userHome, ".local", "share", "quarterdeck");
  } catch {
    return process.env.AGENT_PLATFORM_HOME || process.cwd();
  }
}

function redactText(value) {
  return String(value)
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [redacted]")
    .replace(/\b(api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|secret|password|passwd|authorization)\b(\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;'"}\]]+)/gi, "$1$2[redacted]")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[redacted]");
}

function truncateText(value, max = 4000) {
  const text = String(value);
  return text.length <= max ? text : `${text.slice(0, max)}…[truncated ${text.length - max} chars]`;
}

function errorInfo(error) {
  if (error && typeof error === "object" && error instanceof Error) {
    return {
      name: error.name,
      message: truncateText(redactText(error.message)),
      ...(error.stack ? { stack: truncateText(redactText(error.stack), 6000) } : {}),
    };
  }
  if (typeof error === "string") return { message: truncateText(redactText(error)) };
  try {
    return { message: truncateText(redactText(JSON.stringify(error))) };
  } catch {
    return { message: truncateText(redactText(String(error))) };
  }
}

function sanitizeData(data) {
  try {
    return JSON.parse(
      JSON.stringify(data, (_key, value) => (typeof value === "string" ? truncateText(redactText(value)) : value)),
    );
  } catch {
    return { value: truncateText(redactText(String(data))) };
  }
}

function desktopLogPath() {
  return path.join(platformHome(), "logs", "desktop.jsonl");
}

function dlog(level, event, msg, data, err) {
  try {
    const record = {
      ts: Date.now(),
      level,
      scope: "desktop",
      event,
      msg: truncateText(redactText(String(msg ?? ""))),
      ...(data !== undefined ? { data: sanitizeData(data) } : {}),
      ...(err !== undefined ? { err: errorInfo(err) } : {}),
      pid: process.pid,
    };
    const line = JSON.stringify(record);
    const file = desktopLogPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      const stat = fs.statSync(file);
      if (stat.size >= DESKTOP_LOG_MAX_BYTES) {
        const rotated = `${file}.1`;
        try {
          fs.rmSync(rotated, { force: true });
        } catch {
          // ignore
        }
        fs.renameSync(file, rotated);
      }
    } catch {
      // file does not exist yet
    }
    fs.appendFileSync(file, `${line}\n`, "utf8");
  } catch {
    // logging must never break the desktop shell
  }
  try {
    console.log(`[desktop] ${level} ${event}: ${msg}`);
  } catch {
    // ignore
  }
}

function logChildOutput(level, event, chunk) {
  try {
    for (const line of String(chunk).split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed) dlog(level, event, truncateText(trimmed, 2000));
    }
  } catch {
    // ignore
  }
}

const PORT = Number(process.env.AGENT_PLATFORM_PORT ?? 4097);
const BASE_URL = `http://127.0.0.1:${PORT}`;

let mainWindow = null;
let daemonProc = null;
let quitting = false;

function httpGet(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, data }));
    });
    req.on("error", reject);
    req.setTimeout(1500, () => {
      req.destroy(new Error("timeout"));
    });
  });
}

async function waitForHealth(timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await httpGet(`${BASE_URL}/api/health`);
      if (res.status === 200) return true;
    } catch {
      // not ready
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

async function ensureDaemon() {
  try {
    const res = await httpGet(`${BASE_URL}/api/health`);
    if (res.status === 200) {
      dlog("info", "daemon.already_running", "daemon already running", { baseURL: BASE_URL });
      return { ok: true };
    }
  } catch {
    // start it
  }

  const daemonEntry = resolveDist("daemon.js");
  if (!fs.existsSync(daemonEntry)) {
    dlog("error", "daemon.entry_missing", "Daemon entry not found", { daemonEntry });
    return { ok: false, error: `Daemon entry not found: ${daemonEntry}` };
  }

  const home = platformHome();
  fs.mkdirSync(home, { recursive: true });

  let nodeBin = resolveNodeBin();
  const env = {
    ...process.env,
    AGENT_PLATFORM_HOME: home,
    AGENT_PLATFORM_PORT: String(PORT),
  };

  dlog("info", "daemon.spawning", "starting daemon", { nodeBin, daemonEntry, port: PORT });
  try {
    daemonProc = spawn(nodeBin, [daemonEntry], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
  } catch (err) {
    dlog("warn", "daemon.spawn_fallback", "daemon spawn failed; retrying with Electron as node", { nodeBin }, err);
    nodeBin = process.execPath;
    env.ELECTRON_RUN_AS_NODE = "1";
    try {
      daemonProc = spawn(nodeBin, [daemonEntry], {
        env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (err2) {
      dlog("error", "daemon.spawn_failed", "daemon spawn failed", { nodeBin, daemonEntry }, err2);
      return { ok: false, error: String(err2) };
    }
  }

  if (daemonProc?.pid) {
    dlog("info", "daemon.spawned", "daemon process spawned", { pid: daemonProc.pid, nodeBin, daemonEntry });
  }
  daemonProc.stdout?.on("data", (d) => {
    process.stdout.write(String(d));
    logChildOutput("info", "daemon.stdout", d);
  });
  daemonProc.stderr?.on("data", (d) => {
    process.stderr.write(String(d));
    logChildOutput("warn", "daemon.stderr", d);
  });
  daemonProc.on("error", (err) => dlog("error", "daemon.spawn_error", "daemon process error", { pid: daemonProc?.pid }, err));
  daemonProc.on("exit", (code, signal) => {
    dlog("warn", "daemon.exit", "daemon exited", { code, signal, pid: daemonProc?.pid });
    daemonProc = null;
  });

  const ok = await waitForHealth(20000);
  if (!ok) {
    dlog("error", "daemon.start_failed", "Daemon did not become healthy in time", { nodeBin, daemonEntry, port: PORT });
    return { ok: false, error: `Daemon did not become healthy in time. Node: ${nodeBin} Entry: ${daemonEntry}` };
  }
  dlog("info", "daemon.healthy", "daemon healthy", { baseURL: BASE_URL });
  return { ok: true };
}

function showError(msg) {
  if (!mainWindow) return;
  const logsDir = path.join(platformHome(), "logs");
  const escape = (value) => String(value).replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const html = `<!doctype html><html><body style="font-family:system-ui;background:#0b1020;color:#e6e9f2;padding:40px">
  <h2>Quarterdeck</h2>
  <p>The app could not start the local service.</p>
  <pre style="white-space:pre-wrap;background:#121a33;padding:16px;border-radius:8px">${escape(msg)}</pre>
  <p style="color:#9fb0d9">Make sure Node.js 22+ is installed, or reinstall the app.</p>
  <p style="color:#9fb0d9">Logs are saved in <code>${escape(logsDir)}</code> (daemon, plugin, and desktop logs).</p>
  <button onclick="location.href='${BASE_URL}'" style="padding:10px 16px">Retry</button>
  </body></html>`;
  mainWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    title: "Quarterdeck",
    backgroundColor: "#0b1020",
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  dlog("info", "window.created", "Main window created", { baseURL: BASE_URL });

  mainWindow.loadURL(BASE_URL);
  mainWindow.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    dlog("error", "window.load_failed", "Main window failed to load URL", {
      errorCode,
      errorDescription,
      validatedURL,
      isMainFrame,
    });
  });
  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    dlog("error", "window.render_gone", "Renderer process gone", details);
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });

  mainWindow.on("close", (e) => {
    if (!quitting) {
      e.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.on("closed", () => {
    dlog("info", "window.closed", "Main window closed");
    mainWindow = null;
  });
}

function createTray() {
  const icon = nativeImage.createEmpty();
  const tray = new Tray(icon);
  const menu = Menu.buildFromTemplate([
    { label: "Open", click: () => { mainWindow?.show(); mainWindow?.focus(); } },
    { label: "Dashboard", click: () => shell.openExternal(BASE_URL) },
    { type: "separator" },
    { label: "Quit", click: () => { quitting = true; app.quit(); } },
  ]);
  tray.setToolTip("Quarterdeck");
  tray.setContextMenu(menu);
  tray.on("double-click", () => { mainWindow?.show(); mainWindow?.focus(); });
}

process.on("uncaughtExceptionMonitor", (error) => {
  dlog("error", "app.uncaught_exception", "Uncaught exception in desktop process", {}, error);
});
process.on("unhandledRejection", (reason) => {
  dlog("error", "app.unhandled_rejection", "Unhandled rejection in desktop process", {}, reason);
});

app.on("before-quit", () => {
  quitting = true;
  dlog("info", "app.before_quit", "Desktop app quitting", { daemonRunning: Boolean(daemonProc) });
  if (daemonProc && !daemonProc.killed) {
    try { daemonProc.kill(); } catch { /* ignore */ }
  }
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  dlog("warn", "app.second_instance_lock_denied", "Another Quarterdeck instance is already running");
  app.quit();
} else {
  app.on("second-instance", () => {
    dlog("info", "app.second_instance", "Second instance requested; focusing existing window");
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    dlog("info", "app.ready", "Desktop app ready", { version: app.getVersion(), isPackaged, port: PORT });
    createTray();
    createWindow();
    const result = await ensureDaemon();
    if (!result.ok) {
      dlog("error", "daemon.start_failed", "daemon start failed", { error: result.error });
      showError(result.error);
    } else {
      mainWindow?.loadURL(BASE_URL);
    }
  });
}

app.on("window-all-closed", () => {
  // keep running in tray on Windows
});

app.on("activate", () => {
  if (!mainWindow) createWindow();
  else mainWindow.show();
});
