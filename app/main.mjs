import { app, BrowserWindow, Tray, Menu, nativeImage, shell, ipcMain, dialog } from "electron";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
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

/** Keep the OpenCode plugin in sync with the plugin bundled in this app. */
function ensureOpencodePlugin() {
  try {
    if (!isPackaged) return;
    const source = resolveDist("plugin.js");
    if (!fs.existsSync(source)) return;
    const configDir = process.env.OPENCODE_CONFIG_DIR || path.join(os.homedir(), ".config", "opencode");
    const pluginDir = process.env.OPENCODE_PLUGIN_DIR || path.join(configDir, "plugins");
    const target = path.join(pluginDir, "quarterdeck.js");
    const sourceBytes = fs.readFileSync(source);
    let current = null;
    try {
      current = fs.readFileSync(target);
    } catch {
      // not installed yet
    }
    if (current && current.equals(sourceBytes)) return;
    fs.mkdirSync(pluginDir, { recursive: true });
    fs.writeFileSync(target, sourceBytes);
    dlog("info", "plugin.synced", "Updated OpenCode plugin", { target, bytes: sourceBytes.length });
  } catch (error) {
    dlog("warn", "plugin.sync_failed", "Could not sync OpenCode plugin", {}, error);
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
const MAX_DAEMON_RESTARTS = 2;
const STARTUP_HTML =
  "<!doctype html><html><body style=\"font-family:system-ui;background:#0b1020;color:#9fb0d9;display:flex;align-items:center;justify-content:center;height:100vh;margin:0\">Starting Quarterdeck…</body></html>";

let mainWindow = null;
let tray = null;
let daemonProc = null;
let quitting = false;
let daemonRestarts = 0;
let startupTimer = null;

function httpGet(url, timeoutMs = 1500) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, data }));
    });
    req.on("error", reject);
    req.setTimeout(timeoutMs, () => {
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
    AGENT_PLATFORM_VERSION: app.getVersion(),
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
    if (!quitting && (code !== 0 || signal)) {
      scheduleDaemonRestart(String(code ?? signal ?? "unknown"));
    }
  });

  const ok = await waitForHealth(20000);
  if (!ok) {
    dlog("error", "daemon.start_failed", "Daemon did not become healthy in time", { nodeBin, daemonEntry, port: PORT });
    return { ok: false, error: `Daemon did not become healthy in time. Node: ${nodeBin} Entry: ${daemonEntry}` };
  }
  dlog("info", "daemon.healthy", "daemon healthy", { baseURL: BASE_URL });
  daemonRestarts = 0;
  return { ok: true };
}

function scheduleDaemonRestart(reason) {
  if (quitting) return;
  if (daemonRestarts >= MAX_DAEMON_RESTARTS) {
    dlog("error", "daemon.restart_give_up", "Daemon crashed repeatedly; giving up", { restarts: daemonRestarts });
    showError(`The local service stopped unexpectedly: ${reason}`);
    return;
  }
  daemonRestarts += 1;
  const delayMs = 1000 * daemonRestarts;
  dlog("warn", "daemon.restarting", "Daemon exited unexpectedly; restarting", { attempt: daemonRestarts, delayMs });
  clearTimeout(startupTimer);
  startupTimer = setTimeout(async () => {
    const result = await ensureDaemon();
    if (!result.ok) {
      dlog("error", "daemon.restart_failed", "Daemon restart failed", { error: result.error });
      showError(result.error);
    } else {
      mainWindow?.loadURL(BASE_URL);
    }
  }, delayMs);
}

function sendUpdateProgress(progress) {
  try {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send("quarterdeck:update-progress", progress);
  } catch {
    // ignore
  }
}

function isAllowedUpdateHost(hostname) {
  return (
    hostname === "github.com" ||
    hostname === "api.github.com" ||
    hostname === "objects.githubusercontent.com" ||
    hostname.endsWith(".githubusercontent.com")
  );
}

