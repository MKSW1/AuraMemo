/* ==========================================================================
   AuraMemo · qq-login-bridge.mjs
   QQ 音乐网页登录桥：
   - 由 AuraMemo 本地服务按需启动一个独立的 Chrome/Edge 应用窗口
   - 用户在窗口内登录 y.qq.com，Cookie 留在本机浏览器配置目录
   - 通过 Chrome DevTools Protocol 每 2 秒读取 Cookie，自动同步给 3300 的 QQMusicApi
   - 不把 Cookie 返回给前端，也不写入日志
   ========================================================================== */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const SERVER_DIR = path.dirname(__filename);
const ROOT = path.resolve(SERVER_DIR, '..');
const QQ_DIR = path.join(ROOT, 'QQMusicApi');
const PROFILE_DIR = path.join(ROOT, 'database', 'qq-browser-profile');
const API_BASE = (process.env.QQ_API_BASE || 'http://127.0.0.1:3300').replace(/\/+$/, '');
const DEBUG_PORT = Number(process.env.QQ_BROWSER_PORT || 9333);
const TEST_MID = '0039MnYb0qxYhV';
const LOGIN_URL = 'https://y.qq.com/';
const WINDOW_WIDTH = 1060;
const WINDOW_HEIGHT = 900;
const POWERSHELL = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const WINDOW_HELPER = path.join(SERVER_DIR, 'qq-window.ps1');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const state = {
  browser: 'stopped',          // stopped | starting | open | closed
  phase: 'idle',               // idle | launching | waiting-login | syncing | ready | auth-failed | account-mismatch | api-offline | closed
  message: 'QQ 音乐登录窗口未打开',
  detail: '',
  loggedIn: false,
  accountMatched: false,
  cookieUpdatedAt: 0,
  lastSyncAt: 0,
  lastCheckAt: 0,
  lastProbeAt: 0,
  lastRefreshAt: 0,
  probeFailures: 0,
  browserPid: 0,
  targetId: '',
  windowVisible: false,
  windowFocused: false,
  windowHwnd: 0,
  sessionId: 0,
  apiBase: API_BASE,
  profileDir: PROFILE_DIR
};

let child = null;
let cdp = null;
let pollTimer = null;
let watchTimer = null;
let polling = false;
let ignoreAttach = false;
let lastFingerprint = '';

function chromePath() {
  const env = process.env;
  const pf = env.ProgramFiles || 'C:\\Program Files';
  const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const local = env.LOCALAPPDATA || '';
  const list = [
    env.CHROME_PATH,
    path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
  ].filter(Boolean);
  return list.find((p) => {
    try { return fs.statSync(p).isFile(); } catch (e) { return false; }
  }) || '';
}

function targetUin() {
  try {
    const source = fs.readFileSync(path.join(QQ_DIR, 'bin', 'config.js'), 'utf8');
    const match = source.match(/qq\s*:\s*['"]([^'"]+)['"]/);
    return match ? String(match[1]).replace(/\D/g, '') : '';
  } catch (e) { return ''; }
}

function fetchJson(url, timeout = 1800) {
  return fetch(url, { signal: AbortSignal.timeout(timeout) })
    .then(async (res) => {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    });
}

async function debugAlive() {
  try {
    const data = await fetchJson(`http://127.0.0.1:${DEBUG_PORT}/json/version`, 1600);
    return !!data.webSocketDebuggerUrl;
  } catch (e) { return false; }
}

async function waitForDebugDown(timeout = 4000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (!(await debugAlive())) return true;
    await sleep(200);
  }
  return false;
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(String(ev.data)); } catch (e) { return; }
      if (!msg.id || !this.pending.has(msg.id)) return;
      const item = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      clearTimeout(item.timer);
      if (msg.error) item.reject(new Error(msg.error.message || 'CDP 调用失败'));
      else item.resolve(msg.result || {});
    });
    ws.addEventListener('close', () => {
      this.pending.forEach((item) => {
        clearTimeout(item.timer);
        item.reject(new Error('QQ 浏览器已关闭'));
      });
      this.pending.clear();
    });
  }

  static connect(url) {
    return new Promise((resolve, reject) => {
      let ws;
      try { ws = new WebSocket(url); }
      catch (e) { reject(e); return; }
      const timer = setTimeout(() => {
        try { ws.close(); } catch (e) { }
        reject(new Error('连接 QQ 浏览器调试端口超时'));
      }, 8000);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve(new Cdp(ws));
      }, { once: true });
      ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('连接 QQ 浏览器调试端口失败'));
      }, { once: true });
    });
  }

  send(method, params = {}, timeout = 8000) {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== 1) {
        reject(new Error('QQ 浏览器调试连接不可用'));
        return;
      }
      const id = ++this.seq;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('CDP 调用超时 · ' + method));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e);
      }
    });
  }

  close() {
    try { this.ws.close(); } catch (e) { }
  }
}

