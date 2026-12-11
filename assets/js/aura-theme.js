/* ==========================================================================
   AuraMemo · aura-theme.js
   深色 / 浅色主题、系统色同步、动效默认值。
   必须在 aura-store.js 之后、aura-ui.js 之前加载。
   ========================================================================== */
(function (A) {
  'use strict';
  if (!A || !A.store) return;
  const T = A.theme = {};
  const meta = () => document.querySelector('meta[name="theme-color"]');

  function valid(v) { return v === 'light' || v === 'dark' ? v : null; }

  /* 原生壳的系统状态栏/导航栏跟随主题；不支持的浏览器静默跳过。
     播放页与普通页的画布颜色不同，传页面级颜色避免顶部出现一条异色硬边。 */
  function nativeBarColor(theme) {
    const body = document.body;
    const isPlayer = !!(body && body.classList.contains('player-page'));
    if (isPlayer) return theme === 'light' ? '#F7EBE8' : '#1B060D';
    const isLogin = !!(body && body.classList.contains('login-body'));
    if (isLogin) return theme === 'light' ? '#EFE8DC' : '#070B0E';
    const isHome = !!document.querySelector('#stage');
    if (isHome) return theme === 'light' ? '#F6EEE1' : '#070B0E';
    return theme === 'light' ? '#EFE8DC' : '#070B0E';
  }

  function syncNativeBars(theme) {
    const n = window.AuraNative;
    if (!n || typeof n.setSystemBars !== 'function') return;
    const color = nativeBarColor(theme);
    try {
      if (typeof n.setSystemBarsForPage === 'function') n.setSystemBarsForPage(theme === 'light' ? 'light' : 'dark', color);
      else n.setSystemBars(theme === 'light' ? 'light' : 'dark');
    } catch (e) { /* ignore */ }
  }

  T.get = function () {
    return valid(A.store.settings().theme) || 'dark';
  };

  T.apply = function (theme, opts) {
    theme = valid(theme) || 'dark';
    const y = window.scrollY || window.pageYOffset || 0;
    const root = document.documentElement;
    root.classList.add('theme-switching');
    root.setAttribute('data-theme', theme);
    root.style.colorScheme = theme;
    const m = meta();
    if (m) m.setAttribute('content', nativeBarColor(theme));
    syncNativeBars(theme);
    /* 默认持久化；只有首屏恢复与 aura:settings 同步才显式关闭，避免写回循环。 */
    if (!opts || opts.persist !== false) A.store.setSetting('theme', theme);
    document.dispatchEvent(new CustomEvent('aura:theme', { detail: { theme } }));
    /* 切换瞬间关掉滚动锚定，下一帧把阅读位置钉回原处，
       避免半透明 fixed 元素重排造成“整页跑偏”。 */
    requestAnimationFrame(() => {
      try { window.scrollTo(0, y); } catch (e) { /* ignore */ }
      requestAnimationFrame(() => root.classList.remove('theme-switching'));
    });
    return theme;
  };

  T.toggle = function () {
    const next = T.get() === 'light' ? 'dark' : 'light';
    T.apply(next, { persist: true });
    if (A.ui && A.ui.toast) A.ui.toast(next === 'light' ? '已切换到浅色模式' : '已切换回深色模式');
    return next;
  };

  T.isLight = function () { return T.get() === 'light'; };

  T.motion = function () { return !!A.store.motionOK(); };

  T.setMotion = function (reduced) {
    A.store.setMotionReduced(!!reduced);
    document.documentElement.dataset.reduceMotion = reduced ? 'on' : 'off';
    document.dispatchEvent(new CustomEvent('aura:motion', { detail: { reduced: !!reduced } }));
    if (A.ui && A.ui.toast) A.ui.toast(reduced ? '已减少动效' : '已恢复完整动效');
    return !!reduced;
  };

  document.documentElement.dataset.reduceMotion = A.store.motionOK() ? 'off' : 'on';
  T.apply(T.get(), { persist: false });

  /* 设置面板里改设置后即时同步，避免出现“改了开关但页面没反应”。 */
  document.addEventListener('aura:settings', function (e) {
    const d = e.detail || {};
    if (d.theme) T.apply(d.theme, { persist: false });
    if (d.reduceMotion != null) document.documentElement.dataset.reduceMotion = d.reduceMotion ? 'on' : 'off';
  });
})(window.AURA);
