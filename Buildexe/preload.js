/* ============================================================
   AuraMemo Desktop · preload
   - 只暴露窗口控制 API
   - 注入自绘标题栏、圆角边框与自适应样式
   ============================================================ */
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const PAGE_LABELS = {
  '': '星核',
  'index.html': '星核',
  'liquid.html': '液态声场',
  'discover.html': '发现',
  'community.html': '社区',
  'diary.html': '手账',
  'favorites.html': '收藏',
  'playlist.html': '歌单',
  'profile.html': '我的',
  'player.html': '正在播放',
  'login.html': '登录',
  'register.html': '注册',
  'admin.html': '管理'
};

const desktopApi = {
  minimize: () => ipcRenderer.send('desktop:minimize'),
  toggleMaximize: () => ipcRenderer.send('desktop:toggle-maximize'),
  close: () => ipcRenderer.send('desktop:close'),
  state: () => ipcRenderer.invoke('desktop:state'),
  info: () => ipcRenderer.invoke('desktop:info'),
  reload: () => ipcRenderer.send('desktop:reload'),
  beginResize: (edge, x, y) => ipcRenderer.send('desktop:resize-start', { edge, x, y }),
  resizeMove: (x, y) => ipcRenderer.send('desktop:resize-move', { x, y }),
  endResize: () => ipcRenderer.send('desktop:resize-end'),
  openExternal: (url) => ipcRenderer.send('desktop:open-external', url),
  onState: (cb) => {
    if (typeof cb !== 'function') return;
    ipcRenderer.on('desktop:state', (event, state) => cb(state));
  }
};

contextBridge.exposeInMainWorld('auraDesktop', desktopApi);

function injectStyle(text) {
  const style = document.createElement('style');
  style.id = 'aura-desktop-style';
  style.textContent = text;
  (document.head || document.documentElement).appendChild(style);
}