function runWindowHelper(args, timeout = 7000) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') { resolve({ ok: false, reason: 'unsupported' }); return; }
    let ps;
    try {
      ps = spawn(POWERSHELL, [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', WINDOW_HELPER, ...args
      ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (e) {
      resolve({ ok: false, reason: e.message || 'spawn-failed' });
      return;
    }
    let out = '';
    let err = '';
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      try { ps.kill(); } catch (e) { }
      finish({ ok: false, reason: 'timeout' });
    }, timeout);
    ps.stdout.on('data', (chunk) => { out += String(chunk); });
    ps.stderr.on('data', (chunk) => { err += String(chunk); });
    ps.on('error', (e) => finish({ ok: false, reason: e.message || 'spawn-failed' }));
    ps.on('close', (code) => {
      const text = out.trim();
      if (!text) { finish({ ok: false, reason: err.trim() || ('exit ' + code) }); return; }
      try { finish(JSON.parse(text)); }
      catch (e) { finish({ ok: false, reason: text.slice(0, 300) }); }
    });
  });
}

async function focusBrowserWindow(pid) {
  const result = await runWindowHelper(['-Mode', 'focus', '-TargetPid', String(Number(pid) || 0)], 9000);
  if (result && result.ok) {
    state.windowVisible = !!result.visible;
    state.windowFocused = !!result.foreground;
    state.windowHwnd = Number(result.hwnd) || 0;
    state.browserPid = Number(result.pid) || state.browserPid;
    state.sessionId = Number(result.sessionId) || state.sessionId;
  } else {
    state.windowVisible = false;
    state.windowFocused = false;
  }
  return result;
}

async function currentServerSession() {
  if (state.sessionId) return state.sessionId;
  const result = await runWindowHelper(['-Mode', 'server'], 5000);
  if (result && result.ok) state.sessionId = Number(result.sessionId) || 0;
  return state.sessionId;
}

async function clientSession(remotePort, localPort) {
  if (process.platform !== 'win32') return { ok: false, reason: 'unsupported' };
  return runWindowHelper([
    '-Mode', 'session',
    '-LocalPort', String(Number(remotePort) || 0),
    '-RemotePort', String(Number(localPort) || 0)
  ], 5000);
}

async function browserPidFromPort() {
  const result = await runWindowHelper(['-Mode', 'port', '-Port', String(DEBUG_PORT)], 5000);
  return result && result.ok ? Number(result.pid) || 0 : 0;
}

async function cdpAlive() {
  if (!cdp) return false;
  if (!(await debugAlive())) return false;
  try {
    await cdp.send('Runtime.evaluate', { expression: '1+1', returnByValue: true }, 1800);
    return true;
  } catch (e) {
    return false;
  }
}

function resetState(message, detail) {
  stopPolling();
  if (cdp) {
    try { cdp.close(); } catch (e) { }
    cdp = null;
  }
  state.browser = 'closed';
  state.phase = 'closed';
  state.loggedIn = false;
  state.targetId = '';
  state.browserPid = 0;
  state.windowVisible = false;
  state.windowFocused = false;
  state.windowHwnd = 0;
  state.message = message || 'QQ 音乐登录窗口已关闭';
  state.detail = detail || '';
}

async function ensureWindowSize(targetId) {
  try {
    const info = await cdp.send('Browser.getWindowForTarget', { targetId }, 3000);
    const bounds = info.bounds || {};
    const width = Number(bounds.width || 0);
    const height = Number(bounds.height || 0);
    const offscreen = Number(bounds.left || 0) < -80 ||
      Number(bounds.top || 0) < -40 ||
      Number(bounds.left || 0) > 3000 ||
      Number(bounds.top || 0) > 2000;
    const needsNormal = bounds.windowState && bounds.windowState !== 'normal';
    const needsResize = width < 720 || height < 620 || width > 1400 || height > 1050;
    if (needsNormal || needsResize || offscreen) {
      await cdp.send('Browser.setWindowBounds', { windowId: info.windowId, bounds: { windowState: 'normal' } }, 3000);
      await cdp.send('Browser.setWindowBounds', {
        windowId: info.windowId,
        bounds: { left: 80, top: 50, width: WINDOW_WIDTH, height: WINDOW_HEIGHT }
      }, 3000);
      return true;
    }
  } catch (e) { }
  return false;
}

