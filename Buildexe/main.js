/* ============================================================
   AuraMemo Desktop · Electron 主进程
   无系统标题栏；窗口按钮、拖拽区、圆角与液态玻璃由 preload 注入。
   ============================================================ */
'use strict';

const { app, BrowserWindow, Menu, ipcMain, shell, session, screen } = require('electron');
const path = require('node:path');

const APP_URL = (process.env.AURA_APP_URL || 'https://media.hc833a1c8.nyat.app:14791/').replace(/\/+$/, '') + '/';
const APP_ORIGIN = (() => { try { return new URL(APP_URL).origin; } catch (e) { return ''; } })();
const IS_DEV = !app.isPackaged;

let mainWindow = null;
let quitting = false;

/* 开关必须早于 ready：否则 Chromium 已经初始化，autoplay / occlusion 设置不生效。 */
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

function isAppUrl(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol === 'file:') return true;
    return !!APP_ORIGIN && u.origin === APP_ORIGIN;
  } catch (e) {
    return false;
  }
}

function appState(win) {
  return {
    maximized: !!(win && !win.isDestroyed() && win.__adcMaximized),
    fullScreen: !!(win && !win.isDestroyed() && win.isFullScreen()),
    platform: process.platform
  };
}

/* Windows 的透明无边框窗口不会被 Chromium 识别为原生最大化，
   这里用工作区边界实现“逻辑最大化”，保证自绘按钮始终可用。 */
function toggleWindowMaximize(win) {
  if (!win || win.isDestroyed()) return;
  if (win.__adcMaximized) {
    if (win.__adcRestoreBounds) {
      win.setBounds(win.__adcRestoreBounds);
    } else {
      win.unmaximize();
    }
    win.__adcMaximized = false;
  } else {
    win.__adcRestoreBounds = win.getBounds();
    const area = screen.getDisplayMatching(win.getBounds()).workArea;
    win.setBounds({ x: area.x, y: area.y, width: area.width, height: area.height });
    win.__adcMaximized = true;
  }
  sendState(win);
}

function sendState(win) {
  if (!win || win.isDestroyed()) return;
  try { win.webContents.send('desktop:state', appState(win)); } catch (e) { }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 760,
    minHeight: 560,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    roundedCorners: false,
    thickFrame: true,
    resizable: true,
    maximizable: true,
    minimizable: true,
    closable: true,
    title: 'AuraMemo 声迹',
    icon: path.join(__dirname, 'build', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webviewTag: false,
      spellcheck: false,
      backgroundThrottling: false
    }
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.setAutoHideMenuBar(true);
  Menu.setApplicationMenu(null);

  /* 首屏先显示本地启动页，避免等待远端站点时出现空白窗口。 */
  mainWindow.loadFile(path.join(__dirname, 'splash.html'));

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    mainWindow.focus();
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.loadURL(APP_URL).catch(() => loadOffline());
      }
    }, 520);
  });

  mainWindow.webContents.on('did-finish-load', () => {
    sendState(mainWindow);
  });

  mainWindow.webContents.on('did-fail-load', (event, code, description, validatedURL, isMainFrame) => {
    if (!isMainFrame) return;
    if (!validatedURL || validatedURL.startsWith('file:')) return;
    if (code === -3) return; // aborted，通常是主动跳转
    loadOffline();
  });

  mainWindow.on('maximize', () => {
    mainWindow.__adcMaximized = true;
    sendState(mainWindow);
  });
  mainWindow.on('unmaximize', () => {
    mainWindow.__adcMaximized = false;
    sendState(mainWindow);
  });
  mainWindow.on('enter-full-screen', () => sendState(mainWindow));
  mainWindow.on('leave-full-screen', () => sendState(mainWindow));
  mainWindow.on('restore', () => sendState(mainWindow));
  mainWindow.on('focus', () => sendState(mainWindow));

  mainWindow.on('close', (e) => {
    if (quitting) return;
    /* 关闭按钮走正常退出；保留音乐进程不在后台滞留。 */
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url) && isAppUrl(url)) {
      return { action: 'allow', overrideBrowserWindowOptions: { frame: false, transparent: true, backgroundColor: '#00000000' } };
    }
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!isAppUrl(url)) {
      event.preventDefault();
      if (/^https?:/i.test(url)) shell.openExternal(url);
    }
  });

  mainWindow.webContents.on('will-attach-webview', (event) => event.preventDefault());

  if (IS_DEV) {
    mainWindow.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'F12') {
        mainWindow.webContents.toggleDevTools();
        event.preventDefault();
      }
    });
  }
}

function loadOffline() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.loadFile(path.join(__dirname, 'offline.html')).catch(() => { });
}

function registerIpc() {
  const MIN_W = 760;
  const MIN_H = 560;
  const resizeSessions = new Map();

  ipcMain.on('desktop:resize-start', (event, payload) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed() || win.__adcMaximized) return;
    const edge = String((payload && payload.edge) || '');
    if (!/^(n|s|e|w|ne|nw|se|sw)$/.test(edge)) return;
    resizeSessions.set(win.id, {
      edge,
      pointerX: Number(payload.x) || 0,
      pointerY: Number(payload.y) || 0,
      bounds: win.getBounds()
    });
  });

  ipcMain.on('desktop:resize-move', (event, payload) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return;
    const s = resizeSessions.get(win.id);
    if (!s) return;
    const dx = (Number(payload && payload.x) || 0) - s.pointerX;
    const dy = (Number(payload && payload.y) || 0) - s.pointerY;
    let { x, y, width, height } = s.bounds;
    const right = x + width;
    const bottom = y + height;

    if (s.edge.includes('e')) width = s.bounds.width + dx;
    if (s.edge.includes('s')) height = s.bounds.height + dy;
    if (s.edge.includes('w')) {
      width = s.bounds.width - dx;
      x = s.bounds.x + dx;
    }
    if (s.edge.includes('n')) {
      height = s.bounds.height - dy;
      y = s.bounds.y + dy;
    }

    if (width < MIN_W) {
      if (s.edge.includes('w')) x = right - MIN_W;
      width = MIN_W;
    }
    if (height < MIN_H) {
      if (s.edge.includes('n')) y = bottom - MIN_H;
      height = MIN_H;
    }

    win.setBounds({
      x: Math.round(x),
      y: Math.round(y),
      width: Math.round(width),
      height: Math.round(height)
    });
  });

  ipcMain.on('desktop:resize-end', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return;
    resizeSessions.delete(win.id);
  });

  ipcMain.on('desktop:minimize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && !win.isDestroyed()) win.minimize();
  });

  ipcMain.on('desktop:toggle-maximize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    toggleWindowMaximize(win);
  });

  ipcMain.on('desktop:close', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && !win.isDestroyed()) win.close();
  });

  ipcMain.handle('desktop:state', (event) => {
    return appState(BrowserWindow.fromWebContents(event.sender));
  });

  ipcMain.handle('desktop:info', () => ({
    version: app.getVersion(),
    url: APP_URL,
    packaged: app.isPackaged
  }));

  ipcMain.on('desktop:reload', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && !win.isDestroyed()) win.loadURL(APP_URL).catch(() => loadOffline());
  });

  ipcMain.on('desktop:open-external', (event, url) => {
    if (/^https?:/i.test(String(url || ''))) shell.openExternal(url);
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    app.setAppUserModelId('com.auramemo.desktop');

    session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
      const allowed = new Set([
        'clipboard-read',
        'clipboard-sanitized-write',
        'media',
        'notifications',
        'fullscreen'
      ]);
      callback(allowed.has(permission));
    });

    registerIpc();
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('before-quit', () => { quitting = true; });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