function downloadFile(url, dest, onProgress) {
  return new Promise((resolve, reject) => {
    const attempt = (currentUrl, redirectsLeft) => {
      let parsed;
      try {
        parsed = new URL(currentUrl);
      } catch {
        reject(new Error("invalid_update_url"));
        return;
      }
      if (parsed.protocol !== "https:" || !isAllowedUpdateHost(parsed.hostname)) {
        reject(new Error("update_url_not_allowed"));
        return;
      }
      const req = https.get(
        currentUrl,
        { headers: { "User-Agent": "quarterdeck-updater", Accept: "application/octet-stream" } },
        (res) => {
          const status = res.statusCode ?? 0;
          if (status >= 300 && status < 400 && res.headers.location) {
            res.resume();
            if (redirectsLeft <= 0) {
              reject(new Error("too_many_redirects"));
              return;
            }
            attempt(new URL(res.headers.location, currentUrl).toString(), redirectsLeft - 1);
            return;
          }
          if (status !== 200) {
            res.resume();
            reject(new Error(`download_http_${status}`));
            return;
          }
          const total = Number(res.headers["content-length"]) || 0;
          const out = fs.createWriteStream(dest);
          let received = 0;
          let lastReport = 0;
          let settled = false;
          const fail = (error) => {
            if (settled) return;
            settled = true;
            try {
              out.destroy();
            } catch {
              // ignore
            }
            try {
              res.destroy();
            } catch {
              // ignore
            }
            reject(error);
          };
          res.on("data", (chunk) => {
            received += chunk.length;
            const now = Date.now();
            if (now - lastReport >= 200) {
              lastReport = now;
              onProgress(received, total);
            }
          });
          res.on("error", fail);
          out.on("error", fail);
          out.on("finish", () => {
            if (settled) return;
            settled = true;
            out.close(() => {
              onProgress(received, total);
              resolve({ bytes: received, total });
            });
          });
          res.pipe(out);
        },
      );
      req.on("error", reject);
      req.setTimeout(30000, () => {
        req.destroy(new Error("download_timeout"));
      });
    };
    attempt(url, 5);
  });
}

let updateInstallInProgress = false;

async function installUpdateInPlace() {
  if (updateInstallInProgress) return { ok: false, error: "update_already_in_progress" };
  if (!app.isPackaged) return { ok: false, error: "in_app_update_requires_packaged_app" };
  if (process.platform !== "win32") return { ok: false, error: "in_app_update_unsupported_platform" };
  updateInstallInProgress = true;
  let dir = "";
  let scheduled = false;
  try {
    const res = await httpGet(`${BASE_URL}/api/update/check`, 15000);
    if (res.status !== 200) return { ok: false, error: `update_check_http_${res.status}` };
    let info;
    try {
      info = JSON.parse(res.data);
    } catch {
      return { ok: false, error: "update_check_invalid_json" };
    }
    if (!info?.updateAvailable) return { ok: false, error: "no_update_available" };
    const assets = Array.isArray(info.assets) ? info.assets : [];
    const asset = assets.find((item) => item && typeof item.url === "string" && /\.exe$/i.test(String(item.name ?? "")));
    if (!asset) return { ok: false, error: "update_asset_not_found" };
    let parsed;
    try {
      parsed = new URL(asset.url);
    } catch {
      return { ok: false, error: "invalid_update_url" };
    }
    if (parsed.protocol !== "https:" || !isAllowedUpdateHost(parsed.hostname)) {
      return { ok: false, error: "update_url_not_allowed" };
    }
    const fileName = path.basename(String(asset.name));
    if (!/\.exe$/i.test(fileName)) return { ok: false, error: "invalid_update_file" };
    dir = path.join(app.getPath("temp"), "quarterdeck-updates");
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, fileName);
    try {
      fs.rmSync(dest, { force: true });
    } catch {
      // ignore
    }
    dlog("info", "updater.downloading", "Downloading update installer", {
      version: info.latestVersion,
      asset: fileName,
      size: asset.size,
    });
    sendUpdateProgress({ stage: "download", received: 0, total: Number(asset.size) || 0 });
    const downloaded = await downloadFile(asset.url, dest, (received, total) => {
      const reportedTotal = total || Number(asset.size) || 0;
      sendUpdateProgress({
        stage: "download",
        received,
        total: reportedTotal,
        percent: reportedTotal > 0 ? Math.min(100, Math.round((received / reportedTotal) * 100)) : undefined,
      });
    });
    if (Number(asset.size) > 0 && downloaded.bytes !== Number(asset.size)) {
      try {
        fs.rmSync(dest, { force: true });
      } catch {
        // ignore
      }
      return { ok: false, error: "update_size_mismatch" };
    }
    sendUpdateProgress({ stage: "installing", version: info.latestVersion });
    dlog("info", "updater.installing", "Launching installer silently for in-place upgrade", {
      version: info.latestVersion,
      installer: dest,
    });
    const child = spawn(dest, ["/S", "--updated", "--force-run"], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    await new Promise((resolveDone, reject) => {
      child.once("error", reject);
      child.once("spawn", () => {
        child.unref();
        resolveDone();
      });
    });
    setTimeout(() => {
      quitting = true;
      app.quit();
    }, 500);
    scheduled = true;
    return { ok: true, version: info.latestVersion, installer: fileName };
  } catch (error) {
    dlog("error", "updater.failed", "In-place update failed", {}, error);
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    if (!scheduled) updateInstallInProgress = false;
  }
}