const CHROME_CSS = `
:root { --adc-h: 42px; --adc-radius: 18px; }
html.aura-desktop {
  background: transparent !important;
  clip-path: inset(0 round var(--adc-radius));
  overflow: hidden !important;
}
html.aura-desktop.adc-maximized { clip-path: none; }
html.aura-desktop body {
  padding-top: var(--adc-h) !important;
  box-sizing: border-box !important;
  background-color: var(--bg, #070b0e) !important;
  overflow-x: hidden !important;
  animation: none !important;
}
/* 桌面端把页面滚动收进 main.page，别再让 html/body 当滚动容器。
   透明窗口下根滚动会把正文合成层裁在初始视口，滚下去就只剩黑底；
   独立滚动区也更接近原生桌面应用，不会出现右侧滚动条箭头。 */
html.aura-desktop body:has(> main.page) {
  height: 100dvh !important;
  overflow: hidden !important;
  overscroll-behavior: none;
}
html.aura-desktop body > main.page {
  height: calc(100dvh - var(--adc-h)) !important;
  min-height: 0 !important;
  overflow-x: hidden !important;
  overflow-y: auto !important;
  overscroll-behavior: contain;
  scrollbar-width: none;
  -ms-overflow-style: none;
  -webkit-overflow-scrolling: touch;
}
html.aura-desktop body > main.page::-webkit-scrollbar {
  display: none !important;
  width: 0 !important;
  height: 0 !important;
}
@media (max-width: 900px) {
  html.aura-desktop body > main.page {
    height: calc(100dvh - var(--adc-h) - var(--tab-h) - var(--safe-bottom) - var(--mini-gap, 18px) - var(--mini-h, 0px) - 8px) !important;
  }
}
html.aura-desktop body.aura-route-enter,
html.aura-desktop body.aura-route-enter.is-in {
  opacity: 1 !important;
  transform: none !important;
  transition: none !important;
}
html.aura-desktop #masthead {
  top: calc(20px + var(--safe-top, env(safe-area-inset-top, 0px)) + var(--adc-h)) !important;
}
html.aura-desktop #tools {
  top: calc(16px + var(--safe-top, env(safe-area-inset-top, 0px)) + var(--adc-h)) !important;
}
html.aura-desktop body:has(#shareGate:not([hidden])) { overflow: hidden !important; }
html.aura-desktop .share-gate {
  overflow-x: hidden !important;
  overflow-y: auto !important;
  scrollbar-width: none;
}
html.aura-desktop .share-gate::-webkit-scrollbar { width: 0; height: 0; }
html.aura-desktop ::-webkit-scrollbar { width: 8px; height: 8px; }
html.aura-desktop ::-webkit-scrollbar-track { background: transparent; }
html.aura-desktop ::-webkit-scrollbar-button { display: none !important; width: 0 !important; height: 0 !important; }
html.aura-desktop ::-webkit-scrollbar-corner { background: transparent; }
html.aura-desktop ::-webkit-scrollbar-thumb {
  background: linear-gradient(180deg, rgba(255, 199, 214, .28), rgba(176, 72, 104, .20));
  border: 2px solid transparent;
  background-clip: padding-box;
  border-radius: 99px;
}
html.aura-desktop ::-webkit-scrollbar-thumb:hover { background: rgba(255, 199, 214, .42); }

/* 换页时用完整的不透明品牌闪屏遮住旧页和桌面，避免透明窗口透底。
   旧版遮罩只有 34% 不透明度，且新 body 还会从 opacity:0 入场，
   两者叠加就是截图里“下半屏直接看到桌面”的根因。 */
html.aura-desktop .page-leave {
  position: fixed !important;
  z-index: 250 !important;
  display: grid !important;
  place-items: center !important;
  inset: 0 !important;
  opacity: 0 !important;
  pointer-events: none !important;
  background:
    radial-gradient(42% 36% at 50% 45%, rgba(255, 214, 154, .17), transparent 72%),
    radial-gradient(34% 30% at 54% 49%, rgba(255, 143, 177, .10), transparent 72%),
    var(--bg, #070b0e) !important;
  transition: opacity .28s cubic-bezier(.22, 1, .36, 1) !important;
  will-change: opacity;
}
html.aura-desktop .page-leave.on { opacity: 1 !important; transition: none !important; }
html.aura-desktop .page-leave::before {
  content: "";
  grid-area: 1 / 1;
  width: 54px;
  height: 54px;
  border-radius: 50%;
  background: radial-gradient(circle at 34% 28%, #fff, #ffe2b8 22%, #f5b352 52%, rgba(245, 179, 82, .20) 70%, rgba(7, 11, 14, .98) 100%);
  box-shadow: 0 0 0 1px rgba(255, 238, 224, .26), 0 0 56px rgba(245, 179, 82, .34);
  opacity: .92;
  transform: translateY(-18px) scale(.96);
}
html.aura-desktop .page-leave::after {
  content: "AURA MEMO";
  grid-area: 1 / 1;
  margin-top: 76px;
  font-family: var(--font-display, Georgia, serif);
  font-size: 10px;
  letter-spacing: .34em;
  color: var(--ink, #eae6db);
  opacity: .78;
  white-space: nowrap;
}
html.aura-desktop .page-leave.on::before {
  animation: adcVeilMark .5s cubic-bezier(.16, 1, .3, 1) both;
}
html.aura-desktop .page-leave.on::after {
  animation: adcVeilWord .52s cubic-bezier(.16, 1, .3, 1) both;
}
html.aura-desktop .page-leave.quiet::before,
html.aura-desktop .page-leave.quiet::after { display: none; }
html.aura-desktop .page-leave.quiet { transition-duration: .12s !important; }
@keyframes adcVeilMark {
  from { opacity: .52; transform: translateY(-18px) scale(.90); }
  to { opacity: 1; transform: translateY(-18px) scale(1); }
}
@keyframes adcVeilWord {
  from { opacity: .58; transform: translateY(64px); }
  to { opacity: .82; transform: translateY(56px); }
}
html.aura-desktop body.player-page {
  padding-top: 0 !important;
  height: 100dvh !important;
  overflow: hidden !important;
}
html.aura-desktop .player-page {
  height: calc(100dvh - var(--adc-h)) !important;
  min-height: 0 !important;
  background-color: #100407 !important;
}
html.aura-desktop .player-nav { top: var(--adc-h) !important; }
html.aura-desktop .player-stage {
  height: calc(100dvh - var(--adc-h)) !important;
  margin-top: var(--adc-h) !important;
  padding-top: calc(62px + var(--safe-top)) !important;
}
html.aura-desktop .player-stage-bg { opacity: .86; }
html.aura-desktop .aura-bg-video { opacity: .88; }
@media (max-height: 720px) {
  html.aura-desktop .player-stage {
    padding: 46px 18px 5px !important;
  }
  html.aura-desktop .pm-head { transform: scale(.88); transform-origin: top center; margin-top: -4px; }
  html.aura-desktop .pm-title { font-size: clamp(24px, 5.2vh, 32px) !important; }
  html.aura-desktop .pm-sub { display: none !important; }
  html.aura-desktop .flower-stage {
    --flower: min(37vh, 210px) !important;
    height: calc(var(--flower) + 6px) !important;
    margin-top: 4px !important;
  }
  html.aura-desktop .flower-caption { display: none; }
  html.aura-desktop .now-lyric {
    margin: 5px 10px 1px !important;
    min-height: 15px !important;
    font-size: 10px !important;
  }
  html.aura-desktop .transport { padding-top: 0 !important; }
  html.aura-desktop .tp-range { height: 20px !important; margin: 0 !important; }
  html.aura-desktop .transport .tp-row { margin-top: 0 !important; }
  html.aura-desktop .transport .tp-play { width: 48px !important; height: 48px !important; }
  html.aura-desktop .tp-btn { width: 30px !important; height: 30px !important; }
  html.aura-desktop .tp-chip { width: 32px !important; height: 32px !important; }
}
html.aura-desktop body > .page,
html.aura-desktop body > .app-shell,
html.aura-desktop body > .page-shell,
html.aura-desktop body > main.page {
  min-height: calc(100dvh - var(--adc-h)) !important;
}
/* 窄窗/桌面都让 main.page 严格按滚动区高度收口；
   上面的旧 min-height 会把媒体查询算出的高度又撑回整屏。 */
html.aura-desktop body > main.page {
  min-height: 0 !important;
}
html.aura-desktop .topbar,
html.aura-desktop .site-header,
html.aura-desktop .site-head,
html.aura-desktop .page-head,
html.aura-desktop .app-header,
html.aura-desktop .nav-shell {
  top: var(--adc-h) !important;
}
#adc-frame {
  position: fixed;
  inset: 0;
  z-index: 2147483640;
  pointer-events: none;
  border-radius: var(--adc-radius);
  border: 1px solid rgba(255, 226, 236, .18);
  box-shadow:
    inset 0 0 0 1px rgba(255, 255, 255, .045),
    inset 0 0 46px rgba(255, 148, 180, .035);
}
html.adc-maximized #adc-frame { border-radius: 0; border-color: rgba(255, 226, 236, .08); }

#adc-resize {
  position: fixed;
  inset: 0;
  z-index: 2147483648;
  pointer-events: none;
}
#adc-resize div {
  position: absolute;
  pointer-events: auto;
  background: transparent;
  transition: background .18s;
}
#adc-resize div:hover { background: rgba(255, 154, 184, .28); }
#adc-resize [data-edge="n"] { left: 12px; right: 12px; top: 0; height: 5px; cursor: n-resize; }
#adc-resize [data-edge="s"] { left: 12px; right: 12px; bottom: 0; height: 5px; cursor: s-resize; }
#adc-resize [data-edge="w"] { top: 12px; bottom: 12px; left: 0; width: 5px; cursor: w-resize; }
#adc-resize [data-edge="e"] { top: 12px; bottom: 12px; right: 0; width: 5px; cursor: e-resize; }
#adc-resize [data-edge="nw"] { left: 0; top: 0; width: 14px; height: 14px; cursor: nw-resize; }
#adc-resize [data-edge="ne"] { right: 0; top: 0; width: 14px; height: 14px; cursor: ne-resize; }
#adc-resize [data-edge="sw"] { left: 0; bottom: 0; width: 14px; height: 14px; cursor: sw-resize; }
#adc-resize [data-edge="se"] { right: 0; bottom: 0; width: 14px; height: 14px; cursor: se-resize; }
html.adc-maximized #adc-resize { display: none; }

#adc {
  position: fixed;
  top: 0; left: 0; right: 0;
  z-index: 2147483647;
  height: var(--adc-h);
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 0 12px 0 14px;
  color: rgba(255, 242, 246, .86);
  font-family: "Segoe UI Variable", "Segoe UI", system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
  background: linear-gradient(180deg, rgba(18, 9, 16, .80), rgba(14, 7, 12, .46));
  -webkit-backdrop-filter: blur(30px) saturate(1.45);
  backdrop-filter: blur(30px) saturate(1.45);
  border-bottom: 1px solid rgba(255, 228, 238, .09);
  box-shadow: 0 8px 28px rgba(0, 0, 0, .20);
  -webkit-app-region: drag;
  user-select: none;
  animation: adcBarIn .52s cubic-bezier(.16, 1, .3, 1) both;
}
#adc::after {
  content: "";
  position: absolute;
  left: 12px; right: 12px; bottom: 0;
  height: 1px;
  background: linear-gradient(90deg, transparent, rgba(255, 194, 214, .24), transparent);
  pointer-events: none;
}
.adc-glow {
  position: absolute;
  left: 12%; top: -30px;
  width: 260px; height: 88px;
  pointer-events: none;
  background: radial-gradient(ellipse at center, rgba(255, 122, 164, .26), transparent 70%);
  filter: blur(18px);
  animation: adcGlow 9s ease-in-out infinite;
}
.adc-brand { display: flex; align-items: center; min-width: 0; gap: 9px; }
.adc-mark {
  width: 22px; height: 22px; flex: none; border-radius: 50%;
  position: relative;
  background: radial-gradient(circle at 34% 28%, #fff8fb, #ffc5d7 20%, #9b1d47 56%, #1b050d 100%);
  box-shadow: 0 0 0 1px rgba(255, 231, 239, .20), 0 0 16px rgba(255, 119, 158, .34);
}
.adc-mark::after {
  content: ""; position: absolute; inset: 27%;
  border-radius: 50%;
  background: #19050c;
  box-shadow: inset 0 0 0 1px rgba(255, 220, 232, .16);
}
.adc-word {
  font-family: "Songti SC", "Noto Serif SC", "Times New Roman", serif;
  font-size: clamp(11px, .98vw, 13px);
  letter-spacing: .16em;
  color: rgba(255, 244, 247, .92);
  white-space: nowrap;
}
.adc-word em { font-style: normal; color: rgba(255, 173, 198, .72); }
.adc-divider { width: 1px; height: 13px; background: rgba(255, 229, 238, .14); margin-left: 2px; }
.adc-page {
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  max-width: min(22vw, 180px);
  font-size: clamp(10px, .8vw, 11.5px);
  letter-spacing: .08em;
  color: rgba(255, 224, 233, .46);
}
.adc-center {
  flex: 1;
  display: flex; align-items: center; justify-content: center; gap: 8px;
  opacity: .36;
  pointer-events: none;
}
.adc-center span { display: block; width: min(9vw, 92px); height: 1px; background: linear-gradient(90deg, transparent, rgba(255, 229, 238, .8)); }
.adc-center span:last-child { background: linear-gradient(90deg, rgba(255, 229, 238, .8), transparent); }
.adc-center i { width: 4px; height: 4px; border-radius: 50%; background: rgba(255, 217, 231, .9); box-shadow: 0 0 8px rgba(255, 133, 169, .7); }
.adc-actions { display: flex; align-items: center; gap: 5px; -webkit-app-region: no-drag; margin-left: auto; }
.adc-btn {
  width: 31px; height: 27px;
  display: grid; place-items: center;
  border-radius: 8px;
  color: rgba(255, 233, 240, .60);
  background: transparent;
  border: 1px solid transparent;
  transition: color .18s, background .18s, border-color .18s, transform .18s;
}
.adc-btn svg { width: 13px; height: 13px; pointer-events: none; }
.adc-btn:hover { color: #fff7fa; background: rgba(255, 255, 255, .095); border-color: rgba(255, 230, 239, .10); }
.adc-btn:active { transform: scale(.9); }
.adc-btn--close:hover { color: #fff; background: #b82345; border-color: #d33b5d; }
.adc-btn--max .adc-restore { display: none; }
html.adc-maximized .adc-btn--max .adc-max { display: none; }
html.adc-maximized .adc-btn--max .adc-restore { display: block; }
@keyframes adcBarIn { from { opacity: 0; transform: translateY(-10px); } to { opacity: 1; transform: translateY(0); } }
@keyframes adcPageIn { from { opacity: 0; } to { opacity: 1; } }
@keyframes adcGlow { 0%, 100% { transform: translateX(-8px) scale(1); opacity: .55; } 50% { transform: translateX(18px) scale(1.12); opacity: .9; } }
@media (max-width: 900px) {
  .adc-center { display: none; }
  .adc-page { max-width: 26vw; }
}
@media (max-width: 640px) {
  .adc-word, .adc-divider, .adc-page { display: none; }
  #adc { padding-left: 10px; }
}
@media (prefers-reduced-motion: reduce) {
  #adc, .adc-glow, html.aura-desktop body { animation: none !important; }
}
`;