async function attach(focus = true) {
  const targets = await fetchJson(`http://127.0.0.1:${DEBUG_PORT}/json/list`, 2200);
  const pages = (Array.isArray(targets) ? targets : []).filter((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  const page = pages.find((t) => /y\.qq\.com/i.test(t.url || '')) || pages[0];
  if (!page) throw new Error('没有找到 QQ 音乐浏览器页面');

  if (cdp) { try { cdp.close(); } catch (e) { } }
  cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Network.enable', {}, 5000).catch(() => { });
  await ensureWindowSize(page.id);
  if (focus) await cdp.send('Page.bringToFront', {}, 5000).catch(() => { });
  if (!/y\.qq\.com/i.test(page.url || '')) {
    await cdp.send('Page.navigate', { url: LOGIN_URL }, 6000).catch(() => { });
  }
  state.browser = 'open';
  state.targetId = page.id || '';
  state.browserPid = (child && child.pid) ? child.pid : (await browserPidFromPort() || state.browserPid);
  state.sessionId = (await currentServerSession()) || state.sessionId;
  if (focus) await focusBrowserWindow(state.browserPid);
  if (state.phase === 'idle' || state.phase === 'closed' || state.phase === 'launching') {
    state.phase = 'waiting-login';
    state.message = '请在 QQ 音乐窗口完成登录';
    state.detail = '登录成功后会实时读取 Cookie，无需手动复制。';
  }
  startPolling();
  await poll(true).catch(() => { });
}

async function launch() {
  const exe = chromePath();
  if (!exe) throw new Error('没有找到 Chrome / Edge，请安装 Chrome 或设置 CHROME_PATH');
  ignoreAttach = false;
  fs.mkdirSync(PROFILE_DIR, { recursive: true });
  state.browser = 'starting';
  state.phase = 'launching';
  state.message = '正在启动 QQ 音乐登录窗口…';
  state.detail = '';

  const args = [
    `--user-data-dir=${PROFILE_DIR}`,
    `--remote-debugging-port=${DEBUG_PORT}`,
    '--remote-allow-origins=*',
    '--no-first-run',
    '--no-default-browser-check',
    `--window-size=${WINDOW_WIDTH},${WINDOW_HEIGHT}`,
    `--app=${LOGIN_URL}`
  ];
  const proc = spawn(exe, args, {
    detached: true,
    stdio: 'ignore'
  });
  proc.on('error', (err) => {
    state.phase = 'auth-failed';
    state.message = 'QQ 浏览器启动失败';
    state.detail = err.message || '';
  });
  proc.unref();
  child = proc;
  state.browserPid = proc.pid || 0;

  let ok = false;
  for (let i = 0; i < 36; i++) {
    if (await debugAlive()) { ok = true; break; }
    await sleep(500);
  }
  if (!ok) {
    try { proc.kill(); } catch (e) { }
    await waitForDebugDown(2500);
    state.browser = 'closed';
    state.phase = 'auth-failed';
    state.message = 'QQ 浏览器启动失败';
    state.detail = '调试端口未就绪，请检查是否已有 Chrome 进程占用了配置目录';
    throw new Error('QQ 浏览器启动超时，请检查是否已有 Chrome 进程占用了配置目录');
  }
  await attach(true);
  let focused = null;
  for (let i = 0; i < 3; i++) {
    focused = await focusBrowserWindow(state.browserPid);
    if (focused && focused.ok && focused.visible) break;
    await sleep(400);
  }
  if (!focused || !focused.ok || !focused.visible) {
    try { await cdp.send('Browser.close', {}, 2000); } catch (e) { }
    try { proc.kill(); } catch (e) { }
    resetState('QQ 音乐登录窗口未能显示', '浏览器已启动，但没有找到可见窗口；请重试或检查是否有其他 Chrome 进程占用登录配置目录。');
    throw new Error('QQ 音乐登录窗口未能显示');
  }
  return publicStatus();
}

function startPolling() {
  if (pollTimer) return;
  pollTimer = setInterval(() => { poll(false).catch(() => { }); }, 2000);
  if (pollTimer.unref) pollTimer.unref();
}

function stopPolling() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
}

function isQQDomain(domain) {
  const host = String(domain || '').replace(/^\./, '').toLowerCase();
  return host === 'qq.com' || host.endsWith('.qq.com');
}

function skipCookie(name) {
  return /^(_ga|_gid|_gat|_ga_.*|_gcl|_gcl_au|pgv_pvid|ts_uid|ts_last|ts_refer|ts_rc)$/i.test(name || '');
}

function cookieScore(cookie) {
  const domain = String(cookie.domain || '');
  return (domain.startsWith('.') ? 0 : 100) + domain.length + String(cookie.path || '').length;
}

function buildCookie(cookies) {
  const byName = new Map();
  (cookies || []).forEach((cookie) => {
    if (!cookie || !cookie.name || cookie.value == null) return;
    if (!isQQDomain(cookie.domain) || skipCookie(cookie.name)) return;
    const prev = byName.get(cookie.name);
    if (!prev || cookieScore(cookie) > cookieScore(prev)) byName.set(cookie.name, cookie);
  });
  const list = Array.from(byName.values()).sort((a, b) => a.name.localeCompare(b.name));
  const value = list.map((cookie) => `${cookie.name}=${cookie.value}`).join('; ');
  const uin = String(
    (byName.get('uin') && byName.get('uin').value) ||
    (byName.get('wxuin') && byName.get('wxuin').value) ||
    ''
  ).replace(/\D/g, '');
  const hasKey = ['qqmusic_key', 'qm_keyst', 'music_key'].some((name) => {
    const cookie = byName.get(name);
    return !!(cookie && cookie.value);
  });
  return { value, uin, hasKey, count: list.length };
}

async function probePlayable() {
  let data;
  try {
    const res = await fetch(`${API_BASE}/song/urls?id=${TEST_MID}`, { signal: AbortSignal.timeout(8000) });
    data = await res.json();
  } catch (e) {
    state.phase = 'api-offline';
    state.loggedIn = false;
    state.message = 'QQMusicApi 的 3300 服务不可用';
    state.detail = e.message || '';
    return false;
  }
  const root = data && data.data;
  let url = '';
  if (typeof root === 'string') url = root;
  else if (Array.isArray(root)) {
    const first = root[0];
    url = typeof first === 'string' ? first : (first && (first.url || first.playUrl)) || '';
  } else if (root && typeof root === 'object') {
    const direct = root[TEST_MID] || root.url || root.playUrl;
    if (typeof direct === 'string') url = direct;
    else if (direct && typeof direct === 'object') url = direct.url || direct.playUrl || '';
  }
  const ok = !!(data && data.result === 100 && typeof url === 'string' && /^https?:/i.test(url));
  state.lastProbeAt = Date.now();
  if (ok) {
    state.probeFailures = 0;
    state.phase = 'ready';
    state.loggedIn = true;
    state.message = 'QQ 音乐已连接，播放地址可用';
    state.detail = '';
  } else {
    state.probeFailures += 1;
    /* 偶发网络抖动不立刻翻成失效；连续两次失败才认为登录态有问题。 */
    if (state.probeFailures >= 2) {
      state.phase = 'auth-failed';
      state.loggedIn = false;
      state.message = 'Cookie 已同步，但取播放地址失败';
      state.detail = (data && (data.errMsg || data.message)) || '请重新登录 QQ 音乐';
    }
  }
  return ok;
}

async function syncCookie(cookieValue, fingerprint) {
  state.phase = 'syncing';
  state.message = '已读取到 QQ Cookie，正在同步…';
  state.detail = '';
  try {
    const res = await fetch(`${API_BASE}/user/setCookie`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: cookieValue }),
      signal: AbortSignal.timeout(8000)
    });
    const data = await res.json();
    if (!res.ok || !data || data.result !== 100) {
      throw new Error((data && (data.errMsg || data.message)) || ('HTTP ' + res.status));
    }
    lastFingerprint = fingerprint;
    state.lastSyncAt = Date.now();
    state.cookieUpdatedAt = Date.now();
    state.probeFailures = 0;
    await sleep(180);
    const ok = await probePlayable();
    if (!ok && state.phase === 'syncing') {
      state.phase = 'auth-failed';
      state.loggedIn = false;
      state.message = 'Cookie 已同步，但取播放地址失败';
    }
    return ok;
  } catch (e) {
    state.phase = 'api-offline';
    state.loggedIn = false;
    state.message = 'Cookie 同步到 3300 失败';
    state.detail = e.message || '';
    return false;
  }
}

