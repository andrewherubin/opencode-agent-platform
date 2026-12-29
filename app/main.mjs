import { app, BrowserWindow, Tray, Menu, nativeImage, shell } from "electron";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isPackaged = app.isPackaged;

function resolveDist(file) {
  if (isPackaged) return path.join(process.resourcesPath, "dist", file);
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
  if (process.env.AGENT_PLATFORM_HOME) return process.env.AGENT_PLATFORM_HOME;
  if (process.platform === "win32") {
    return path.join(process.env.LOCALAPPDATA ?? path.join(app.getPath("home"), "AppData", "Local"), "opencode-agent-platform");
  }
  return path.join(app.getPath("home"), ".local", "share", "opencode-agent-platform");
}

const PORT = Number(process.env.AGENT_PLATFORM_PORT ?? 4097);
const BASE_URL = `http://127.0.0.1:${PORT}`;

let mainWindow = null;
let daemonProc = null;
let quitting = false;

function log(...args) {
  console.log("[agent-platform]", ...args);
}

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

async function waitForHealth(timeoutMs = 15000) {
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
      log("daemon already running");
      return;
    }
  } catch {
    // start it
  }

  const daemonEntry = resolveDist("daemon.js");
  if (!fs.existsSync(daemonEntry)) {
    throw new Error(`Daemon entry not found: ${daemonEntry}`);
  }

  const home = platformHome();
  fs.mkdirSync(home, { recursive: true });

  // Prefer bundled/system Node (needed for node:sqlite).
  let nodeBin = resolveNodeBin();
  const env = {
    ...process.env,
    AGENT_PLATFORM_HOME: home,
    AGENT_PLATFORM_PORT: String(PORT),
  };

  log("starting daemon:", nodeBin, daemonEntry);
  try {
    daemonProc = spawn(nodeBin, [daemonEntry], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
  } catch {
    nodeBin = process.execPath;
    env.ELECTRON_RUN_AS_NODE = "1";
    daemonProc = spawn(nodeBin, [daemonEntry], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
  }
  daemonProc.stdout?.on("data", (d) => process.stdout.write(String(d)));
  daemonProc.stderr?.on("data", (d) => process.stderr.write(String(d)));
  daemonProc.on("exit", (code) => {
    log("daemon exited", code);
    daemonProc = null;
  });

  const ok = await waitForHealth(15000);
  if (!ok) throw new Error("Daemon did not become healthy in time");
  log("daemon healthy");
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    title: "OpenCode Agent Platform",
    backgroundColor: "#0b1020",
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadURL(BASE_URL);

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
  tray.setToolTip("OpenCode Agent Platform");
  tray.setContextMenu(menu);
  tray.on("double-click", () => { mainWindow?.show(); mainWindow?.focus(); });
}

app.on("before-quit", () => {
  quitting = true;
  if (daemonProc && !daemonProc.killed) {
    try {
      daemonProc.kill();
    } catch {
      // ignore
    }
  }
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    try {
      await ensureDaemon();
    } catch (err) {
      console.error("Failed to start daemon:", err);
    }
    createTray();
    createWindow();
  });
}

app.on("window-all-closed", () => {
  // keep running in tray on Windows
  if (process.platform !== "darwin") {
    // do nothing; tray keeps app alive
  }
});

app.on("activate", () => {
  if (!mainWindow) createWindow();
  else mainWindow.show();
});