ipcMain.handle("quarterdeck:select-directory", async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender) ?? mainWindow ?? undefined;
  const res = await dialog.showOpenDialog(win, {
    title: "Select project folder",
    properties: ["openDirectory", "createDirectory"],
  });
  if (res.canceled || !res.filePaths?.[0]) return null;
  return res.filePaths[0];
});

ipcMain.handle("quarterdeck:update-install", () => installUpdateInPlace());

function resolveIcon() {
  if (isPackaged) {
    const packaged = path.join(process.resourcesPath, "icon.png");
    if (fs.existsSync(packaged)) return packaged;
  }
  const dev = path.join(__dirname, "..", "build", "icon.png");
  if (fs.existsSync(dev)) return dev;
  return null;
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
  const iconPath = resolveIcon();
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    title: "Quarterdeck",
    backgroundColor: "#0b1020",
    autoHideMenuBar: true,
    ...(iconPath ? { icon: iconPath } : {}),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, "preload.cjs"),
    },
  });
  dlog("info", "window.created", "Main window created", { baseURL: BASE_URL });

  // Load a static startup shell first; the real dashboard is loaded only once the
  // daemon is healthy, so cold starts no longer flash an ERR_CONNECTION_REFUSED page.
  mainWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(STARTUP_HTML)}`);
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
    // Recover from renderer crashes by reloading the window after a short delay.
    // Exit code -36861 (0xFFFF9003) is a common GPU/renderer crash on Windows.
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        dlog("info", "window.reload_after_crash", "Reloading window after renderer crash");
        mainWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(STARTUP_HTML)}`);
        // Re-load the dashboard once daemon is confirmed healthy.
        httpGet(`${BASE_URL}/api/health`, 1500).then((res) => {
          if (res.status === 200) {
            mainWindow.loadURL(BASE_URL);
          }
        }).catch(() => {
          // Daemon may be restarting; retry health check once.
          setTimeout(() => {
            httpGet(`${BASE_URL}/api/health`, 1500).then((res2) => {
              if (res2.status === 200) mainWindow.loadURL(BASE_URL);
            }).catch(() => {});
          }, 2000);
        });
      }
    }, 1000);
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });

  mainWindow.webContents.on("will-navigate", (event, url) => {
    // Keep the Quarterdeck UI in place: any navigation away from the local
    // dashboard is an external link (e.g. a PR URL). Open it in the default
    // browser instead of replacing the app, so there is always a way back.
    let external = true;
    try {
      external = new URL(url).origin !== new URL(BASE_URL).origin;
    } catch {
      // treat unparseable URLs as external
    }
    if (external) {
      event.preventDefault();
      shell.openExternal(url);
    }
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

function registerStartAtLogin() {
  // The daemon dies with the desktop app, so after a reboot there is nothing
  // running until the user manually relaunches. Register the app to start at
  // login (Windows, packaged builds) so the platform comes back after a reboot.
  if (!isPackaged || process.platform !== "win32") return;
  try {
    app.setLoginItemSettings({ openAtLogin: true, path: process.execPath });
    dlog("info", "app.login_item", "Registered to start at login", { openAtLogin: true });
  } catch (error) {
    dlog("warn", "app.login_item_failed", "Could not register start-at-login", {}, error);
  }
}

function createTray() {
  const iconPath = resolveIcon();
  const icon = iconPath ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
  tray = new Tray(icon);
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
// Disable hardware acceleration to avoid GPU renderer crashes on Windows.
// Exit code -36861 (0xFFFF9003) is commonly caused by GPU issues.
// Must be called BEFORE app.whenReady().
app.disableHardwareAcceleration();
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
    ensureOpencodePlugin();
    registerStartAtLogin();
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