function makeButton(kind, label, svg) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'adc-btn' + (kind === 'close' ? ' adc-btn--close' : kind === 'max' ? ' adc-btn--max' : '');
  b.title = label;
  b.setAttribute('aria-label', label);
  b.dataset.win = kind;
  b.innerHTML = svg;
  return b;
}

function buildResizeHandles() {
  if (document.getElementById('adc-resize')) return;
  const wrap = document.createElement('div');
  wrap.id = 'adc-resize';
  wrap.setAttribute('aria-hidden', 'true');
  ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].forEach((edge) => {
    const handle = document.createElement('div');
    handle.dataset.edge = edge;
    wrap.appendChild(handle);
  });
  document.documentElement.appendChild(wrap);

  let session = null;
  const start = (event) => {
    if (event.button !== 0) return;
    const handle = event.target.closest('[data-edge]');
    const api = desktopApi;
    if (!handle || !api) return;
    if (document.documentElement.classList.contains('adc-maximized')) return;
    event.preventDefault();
    session = {
      edge: handle.dataset.edge,
      pointerId: event.pointerId,
      el: handle
    };
    try { handle.setPointerCapture(event.pointerId); } catch (e) { }
    api.beginResize(session.edge, event.screenX, event.screenY);
  };
  const move = (event) => {
    if (!session || event.pointerId !== session.pointerId) return;
    const api = desktopApi;
    if (!api) return;
    api.resizeMove(event.screenX, event.screenY);
  };
  const end = (event) => {
    if (!session || (event && event.pointerId !== session.pointerId)) return;
    const api = desktopApi;
    if (api) api.endResize();
    session = null;
  };

  wrap.addEventListener('pointerdown', start);
  window.addEventListener('pointermove', move, true);
  window.addEventListener('pointerup', end, true);
  window.addEventListener('pointercancel', end, true);
  window.addEventListener('blur', () => end());
}

