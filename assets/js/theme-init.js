/* 首屏主题预置：在 CSS 绘制之前读取主题，避免深色切浅色时闪白。
   1.1.13 起首次启动统一为深色；升级用户只重置一次，之后手动切浅色会正常记住。 */
(function () {
  try {
    var saved = JSON.parse(localStorage.getItem('auramemo.state.v1') || '{}');
    var resetKey = 'auramemo.themeDefault.dark.v1';
    if (!localStorage.getItem(resetKey)) {
      saved.settings = saved.settings || {};
      saved.settings.theme = 'dark';
      localStorage.setItem('auramemo.state.v1', JSON.stringify(saved));
      localStorage.setItem(resetKey, '1');
    }
    var theme = (saved.settings && saved.settings.theme) || 'dark';
    document.documentElement.setAttribute('data-theme', theme === 'light' ? 'light' : 'dark');
    document.documentElement.style.colorScheme = theme === 'light' ? 'light' : 'dark';
  } catch (e) {
    document.documentElement.setAttribute('data-theme', 'dark');
  }
  /* Android 壳已切到 edge-to-edge：用原生真实状态栏高度兜底，避免网页的
     env(safe-area-inset-top) 在某些 WebView 上返回 0，顶栏钻到状态栏下面。 */
  try {
    if (window.AuraNative && typeof window.AuraNative.getSafeTop === 'function') {
      var safeTop = parseFloat(window.AuraNative.getSafeTop());
      if (isFinite(safeTop) && safeTop > 0) {
        document.documentElement.style.setProperty('--safe-top', safeTop + 'px');
      }
    }
  } catch (e2) {}

  /* 桌面壳标题栏高度：站点侧直接量 #adc 的真实高度写回 --adc-h。
     1.1.20 及更早的壳只注入了标题栏元素、没有定义 --adc-h 变量，
     导致液态首页顶栏/提示条被标题栏压住、主视觉溢出到 dock 上方。
     这里不依赖壳的版本，哪个壳都能对齐。 */
  (function syncTitlebar() {
    var doc = document.documentElement;
    var done = false;
    window.__adcSyncRan = (window.__adcSyncRan || 0) + 1;
    function apply(h) {
      var v = Math.round(h);
      if (v > 0) { doc.style.setProperty('--adc-h', v + 'px'); done = true; return true; }
      return false;
    }
    function run() {
      var bar = document.getElementById('adc');
      if (bar) {
        var h = bar.getBoundingClientRect().height;
        if (!h) h = parseFloat(getComputedStyle(bar).height) || 0;
        if (apply(h)) return true;
      }
      /* 壳在但标题栏还没测量到：先按标准 42px 顶上，避免闪一下错位 */
      if (doc.classList.contains('aura-desktop')) { apply(42); return true; }
      return false;
    }
    if (run()) return;
    document.addEventListener('DOMContentLoaded', run);
    window.addEventListener('load', run);
    var n = 0;
    var timer = setInterval(function () {
      /* 首屏脚本较重时标题栏可能几秒后才注入，这里持续补齐，最多 10s */
      if (done || run() || ++n > 200) clearInterval(timer);
    }, 50);
  })();
})();
