// electron/main.js —— AI获客工作台 桌面端主进程
// 内嵌本机 HTTP 服务（固定端口 17331，保证 localStorage 等跨重启保留）→ BrowserWindow 加载；
// 更新替换模式：--apply-update=<manifest> 启动的是临时目录里的新版本，只负责替换安装目录并重启。
const { app, BrowserWindow, dialog, ipcMain, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');

const APP_PORT = Number(process.env.ALW_PORT || 17331);
const APP_TITLE = 'AI获客工作台';

const argOf = (prefix) => {
  const a = process.argv.find((x) => typeof x === 'string' && x.startsWith(prefix));
  return a ? a.slice(prefix.length) : '';
};
const applyManifest = argOf('--apply-update=');
const selftestFile = argOf('--update-selftest=');

// 用户数据固定放在 %APPDATA%\ai-leads-workbench（ASCII 路径，跨版本/跨安装位置都认这个目录）
if (applyManifest) {
  app.setPath('userData', path.join(os.tmpdir(), 'ai-leads-update', 'apply-profile'));
} else if (selftestFile) {
  app.setPath('userData', path.join(os.tmpdir(), 'ai-leads-update', 'selftest-profile'));
} else if (process.env.ALW_USER_DATA) {
  app.setPath('userData', path.resolve(process.env.ALW_USER_DATA));
} else {
  app.setPath('userData', path.join(app.getPath('appData'), 'ai-leads-workbench'));
}
process.env.ALW_HOME = app.getPath('userData');

let mainWindow = null;
let httpServer = null;
let serverUrl = '';
let shortcutNotice = '';

let updater = null;
let startServer = null;
try {
  updater = require('./updater.js');
  ({ startServer } = require('../server.js'));
} catch (e) {
  dialog.showErrorBox(APP_TITLE + ' 启动失败', '加载程序模块失败：' + ((e && e.stack) || e));
  app.exit(1);
}

if (applyManifest) {
  // 不抢单实例锁，也换到独立用户数据目录，避免和正常实例/用户数据互相干扰
  app.whenReady().then(() => updater.runApplyUpdate(applyManifest));
} else if (selftestFile) {
  // 更新自检：查一次 GitHub 最新 Release，把结果写到指定文件后退出（不需要窗口）
  app.whenReady().then(async () => {
    let out;
    try {
      out = await updater.checkUpdate();
    } catch (e) {
      out = { ok: false, error: String((e && e.message) || e) };
    }
    try { fs.writeFileSync(selftestFile, JSON.stringify(out, null, 2), 'utf8'); } catch (e) {}
    app.exit(out && out.ok ? 0 : 1);
  });
} else {
  // 单实例：再次双击只唤起已有窗口
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  } else {
    app.on('second-instance', () => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
      }
    });
  }
}

// ---- 桌面快捷方式（Electron 自带 shell.writeShortcutLink，不需要安装器）----
function shortcutMarkerPath() {
  return path.join(app.getPath('userData'), 'shortcut-created.flag');
}

function desktopDir() {
  return process.env.ALW_DESKTOP_DIR || app.getPath('desktop');
}