async function poll(force) {
  if (polling) return;
  if (!cdp) return;
  polling = true;
  try {
    const result = await cdp.send('Network.getAllCookies', {}, 6000);
    const built = buildCookie(result.cookies || []);
    state.lastCheckAt = Date.now();
    state.accountMatched = false;

    if (!built.hasKey || !built.uin) {
      state.phase = 'waiting-login';
      state.loggedIn = false;
      state.message = '请在 QQ 音乐窗口完成登录';
      state.detail = '登录成功后会实时读取 Cookie，无需手动复制。';
      return;
    }

    const target = targetUin();
    state.accountMatched = !target || built.uin === target;
    if (!state.accountMatched) {
      state.phase = 'account-mismatch';
      state.loggedIn = false;
      state.message = '登录的 QQ 与 3300 当前配置的账号不一致';
      state.detail = '请退出当前 QQ 音乐账号，换用 QQMusicApi/bin/config.js 中配置的 QQ 登录。';
      return;
    }

    const fingerprint = crypto.createHash('sha256').update(built.value).digest('hex');
    state.cookieUpdatedAt = state.cookieUpdatedAt || Date.now();
    if (!force && fingerprint === lastFingerprint) {
      /* Cookie 指纹没变时也要定期探活：QQ 侧可能已经让登录态失效，
         而浏览器里的字符串不会变化。每分钟最多一次，避免频繁打账号。 */
      if (state.phase === 'ready') {
        if (Date.now() - state.lastProbeAt > 60000) await probePlayable();
        return;
      }
      if (state.phase === 'auth-failed') {
        if (Date.now() - state.lastProbeAt > 60000) await probePlayable();
        /* 仍取不到播放地址时，轻量刷新一次 y.qq.com，让页面自己轮换
           qqmusic_key/qm_keyst；5 分钟内最多一次。 */
        if (state.phase === 'auth-failed' && Date.now() - state.lastRefreshAt > 300000) {
          state.lastRefreshAt = Date.now();
          state.phase = 'syncing';
          state.message = '正在刷新 QQ 音乐登录态…';
          await cdp.send('Page.reload', {}, 5000).catch(() => { });
          await sleep(2500);
          if (state.phase === 'syncing') state.phase = 'auth-failed';
        }
        return;
      }
      if (state.phase === 'syncing') return;
      if (state.phase === 'api-offline') {
        if (Date.now() - state.lastSyncAt > 30000) await syncCookie(built.value, fingerprint);
        return;
      }
    }
    await syncCookie(built.value, fingerprint);
  } catch (e) {
    const text = String(e.message || '');
    if (/关闭|不可用|超时|失败|断|closed|disconnect/i.test(text)) {
      const alive = await debugAlive().catch(() => false);
      if (!alive) {
        resetState(
          'QQ 音乐登录窗口已关闭',
          '点击“打开登录窗口”可以重新打开，已登录的 Cookie 会保留。'
        );
      }
    }
  } finally {
    polling = false;
  }
}