function buildChrome() {
  if (window.top !== window) return;
  if (document.getElementById('adc')) return;

  document.documentElement.classList.add('aura-desktop');
  injectStyle(CHROME_CSS);

  const frame = document.createElement('div');
  frame.id = 'adc-frame';
  frame.setAttribute('aria-hidden', 'true');

  const bar = document.createElement('div');
  bar.id = 'adc';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', '窗口工具栏');
  bar.innerHTML = `
    <div class="adc-glow" aria-hidden="true"></div>
    <div class="adc-brand">
      <span class="adc-mark" aria-hidden="true"></span>
      <span class="adc-word">AURA<em>MEMO</em></span>
      <span class="adc-divider" aria-hidden="true"></span>
      <span class="adc-page" id="adcPage">声迹</span>
    </div>
    <div class="adc-center" aria-hidden="true"><span></span><i></i><span></span></div>
    <div class="adc-actions"></div>
  `;

  const actions = bar.querySelector('.adc-actions');
  actions.appendChild(makeButton('min', '最小化', '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M3.5 8h9"/></svg>'));
  actions.appendChild(makeButton('max', '最大化', '<svg class="adc-max" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="3.2" y="3.2" width="9.6" height="9.6" rx="1.2"/></svg><svg class="adc-restore" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="5.4" y="3.2" width="7.4" height="7.4" rx="1"/><path d="M3.2 5.4v7.4h7.4"/></svg>'));
  actions.appendChild(makeButton('close', '关闭', '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>'));

  document.documentElement.appendChild(frame);
  document.documentElement.appendChild(bar);
  buildResizeHandles();

  actions.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-win]');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    const kind = btn.dataset.win;
    if (kind === 'min') desktopApi.minimize();
    else if (kind === 'max') desktopApi.toggleMaximize();
    else if (kind === 'close') desktopApi.close();
  });

  bar.addEventListener('dblclick', (e) => {
    if (e.target.closest('[data-win]')) return;
    desktopApi.toggleMaximize();
  });

  let downAt = 0;
  bar.addEventListener('pointerdown', () => { downAt = Date.now(); });
  bar.addEventListener('click', (e) => {
    if (Date.now() - downAt > 320 && !e.target.closest('[data-win]')) return;
  });

  function syncWindowState() {
    const api = desktopApi;
    if (!api) return;
    const apply = (state) => {
      const max = !!(state && state.maximized);
      document.documentElement.classList.toggle('adc-maximized', max);
      const btn = actions.querySelector('[data-win="max"]');
      if (btn) btn.title = max ? '还原' : '最大化';
    };
    try { api.onState(apply); } catch (e) { }
    try { api.state().then(apply).catch(() => { }); } catch (e) { }
    /* 透明无边框窗口在 Windows 上没有原生 maximize 事件，
       主进程用工作区边界模拟最大化；轮询兜底确保按钮/圆角同步。 */
    setInterval(() => {
      try {
        api.state().then(apply).catch(() => { });
      } catch (e) { }
    }, 700);
  }
  if (desktopApi) syncWindowState();
  else setTimeout(syncWindowState, 0);

  updatePageLabel();
  let last = '';
  setInterval(() => {
    const now = location.pathname + location.search;
    if (now !== last) {
      last = now;
      updatePageLabel();
    }
  }, 700);
  window.addEventListener('popstate', updatePageLabel);
}

function updatePageLabel() {
  const el = document.getElementById('adcPage');
  if (!el) return;
  const file = (location.pathname.split('/').pop() || '').toLowerCase();
  const label = PAGE_LABELS[file] || (document.title || '声迹').split(/[·|-]/)[0].trim();
  el.textContent = label || '声迹';
}

function bootChrome() {
  const root = document.documentElement;
  if (!root) return;
  if (root.hasAttribute('data-aura-splash') || root.hasAttribute('data-aura-offline')) {
    /* 启动页/离线页有自己的按钮与样式，不注入主界面标题栏。 */
    return;
  }
  buildChrome();
}

if (!document.documentElement) {
  document.addEventListener('DOMContentLoaded', bootChrome, { once: true });
} else if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootChrome, { once: true });
} else {
  bootChrome();
}