function createDesktopShortcut(force = false) {
  if (!app.isPackaged) return { ok: false, reason: '开发模式不创建桌面快捷方式' };
  if (process.platform !== 'win32') return { ok: false, reason: '仅支持 Windows' };
  const marker = shortcutMarkerPath();
  if (!force && fs.existsSync(marker)) return { ok: true, skipped: true, path: '' };
  try {
    const lnk = path.join(desktopDir(), 'AI获客工作台.lnk');
    const ok = shell.writeShortcutLink(lnk, 'create', {
      target: process.execPath,
      cwd: path.dirname(process.execPath),
      description: 'AI获客工作台 · 公开信号找企业客户与学员线索',
      icon: process.execPath,
      iconIndex: 0,
    });
    if (!ok) throw new Error('系统未能写入快捷方式');
    fs.mkdirSync(path.dirname(marker), { recursive: true });
    fs.writeFileSync(marker, new Date().toISOString(), 'utf8');
    return { ok: true, skipped: false, path: lnk };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

function registerIpc() {
  ipcMain.handle('wb:getVersion', () => ({
    version: app.getVersion(),
    packaged: app.isPackaged,
    repo: `${updater.REPO_OWNER}/${updater.REPO_NAME}`,
    dataDir: app.getPath('userData'),
    shortcutNotice,
  }));

  ipcMain.handle('wb:createShortcut', () => createDesktopShortcut(true));

  ipcMain.handle('wb:checkUpdate', async () => {
    try {
      return await updater.checkUpdate();
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });

  ipcMain.handle('wb:openExternal', (e, url) => {
    const u = String(url || '');
    if (/^https?:\/\//i.test(u)) shell.openExternal(u);
    return true;
  });

  // 在资源管理器中定位导出文件 / 打开文件夹 / 用默认程序打开文件
  ipcMain.handle('wb:reveal', (e, p) => {
    try {
      const target = path.resolve(String(p || ''));
      if (fs.existsSync(target)) shell.showItemInFolder(target);
      return true;
    } catch (err) { return false; }
  });

  ipcMain.handle('wb:openPath', async (e, p) => {
    try {
      const target = path.resolve(String(p || ''));
      if (!fs.existsSync(target)) return { ok: false, error: '文件不存在' };
      const err = await shell.openPath(target);
      return err ? { ok: false, error: err } : { ok: true };
    } catch (err) { return { ok: false, error: String((err && err.message) || err) }; }
  });

  ipcMain.handle('wb:applyUpdate', async () => {
    try {
      const info = await updater.checkUpdate();
      if (!info.ok) return { ok: false, error: info.error || '检查更新失败' };
      if (!info.available || !info.asset) return { ok: false, error: `已是最新版本（v${info.current}）` };
      const onProgress = (p) => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('wb:updateProgress', p);
      };
      const result = await updater.downloadAndStage(info, onProgress);
      if (result && result.mode === 'app') {
        // 已原地替换 resources/app.asar：重启进程加载新版本
        setTimeout(() => { app.relaunch(); app.exit(0); }, 800);
      } else {
        setTimeout(() => {
          if (httpServer) { try { httpServer.close(); } catch (e) {} }
          app.quit();
        }, 800);
      }
      return { ok: true, version: info.latest, mode: result && result.mode };
    } catch (e) {
      updater.note('applyUpdate failed: ' + ((e && e.stack) || e));
      return { ok: false, error: String((e && e.message) || e) };
    }
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1060,
    minHeight: 680,
    title: APP_TITLE,
    backgroundColor: '#f4f2ec',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });

  if (process.env.ALW_HIDE_WINDOW !== '1') mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.loadURL(serverUrl);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  // 常用键：Ctrl+R / F5 刷新，F12 开发者工具
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const key = String(input.key).toLowerCase();
    if (key === 'f12') {
      mainWindow.webContents.toggleDevTools();
      event.preventDefault();
    } else if ((input.control && key === 'r') || key === 'f5') {
      mainWindow.webContents.reload();
      event.preventDefault();
    }
  });

  mainWindow.on('closed', () => { mainWindow = null; });
}

if (!applyManifest && !selftestFile) {
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    updater.cleanupStale();
    registerIpc();
    try {
      const sc = createDesktopShortcut(false);
      if (sc && sc.ok && !sc.skipped && sc.path) shortcutNotice = sc.path;
    } catch (e) { /* 创建快捷方式失败不影响启动 */ }
    try {
      const started = await startServer({ port: APP_PORT, host: '127.0.0.1' });
      httpServer = started.server;
      serverUrl = started.url;
    } catch (err) {
      const busy = err && err.code === 'EADDRINUSE';
      dialog.showErrorBox(APP_TITLE + ' 启动失败', busy
        ? `本机端口 ${APP_PORT} 被其他程序占用，无法启动。\n请关闭占用该端口的程序后再打开。`
        : String((err && err.message) || err));
      app.quit();
      return;
    }
    createWindow();
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && serverUrl) createWindow();
  });

  app.on('window-all-closed', () => {
    if (httpServer) {
      try { httpServer.close(); } catch (e) {}
      httpServer = null;
    }
    if (process.platform !== 'darwin') app.quit();
  });
}