function publicStatus() {
  return {
    ok: true,
    browser: state.browser,
    phase: state.phase,
    message: state.message,
    detail: state.detail,
    loggedIn: !!state.loggedIn,
    accountMatched: !!state.accountMatched,
    cookieUpdatedAt: state.cookieUpdatedAt,
    lastSyncAt: state.lastSyncAt,
    lastCheckAt: state.lastCheckAt,
    lastProbeAt: state.lastProbeAt,
    lastRefreshAt: state.lastRefreshAt,
    browserPid: state.browserPid,
    windowVisible: !!state.windowVisible,
    windowFocused: !!state.windowFocused,
    windowHwnd: state.windowHwnd,
    sessionId: state.sessionId,
    apiBase: state.apiBase,
    profileDir: state.profileDir
  };
}

async function open(options = {}) {
  ignoreAttach = false;
  const targetSession = Number(options.clientSession && options.clientSession.sessionId) || 0;
  const ownSession = await currentServerSession();
  if (targetSession && ownSession && targetSession !== ownSession) {
    if (cdp || state.browser === 'open') {
      await close().catch(() => { });
    }
    state.browser = 'closed';
    state.phase = 'session-mismatch';
    state.message = '登录窗口无法跨 Windows 会话显示';
    state.detail = `当前页面在 Windows 会话 ${targetSession}，本地服务在会话 ${ownSession}。请关闭旧服务，在当前桌面双击 restart-auramemo.cmd（或重新 npm start）后再试。`;
    state.windowVisible = false;
    state.windowFocused = false;
    state.sessionId = ownSession;
    return publicStatus();
  }

  if (cdp && state.browser === 'open') {
    if (await cdpAlive()) {
      await ensureWindowSize(state.targetId);
      const focused = await focusBrowserWindow(state.browserPid);
      if (focused && focused.ok && focused.visible) {
        await poll(true).catch(() => { });
        return publicStatus();
      }
    }
    /* 调试连接还在但窗口已经不可见/被关闭：先彻底收掉旧实例，再重新拉起。 */
    await close().catch(() => { });
    return launch();
  }

  if (await debugAlive()) {
    try {
      await attach(true);
      const focused = await focusBrowserWindow(state.browserPid);
      if (focused && focused.ok && focused.visible) return publicStatus();
    } catch (e) { }
    await close().catch(() => { });
    return launch();
  }

  return launch();
}

