/* ==========================================================================
   AuraMemo · aura-player.js
   跨页面播放中枢：状态、进度、队列、收藏、迷你播放器
   ========================================================================== */
(function (A) {
  'use strict';

  const P = A.player = {};
  const ext = new Map();
  let inited = false;
  let current = null;
  let playing = false;
  let progress = 0;
  let volume = .55;
  let timer = null;
  let lastSave = 0;
  let lastListenAt = 0;
  let lastTickAt = Date.now();
  let pendingGesture = false;
  let bootPending = false;
  let resumeHandler = null;
  /* 起播瞬间的防误触窗口：部分 ROM 会在点击播放的同时发一次系统暂停，
     或让“轻触续播”的 pointerdown 和播放按钮的 click 同时命中。分开记录
     自动续播/用户播放意图，避免同一次点击被当成“播一下再暂停”。 */
  let lastResumeAt = 0;
  let lastToggleAt = 0;
  let lastPlayIntentAt = 0;
  const RESUME_IGNORE = 'button, a, [role="button"], input, textarea, select, [data-qid], .track-row, .mini-actions, #auraMini';
  let mini = null;
  let miniObserver = null;
  let nativeSignature = '';
  let localQueue = null;
  /* 退后台时的播放意图，用于回前台自检“是否卡在曲尾”。 */
  let hiddenPlaying = false;
  let hiddenAt = 0;

  /* 设备级音量缓存：store 里的 volume 会跟账号快照走，可能在云端回填时
     被旧值覆盖，也可能因为节流还没落盘就退了 App。音量属于“这台设备上一次
     调到哪”，单独写一份同步缓存，启动时优先用它。 */
  const VOLUME_KEY = 'auramemo.volume.v1';

  function readVolumeCache() {
    try {
      const raw = localStorage.getItem(VOLUME_KEY);
      if (raw == null || raw === '') return null;
      const v = parseFloat(raw);
      if (!isFinite(v)) return null;
      return Math.min(1, Math.max(0, v));
    } catch (e) { return null; }
  }

  function writeVolumeCache(v) {
    try { localStorage.setItem(VOLUME_KEY, String(Math.min(1, Math.max(0, v)))); } catch (e) { }
  }

  function applyLoop() {
    if (!A.audio || typeof A.audio.setLoop !== 'function') return;
    /* 只有单曲循环需要原生 loop；列表循环由 ended → next() 处理。 */
    A.audio.setLoop((A.store.player().repeat || 'all') === 'one');
  }

  function queueList() {
    if (localQueue && localQueue.length) return localQueue.filter(t => t && t.id);
    return A.tracks.filter(t => t && t.id);
  }

  function clearPending() {
    if (resumeHandler) {
      window.removeEventListener('pointerdown', resumeHandler, true);
      resumeHandler = null;
    }
    pendingGesture = false;
  }

  /* 移动端浏览器可能允许 <audio> 走时间，却把 AudioContext 留在 suspended：
     这时界面显示“播放中”但完全没声音。延迟检查一次，避免假播放。
     真实音频现在由 <audio> 直接输出，不依赖 AudioContext，因此不再用
     ctx.state 判断，否则会把正常出声的后台播放误判成失败。 */
  function guardAudible() {
    setTimeout(() => {
      if (!playing) return;
      if (A.audio && A.audio.isStream && A.audio.isStream()) return;
      const ctx = A.audio && A.audio.ctx;
      if (!ctx || ctx.state === 'running') return;
      try { A.audio.pause({ silent: true }); } catch (e) { }
      playing = false;
      updateAll();
      if (A.ui && A.ui.toast) A.ui.toast('轻触播放按钮开始播放');
    }, 1500);
  }

  const noMini = () => document.body.dataset.mini === 'false' || /(player|login)\.html/.test(location.pathname) || /index\.html|(\/|^)$/.test(location.pathname);
  const isPlayerPage = () => /player\.html/.test(location.pathname);

  function findTrack(id) {
    const st = A.store && A.store.player ? A.store.player() : null;
    const last = st && st.lastTrack && st.lastTrack.id === id ? st.lastTrack : null;
    const fav = A.store && A.store.favoriteTracks ? A.store.favoriteTracks().find(t => t.id === id) : null;
    /* 歌单/收藏页先把整张列表交给 playQueue，但列表里的曲目可能只是
       题录快照（重启后 A.tracks 里还没有它）。必须从 localQueue 里取，
       否则点击后 findTrack 返回 null，表现就是“点了没反应”。 */
    const queued = localQueue ? localQueue.find(t => t && t.id === id) : null;
    /* 首页「猜你喜欢 / 今日为你」会从最近播放和歌单快照里挑曲目；这些
       快照在重启后不一定还存在于 A.tracks 或 sessionStorage 的 QQ 缓存里。
       如果只查到收藏/上一首，卡片看起来正常、点下去却找不到对象。 */
    const recent = A.store && A.store.recentTracks
      ? (A.store.recentTracks().map(x => x.track).find(t => t && t.id === id) || null)
      : null;
    let inPlaylist = null;
    if (A.store && A.store.playlists) {
      for (const pl of A.store.playlists()) {
        const hit = (pl && pl.tracks || []).find(t => t && t.id === id);
        if (hit) { inPlaylist = hit; break; }
      }
    }
    return A.data.byId(id) || ext.get(id) || (A.qq && A.qq.cached(id)) || queued || last || fav || recent || inPlaylist || null;
  }

  /* 跨文档切页的精确交接：index（星核）与 pages/player.html 是两个文档，
     旧文档的 AudioContext/音频元素会随页面卸载。仅靠 4 秒一次的 persist 恢复
     会退回到几秒前的位置，听感像一个明显停顿。这里在离开前把“音频真实位置 +
     时间戳”写入 sessionStorage，新页面按经过的时间补偿，再只 load/seek 一次。 */
  const HANDOFF_KEY = 'auramemo.play.handoff.v1';
  function readHandoff() {
    try {
      const h = JSON.parse(sessionStorage.getItem(HANDOFF_KEY) || 'null');
      if (h && typeof h.progress === 'number' && Date.now() - (h.at || 0) < 30000) return h;
    } catch (e) { }
    return null;
  }
  function clearHandoff() {
    try { sessionStorage.removeItem(HANDOFF_KEY); } catch (e) { }
  }
  function writeHandoff(position) {
    if (!current) return;
    try {
      sessionStorage.setItem(HANDOFF_KEY, JSON.stringify({
        id: current.id,
        progress: Math.max(0, Number(position) || 0),
        playing: !!playing,
        at: Date.now(),
        duration: current.duration
      }));
    } catch (e) { }
  }

  function persist(extra) {
    const live = current && playing ? A.audio.position() : progress;
    const patch = Object.assign({
      trackId: current ? current.id : (A.data.defaultTrackId || 'srv_we_never_sugarpro'),
      progress: live,
      progressAt: Date.now(),
      playing,
      volume,
      lastTrack: current && A.store.snapshotTrack ? A.store.snapshotTrack(current) : null
    }, extra || {});
    A.store.patchPlayer(patch);
  }

  function emit(name, detail) {
    document.dispatchEvent(new CustomEvent(name, { detail: detail || {} }));
  }

  P.beforePageLeave = function () {
    if (!current) return;
    if (playing) progress = A.audio.position();
    /* 没播放、进度仍停在 0，但 store 里已经有云端恢复的非零进度时，
       不要用 0 覆盖它。典型场景：登录后只打开个人页看一眼就退出，
       播放器还没 init 到云端进度，离开时却把账号里的上次进度清掉。 */
    const stored = A.store && A.store.player ? (A.store.player().progress || 0) : 0;
    if (!playing && progress <= 0 && stored > 0) {
      if (A.store && A.store.flushListen) A.store.flushListen();
      return;
    }
    persist({ progress, progressAt: Date.now() });
    if (A.store && A.store.flushListen) A.store.flushListen();
    writeHandoff(progress);
  };

  function enrichLyrics(track) {
    if (!track || !track.qqMid || !A.qq || !A.qq.enrich) return;
    A.qq.enrich(track).then(updated => {
      if (current && updated && current.id === updated.id) {
        emit('aura:track', { track: current, lyric: true });
      }
    }).catch(() => { });
  }

  /* 旧 QQ 缓存没有专辑封面：补一次网络题录，成功后只重渲染 UI，
     不重新 load/play，避免补封面反而打断正在播放的音乐。 */
  function hydrateCover(track) {
    if (!track || track.cover || !A.qq || !A.qq.hydrateMeta) return;
    A.qq.hydrateMeta(track).then(ok => {
      if (!ok || !current || current.id !== track.id) return;
      emit('aura:track', { track: current });
      updateAll();
    }).catch(() => { });
  }

  function updateMini() {
    if (!mini) return;
    const t = current;
    if (!t) return;
    const cover = mini.querySelector('.mini-cover');
    const coverSrc = A.art.cover(t);
    /* 迷你条每 300ms 刷新一次进度；封面/标题/歌手没变时不要再写 DOM，
       否则会持续触发样式与布局计算，播放页在移动端会更容易掉帧。 */
    if (cover.dataset.src !== coverSrc) {
      cover.dataset.src = coverSrc;
      cover.style.backgroundImage = 'url("' + coverSrc + '")';
    }
    const titleNode = mini.querySelector('.mt-text');
    if (titleNode.dataset.v !== t.title) {
      titleNode.dataset.v = t.title;
      titleNode.textContent = t.title;
    }
    const sub = t.artist + ' · ' + t.mood;
    const subNode = mini.querySelector('.mini-sub');
    if (subNode.dataset.v !== sub) {
      subNode.dataset.v = sub;
      subNode.textContent = sub;
    }
    const eq = mini.querySelector('.eq');
    eq.classList.toggle('playing', playing);
    const btn = mini.querySelector('[data-mini-play]');
    const iconState = playing ? 'pause' : 'play';
    if (btn.dataset.state !== iconState) {
      btn.dataset.state = iconState;
      btn.innerHTML = playing ? A.icon('pause') : A.icon('play');
      btn.setAttribute('aria-label', playing ? '暂停' : '播放');
    }
    mini.querySelector('.mini-progress i').style.width = (progress / t.duration * 100).toFixed(2) + '%';
  }

  function nativeSync() {
    if (!current || !window.AuraNative || !window.AuraNative.syncPlayback) return;
    /* updateAll 每 300ms 跑一次；只在题录/播放状态真正变化时跨进程同步，
       否则会每 300ms 重复 startForegroundService、重建通知并抢焦点。 */
    const signature = (current.id || '') + '|' + (current.title || '') + '|'
      + (current.artist || '') + '|' + (playing ? '1' : '0') + '|'
      + (A.art && A.art.cover ? A.art.cover(current) : '') + '|'
      + (Math.round((current.duration || 0) / 5)) + '|' + (Math.floor(progress / 5));
    if (signature === nativeSignature) return;
    nativeSignature = signature;
    try {
      window.AuraNative.syncPlayback(current.title || '', current.artist || '', !!playing,
        A.art && A.art.cover ? A.art.cover(current) : '', Number(current.duration) || 0, Number(progress) || 0);
    } catch (e) { }
  }

  function updateAll() {
    updateMini();
    emit('aura:playstate', { playing, track: current, progress, duration: current ? current.duration : 0 });
    if (A.ui && current) A.ui.applyMood(current.emotion, { silent: true });
    nativeSync();
  }

  function syncDock() {
    const body = document.body;
    if (!mini) {
      body.classList.remove('has-mini');
      body.style.removeProperty('--mini-h');
      return;
    }
    body.classList.add('has-mini');
    /* 个人页的滚动区按这段实际高度收口，避免固定播放器压住歌单列表。 */
    body.style.setProperty('--mini-h', Math.max(0, Math.round(mini.offsetHeight)) + 'px');
  }

  function buildMini() {
    if (mini || noMini()) return;
    mini = document.createElement('div');
    mini.className = 'mini';
    mini.id = 'auraMini';
    mini.setAttribute('role', 'region');
    mini.setAttribute('tabindex', '0');
    mini.setAttribute('aria-label', '正在播放，打开播放页');
    mini.innerHTML =
      '<div class="mini-cover"></div>' +
      '<div class="mini-meta"><div class="mini-title"><span class="mood-dot"></span><span class="mt-text"></span></div><div class="mini-sub"></div></div>' +
      A.ui.eqHTML(5) +
      '<div class="mini-actions">' +
      '<button class="mini-btn" data-mini-prev type="button" aria-label="上一首" title="上一首">' + A.icon('prev') + '</button>' +
      '<button class="mini-btn mini-play" data-mini-play type="button" aria-label="播放" title="播放 / 暂停">' + A.icon('play') + '</button>' +
      '<button class="mini-btn" data-mini-next type="button" aria-label="下一首" title="下一首">' + A.icon('next') + '</button>' +
      '</div><div class="mini-progress"><i></i></div>';
    document.body.appendChild(mini);
    syncDock();
    if ('ResizeObserver' in window) {
      try {
        miniObserver = new ResizeObserver(syncDock);
        miniObserver.observe(mini);
      } catch (e) { miniObserver = null; }
    } else {
      addEventListener('resize', syncDock, { passive: true });
    }

    /* 直接绑定，避免父容器 role=button / 事件委托在部分触屏浏览器里抢走点击 */
    const prevBtn = mini.querySelector('[data-mini-prev]');
    const nextBtn = mini.querySelector('[data-mini-next]');
    const playBtn = mini.querySelector('[data-mini-play]');
    const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
    if (prevBtn) prevBtn.addEventListener('click', (e) => { stop(e); prev(); });
    if (nextBtn) nextBtn.addEventListener('click', (e) => { stop(e); next(); });
    if (playBtn) playBtn.addEventListener('click', (e) => { stop(e); P.toggle(); });
    [prevBtn, nextBtn, playBtn].forEach(btn => {
      if (!btn) return;
      btn.addEventListener('pointerdown', (e) => e.stopPropagation());
    });

    mini.addEventListener('click', (e) => {
      if (e.target.closest('.mini-actions')) return;
      if (!isPlayerPage()) {
        A.audio.resume();
        A.ui.go(A.ui.url('pages/player.html?id=' + encodeURIComponent(current ? current.id : (A.data.defaultTrackId || 'srv_we_never_sugarpro')) + '&autoplay=1'));
      }
    });
    mini.addEventListener('keydown', (e) => {
      if (e.target.closest('.mini-actions')) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (!isPlayerPage()) A.ui.go(A.ui.url('pages/player.html'));
      }
    });
    updateMini();
  }

  /* —————————————— 核心 API —————————————— */
  P.init = function () {
    if (inited) return;
    /* 登录账号首次打开页面时，先等云端快照回来再初始化播放器：
       否则播放器会先读到默认的 progress 0，把云端进度覆盖掉。
       清空浏览器后 Cookie 还在、localStorage 里却已没有 session，
       此时必须先对一次 /auth/me，等登录态恢复后再判断是否等云端。 */
    const waitCloud = function () {
      if (inited) return;
      if (A.cloud && !A.cloud.ready && A.store && A.store.isLogged()) {
        if (bootPending) return;
        bootPending = true;
        const go = function () { if (!inited) initPlayerOnce(); };
        document.addEventListener('aura:cloudready', go, { once: true });
        setTimeout(go, 1600);
        return;
      }
      initPlayerOnce();
    };
    const boot = function () {
      if (inited) return;
      if (bootPending) return;
      const loggedLocally = !!(A.store && A.store.isLogged && A.store.isLogged());
      /* 只有本地没有登录态时才需要探测 Cookie；已有本地会话直接走原路径。 */
      if (!loggedLocally && A.auth && A.auth.hydrate) {
        bootPending = true;
        A.auth.hydrate().then(function (user) {
          bootPending = false;
          if (user) waitCloud();
          else initPlayerOnce();
        }).catch(function () {
          bootPending = false;
          initPlayerOnce();
        });
        return;
      }
      waitCloud();
    };
    if (A.router && A.router.untracked) {
      A.router.untracked(boot);
    } else {
      boot();
    }
  };

  /* 页面首屏必须等播放器真正恢复完当前曲目再渲染，否则 1.1.7 的异步
     auth / cloud 初始化期间会用默认曲目覆盖正在恢复的 QQ 歌单曲目。 */
  P.whenReady = function (cb) {
    if (inited) {
      try { cb(); } catch (e) { setTimeout(() => { throw e; }, 0); }
      return;
    }
    document.addEventListener('aura:playerready', function () {
      try { cb(); } catch (e) { setTimeout(() => { throw e; }, 0); }
    }, { once: true });
  };

  /* 内页同文档路由：body 被替换后，把迷你播放器重新挂到新 body。
     播放器定时器、AudioContext 与 current/progress 都保持原对象，不重新创建。 */
  P.remount = function () {
    if (!inited) { P.init(); return; }
    startTickTimer(true);
    if (miniObserver) { try { miniObserver.disconnect(); } catch (e) { } miniObserver = null; }
    mini = null;
    buildMini();
    if (playing) {
      /* 路由换 body 不等同于暂停：播放器状态、AudioContext 和调度器都应该原样
         续上。若旧页面的 page capture 曾把音频计时器清掉，这里只补一次调度，
         不会重新 load/seek，避免每次切页都听到一个断点。 */
      A.audio.resume();
      if (!A.audio.playing) {
        A.audio.load(current, progress);
        A.audio.play();
      } else if (A.audio.reconcile) A.audio.reconcile();
      progress = A.audio.position();
    }
    updateAll();
  };

  function initPlayerOnce() {
    if (inited) return;
    inited = true;
    bootPending = false;
    const st = A.store.player();
    /* 跨页交接快照是离开上一页那一刻的真实曲目，优先级高于 store：
       store 可能被其他页面的默认状态覆盖成 w01，单靠 trackId 会让
       QQ 曲目在切到播放器时被强行换回内置第一首。 */
    const handoff = readHandoff();
    const handoffTrack = handoff && handoff.id ? findTrack(handoff.id) : null;
    const lastSnapshot = st.lastTrack && st.lastTrack.id === st.trackId ? st.lastTrack : null;
    volume = st.volume == null ? .55 : st.volume;
    const cachedVolume = readVolumeCache();
    if (cachedVolume != null) volume = cachedVolume;
    current = handoffTrack || findTrack(st.trackId) || lastSnapshot || A.data.tracks[0];
    if (current) ext.set(current.id, current);
    /* 游客恢复到云端曲目时退回内置声景，避免刷新播放页后绕过点击门禁。 */
    if (current && A.access && !A.access.canPlay(current)) {
      current = A.data.tracks.find(t => A.access.canPlay(t)) || current;
      progress = 0;
      playing = false;
      clearHandoff();
    }
    progress = Math.min((handoff && handoff.id === current.id ? handoff.progress : st.progress) || 0, current.duration);

    /* 优先使用离开上一页时的精确快照；没有快照才用 4 秒一次的 store 进度。
       播放中离开时，把离开到新页面加载之间的时间补回去，切页后不会退回几秒。 */
    if (handoff && handoff.id === current.id) {
      const elapsed = handoff.playing ? Math.min((Date.now() - (handoff.at || Date.now())) / 1000, 30) : 0;
      progress = Math.min((handoff.progress || 0) + elapsed, Math.max(0, current.duration - .2));
      clearHandoff();
    }
    /* 冷启动没有 handoff 时直接使用最后一次落盘进度，不再额外补偿时间：
       用户关掉 App 再打开，应该回到离开那一刻，而不是“自己偷偷播了几秒”。 */

    playing = false;
    A.audio.volume = volume;
    applyLoop();
    A.audio.load(current, progress);
    hydrateCover(current);
    /* 以 init 实际恢复到的曲目为准写回 store：避免本页恢复的是跨页 handoff
       里的 QQ 曲目，store 却还停在被其他页面覆盖的 w01。冷启动没有 handoff
       时不要顺手把 progress 写回 0：此时云端进度可能还没回来，写回会让
       账号里的上次进度被默认值覆盖。 */
    if (A.store && A.store.patchPlayer) {
      const patch = { trackId: current.id, progressAt: Date.now() };
      if (handoff && handoff.id === current.id) patch.progress = progress;
      A.store.patchPlayer(patch);
    }
    /* 如果这次是跨页续播，提前进入 auto 缓冲；真正 play 仍由下面的恢复逻辑触发。 */
    if (st.playing && A.audio.streamEl) { try { A.audio.streamEl.preload = 'auto'; } catch (e) { } }
    buildMini();
    updateMini();
    if (st.playing) {
      /* 跨页续播：先在当前文档尝试恢复，成功就无缝继续；
         若浏览器 Autoplay Policy 仍拒绝，再退回“轻触任意处继续”。 */
      playing = false;
      updateAll();
      const restore = () => {
        pendingGesture = false;
        A.audio.resume();
        /* 50ms 前已经 load 过同一首；这里再无条件 load 会重新赋 src，
           让后台续播的那首歌重新建流并跳进度。只在引擎里的曲目确实不是
           当前曲目时才装载。 */
        if (!A.audio.track || A.audio.track.id !== current.id) A.audio.load(current, progress);
        lastPlayIntentAt = Date.now();
        A.audio.play();
        playing = true;
        updateMini();
      };
      setTimeout(restore, 50);
      /* 恢复是否真的出声，由 <audio> 的 playing / pause 事件和音频引擎
         的卡死看门狗来判断。以前这里只看 streamEl.paused，地址失效但
         还在缓冲时会被误判成“已恢复”，页面就永远停在暂停图标 + 0:00。 */
      setTimeout(() => {
        if (!playing) return;
        if (A.audio && A.audio.playing && A.audio.position() <= progress + .08) {
          if (A.ui && A.ui.toast) A.ui.toast('正在缓冲…');
        }
      }, 1200);
    }
    document.addEventListener('aura:trackend', () => { handleEnd(); });
    document.addEventListener('aura:repeat', applyLoop);
    /* 音量是设备级偏好：退后台/关页面时同步落一份，避免只靠 4 秒节流落盘。 */
    window.addEventListener('pagehide', () => writeVolumeCache(volume));
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        hiddenPlaying = playing;
        hiddenAt = Date.now();
        writeVolumeCache(volume);
      } else if (hiddenPlaying && hiddenAt && Date.now() - hiddenAt > 2500) {
        reconcileEnd();
      }
    });
    /* 服务端曲库刷新后，当前曲目可能仍是首屏缓存里的旧对象（例如上传后
       文件地址从 .flac 换成了更通用的 .mp3）。按 id 重新绑定，避免继续播放旧地址。 */
    document.addEventListener('aura:tracks', () => {
      if (!current) return;
      const fresh = findTrack(current.id);
      if (!fresh || fresh.streamUrl === current.streamUrl) return;
      const wasPlaying = playing;
      current = fresh;
      A.audio.load(current, progress || 0);
      if (wasPlaying) { A.audio.resume(); A.audio.play(); }
      updateAll();
    });
    document.addEventListener('aura:audioerror', (e) => {
      const d = (e && e.detail) || {};
      /* 不再把 code 4 这种技术错误抛给用户；引擎已经自动换过 MP3，
         这里只给一句可理解的结果，避免“换浏览器”的误导。 */
      const msg = d.fatal
        ? '这首歌暂时无法播放，请稍后再试'
        : '音频加载失败，请稍后重试';
      if (A.ui && A.ui.toast) A.ui.toast(msg);
    });
    document.addEventListener('aura:audioloading', (e) => {
      if (!current || !e.detail || e.detail.trackId !== current.id) return;
      /* 换源恢复对用户应当是静默的：只在控制台留痕，不再弹
         “正在重新获取播放地址”打断听歌。 */
      console.info('[AuraMemo] 正在重新获取播放地址', e.detail.message || '');
    });
    /* 真实音频的元数据可能比曲库题录更准（尤其是导入歌单）。
       把真实时长回填到当前曲目，进度条和结束时间立即对齐。 */
    document.addEventListener('aura:trackmeta', (e) => {
      const d = (e && e.detail) || {};
      if (!current || !d.trackId || d.trackId !== current.id || !d.duration) return;
      current.duration = d.duration;
      progress = Math.min(progress, current.duration);
      updateAll();
    });
    /* 音频引擎在 m4a 失败后自动换 MP3 重播，真正的播放状态可能晚于
       playTrack 的同步返回。这里把引擎状态补回播放器中枢，避免歌已经
       出声、界面还停在暂停图标。 */
    document.addEventListener('aura:audioresumed', (e) => {
      if (!current || !e.detail || !e.detail.trackId || e.detail.trackId !== current.id) return;
      clearPending();
      playing = true;
      persist();
      updateAll();
    });
    document.addEventListener('aura:audiopaused', (e) => {
      if (!current || !e.detail || !e.detail.trackId || e.detail.trackId !== current.id) return;
      const reason = e.detail.reason || '';
      progress = A.audio.position();
      playing = false;
      persist();
      if (A.store && A.store.flushListen) A.store.flushListen();
      updateAll();
      if (reason === 'blocked' && A.ui && A.ui.toast) {
        A.ui.toast('浏览器拦截了自动播放，轻触播放键开始');
      } else if (reason === 'stalled' && A.ui && A.ui.toast) {
        A.ui.toast('网络有点慢，音频加载超时，轻触重试');
      }
    });
    startTickTimer();
    addEventListener('pagehide', () => { try { P.beforePageLeave(); } catch (e) { } });
    addEventListener('beforeunload', () => { try { P.beforePageLeave(); } catch (e) { } });
    document.addEventListener('aura:pageleave', () => { try { P.beforePageLeave(); } catch (e) { } });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        try { persist(); } catch (e) { }
        if (A.store && A.store.flushListen) { try { A.store.flushListen(); } catch (e) { } }
      } else {
        /* Android WebView 回到前台时可能已清掉后台定时器；先强制补启进度
           tick，再恢复音频与 UI，避免“音乐在响但进度条不动”。 */
        startTickTimer(true);
        if (playing) {
          A.audio.resume();
          /* 某些 ROM 会在后台清掉 WebView 的定时器；回到前台时补齐调度器，
             但不重新 load/seek，避免一回到 App 就听到断点。 */
          if (A.audio.reconcile) A.audio.reconcile();
          updateAll();
        }
      }
    });
    if (!noMini()) {
      document.addEventListener('aura:session', () => updateMini());
    }
    if (A.ui && current) A.ui.applyMood(current.emotion, { silent: true });
    emit('aura:track', { track: current });
    enrichLyrics(current);
    try {
      document.dispatchEvent(new CustomEvent('aura:playerready', { detail: { trackId: current && current.id } }));
    } catch (e) { }
  }

  function startTickTimer(reset) {
    if (timer && !reset) return;
    if (timer) {
      try { clearInterval(timer); } catch (e) { }
      timer = null;
    }
    const start = () => { timer = setInterval(tick, 300); };
    /* 播放器是跨页单例，进度 tick 绝不能被打上“当前页面”的标签。
       aura-router 换 body 时会 cleanup 上一页的 intervals；如果 tick 被
       登记进去，从发现页/首页进入播放器后计时器会被杀掉，表现为音频还在
       响，但进度条、歌词和唱片动画全部停住，只有点暂停/播放才刷新一次。
       reset 用于 remount/回前台/重新播放时强制补启，防止任何旧定时器
       已被宿主清掉却仍占着 timer 变量。 */
    if (A.router && typeof A.router.untracked === 'function') A.router.untracked(start);
    else start();
  }

  function tick() {
    if (!current) return;
    if (playing && !pendingGesture && A.audio.playing) {
      /* 真实 <audio> 的 playing / pause 事件会把状态回写到这里；若引擎
         因自动播放被拒、地址过期或系统暂停而停了，就不要再每 300ms
         盲目 play()，那会让 UI 一直停在“假装播放”。 */
      const pos = A.audio.position();
      const d = pos - progress;
      const wall = Math.max(0, (Date.now() - lastTickAt) / 1000);
      lastTickAt = Date.now();
      /* 正常 300ms tick 的增量约 0.3s；ROM 后台节流、桌面切标签时可能
         一次跨过数秒甚至数十秒。只有「音频增量与墙钟增量基本一致」才
         认作真实播放；拖动/跳转会让两者差出很远，不能算成听歌时长。 */
      if (d > 0 && (d < 30 || (wall > 0 && Math.abs(d - wall) < 2))) {
        A.store.addListen(d, current);
        lastListenAt = Date.now();
      }
      progress = pos;
      if (progress >= current.duration - .05 && !(A.audio.streamEl && A.audio.streamEl.loop)) { handleEnd(); return; }
      /* 后台时不再每 300ms 重排迷你播放器/发进度事件，只保留必要的
         进度落盘和通知栏同步，减少 WebView 后台的布局与 IPC 压力。 */
      if (!document.hidden) {
        updateMini();
        emit('aura:progress', { progress, duration: current.duration, track: current });
      } else {
        nativeSync();
        if (Date.now() - lastSave > 10000) { lastSave = Date.now(); persist(); }
        return;
      }
      if (Date.now() - lastSave > 4000) { lastSave = Date.now(); persist(); }
    }
  }

  function handleEnd() {
    if (!current) return;
    const repeat = A.store.player().repeat || 'all';
    if (repeat === 'one') {
      /* 原生 loop 已经自己接上了，这里只补一次进度回写，避免把刚起头的
         新一圈又 seek 到 0。没有原生元素（合成声景）时才手动重播。 */
      const el = A.audio && A.audio.streamEl;
      if (el && el.loop && !el.paused) { progress = A.audio.position(); persist(); return; }
      seek(0); play(); return;
    }
    if (repeat === 'none') {
      progress = current.duration;
      playing = false;
      A.audio.pause({ silent: true });
      persist();
      if (A.store && A.store.flushListen) A.store.flushListen();
      updateAll();
      return;
    }
    next();
  }

  /* 回到前台时，如果后台曾经在播、现在却停在曲尾不动，说明这首歌的
     ended 没能被 WebView 处理（单曲循环已由原生 loop 兜住，这里兜列表
     循环的最后一首和异常暂停）。只处理“停在结尾”这一种情况，不覆盖用户
     主动按下的暂停。 */
  function reconcileEnd() {
    if (!current) return;
    const el = A.audio && A.audio.streamEl;
    if (!el || !el.paused) return;
    const dur = Number(el.duration);
    if (!isFinite(dur) || dur <= 0) return;
    if (!(el.ended || el.currentTime >= dur - .45)) return;
    const repeat = A.store.player().repeat || 'all';
    if (repeat === 'one') {
      try { el.currentTime = 0; } catch (e) { }
      A.audio.resume();
      A.audio.play();
      playing = true;
      progress = 0;
      persist();
      updateAll();
    } else if (repeat === 'all') {
      next();
    }
  }

  P.playTrack = function (id, opts) {
    opts = opts || {};
    const t = findTrack(id);
    if (!t) return P;
    if (!opts.keepQueue) localQueue = null;
    if (A.access && A.access.isCloud(t) && !A.access.isMember()) {
      A.access.blockCloud();
      return P;
    }
    clearPending();
    const wasPlaying = playing;
    // 切歌前先把旧曲目停稳，避免两套声景重叠
    if (wasPlaying) A.audio.pause({ silent: true });
    current = t;
    if (A.store && A.store.recordStart) A.store.recordStart(t);
    progress = Math.max(0, Math.min(opts.progress || 0, t.duration));
    playing = opts.play !== false;
    A.audio.resume();
    applyLoop();
    A.audio.load(t, progress);
    A.audio.setVolume(volume);
    if (playing) {
      lastPlayIntentAt = Date.now();
      A.audio.play();
      playing = A.audio.playing !== false;
    } else {
      A.audio.pause();
      A.audio.seek(progress);
    }
    persist();
    emit('aura:track', { track: t });
    emit('aura:progress', { progress, duration: t.duration, track: t });
    updateAll();
    if (opts.toast !== false && A.ui) A.ui.toast('正在播放 · ' + t.title);
    if (playing) guardAudible();
    enrichLyrics(t);
    hydrateCover(t);
    return P;
  };

  P.playExternal = function (track, opts) {
    if (!track || !track.id) return P;
    if (!track.duration) track.duration = 210;
    ext.set(track.id, track);
    return P.playTrack(track.id, opts);
  };

  P.toggle = function () {
    /* 一次触摸在不同 WebView 上可能派发两次 click；加上 260ms 防抖，
       避免“刚播放又被同一个点击暂停”。 */
    const now = Date.now();
    if (now - lastToggleAt < 260) return playing;
    /* 刚由“轻触任意处续播”拉起（极少数 WebView 仍会把这次 pointerdown
       继续派发成 click），不要再把同一个手势当成暂停。 */
    if (now - lastResumeAt < 420) return playing;
    lastToggleAt = now;
    clearPending();
    if (playing) pause(); else play();
    return playing;
  };

  function play() {
    if (!current) return;
    lastPlayIntentAt = Date.now();
    clearPending();
    /* 用户按下播放是修复 UI 卡死的最后一道保险：无论之前的 tick 是被路由
       清理、被后台节流还是被宿主停掉，这里都重新起一条干净的 300ms 定时器。 */
    startTickTimer(true);
    A.audio.resume();
    /* 暂停后恢复时不要重新 load 一次流媒体：那会重新发 Range 请求、重新
       等 metadata，听起来像“按了播放却没反应”。只有音频引擎里的曲目
       和当前曲目不一致时才重新装载。 */
    if (!A.audio.track || A.audio.track.id !== current.id) A.audio.load(current, progress);
    A.audio.play();
    playing = true;
    persist();
    updateAll();
    guardAudible();
  }

  function pause() {
    clearPending();
    A.audio.pause({ silent: true });
    progress = A.audio.position();
    playing = false;
    persist();
    updateAll();
  }

  P.play = play;
  P.pause = pause;

  /* Android 通知栏 / 锁屏 / 耳机按键回传的控制入口。原生服务只负责转发，
     真正的播放状态仍然以这里为唯一真相，避免通知栏与页面各记一套状态。 */
  P.nativeCommand = function (command, position) {
    if (command === 'seek' || command === 'seekto') {
      if (typeof position === 'number' && isFinite(position)) seek(position);
      return;
    }
    if (command === 'pause') {
      /* 部分 ROM 会在起播瞬间（触摸音/音频焦点切换）向原生服务发一次
         暂停，原生服务再广播回来。刚点播放不到 900ms 的 pause 不当成
         用户意图，交给播放器继续；真正的暂停仍可用页面按钮触发。 */
      if (playing && Date.now() - lastPlayIntentAt < 900) {
        console.info('[AuraMemo] 忽略起播瞬间的原生暂停命令');
        return;
      }
      if (playing) pause();
      return;
    }
    if (command === 'play') {
      if (!playing) play();
      return;
    }
    if (command === 'toggle') {
      P.toggle();
      return;
    }
    if (command === 'next') {
      next();
      return;
    }
    if (command === 'prev') {
      prev();
    }
  };

  P.seek = seek;
  function seek(sec) {
    if (!current) return;
    progress = Math.max(0, Math.min(sec, current.duration));
    A.audio.seek(progress);
    persist();
    emit('aura:progress', { progress, duration: current.duration, track: current });
    updateMini();
  }

  P.next = next;
  function next() {
    if (!current) return;
    const list = queueList();
    if (!list.length) return;
    if (A.store.player().shuffle) {
      let pool = list.filter(t => t.id !== current.id);
      if (!pool.length) pool = list;
      const pick = pool[Math.floor(Math.random() * pool.length)];
      if (pick) P.playTrack(pick.id, { play: true, keepQueue: true });
      return;
    }
    const i = list.findIndex(t => t.id === current.id);
    const target = i < 0 ? list[0] : list[(i + 1) % list.length];
    if (target) P.playTrack(target.id, { play: true, keepQueue: true });
  }

  P.prev = prev;
  function prev() {
    if (!current) return;
    const list = queueList();
    if (!list.length) return;
    const i = list.findIndex(t => t.id === current.id);
    const target = i < 0 ? list[list.length - 1] : list[(i - 1 + list.length) % list.length];
    if (target) P.playTrack(target.id, { play: true, keepQueue: true });
  }

  P.position = () => progress;
  P.playing = () => playing;
  P.current = () => current;
  P.findTrack = findTrack;
  P.duration = () => (current ? current.duration : 0);
  P.track = () => current;

  P.setVolume = function (v) {
    volume = Math.max(0, Math.min(1, v));
    A.audio.setVolume(volume);
    writeVolumeCache(volume);
    persist({ volume });
    emit('aura:volume', { volume });
    updateMini();
  };
  P.volume = () => volume;

  P.toggleShuffle = function () {
    const shuffle = !A.store.player().shuffle;
    A.store.patchPlayer({ shuffle });
    emit('aura:shuffle', { shuffle });
    return shuffle;
  };
  P.shuffle = () => !!A.store.player().shuffle;

  P.toggleRepeat = function () {
    const cur = A.store.player().repeat || 'all';
    const nextMode = cur === 'all' ? 'one' : (cur === 'one' ? 'none' : 'all');
    A.store.patchPlayer({ repeat: nextMode });
    applyLoop();
    emit('aura:repeat', { repeat: nextMode });
    return nextMode;
  };
  P.repeat = () => A.store.player().repeat || 'all';

  P.toggleFav = function (id, track) {
    const target = track || (current && (!id || current.id === id) ? current : findTrack(id));
    return A.store.toggleFav(id || (current && current.id), target);
  };
  P.isFav = function (id) { return A.store.isFav(id || (current && current.id)); };

  P.queue = function () {
    return queueList();
  };
  P.playQueue = function (list, startId) {
    const clean = (list || []).filter(t => t && t.id);
    if (!clean.length) return P;
    clean.forEach(t => ext.set(t.id, t));
    localQueue = clean.slice();
    const start = startId && clean.some(t => t.id === startId) ? startId : clean[0].id;
    return P.playTrack(start, { play: true, keepQueue: true });
  };

  P.register = function (track) {
    if (track && track.id) ext.set(track.id, track);
    return track;
  };
})(window.AURA = window.AURA || {});



