/* ==========================================================================
   AuraMemo · aura-qq-login.js
   QQ 音乐网页登录桥的前端状态层：
   - 打开本机微型浏览器窗口（服务端 /api/qq/login/open）
   - 轮询登录状态；Cookie 不经过前端，也不会出现在 DOM
   - 登录页、播放器顶栏和全局搜索共用同一套状态
   ========================================================================== */
(function (A) {
  'use strict';

  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => Array.from((el || document).querySelectorAll(s));
  const API = '/api/qq/login';
  let last = null;
  let busy = false;
  const prompted = new Set();

  function toast(msg) {
    if (A.ui && A.ui.toast) A.ui.toast(msg);
  }

  function canManage(status) {
    const s = status || last;
    return !!(s && s.canManage);
  }

  function manageHint() {
    toast('QQ 音乐由管理员统一接入，所有用户共享曲库，无需单独登录');
  }

  async function request(path, options) {
    const res = await fetch(API + path, Object.assign({
      credentials: 'same-origin',
      cache: 'no-store'
    }, options || {}));
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      const error = new Error(data.message || ('HTTP ' + res.status));
      error.status = res.status;
      error.data = data;
      throw error;
    }
    return data;
  }

  function label(status) {
    if (!status) return '检查中…';
    if (status.loggedIn) return '已连接 · 曲库可用';
    if (status.phase === 'session-mismatch') return '服务在另一个 Windows 会话';
    if (status.phase === 'session-unknown') return '无法确认 Windows 会话';
    if (status.browser === 'open' && status.windowVisible === false) return '窗口未显示';
    if (status.phase === 'waiting-login') return '窗口已打开 · 等待登录';
    if (status.phase === 'syncing') return '正在同步 Cookie…';
    if (status.phase === 'account-mismatch') return 'QQ 账号不一致';
    if (status.phase === 'auth-failed') return 'Cookie 已同步 · 取址失败';
    if (status.phase === 'api-offline') return '3300 未运行';
    if (status.browser === 'starting') return '正在启动窗口…';
    if (status.browser === 'open') return '窗口已打开';
    if (status.phase === 'closed') return '窗口已关闭';
    return '未连接';
  }

  function chipLabel(status) {
    if (!status) return 'QQ 音乐 · 检查中';
    if (status.loggedIn) return 'QQ 音乐 · 已连接';
    if (status.phase === 'session-mismatch') return 'QQ 音乐 · 会话不符';
    if (status.phase === 'session-unknown') return 'QQ 音乐 · 会话未知';
    if (status.browser === 'open' && status.windowVisible === false) return 'QQ 音乐 · 窗口未显示';
    if (status.phase === 'waiting-login') return 'QQ 音乐 · 待登录';
    if (status.phase === 'syncing') return 'QQ 音乐 · 同步中';
    if (status.phase === 'account-mismatch') return 'QQ 音乐 · 账号不符';
    if (status.phase === 'auth-failed') return 'QQ 音乐 · 登录失效';
    if (status.phase === 'api-offline') return 'QQ 音乐 · 3300 离线';
    if (status.browser === 'starting') return 'QQ 音乐 · 启动中';
    if (status.browser === 'open') return 'QQ 音乐 · 待登录';
    if (status.phase === 'closed') return 'QQ 音乐 · 未连接';
    return 'QQ 音乐 · 未连接';
  }

  function detail(status) {
    if (!status) return '正在检查本机 QQ 登录桥…';
    const base = status.message || label(status);
    return status.detail ? base + ' · ' + status.detail : base;
  }

  function apply(nodes, status) {
    nodes = nodes || {};
    const prev = last;
    last = status;
    nodes.state = status;
    const manage = !!status.canManage;
    if (nodes.panel) nodes.panel.hidden = !manage;
    /* 普通用户不暴露任何“接入/配置 QQ 音乐”的入口：只保留共享曲库说明。
       管理员仍能看到登录桥、昵称入口和 API Base 配置。 */
    $$('.qq-local-card, .login-api').forEach(el => { el.hidden = !manage; });
    const sharedNote = document.querySelector('#qqSharedNote');
    if (sharedNote) sharedNote.hidden = manage;
    if (nodes.status) {
      nodes.status.textContent = label(status);
      nodes.status.dataset.state = status.loggedIn ? 'ready'
        : (status.phase === 'session-mismatch' || status.phase === 'session-unknown') ? 'error'
        : (status.browser === 'open' || status.browser === 'starting') ? (status.windowVisible === false && status.browser === 'open' ? 'error' : 'open')
        : (status.phase === 'auth-failed' || status.phase === 'account-mismatch' || status.phase === 'api-offline') ? 'error'
        : 'off';
    }
    if (nodes.message) nodes.message.textContent = detail(status);
    if (nodes.chip) {
      nodes.chip.dataset.state = status.loggedIn ? 'ready'
        : (status.phase === 'session-mismatch' || status.phase === 'session-unknown') ? 'error'
        : (status.browser === 'open' || status.browser === 'starting') ? (status.windowVisible === false && status.browser === 'open' ? 'error' : 'open')
        : (status.phase === 'auth-failed' || status.phase === 'account-mismatch' || status.phase === 'api-offline') ? 'error'
        : 'off';
      nodes.chip.title = manage ? detail(status) : 'QQ 音乐由管理员统一接入，曲库已共享';
    }
    if (nodes.text) nodes.text.textContent = chipLabel(status);
    if (nodes.openBtn) {
      nodes.openBtn.hidden = !manage;
      nodes.openBtn.disabled = busy;
      nodes.openBtn.textContent = status.browser === 'open'
        ? (status.windowVisible === false ? '重新打开登录窗口' : '把登录窗口带到前面')
        : '打开 QQ 登录窗口';
    }
    if (nodes.syncBtn) {
      nodes.syncBtn.hidden = !manage;
      nodes.syncBtn.disabled = busy || status.browser !== 'open' || status.windowVisible === false;
    }
    /* 无结果页的“打开 QQ 登录窗口”也按管理员权限显隐；普通用户仍能看到
       共享曲库结果，只是不暴露登录桥入口。 */
    $$('[data-qq-open]').forEach(btn => {
      if (!manage) { btn.hidden = true; btn.dataset.qqHidden = '1'; }
      else if (btn.dataset.qqHidden === '1') { btn.hidden = false; btn.dataset.qqHidden = ''; }
    });
    if (typeof nodes.onStatus === 'function') nodes.onStatus(status, prev);
    if (!prev && status.loggedIn) return;
    if (prev && !prev.loggedIn && status.loggedIn) {
      document.dispatchEvent(new CustomEvent('aura:qq-ready', { detail: status }));
    }
  }

  async function refresh(nodes) {
    try {
      const status = await request('/status', { method: 'GET' });
      apply(nodes, status);
      return status;
    } catch (e) {
      const status = {
        ok: false,
        browser: 'closed',
        phase: 'api-offline',
        message: 'AuraMemo 本地服务不可用',
        detail: e.message || '',
        loggedIn: false,
        canManage: false
      };
      apply(nodes, status);
      return status;
    }
  }

  function bind(nodes) {
    nodes = nodes || {};
    if (nodes.__qqBound) return nodes;
    nodes.__qqBound = true;
    refresh(nodes);
    /* 登录桥状态不需要 2.5 秒刷新一次；4 秒且页面隐藏时跳过，减少后台请求。 */
    const timer = setInterval(() => {
      if (!document.hidden) refresh(nodes);
    }, 4000);
    nodes.__qqTimer = timer;
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) refresh(nodes);
    });
    return nodes;
  }

  async function open(nodes) {
    if (!canManage()) { manageHint(); return last; }
    if (busy) return last;
    busy = true;
    apply(nodes || {}, last || { browser: 'starting', phase: 'launching', message: '正在启动…' });
    try {
      const status = await request('/open', { method: 'POST' });
      apply(nodes || {}, status);
      if (status.visible === false || status.windowVisible === false) {
        toast('QQ 音乐登录窗口未显示，请重试');
      } else if (!status.loggedIn && status.windowFocused === false) {
        toast('QQ 音乐登录窗口已打开，若没看到请点“把登录窗口带到前面”');
      } else {
        toast(status.loggedIn ? 'QQ 音乐已连接' : 'QQ 音乐登录窗口已打开，请完成登录');
      }
      return status;
    } catch (e) {
      const data = (e && e.data) || {};
      const status = Object.assign({
        ok: false,
        browser: 'closed',
        phase: 'open-failed',
        message: '无法打开 QQ 音乐登录窗口',
        detail: e.message || '',
        loggedIn: false,
        canManage: true,
        windowVisible: false
      }, data);
      apply(nodes || {}, status);
      toast(status.message + (status.detail ? '：' + status.detail : ''));
      return status;
    } finally {
      busy = false;
    }
  }

  async function sync(nodes) {
    if (!canManage()) { manageHint(); return last; }
    if (busy) return last;
    busy = true;
    apply(nodes || {}, last || { browser: 'open', phase: 'syncing', message: '正在同步…' });
    try {
      const status = await request('/sync', { method: 'POST' });
      apply(nodes || {}, status);
      toast(status.loggedIn ? 'QQ 音乐 Cookie 已同步，曲库可用' : 'Cookie 已同步，但还没有拿到播放地址');
      return status;
    } catch (e) {
      const data = (e && e.data) || {};
      const status = Object.assign({
        ok: false,
        browser: 'open',
        phase: 'auth-failed',
        message: 'Cookie 同步失败',
        detail: e.message || '',
        loggedIn: false
      }, data);
      apply(nodes || {}, status);
      toast(status.message + (status.detail ? '：' + status.detail : ''));
      return status;
    } finally {
      busy = false;
    }
  }

  function bindPanel(options) {
    const nodes = {
      panel: options.panel ? $(options.panel) : null,
      status: $(options.status),
      message: $(options.message),
      openBtn: $(options.openBtn),
      syncBtn: $(options.syncBtn)
    };
    if (options.onStatus) nodes.onStatus = options.onStatus;
    if (nodes.openBtn) {
      nodes.openBtn.addEventListener('click', () => open(nodes));
    }
    if (nodes.syncBtn) {
      nodes.syncBtn.addEventListener('click', () => sync(nodes));
    }
    bind(nodes);
    return nodes;
  }

  function bindChip(button, textEl) {
    if (!button) return null;
    const nodes = { chip: button, text: textEl };
    button.addEventListener('click', () => {
      if (!canManage()) { manageHint(); return; }
      open(nodes);
    });
    bind(nodes);
    return nodes;
  }

  function bindOpenButtons(root) {
    $$('[data-qq-open]', root || document).forEach(btn => {
      if (btn.__qqOpenBound) return;
      btn.__qqOpenBound = true;
      btn.addEventListener('click', () => {
        if (!canManage()) { manageHint(); return; }
        open();
      });
    });
  }

  A.qqLogin = {
    status: () => last,
    refresh,
    open,
    sync,
    bindPanel,
    bindChip,
    bindOpenButtons,
    label,
    detail,
    canManage: () => canManage(),
    isReady: () => !!(last && last.loggedIn)
  };
})(window.AURA = window.AURA || {});