async function sync(options = {}) {
  const targetSession = Number(options.clientSession && options.clientSession.sessionId) || 0;
  const ownSession = await currentServerSession();
  if (targetSession && ownSession && targetSession !== ownSession) {
    if (cdp || state.browser === 'open') {
      await close().catch(() => { });
    }
    state.browser = 'closed';
    state.phase = 'session-mismatch';
    state.message = '登录窗口无法跨 Windows 会话显示';
    state.detail = `当前页面在 Windows 会话 ${targetSession}，本地服务在会话 ${ownSession}。请关闭旧服务，在当前桌面双击 restart-auramemo.cmd（或重新 npm start）后再试。`;
    state.windowVisible = false;
    state.windowFocused = false;
    state.sessionId = ownSession;
    return publicStatus();
  }
  if (!cdp || !(await cdpAlive())) {
    if (!(await debugAlive())) {
      return open(options);
    }
    await attach(true);
  }
  lastFingerprint = '';
  await poll(true);
  return publicStatus();
}

async function close() {
  ignoreAttach = true;
  stopPolling();
  if (cdp) {
    try { await cdp.send('Browser.close', {}, 3000); } catch (e) { }
    try { cdp.close(); } catch (e) { }
    cdp = null;
  }
  if (child && child.pid) {
    try { process.kill(child.pid); } catch (e) { }
  }
  child = null;
  await waitForDebugDown(4000);
  state.browser = 'closed';
  state.phase = 'closed';
  state.loggedIn = false;
  state.targetId = '';
  state.browserPid = 0;
  state.windowVisible = false;
  state.windowFocused = false;
  state.windowHwnd = 0;
  state.message = 'QQ 音乐登录窗口已关闭';
  state.detail = '';
  return publicStatus();
}

async function inspect() {
  if (cdp && !(await cdpAlive())) {
    resetState(
      'QQ 音乐登录窗口已关闭',
      '点击“打开登录窗口”可以重新打开，已登录的 Cookie 会保留。'
    );
  }
  if (!cdp && !ignoreAttach && await debugAlive()) {
    try {
      /* 只是查看状态，不抢焦点；焦点只在管理员点“打开窗口”时给。 */
      await attach(false);
    } catch (e) { }
  }
  return publicStatus();
}

async function watchTick() {
  if (ignoreAttach) return;
  if (!cdp) {
    if (await debugAlive()) {
      try { await attach(false); } catch (e) { }
    }
    return;
  }
  if (!(await cdpAlive())) {
    resetState(
      'QQ 音乐登录窗口已关闭',
      '点击“打开登录窗口”可以重新打开，已登录的 Cookie 会保留。'
    );
    return;
  }
  if (state.browser === 'open') startPolling();
}

/* 服务端常驻看门狗：服务启动后不依赖任何前端访问，也会 attach 已打开的
   QQ 音乐窗口并持续轮询 Cookie；窗口关掉则静默等待下次管理员打开。 */
function watch() {
  if (watchTimer) return;
  watchTick().catch(() => { });
  watchTimer = setInterval(() => { watchTick().catch(() => { }); }, 15000);
  if (watchTimer.unref) watchTimer.unref();
  return publicStatus();
}

export default {
  status: inspect,
  open,
  sync,
  close,
  watch,
  clientSession,
  serverSession: currentServerSession,
  _state: state
};
