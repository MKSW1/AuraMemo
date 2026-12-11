/* ==========================================================================
   AuraMemo · aura-router.js
   内页同文档路由：/pages/*.html 之间切换时保留同一个 AudioContext 与播放器。
   - fetch 目标页面 → 替换 body → 重新执行页面内联脚本
   - 记录页面作用域内的 window/document 监听、定时器、rAF、IntersectionObserver，
     离开时统一清理，避免重复绑定与定时器泄漏
   - 全局播放器/音频模块的监听器用 untracked() 排除，保证跨页存活
   ========================================================================== */
(function (A) {
  'use strict';

  const R = A.router = {};
  const HTTP = /^http(s)?:/.test(location.protocol);
  const inPages = /\/pages\//.test(location.pathname);
  /* 星核与液态声场都是根页。入口是根页时，两者之间也走同文档切换，
     这样 <audio> 不会随文档卸载重建，切页时音乐保持连续。
     如果入口本身就在 /pages/，仍按原来的边界整页跳转，避免半路换 head。 */
  const ROOT_PATHS = ['/index.html', '/liquid.html'];
  let rootMatch = /\/(index|liquid)\.html?$/.exec(location.pathname);
  const rootEntry = !!rootMatch || location.pathname === '/';
  /* Android WebView 的启动地址是 /，内容由 index.html 提供；先把地址补成
     /index.html，路由才能识别当前根页，所有站内跳转也才有稳定的相对基准。 */
  if (location.pathname === '/' && rootEntry) {
    try { history.replaceState(history.state, '', '/index.html' + location.search + location.hash); } catch (e) { }
    rootMatch = /\/(index|liquid)\.html?$/.exec('/index.html');
  }
  const ROOT_PAGE = rootMatch ? rootMatch[1] : null;
  const isRootUrl = (pathname) => ROOT_PATHS.includes(pathname);
  if (!HTTP || (!inPages && !rootEntry)) {
    R.active = false;
    R.page = (fn) => { try { fn(); } catch (e) { console.error(e); } };
    R.untracked = (fn) => fn();
    R.navigate = (href) => { location.href = href; };
    return;
  }

  const orig = {
    docAdd: document.addEventListener.bind(document),
    docRemove: document.removeEventListener.bind(document),
    winAdd: window.addEventListener.bind(window),
    winRemove: window.removeEventListener.bind(window),
    setTimeout: window.setTimeout.bind(window),
    clearTimeout: window.clearTimeout.bind(window),
    setInterval: window.setInterval.bind(window),
    clearInterval: window.clearInterval.bind(window),
    raf: window.requestAnimationFrame.bind(window),
    caf: window.cancelAnimationFrame.bind(window),
    IO: window.IntersectionObserver
  };

  let capture = null;
  let untrackedDepth = 0;
  let busy = false;
  const loadedScripts = new Set();
  const loadedStyles = new Set();
  let routerStyles = [];
  const pageCache = new Map();
  const CACHE_TTL = 45000;

  /* 路由脚本执行时，后面的 <script src> 还没被解析，只查一次会漏掉
     aura-player.js / aura-audio.js。DOMContentLoaded 与每次换页前再补一次，
     否则第一次跳到播放页会重新执行 aura-player.js，把播放状态整个重置。 */
  function rememberLoadedScripts() {
    Array.from(document.querySelectorAll('script[src]')).forEach(s => {
      try { loadedScripts.add(new URL(s.getAttribute('src'), location.href).href); } catch (e) { }
    });
  }
  rememberLoadedScripts();
  if (document.readyState === 'loading') {
    orig.winAdd('DOMContentLoaded', rememberLoadedScripts, { once: true });
  }
  orig.winAdd('load', rememberLoadedScripts, { once: true });

  /* pushState 到 /pages/ 后，head 里相对 favicon 会被浏览器按新路径解析成
     /pages/assets/... 而 404。这里把会被浏览器异步重读的 head URL 先绝对化。 */
  Array.from(document.querySelectorAll('link[rel~="icon"],link[rel="manifest"],link[rel="apple-touch-icon"]')).forEach(link => {
    try {
      const raw = link.getAttribute('href');
      if (raw && !/^(https?:|data:|blob:)/i.test(raw)) link.setAttribute('href', new URL(raw, location.href).href);
    } catch (e) { }
  });

  /* 路由只替换 body，不会执行目标页 head 里的 <link>。播放器页有独立的
     player-2026.css，若不在换 body 前补进当前 head，就会出现“页面已切过去、
     样式没跟过来”的错版页面；刷新后完整加载 head 才恢复正常。 */
  function rememberLoadedStyles() {
    Array.from(document.querySelectorAll('link[rel~="stylesheet"][href]')).forEach(link => {
      try { loadedStyles.add(new URL(link.getAttribute('href'), location.href).href); } catch (e) { }
    });
  }
  rememberLoadedStyles();
  if (document.readyState === 'loading') {
    orig.winAdd('DOMContentLoaded', rememberLoadedStyles, { once: true });
  }
  orig.winAdd('load', rememberLoadedStyles, { once: true });

  function syncRouterStyles(desired) {
    const keep = new Set(desired.map(x => x.href));
    routerStyles.forEach(link => {
      if (!keep.has(link.href)) {
        loadedStyles.delete(link.href);
        try { link.remove(); } catch (e) { }
      }
    });
    routerStyles = routerStyles.filter(link => link.parentNode);
  }

  function ensureStyles(doc, baseUrl) {
    rememberLoadedStyles();
    const desired = [];
    Array.from(doc.head.querySelectorAll('link[rel~="stylesheet"][href]')).forEach(link => {
      try {
        desired.push({ href: new URL(link.getAttribute('href'), baseUrl).href, source: link });
      } catch (e) { }
    });
    const missing = desired.filter(x => !loadedStyles.has(x.href));
    if (!missing.length) {
      syncRouterStyles(desired);
      return Promise.resolve();
    }
    return new Promise(resolve => {
      let left = missing.length;
      const done = () => {
        left--;
        if (left) return;
        syncRouterStyles(desired);
        resolve();
      };
      missing.forEach(item => {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = item.href;
        link.setAttribute('data-aura-page-css', '1');
        const media = item.source.getAttribute('media');
        if (media) link.media = media;
        link.onload = () => { loadedStyles.add(item.href); done(); };
        link.onerror = () => {
          console.warn('[AuraMemo router] 样式加载失败', item.href);
          done();
        };
        routerStyles.push(link);
        document.head.appendChild(link);
      });
    });
  }

  /* 根页切换时整组替换 head 里的样式：星核与液态声场使用完全不同的
     inline CSS / link 组合，只换 body 而不换样式会得到错版页面。
     初始根页样式打上标记，离开时才能精确移除，不误删内页的 player-2026.css。 */
  let rootCssNodes = [];
  function markRootCss() {
    rootCssNodes = Array.from(document.head.querySelectorAll('style, link[rel~="stylesheet"]'));
    rootCssNodes.forEach(el => { try { el.setAttribute('data-aura-root-css', '1'); } catch (e) { } });
  }
  function cssHref(link, baseUrl) {
    try { return new URL(link.getAttribute('href'), baseUrl).href; } catch (e) { return ''; }
  }
  async function ensureRootStyles(doc, baseUrl) {
    const targetLinks = Array.from(doc.head.querySelectorAll('link[rel~="stylesheet"][href]'))
      .map(l => ({ href: cssHref(l, baseUrl), media: l.getAttribute('media') || '' }))
      .filter(x => x.href);
    const targetStyles = Array.from(doc.head.querySelectorAll('style'));
    const targetStyleTexts = new Set(targetStyles.map(s => s.textContent));
    const targetHrefs = new Set(targetLinks.map(x => x.href));
    const currentRootStyleTexts = new Set(
      Array.from(document.head.querySelectorAll('style[data-aura-root-css]')).map(s => s.textContent)
    );

    /* 先把目标样式装进 head，再移除旧根页样式；遮罩和旧 body 在加载
       间隙仍有样式，不会露出一帧裸 HTML。内联星核样式直接 clone 插入。 */
    const waits = [];
    targetLinks.forEach(item => {
      const existing = Array.from(document.head.querySelectorAll('link[rel~="stylesheet"][href]'))
        .find(l => cssHref(l, location.href) === item.href);
      if (existing) return;
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = item.href;
      if (item.media) link.media = item.media;
      link.setAttribute('data-aura-root-css', '1');
      const loaded = new Promise(resolve => {
        link.onload = resolve;
        link.onerror = () => { console.warn('[AuraMemo router] 根页样式加载失败', item.href); resolve(); };
      });
      document.head.appendChild(link);
      loadedStyles.add(item.href);
      waits.push(loaded);
    });
    targetStyles.forEach(style => {
      if (currentRootStyleTexts.has(style.textContent)) return;
      const clone = document.createElement('style');
      clone.setAttribute('data-aura-root-css', '1');
      if (style.id) clone.id = style.id;
      clone.textContent = style.textContent;
      document.head.appendChild(clone);
    });

    await Promise.all(waits);

    /* 内页样式只在 /pages/ 路由使用；回根页时全部撤掉，避免播放器 CSS
       的 body 规则和星核/声场打架。 */
    syncRouterStyles([]);
    Array.from(document.head.querySelectorAll('[data-aura-root-css]')).forEach(el => {
      if (el.tagName === 'LINK') {
        const h = cssHref(el, location.href);
        if (targetHrefs.has(h)) return;
        loadedStyles.delete(h);
      } else if (el.tagName === 'STYLE' && targetStyleTexts.has(el.textContent)) {
        return;
      }
      try { el.remove(); } catch (e) { }
    });
    rootCssNodes = Array.from(document.head.querySelectorAll('[data-aura-root-css]'));
  }

  /* 页面脚本执行时 head 已完整解析，先记住入口根页的整组 CSS。 */
  if (rootEntry) markRootCss();

  const CORE_MODULES = {
    'aura-data.js': () => !!A.data,
    'aura-store.js': () => !!A.store,
    'aura-api.js': () => !!A.api,
    'aura-audio.js': () => !!A.audio,
    'aura-ui.js': () => !!A.ui,
    'aura-router.js': () => !!A.router,
    'aura-player.js': () => !!A.player
  };
  function coreModuleReady(src) {
    const name = ((src || '').split('?')[0].split('/').pop() || '').toLowerCase();
    const ready = CORE_MODULES[name];
    return !!(ready && ready());
  }

  function newCapture() {
    return {
      listeners: [],
      timeouts: new Set(),
      intervals: new Set(),
      rafs: new Set(),
      observers: []
    };
  }

  function shouldTrack() { return capture && untrackedDepth === 0; }

  function recordListener(target, type, fn, opts) {
    if (!shouldTrack() || typeof fn !== 'function') return;
    capture.listeners.push({ target, type, fn, opts });
  }

  function cleanup(rec) {
    if (!rec) return;
    rec.listeners.forEach(x => {
      try {
        if (x.target === document) orig.docRemove(x.type, x.fn, x.opts);
        else orig.winRemove(x.type, x.fn, x.opts);
      } catch (e) { }
    });
    rec.timeouts.forEach(id => { try { orig.clearTimeout(id); } catch (e) { } });
    rec.intervals.forEach(id => { try { orig.clearInterval(id); } catch (e) { } });
    rec.rafs.forEach(id => { try { orig.caf(id); } catch (e) { } });
    rec.observers.forEach(io => { try { io.disconnect(); } catch (e) { } });
    rec.listeners = [];
    rec.timeouts.clear();
    rec.intervals.clear();
    rec.rafs.clear();
    rec.observers = [];
  }

  /* ————— 最小侵入的页面作用域追踪 ————— */
  document.addEventListener = function (type, fn, opts) {
    recordListener(document, type, fn, opts);
    return orig.docAdd(type, fn, opts);
  };
  window.addEventListener = function (type, fn, opts) {
    recordListener(window, type, fn, opts);
    return orig.winAdd(type, fn, opts);
  };

  window.setTimeout = function (fn, delay, ...args) {
    if (shouldTrack() && typeof fn === 'function') {
      let id;
      const wrapped = function () {
        capture && capture.timeouts.delete(id);
        return fn.apply(this, args);
      };
      id = orig.setTimeout(wrapped, delay);
      capture.timeouts.add(id);
      return id;
    }
    return orig.setTimeout(fn, delay, ...args);
  };
  window.clearTimeout = function (id) {
    if (capture) capture.timeouts.delete(id);
    return orig.clearTimeout(id);
  };
  window.setInterval = function (fn, delay, ...args) {
    if (shouldTrack() && typeof fn === 'function') {
      const id = orig.setInterval(fn, delay, ...args);
      capture.intervals.add(id);
      return id;
    }
    return orig.setInterval(fn, delay, ...args);
  };
  window.clearInterval = function (id) {
    if (capture) capture.intervals.delete(id);
    return orig.clearInterval(id);
  };
  window.requestAnimationFrame = function (fn) {
    if (shouldTrack() && typeof fn === 'function') {
      let id;
      const wrapped = function (ts) {
        capture && capture.rafs.delete(id);
        return fn(ts);
      };
      id = orig.raf(wrapped);
      capture.rafs.add(id);
      return id;
    }
    return orig.raf(fn);
  };
  window.cancelAnimationFrame = function (id) {
    if (capture) capture.rafs.delete(id);
    return orig.caf(id);
  };
  if (orig.IO) {
    window.IntersectionObserver = function (cb, opts) {
      const io = new orig.IO(cb, opts);
      if (shouldTrack()) capture.observers.push(io);
      return io;
    };
    window.IntersectionObserver.prototype = orig.IO.prototype;
  }

  capture = newCapture();

  R.untracked = function (fn) {
    untrackedDepth++;
    try { return fn(); }
    finally { untrackedDepth--; }
  };
  R.page = function (fn) {
    try { return fn(); } catch (e) { console.error('[AuraMemo router] page script', e); }
  };
  R.cleanup = () => cleanup(capture);

  function isPage(url) {
    if (url.origin !== location.origin) return false;
    if (/^\/pages\/[^/]+\.html?$/.test(url.pathname)) return true;
    /* 入口是根页时，星核与液态声场之间也走同文档切换。 */
    return rootEntry && isRootUrl(url.pathname);
  }

  function ensureScripts(srcs, baseUrl) {
    rememberLoadedScripts();
    const missing = [];
    srcs.forEach(src => {
      try {
        const abs = new URL(src, baseUrl).href;
        if (loadedScripts.has(abs)) return;
        if (coreModuleReady(src)) { loadedScripts.add(abs); return; }
        if (!missing.includes(abs)) missing.push(abs);
      } catch (e) { }
    });
    if (!missing.length) return Promise.resolve();
    return new Promise((resolve, reject) => {
      let left = missing.length;
      const done = () => { left--; if (!left) resolve(); };
      missing.forEach(src => {
        const s = document.createElement('script');
        s.src = src;
        s.async = false;
        s.onload = () => { loadedScripts.add(src); done(); };
        s.onerror = () => { reject(new Error('脚本加载失败 · ' + src)); };
        document.head.appendChild(s);
      });
    });
  }

  function setPageContext(doc, url, push, stateExtra) {
    document.title = doc.title || document.title;
    const desc = doc.querySelector('meta[name="description"]');
    if (desc) {
      let old = document.querySelector('meta[name="description"]');
      if (old) old.setAttribute('content', desc.getAttribute('content') || '');
    }
    /* 根页的内联 body 样式（overflow:hidden / height:100dvh）不能带到内页，
       否则发现页、个人页、手账页在 WebView 里完全无法上下滑动。
       这个标记同时让 index.html 的根页 body 规则暂时失效。 */
    const isRoot = rootEntry && isRootUrl(url.pathname);
    document.documentElement.classList.toggle('aura-routed', !isRoot);
    const state = Object.assign({ aura: 1, path: url.pathname + url.search }, stateExtra || {});
    if (push) history.pushState(state, '', url.href);
    else history.replaceState(state, '', url.href);
    /* body data-root 可能是空字符串（根页），不能用 || 保留上一页的 ../，
       否则从播放器返回星核后，所有页面链接仍会拼成 pages/../...。 */
    A.ui.root = document.body.dataset.root != null ? document.body.dataset.root : A.ui.root;
    A.ui.inPages = /\/pages\//.test(location.pathname);
  }

  async function load(url, opts) {
    opts = opts || {};
    if (busy) return;
    busy = true;
    /* 记录同文档路由的真实来源，供播放器“返回”按钮判断该回星核/液态，
       不能依赖 document.referrer（fetch 换 body 不会更新它）。 */
    R.previous = location.pathname + location.search;
    /* 换页前先把当前文档里的脚本 URL 全部记账，避免下一页 ensureScripts
       重复加载 aura-player.js 之类的核心模块。 */
    rememberLoadedScripts();
    const animate = opts.animate !== false && A.store.transitionOK();
    /* 播放器页自带全屏花环与多层混合，整页 opacity/scale 入场会把所有
       blend 层压进一张离屏纹理；桌面端本来就用不透明闪屏遮住，直接
       让新页静态落位，只保留遮罩退场，避免“进播放器先卡半秒”。 */
    const enter = animate && !/\/pages\/player\.html$/.test(url.pathname);
    const desktop = document.documentElement.classList.contains('aura-desktop');
    /* 站内进入播放器不算“好友分享链接”：用 history.state 留下内部来源标记。
       播放器只在没有该标记时才走 ?id= 的登录门禁，避免站内点开自己的歌
       也被隐藏 420ms 甚至更久。 */
    const internalPlayer = /\/pages\/player\.html$/.test(url.pathname);
    const veilAt = performance.now();
    let veil = null;
    if (animate || desktop) {
      veil = document.createElement('div');
      veil.className = 'page-leave';
      veil.setAttribute('aria-hidden', 'true');
      /* 挂到 <html> 而不是 <body>：路由 replaceChild 换掉 body 时，
         遮罩必须继续存在，等新页准备好后再慢慢退场。
         桌面端必须立即不透明，不能先半透明再淡入，否则会闪出一帧桌面。 */
      document.documentElement.appendChild(veil);
      veil.classList.add('on');
      if (!animate) veil.classList.add('quiet');
    }
    try {
      const cached = pageCache.get(url.href);
      let html;
      if (cached && Date.now() - cached.at < CACHE_TTL) {
        html = cached.text;
      } else {
        const res = await fetch(url.href, {
          credentials: 'same-origin',
          cache: 'no-cache',
          headers: { 'X-AuraMemo-Route': '1' }
        });
        if (!res.ok) throw new Error('页面请求失败 · ' + res.status);
        html = await res.text();
      }
      const doc = new DOMParser().parseFromString(html, 'text/html');
      if (!doc.body) throw new Error('页面结构无法解析');
      /* 在插入前就压低新页，避免新 body 先正常绘制一帧、再被加上
         opacity:0 造成“亮一下又消失”的反向闪烁。 */
      if (enter) doc.body.classList.add('aura-route-enter');

      /* 先把目标页独有的样式补进 head 并等它可用，再换 body。
         目标是星核/液态声场时整组替换根页样式，避免两套根页 CSS 混用；
         目标是内页时只补 player-2026 等页面样式。 */
      if (rootEntry && isRootUrl(url.pathname)) await ensureRootStyles(doc, url.href);
      else await ensureStyles(doc, url.href);

      /* 目标页 <html> 上的呈现标记要在换 body 前同步过来。
         播放器靠 data-stage-bg="baked" 关掉旧的多层背景；如果等播放器
         内联脚本执行后才设置，SPA 首帧可能先画一帧旧背景，正好落在
         转场最敏感的时机。离开播放器时也要移除，避免标记泄漏到下一页。 */
      const stageBg = doc.documentElement.getAttribute('data-stage-bg');
      if (stageBg) document.documentElement.dataset.stageBg = stageBg;
      else document.documentElement.removeAttribute('data-stage-bg');

      const scripts = [];
      const externals = [];
      Array.from(doc.body.querySelectorAll('script')).forEach(s => {
        if (s.src) externals.push(s.getAttribute('src'));
        else scripts.push({ code: s.textContent, type: s.getAttribute('type') || '' });
        s.remove();
      });

      /* 同文档切页也通知页面做资源收尾（如星核 WebGL 释放），
         但不要走 beforeunload，音频/播放器继续留在当前文档。 */
      try {
        const ev = new CustomEvent('aura:pageleave', { detail: { href: url.href, route: true } });
        document.dispatchEvent(ev);
      } catch (e) { }

      cleanup(capture);
      document.body.parentNode.replaceChild(doc.body, document.body);
      setPageContext(doc, url, opts.push !== false, internalPlayer ? { internalPlayer: true } : null);
      capture = newCapture();

      /* 新页先压低 8px / 0.994 缩放，下一帧再回到原位。和遮罩的退场
         叠在一起，形成“旧页雾化退后、新页浮起”的连续过渡。 */
      const newBody = document.body;
      if (enter) {
        requestAnimationFrame(() => requestAnimationFrame(() => {
          if (newBody && newBody.isConnected && newBody.classList.contains('aura-route-enter')) {
            newBody.classList.add('is-in');
          }
        }));
        setTimeout(() => {
          if (newBody && newBody.isConnected) {
            newBody.classList.remove('aura-route-enter', 'is-in');
          }
        }, 420);
      }

      // 登录页不含 aura-player.js；切到发现/播放页时需要把缺失模块补上
      await R.untracked(() => ensureScripts(externals, url.href));

      // 播放器继续存活；只把迷你条重新挂到新 body 上
      if (A.player && A.player.remount) A.player.remount();

      scripts.forEach(item => {
        const s = document.createElement('script');
        if (item.type) s.type = item.type;
        s.textContent = item.code;
        try { document.body.appendChild(s); }
        catch (e) { console.error('[AuraMemo router] inline script', e); }
      });

      try {
        const scroller = document.querySelector('main.page');
        if (scroller) scroller.scrollTop = 0;
        window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
      } catch (e) { window.scrollTo(0, 0); }
      document.dispatchEvent(new CustomEvent('aura:route', { detail: { path: url.pathname } }));
      if (A.ui && A.ui.reveal) A.ui.reveal();
      if (veil) {
        /* 至少完整遮住 300ms，再让新页从闪屏下淡出。
           以前新 body 还在 opacity 入场、遮罩已半透明，桌面上就会
           从窗口透明区看到一整块桌面。 */
        const hold = animate ? Math.max(0, 300 - (performance.now() - veilAt)) : 80;
        setTimeout(() => {
          requestAnimationFrame(() => {
            if (!veil) return;
            veil.classList.remove('on');
            setTimeout(() => { if (veil) veil.remove(); }, 320);
          });
        }, hold);
      }
    } catch (e) {
      console.warn('[AuraMemo router]', e);
      if (A.ui) A.ui.toast('页面切换失败：' + (e.message || '请稍后重试'));
      if (veil) veil.remove();
    } finally {
      busy = false;
    }
  }

  R.navigate = function (href, opts) {
    const url = new URL(href, location.href);
    if (!isPage(url)) {
      const animate = A.store.transitionOK();
      const desktop = document.documentElement.classList.contains('aura-desktop');
      if (animate || desktop) {
        const veil = document.createElement('div');
        veil.className = 'page-leave';
        veil.setAttribute('aria-hidden', 'true');
        if (!animate) veil.classList.add('quiet');
        document.documentElement.appendChild(veil);
        veil.classList.add('on');
        setTimeout(() => { location.href = url.href; }, animate ? 360 : 90);
      } else location.href = url.href;
      return;
    }
    if (url.pathname === location.pathname && url.search === location.search) return;
    load(url, opts);
  };

  // 覆盖 UI 跳转，但不改变原本的“页面转场”视觉节奏
  const oldGo = A.ui.go;
  A.ui.go = function (href, opts) {
    const url = new URL(href, location.href);
    if (!isPage(url) || !A.store.transitionOK()) {
      if (isPage(url)) { load(url, { animate: false, push: true }); return; }
      oldGo(href);
      return;
    }
    R.navigate(url.href, { animate: true, push: true });
  };

  /* ————— 预取常用的内页 —————
     手机切页慢，一半时间花在等 HTML。空闲时把个人中心、收藏、歌单、发现页
     抓进内存，用户点下去时路由只做 body 替换，不再等网络。 */
  const PREFETCH_PAGES = ['discover.html', 'favorites.html', 'playlists.html', 'profile.html', 'diary.html', 'player.html']
    .map(p => (/\/pages\//.test(location.pathname) ? p : 'pages/' + p));
  function prefetchOne(href) {
    const url = new URL(href, location.href);
    if (pageCache.has(url.href) || url.href === location.href) return Promise.resolve();
    return fetch(url.href, {
      credentials: 'same-origin',
      cache: 'no-cache',
      headers: { 'X-AuraMemo-Prefetch': '1' }
    }).then(res => {
      if (!res.ok) return;
      return res.text().then(text => {
        pageCache.set(url.href, { at: Date.now(), text });
        if (pageCache.size > 8) pageCache.delete(pageCache.keys().next().value);
      });
    }).catch(() => {});
  }
  R.prefetch = async function () {
    if (navigator.connection && navigator.connection.saveData) return;
    if (document.hidden) return;
    /* 顺序预取，避免 6 个 HTML 同时抢隧道带宽，反而让当前页滚动掉帧。 */
    for (const p of PREFETCH_PAGES) {
      if (document.hidden) return;
      await prefetchOne(p);
      await new Promise(r => setTimeout(r, 120));
    }
  };
  const startPrefetch = () => setTimeout(() => {
    try {
      if ('requestIdleCallback' in window) requestIdleCallback(() => R.prefetch(), { timeout: 4500 });
      else R.prefetch();
    } catch (e) { R.prefetch(); }
  }, 1100);
  if (document.readyState === 'complete') startPrefetch();
  else orig.winAdd('load', startPrefetch, { once: true });

  /* 根页/内页里仍有大量普通 <a href>，不经过 U.go；在 router 层统一接管，
     才能真正复用同一个 AudioContext，而不是靠 sessionStorage 补偿进度。 */
  orig.docAdd('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a || a.target === '_blank' || a.hasAttribute('download') || a.hasAttribute('data-native')) return;
    if (a.hasAttribute('data-nav')) return; // 交给 U.bindNav / A.ui.go
    const raw = a.getAttribute('href');
    if (!raw || raw.startsWith('#') || /^(mailto|tel|javascript):/i.test(raw)) return;
    let url;
    try { url = new URL(raw, location.href); } catch (err) { return; }
    if (!isPage(url)) return;
    if (/\/pages\/(login|register|admin)[^/]*\.html?$/.test(url.pathname)) return;
    e.preventDefault();
    R.navigate(url.href, { animate: true, push: true });
  });

  orig.winAdd('popstate', () => {
    const url = new URL(location.href);
    if (!isPage(url)) return;
    load(url, { animate: false, push: false });
  });

  /* 同文档路由可用；U.go 的旧实现只作为非 router 环境的兜底。 */
  R.active = true;

  // 修正直接使用 location.href = A.ui.loginUrl() 的页面（仍保留原生离开作为边界）
  history.replaceState({ aura: 1, path: location.pathname + location.search }, '', location.href);
})(window.AURA = window.AURA || {});
