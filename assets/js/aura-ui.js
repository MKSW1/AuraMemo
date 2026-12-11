/* ==========================================================================
   AuraMemo · aura-ui.js
   液态玻璃 UI 套件：全局主题 / 顶栏 / TabBar / 搜索 / 弹层 / 图表 / 页面转场
   ========================================================================== */
(function (A) {
  'use strict';

  const U = A.ui = {};
  /* 所有内页都交给 document 滚动；播放器页虽然全屏，但小屏也会超过 100dvh，
     同样需要可滚动与顶栏安全条，否则底部控制区会落在屏幕外。 */
  try {
    if (/\/pages\//.test(location.pathname)) {
      document.documentElement.classList.add('aura-page');
    }
  } catch (e) { }
  U.root = document.body.dataset.root || '';
  U.inPages = /\/pages\//.test(location.pathname);

  U.qs = (s, el) => (el || document).querySelector(s);
  U.qsa = (s, el) => Array.from((el || document).querySelectorAll(s));
  U.param = (k, d) => {
    try { return new URLSearchParams(location.search).get(k) || d; } catch (e) { return d; }
  };
  U.track = (id) => A.data.byId(id);
  U.cover = (t) => A.art.cover(t);
  U.avatar = (s) => A.art.avatar(s);

  /* ——————————————— 设备性能分档 ———————————————
     不靠“什么牌子”猜，而是把原生低内存标记、核心数、deviceMemory 和
     DPR 合成一个稳定的 low / mid / high 档位。档位只影响特效开销，
     不改变曲库、播放和页面功能。 */
  (function detectDevice() {
    let native = null;
    try {
      if (window.AuraNative && typeof window.AuraNative.deviceProfile === 'function') {
        native = JSON.parse(window.AuraNative.deviceProfile() || '{}');
      }
    } catch (e) { native = null; }
    const cores = Math.max(1, Number(native && native.cores) || navigator.hardwareConcurrency || 4);
    const totalMem = Number(native && native.totalMem) || 0;
    const memory = totalMem ? totalMem / 1e9 : (Number(navigator.deviceMemory) || 0);
    const memoryClass = Number(native && native.memoryClass) || 0;
    const lowRam = !!(native && native.lowRam);
    const dpr = Number(native && native.dpr) || window.devicePixelRatio || 1;
    const coarse = !!(window.matchMedia && matchMedia('(pointer: coarse)').matches);
    let tier = 'high';
    if (lowRam || cores <= 4 || (memory && memory <= 2.5) || (coarse && dpr >= 3 && cores <= 6)) {
      tier = 'low';
    } else if (cores <= 8 || (memory && memory <= 4) || (memoryClass && memoryClass <= 192) || (coarse && dpr >= 2.6)) {
      tier = 'mid';
    }
    const profile = {
      tier, cores, memory, memoryClass, lowRam, dpr, coarse,
      dprCap: tier === 'low' ? 1.12 : (tier === 'mid' ? 1.35 : 1.5),
      particle: tier === 'low' ? .6 : (tier === 'mid' ? .82 : 1),
      manufacturer: (native && native.manufacturer) || '',
      model: (native && native.model) || '',
      refreshRate: Math.max(60, Math.round(Number(native && native.refreshRate) || 60)),
      /* 页面动画跟着屏幕 vsync（120Hz 自动 120）；频谱画布不必画满 120，
         按档位给 30 / 42 / 60fps，既保留律动感又避免 WebView 过热。 */
      frameBudget: tier === 'low' ? 32 : (tier === 'mid' ? 24 : 16)
    };
    A.device = profile;
    try {
      document.documentElement.dataset.perf = tier;
      document.documentElement.dataset.refresh = String(profile.refreshRate);
    } catch (e) { }
    A.ui.device = profile;
  })();

  /* ——————————————— 主题 ——————————————— */
  let lastMoodKey = '';
  U.applyMood = function (moodKey, opts) {
    const m = A.moods[moodKey] || A.moods.warm;
    /* 播放进度每 300ms 触发一次 updateAll；同一情绪不要重复写 CSS 变量，
       否则移动端会持续触发整页样式重算。 */
    if (lastMoodKey === m.key && opts && opts.silent === true) return;
    lastMoodKey = m.key;
    const r = document.documentElement.style;
    r.setProperty('--ac', m.css);
    r.setProperty('--ac2', m.css2);
    r.setProperty('--ac-rgb', m.rgb);
    r.setProperty('--ac2-rgb', m.rgb2);
    r.setProperty('--ac-soft', 'rgba(' + m.rgb + ',.16)');
    document.body.dataset.mood = m.key;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta && (!A.theme || !A.theme.isLight())) meta.setAttribute('content', '#070b0e');
    if (opts && opts.silent !== true) {
      try { localStorage.setItem('auramemo.lastMood', m.key); } catch (e) { }
    }
  };
  U.moodOfTrack = (t) => (t ? A.moods[t.emotion] : A.moods.warm);

  /* ——————————————— 页面根路径 ——————————————— */
  U.url = (p) => U.root + p;

  /* ——————————————— 登录地址 ——————————————— */
  U.loginUrl = function (next) {
    let n = next;
    if (!n) {
      const file = (location.pathname.split('/').pop() || 'index.html') + location.search;
      n = U.inPages ? file : '../index.html';
    }
    return U.url('pages/login.html?next=' + encodeURIComponent(n));
  };

  /* ——————————————— Toast ——————————————— */
  U.toast = function (msg, opts) {
    let stack = U.qs('#toastStack');
    if (!stack) {
      stack = document.createElement('div');
      stack.id = 'toastStack';
      stack.className = 'toast-stack';
      document.body.appendChild(stack);
    }
    const el = document.createElement('div');
    el.className = 'toast';
    el.innerHTML = '<span class="dot"></span><span>' + A.util.esc(msg) + '</span>';
    stack.appendChild(el);
    setTimeout(() => {
      el.classList.add('out');
      setTimeout(() => el.remove(), 380);
    }, (opts && opts.duration) || 3000);
  };

  /* ——————————————— 通用弹层 ——————————————— */
  U.openModal = function (inner, opts) {
    opts = opts || {};
    U.closeModal();
    const overlay = document.createElement('div');
    overlay.className = 'modal';
    overlay.id = 'auraModal';
    overlay.innerHTML = '<div class="modal-card glass glass--deep">' + inner + '</div>';
    document.body.appendChild(overlay);
    document.body.classList.add('no-scroll');
    requestAnimationFrame(() => overlay.classList.add('open'));
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) U.closeModal();
    });
    overlay.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') U.closeModal();
    });
    const closer = overlay.querySelector('[data-close]');
    if (closer) closer.addEventListener('click', U.closeModal);
    if (opts.onMount) opts.onMount(overlay);
    return overlay;
  };
  U.closeModal = function () {
    const el = U.qs('#auraModal');
    if (!el) return;
    el.classList.remove('open');
    document.body.classList.remove('no-scroll');
    setTimeout(() => el.remove(), 320);
  };

  /* ——————————————— 第三方歌单导入 ———————————————
     所有页面共用：发现页、星核曲库抽屉都调用同一个入口。解析交给服务端，
     音频地址交给 A.qq；导入后的曲目写入 A.data 的本地歌单缓存。 */
  U.importPlaylist = function (opts) {
    opts = opts || {};
    const overlay = U.openModal(
      '<div class="modal-head"><h3>导入第三方歌单</h3>' +
      '<button class="icon-btn" data-close aria-label="关闭">' + A.icon('x') + '</button></div>' +
      '<p class="muted" style="font-size:12px;line-height:1.9;margin:0 0 16px">' +
      '支持 QQ 音乐 / 网易云歌单链接，也可以上传 .json 或文本歌单；文本每行一首，格式“歌名 - 歌手”。' +
      'JSON 每首若带 streamUrl / url 直链，可直接导入播放，不依赖 QQ 登录。' +
      '导入后只保存在当前浏览器，不会写回服务端曲库。QQ 私密歌单需要本机 QQ 音乐处于登录态。</p>' +
      '<div class="field" style="margin-bottom:14px"><label for="importPlaylistUrl">歌单链接</label>' +
      '<div class="input-wrap"><span class="lead">' + A.icon('music') + '</span>' +
      '<input class="input" id="importPlaylistUrl" type="url" autocomplete="off" ' +
      'placeholder="https://music.163.com/playlist?id=…"></div></div>' +
      '<div class="field" style="margin-bottom:14px"><label for="importPlaylistFile">上传歌单文件（JSON / TXT）</label>' +
      '<input class="input" id="importPlaylistFile" type="file" accept=".json,.txt,application/json,text/plain"></div>' +
      '<div class="field"><label for="importPlaylistJson">或粘贴歌单 JSON / 文本清单</label>' +
      '<textarea class="textarea" id="importPlaylistJson" placeholder=\'{"tracks":[{"title":"歌名","artist":"歌手","streamUrl":"https://…/song.mp3"}]}\'></textarea></div>' +
      '<div class="muted" id="importPlaylistState" style="font-size:11px;line-height:1.7;min-height:18px;margin-top:10px"></div>' +
      '<div class="modal-actions"><button class="btn btn--ghost" data-close>取消</button>' +
      '<button class="btn btn--primary" id="importPlaylistGo">开始导入</button></div>',
      {
        onMount: (el) => {
          setTimeout(() => { try { el.querySelector('#importPlaylistUrl').focus(); } catch (e) { } }, 80);
        }
      }
    );
    const go = overlay.querySelector('#importPlaylistGo');
    const stateEl = overlay.querySelector('#importPlaylistState');
    const setState = (text, tone) => {
      stateEl.textContent = text || '';
      stateEl.style.color = tone === 'error' ? '#ff8a7a' : tone === 'ok' ? 'var(--ac)' : 'var(--dim)';
    };
    function parseLoose(text) {
      const raw = String(text || '').trim();
      if (!raw) return null;
      try {
        const parsed = JSON.parse(raw);
        const list = Array.isArray(parsed) ? parsed : (parsed.tracks || parsed.songs || parsed.playlist);
        if (Array.isArray(list)) return list;
      } catch (e) { }
      const lines = raw.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
      return lines.map(line => {
        const parts = line.split(/\s+(?:-|—|–|｜|\|)\s+|\t+|\s{2,}/).filter(Boolean);
        if (parts.length >= 2) return { title: parts[0], artist: parts.slice(1).join(' / ') };
        return { title: line, artist: '' };
      }).filter(x => x.title).slice(0, 500);
    }
    const fileInput = overlay.querySelector('#importPlaylistFile');
    if (fileInput) fileInput.addEventListener('change', () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        overlay.querySelector('#importPlaylistJson').value = String(reader.result || '');
        setState('已读取「' + file.name + '」，点“开始导入”解析', 'ok');
      };
      reader.onerror = () => setState('文件读取失败，请重新选择', 'error');
      reader.readAsText(file, 'utf-8');
    });
    go.addEventListener('click', async () => {
      const url = overlay.querySelector('#importPlaylistUrl').value.trim();
      const jsonText = overlay.querySelector('#importPlaylistJson').value.trim();
      let inlineTracks = null;
      if (jsonText) {
        try {
          inlineTracks = parseLoose(jsonText);
          if (!Array.isArray(inlineTracks)) throw new Error('JSON 需要是数组，或包含 tracks 字段');
          if (!inlineTracks.length) throw new Error('没有识别到歌曲行');
        } catch (e) {
          setState('歌单内容解析失败：' + (e.message || '格式不正确'), 'error');
          return;
        }
      }
      if (!url && !inlineTracks) {
        setState('请先粘贴歌单链接，或粘贴 JSON', 'error');
        return;
      }
      go.disabled = true;
      setState('正在解析歌单…');
      try {
        const res = await A.qq.importPlaylist(url, (s) => {
          if (s && s.phase === 'urls') {
            setState('正在获取播放地址 ' + s.done + ' / ' + s.total + '…');
          }
          if (s && s.phase === 'match') {
            setState('正在匹配第 ' + (s.done + 1) + ' / ' + s.total + ' 首：' + (s.title || ''));
          }
        }, inlineTracks);
        if (!res.tracks.length) throw new Error('没有匹配到可播放的曲目');
        const pl = A.data.addImportedPlaylist(res);
        U.closeModal();
        U.toast('已导入「' + (pl ? pl.name : res.name) + '」· ' + res.tracks.length + ' 首' +
          (res.skipped ? '（跳过 ' + res.skipped + ' 首）' : ''));
        if (opts.onImported) opts.onImported(pl, res);
      } catch (e) {
        const msg = (e && e.message) || (A.qq && A.qq.lastError) || '导入失败';
        setState(/NO_API|当前环境/.test(msg) ? '请确认网络与 AuraMemo 服务可用；QQ 歌单还需要本机 QQ 音乐处于登录态' : msg, 'error');
      } finally {
        go.disabled = false;
      }
    });
    return overlay;
  };

  /* ——————————————— 新建歌单 / 加入歌单 ———————————————
     收藏、播放器、发现页共用。歌单存在本机，不写服务端。 */
  U.createPlaylistDialog = function (opts) {
    opts = opts || {};
    const overlay = U.openModal(
      '<div class="modal-head"><h3>新建歌单</h3><button class="icon-btn" data-close aria-label="关闭">' + A.icon('x') + '</button></div>' +
      '<div class="field" style="margin-bottom:12px"><label for="newPlaylistName">歌单名称</label>' +
      '<input class="input" id="newPlaylistName" maxlength="24" placeholder="例如：夜里慢慢听"></div>' +
      '<div class="field" style="margin-bottom:14px"><label for="newPlaylistDesc">一句描述（可选）</label>' +
      '<input class="input" id="newPlaylistDesc" maxlength="80" placeholder="给这组声音一个注脚"></div>' +
      '<div class="modal-actions"><button class="btn btn--ghost" data-close>取消</button>' +
      '<button class="btn btn--primary" id="createPlaylistGo">创建歌单</button></div>',
      { onMount: (el) => setTimeout(() => { try { el.querySelector('#newPlaylistName').focus(); } catch (e) { } }, 80) }
    );
    overlay.querySelector('#createPlaylistGo').addEventListener('click', () => {
      const name = overlay.querySelector('#newPlaylistName').value.trim();
      const desc = overlay.querySelector('#newPlaylistDesc').value.trim();
      if (!name) { U.toast('先给歌单起个名字'); return; }
      const pl = A.store.createPlaylist(name, desc);
      if (!pl) { U.toast('歌单名称不能为空'); return; }
      U.closeModal();
      U.toast('已创建「' + pl.name + '」');
      if (opts.onCreated) opts.onCreated(pl);
    });
    return overlay;
  };

  /* 歌单详情里的“添加歌曲”：从本地曲库、其他歌单、收藏、最近播放和
     QQ 音乐云端结果里多选加入。本地曲库在 1.1.2 收敛为单曲后，
     只搜本地会出现“惊鸿一面”这类云端歌搜不到的情况。 */
  U.pickTracksForPlaylist = function (playlist, opts) {
    opts = opts || {};
    if (!playlist) { U.toast('先打开一张歌单'); return null; }
    const existing = new Set((playlist.tracks || []).map(t => String(t.id)));
    const baseSeen = new Set();
    const basePool = [];
    const addBase = (arr) => (arr || []).forEach(t => {
      if (!t || !t.id || baseSeen.has(String(t.id))) return;
      if (A.access && !A.access.canPlay(t)) return;
      baseSeen.add(String(t.id));
      basePool.push(t);
    });
    addBase(A.tracks);
    addBase(A.store.favoriteTracks ? A.store.favoriteTracks() : []);
    addBase(A.store.recentTracks ? A.store.recentTracks().map(x => x.track) : []);
    if (A.store.playlists) {
      A.store.playlists().forEach(pl => addBase(pl && pl.tracks));
    }
    const initialAdded = existing.size;
    let added = 0;
    let cloudPool = [];
    let cloudTimer = null;
    let cloudSeq = 0;
    let cloudLoading = false;
    let cloudHint = '';
    const canSearchCloud = () => !!A.qq && A.qq.ready() && !!A.access && A.access.isMember();

    const overlay = U.openModal(
      '<div class="modal-head pl-picker-head"><div><h3>添加到歌单</h3>' +
      '<p class="pl-picker-sub">「' + A.util.esc(playlist.name) + '」 · 点一首歌即可加入，可连续添加</p></div>' +
      '<button class="icon-btn" data-close aria-label="关闭">' + A.icon('x') + '</button></div>' +
      '<div class="input-wrap pl-picker-search"><span class="lead">' + A.icon('search') + '</span>' +
      '<input class="input" id="plPickerSearch" type="search" placeholder="搜索歌名、歌手或情绪" autocomplete="off"></div>' +
      '<div class="pl-picker-list" id="plPickerList"></div>' +
      '<div class="modal-actions pl-picker-actions"><span class="pl-picker-count" id="plPickerCount">已加入 ' + initialAdded + ' 首</span>' +
      '<button class="btn btn--primary" data-close>完成</button></div>',
      { onMount: (el) => {
        const list = el.querySelector('#plPickerList');
        const count = el.querySelector('#plPickerCount');
        const search = el.querySelector('#plPickerSearch');

        const matches = (t, query) => {
          if (!query) return true;
          const mood = (A.moods[t.emotion] || {}).label || '';
          return (String(t.title || '') + ' ' + String(t.artist || '') + ' ' +
            String(t.album || '') + ' ' + String(t.mood || '') + ' ' + String(mood))
            .toLowerCase().includes(query);
        };

        const rowHTML = (t) => {
          const on = existing.has(String(t.id));
          return '<button class="pl-pick-row' + (on ? ' is-added' : '') + '" type="button" data-track-id="' +
            A.util.esc(String(t.id)) + '"' + (on ? ' disabled' : '') + '>' +
            '<span class="pl-mini-cover"><img src="' + A.util.esc(A.art.cover(t)) + '" alt="" loading="lazy"></span>' +
            '<span class="pl-pick-meta"><b>' + A.util.esc(t.title) + '</b><em>' +
            A.util.esc(t.artist || '未知声部') + ' · ' + A.util.esc((A.moods[t.emotion] || A.moods.warm).label) + '</em></span>' +
            '<span class="pl-pick-plus">' + (on ? A.icon('check') : A.icon('plus')) + '</span></button>';
        };

        const render = (q) => {
          const query = String(q || '').trim().toLowerCase();
          const localItems = basePool.filter(t => matches(t, query));
          const cloudItems = cloudPool.filter(t => matches(t, query));
          let html = localItems.map(rowHTML).join('');
          if (cloudItems.length) {
            html += '<div class="pl-picker-cloud-head"><span>QQ 音乐 · 云端结果</span><em>' +
              cloudItems.length + ' 首</em></div>' + cloudItems.map(rowHTML).join('');
          }
          if (!html && cloudLoading) {
            html = '<div class="pl-picker-empty">正在搜索 QQ 音乐云端曲库…</div>';
          } else if (!html) {
            if (query && !canSearchCloud()) {
              html = '<div class="pl-picker-empty">当前只能搜索本地曲库。<br>登录后可搜索 QQ 音乐云端曲库。</div>';
            } else if (query && cloudHint) {
              html = '<div class="pl-picker-empty">' + A.util.esc(cloudHint) + '</div>';
            } else {
              html = '<div class="pl-picker-empty">没有找到匹配的歌曲，换个关键词试试。</div>';
            }
          } else if (cloudLoading) {
            html += '<div class="pl-picker-empty">正在搜索 QQ 音乐云端曲库…</div>';
          } else if (cloudHint && query) {
            html += '<div class="pl-picker-empty">' + A.util.esc(cloudHint) + '</div>';
          }
          list.innerHTML = html;
          list.querySelectorAll('[data-track-id]').forEach(btn => {
            btn.addEventListener('click', () => {
              if (btn.disabled) return;
              const t = basePool.concat(cloudPool).find(x => String(x.id) === String(btn.dataset.trackId));
              if (!t) return;
              const res = A.store.addToPlaylist(playlist.id, t);
              if (!res.ok) {
                if (res.reason === 'duplicate') {
                  existing.add(String(t.id));
                  btn.disabled = true;
                  btn.classList.add('is-added');
                  btn.querySelector('.pl-pick-plus').innerHTML = A.icon('check');
                } else {
                  U.toast('加入失败，请重试');
                }
                return;
              }
              existing.add(String(t.id)); added += 1;
              btn.disabled = true; btn.classList.add('is-added');
              btn.querySelector('.pl-pick-plus').innerHTML = A.icon('check');
              count.textContent = '已加入 ' + (initialAdded + added) + ' 首';
              count.classList.remove('pop'); void count.offsetWidth; count.classList.add('pop');
              if (opts.onAdded) opts.onAdded(res.playlist, t);
            });
          });
        };

        const loadCloud = async (q, seq) => {
          cloudLoading = false;
          cloudHint = '';
          if (!q) { render(q); return; }
          if (!canSearchCloud()) {
            cloudHint = '登录后可搜索 QQ 音乐云端曲库';
            render(q);
            return;
          }
          cloudLoading = true;
          render(q);
          try {
            const result = await A.qq.search(q);
            if (seq !== cloudSeq) return;
            const qLower = q.toLowerCase();
            cloudPool = (result || []).filter(t => t && t.id &&
              (!A.access || A.access.canPlay(t)));
            cloudPool.sort((a, b) => {
              const at = String(a.title || '').toLowerCase();
              const bt = String(b.title || '').toLowerCase();
              const ar = at === qLower ? 0 : at.startsWith(qLower) ? 1 : 2;
              const br = bt === qLower ? 0 : bt.startsWith(qLower) ? 1 : 2;
              return ar - br;
            });
            if (!cloudPool.length && A.qq.lastError) {
              cloudHint = 'QQ 音乐云端暂不可用，只显示本地曲库';
            }
          } catch (e) {
            if (seq === cloudSeq) cloudHint = 'QQ 音乐云端暂不可用，只显示本地曲库';
          } finally {
            if (seq === cloudSeq) {
              cloudLoading = false;
              render(q);
            }
          }
        };

        const schedule = () => {
          const q = search.value.trim();
          const seq = ++cloudSeq;
          clearTimeout(cloudTimer);
          cloudPool = [];
          cloudHint = '';
          cloudLoading = false;
          render(q);
          if (!q) return;
          cloudTimer = setTimeout(() => {
            if (seq === cloudSeq) loadCloud(q, seq);
          }, 300);
        };
        search.addEventListener('input', schedule);
        render('');
      } }
    );
    return overlay;
  };

  U.addToPlaylist = function (track) {
    if (!track || !track.id) { U.toast('先选一首歌'); return; }
    if (A.access && !A.access.isMember() && A.access.isCloud(track)) { A.access.blockCloud(); return; }
    const list = A.store.playlists();
    const rows = list.length
      ? list.map(pl => {
          const first = (pl.tracks || [])[0];
          const art = first && first.cover
            ? '<img src="' + A.util.esc(first.cover) + '" alt="" loading="lazy">'
            : '<span class="pl-mini-fallback">' + A.icon('list') + '</span>';
          return '<button class="pl-pick-row" type="button" data-pl="' + pl.id + '">' +
            '<span class="pl-mini-cover">' + art + '</span>' +
            '<span class="pl-pick-meta"><b>' + A.util.esc(pl.name) + '</b><em>' + (pl.tracks.length ? pl.tracks.length + ' 首' : '空歌单') + '</em></span>' +
            '<span class="pl-pick-plus">' + A.icon('plus') + '</span></button>';
        }).join('')
      : '<div class="pl-pick-empty">还没有歌单，先创建一个。</div>';
    const overlay = U.openModal(
      '<div class="modal-head"><h3>加入歌单</h3><button class="icon-btn" data-close aria-label="关闭">' + A.icon('x') + '</button></div>' +
      '<div class="pl-current"><span class="pl-current-cover"><img src="' + A.util.esc(A.art.cover(track)) + '" alt=""></span>' +
      '<span><b>' + A.util.esc(track.title) + '</b><em>' + A.util.esc(track.artist) + '</em></span></div>' +
      '<div class="pl-pick-list">' + rows + '</div>' +
      '<div class="pl-inline-create"><input class="input" id="quickPlaylistName" maxlength="24" placeholder="新歌单名称">' +
      '<button class="btn btn--sm btn--primary" id="quickPlaylistGo">新建并加入</button></div>',
      {
        onMount: (el) => {
          el.querySelectorAll('[data-pl]').forEach(btn => btn.addEventListener('click', () => {
            const res = A.store.addToPlaylist(btn.dataset.pl, track);
            if (!res.ok) { U.toast(res.reason === 'duplicate' ? '这首歌已经在歌单里了' : '加入失败，请重试'); return; }
            U.closeModal();
            U.toast('已加入「' + res.playlist.name + '」');
          }));
        }
      }
    );
    overlay.querySelector('#quickPlaylistGo').addEventListener('click', () => {
      const name = overlay.querySelector('#quickPlaylistName').value.trim();
      if (!name) { U.toast('先给歌单起个名字'); return; }
      const pl = A.store.createPlaylist(name);
      if (!pl) return;
      const res = A.store.addToPlaylist(pl.id, track);
      if (!res.ok) { U.toast('歌单已创建，但这首歌加入失败'); return; }
      U.closeModal();
      U.toast('已创建并加入「' + pl.name + '」');
    });
    return overlay;
  };

  U.confirm = function (o) {
    o = o || {};
    return new Promise((resolve) => {
      const overlay = U.openModal(
        '<div class="modal-head"><h3>' + A.util.esc(o.title || '确认操作') + '</h3>' +
        '<button class="icon-btn" data-close aria-label="关闭">' + A.icon('x') + '</button></div>' +
        '<p class="muted" style="font-size:13px;line-height:1.9">' + (o.message || '') + '</p>' +
        '<div class="modal-actions">' +
        '<button class="btn btn--ghost" data-close>取消</button>' +
        '<button class="btn ' + (o.danger ? 'btn--primary' : 'btn--primary') + '" data-ok>' + A.util.esc(o.okText || '确认') + '</button>' +
        '</div>'
      );
      const ok = overlay.querySelector('[data-ok]');
      ok.addEventListener('click', () => { U.closeModal(); resolve(true); });
      overlay.addEventListener('click', (e) => { if (e.target === overlay) resolve(false); });
      const closeBtn = overlay.querySelector('.icon-btn');
      if (closeBtn) closeBtn.addEventListener('click', () => resolve(false));
    });
  };

  /* ——————————————— 搜索 ——————————————— */
  U.search = function () {
    const tracks = A.tracks;
    const overlay = U.openModal(
      '<div class="modal-head"><h3 class="serif">搜索声迹</h3>' +
      '<button class="icon-btn" data-close aria-label="关闭">' + A.icon('x') + '</button></div>' +
      '<div class="input-wrap" style="margin-bottom:14px"><span class="lead">' + A.icon('search') + '</span>' +
      '<input class="input" id="auraSearchInput" placeholder="搜索歌曲、情绪或艺人…" autocomplete="off"></div>' +
      '<div id="auraSearchResults" style="max-height:46vh;overflow:auto;margin:0 -6px"></div>' +
      '<div class="faint" style="font-size:10px;letter-spacing:.12em;margin-top:14px;text-align:center">' +
      (A.qq.ready() ? '搜索本地曲库与 QQ 音乐云端曲库' : '曲库为项目原创声景 · 登录后可同步你的收藏') + '</div>',
      { onMount: (ov) => {
        const input = ov.querySelector('#auraSearchInput');
        const box = ov.querySelector('#auraSearchResults');
        const localRow = (t) =>
          '<div class="track-row" data-id="' + t.id + '">' +
          '<img class="tr-cover" src="' + U.cover(t) + '" alt="" loading="lazy" decoding="async">' +
          '<div class="tr-meta"><div class="tr-title">' + A.util.esc(t.title) + '</div>' +
          '<div class="tr-sub">' + A.util.esc(t.artist) + ' · ' + A.util.esc(A.moods[t.emotion].label) + '</div></div>' +
          '<span class="tr-dur">' + A.util.fmt(t.duration) + '</span></div>';
        const cloudRow = (t) =>
          '<div class="track-row" data-cloud-id="' + t.id + '">' +
          '<img class="tr-cover" src="' + U.cover(t) + '" alt="" loading="lazy" decoding="async">' +
          '<div class="tr-meta"><div class="tr-title">' + A.util.esc(t.title) + '</div>' +
          '<div class="tr-sub">' + A.util.esc(t.artist) + ' · ' + A.util.esc(t.album || 'QQ 音乐') + '</div></div>' +
          '<span class="tr-dur">云端</span></div>';
        let searchTimer = null;
        let searchSeq = 0;
        let cloudMap = new Map();

        const bindRows = () => {
          box.querySelectorAll('[data-id]').forEach(row => {
            row.addEventListener('click', () => {
              const id = row.dataset.id;
              U.closeModal();
              A.player.playTrack(id, { queue: 'all' });
              if (!/player\.html/.test(location.pathname)) {
                setTimeout(() => U.go(U.url('pages/player.html?id=' + encodeURIComponent(id) + '&autoplay=1')), 120);
              }
            });
          });
          box.querySelectorAll('[data-cloud-id]').forEach(row => {
            row.addEventListener('click', () => {
              const t = cloudMap.get(row.dataset.cloudId);
              if (!t) return;
              U.closeModal();
              A.player.playExternal(t, { toast: false });
              if (!/player\.html/.test(location.pathname)) {
                setTimeout(() => U.go(U.url('pages/player.html?id=' + encodeURIComponent(t.id) + '&autoplay=1')), 120);
              }
            });
          });
          if (A.qqLogin) A.qqLogin.bindOpenButtons(box);
        };

        const render = async (q, withCloud) => {
          const token = ++searchSeq;
          const list = tracks.filter(t => (t.title + t.artist + t.mood + t.tags.join(' ')).toLowerCase().includes(q.toLowerCase()));
          const localHTML = list.map(localRow).join('');
          box.innerHTML = localHTML || (withCloud && A.qq.ready()
            ? '<div class="faint" style="padding:24px;text-align:center;font-size:12px">正在搜索 QQ 音乐云端曲库…</div>'
            : '<div class="faint" style="padding:26px;text-align:center;font-size:12px">没有找到“' + A.util.esc(q) + '”<br>换一个情绪试试，比如“治愈”“雨”“心跳”</div>');
          bindRows();
          if (!withCloud || !q) return;
          if (A.access && !A.access.isMember()) {
            box.innerHTML = localHTML +
              '<div class="search-cloud-head"><span>QQ 音乐 · 云端结果</span><em>需要登录</em></div>' +
              '<div class="faint" style="padding:20px;text-align:center;font-size:12px;line-height:1.8">' +
              '未登录不能试听云端曲库。<br>登录后即可搜索并播放 QQ 音乐与第三方云端歌单。' +
              '<div style="margin-top:10px"><button class="btn btn--sm btn--ghost" type="button" data-cloud-login>登录后解锁</button></div></div>';
            const gate = box.querySelector('[data-cloud-login]');
            if (gate) gate.addEventListener('click', () => A.access.blockCloud());
            return;
          }
          if (!A.qq.ready()) return;

          const cloud = await A.qq.search(q);
          if (token !== searchSeq) return;
          cloudMap = new Map(cloud.map(t => [t.id, t]));
          if (!cloud.length) {
            const reason = A.qq.lastError ? '（' + A.util.esc(A.qq.lastError) + '）' : '';
            box.innerHTML = localHTML +
              '<div class="search-cloud-head"><span>QQ 音乐 · 云端结果</span><em>暂不可用</em></div>' +
              '<div class="faint" style="padding:20px;text-align:center;font-size:12px">没有拿到可播放地址' + reason +
              '。请确认 QQMusicApi 的 3300 服务正常，并打开 QQ 登录窗口更新 Cookie。' +
              '<div style="margin-top:10px"><button class="btn btn--sm btn--ghost" type="button" data-qq-open>打开 QQ 登录窗口</button></div></div>';
            bindRows();
            return;
          }
          box.innerHTML = localHTML +
            '<div class="search-cloud-head"><span>QQ 音乐 · 云端结果</span><em>' + cloud.length + ' 首</em></div>' +
            cloud.map(cloudRow).join('');
          bindRows();
        };

        const schedule = (withCloud) => {
          clearTimeout(searchTimer);
          const q = input.value.trim();
          render(q, false);
          if (!withCloud || !q || !A.qq.ready()) return;
          searchTimer = setTimeout(() => render(q, true), 260);
        };
        input.addEventListener('input', () => schedule(true));
        input.addEventListener('keydown', e => {
          if (e.key === 'Enter') {
            e.preventDefault();
            clearTimeout(searchTimer);
            render(input.value.trim(), true);
          }
        });
        render('', false);
        setTimeout(() => input.focus(), 60);
      }
      }
    );
    return overlay;
  };

  /* ——————————————— 页面跳转 ——————————————— */
  U.go = function (href) {
    /* 切页前同步一次播放位置，并把精确快照写进 sessionStorage。
       新文档首帧就能从正确位置接上，不再退回 4 秒前。 */
    try {
      if (A.player && A.player.beforePageLeave) A.player.beforePageLeave();
      document.dispatchEvent(new CustomEvent('aura:pageleave', { detail: { href } }));
    } catch (e) { }
    if (!A.store.motionOK()) { location.href = href; return; }
    /* 切页瞬间暂停背景视频：旧页遮罩期间不再解码 1080p 视频，
       把 GPU 留给页面合成与转场，视觉上只暗一瞬，不影响进入后的氛围。 */
    try {
      const bgVideo = document.querySelector('.aura-bg-video');
      if (bgVideo && !bgVideo.paused) bgVideo.pause();
    } catch (e) { }
    const veil = document.createElement('div');
    veil.className = 'page-leave';
    document.body.appendChild(veil);
    requestAnimationFrame(() => veil.classList.add('on'));
    setTimeout(() => { location.href = href; }, 380);
  };
  U.bindNav = function () {
    document.addEventListener('click', (e) => {
      const a = e.target.closest('a[data-nav]');
      if (!a) return;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const href = a.getAttribute('href');
      if (!href || href.startsWith('#') || a.target === '_blank') return;
      e.preventDefault();
      U.go(href);
    });
  };

  /* ——————————————— 全局框架 ——————————————— */
  U.mountAmbient = function () {
    if (U.qs('#auraAmbient')) return;
    /* 播放器页自身有不透明深色底，背景视频完全看不见；跳过解码，
       把 GPU/内存留给万花筒、频谱和控制台，消除手机端偶发小卡顿。 */
    const opaquePlayer = /\/pages\/player\.html/.test(location.pathname);
    const frag = document.createElement('div');
    frag.id = 'auraAmbient';
    frag.setAttribute('aria-hidden', 'true');
    /* 播放器页的星芒背景已自带光晕；再叠两层 blur 光球只会让透明桌面窗口
       多合成两张全屏纹理，首帧和播放中都会抢 GPU。 */
    const ambient = opaquePlayer ? '' :
      '<div class="ambient"><span class="orb orb-a"></span><span class="orb orb-b"></span></div>';
    frag.innerHTML =
      '<div class="aura-bg-fallback"></div>' +
      (opaquePlayer ? '' :
        '<video class="aura-bg-video" autoplay muted loop playsinline preload="auto" ' +
        'src="' + U.url('media/reference-space.mp4') + '"></video>') +
      '<div class="aura-bg-veil"></div>' +
      ambient +
      '<div class="grain"></div><div class="vignette"></div>';
    document.body.insertBefore(frag, document.body.firstChild);

    const video = frag.querySelector('.aura-bg-video');
    if (video) {
      const show = () => video.classList.add('is-ready');
      video.addEventListener('loadeddata', show);
      video.addEventListener('canplay', show);
      video.addEventListener('error', () => {
        video.style.display = 'none';
        frag.classList.add('bg-video-failed');
      });
      const p = video.play();
      if (p && p.catch) p.catch(() => {});
      /* 应用退到后台时不再解码装饰视频；回到前台再续播，
         既省电也避免与前台播放器的频谱/唱片动画抢 GPU。 */
      document.addEventListener('visibilitychange', () => {
        try {
          if (document.hidden) video.pause();
          else video.play().catch(() => {});
        } catch (e) { }
      });
    }
  };

  /* ——————————————— 前端壳缓存 ———————————————
     电脑网页端使用 Service Worker 缓存 CSS / JS / WebP / Three.js；
     APK 自带 assets/www 静态副本，不需要再注册，避免 WebView 里叠两层缓存。 */
  U.registerCache = function () {
    try {
      if (!('serviceWorker' in navigator)) return;
      if (/AuraMemoAndroid/i.test(navigator.userAgent || '')) return;
      const secure = location.protocol === 'https:'
        || location.hostname === 'localhost'
        || location.hostname === '127.0.0.1'
        || location.hostname === '[::1]';
      if (!secure) return;
      navigator.serviceWorker.register(U.url('sw.js'), { scope: U.root || './' }).catch(() => {});
    } catch (err) { /* 缓存失败不影响页面本身 */ }
  };

  U.userChipHTML = function () {
    const s = A.store.session();
    const name = s && s.logged ? s.name : '登录';
    let role = '绑定账号';
    if (s && s.logged) {
      if (s.provider === 'email') role = s.role === 'admin' ? '管理员 · 邮箱已验证' : '邮箱 · 已验证';
      else if (s.provider === 'qq') role = 'QQ 音乐 · 已连接';
      else if (s.provider === 'guest') role = '游客模式';
      else if (s.provider === 'campus') role = '校园身份 · 已绑定';
      else role = '手机号 · 已连接';
    }
    const storedAvatar = A.store && A.store.avatar ? A.store.avatar() : '';
    const avatar = s && s.logged ? (s.avatar || storedAvatar || U.avatar(s.avatarSeed || s.name)) : (storedAvatar || U.avatar('声'));
    const href = s && s.logged ? U.url('pages/profile.html') : U.loginUrl();
    return '<a class="user-chip" href="' + href + '" data-nav>' +
      '<span class="avatar"><img src="' + avatar + '" alt="" loading="lazy" decoding="async">' +
      (s && s.logged ? '<span class="online-dot"></span>' : '') + '</span>' +
      '<span class="u-meta"><span class="u-name">' + A.util.esc(name) + '</span>' +
      '<span class="u-role">' + A.util.esc(role) + '</span></span></a>';
  };

  U.mountChrome = function (opts) {
    opts = opts || {};
    U.mountAmbient();
    if (!U.qs('#auraTopbar')) {
      const top = document.createElement('header');
      top.id = 'auraTopbar';
      top.className = 'topbar';
      top.innerHTML =
        '<div class="shell">' +
        '<a class="brand" href="' + U.url('index.html') + '" data-nav>' +
        '<span class="brand-mark">' +
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="12" cy="12" r="10.4" stroke-opacity=".26"/><path d="M12 4 L19 20 H16.4 L14.9 16.4 H9.1 L7.6 20 H5 Z M12 9.2 L9.7 14.8 H14.3 Z" fill="currentColor" fill-rule="evenodd" stroke="none"/></svg>' +
        '</span><span class="brand-text"><span class="brand-name">AURAMEMO</span><span class="brand-sub">声迹 · MUSIC &amp; MOOD</span></span></a>' +
        '<div class="topbar-right">' +
        '<button class="icon-btn" id="auraSearchBtn" aria-label="搜索" title="搜索">' + A.icon('search') + '</button>' +
        '<button class="icon-btn" id="auraThemeBtn" aria-label="切换深浅色" title="切换深浅色">' + (A.theme && A.theme.isLight() ? A.icon('moon') : A.icon('sun')) + '</button>' +
        '<span id="auraUserSlot">' + U.userChipHTML() + '</span>' +
        '</div></div>';
      document.body.appendChild(top);
      top.querySelector('#auraSearchBtn').addEventListener('click', U.search);
      const themeBtn = top.querySelector('#auraThemeBtn');
      if (themeBtn) {
        themeBtn.addEventListener('click', () => { if (A.theme) A.theme.toggle(); });
        document.addEventListener('aura:theme', () => {
          if (A.theme) themeBtn.innerHTML = A.theme.isLight() ? A.icon('moon') : A.icon('sun');
        });
      }
    }
    if (opts.tabbar !== false && !U.qs('#auraTabbar')) {
      const active = opts.active || 'discover';
      const tabs = [
        { key: 'discover', href: U.url('pages/discover.html'), icon: 'compass', label: '发现' },
        { key: 'community', href: U.url('pages/community.html'), icon: 'users', label: '社区' },
        { key: 'diary', href: U.url('pages/diary.html'), icon: 'book', label: '手账' },
        { key: 'profile', href: U.url('pages/profile.html'), icon: 'user', label: '我的' }
      ];
      const nav = document.createElement('nav');
      nav.id = 'auraTabbar';
      nav.className = 'tabbar';
      nav.setAttribute('aria-label', '主导航');
      nav.innerHTML = '<span class="tab-ink"></span>' + tabs.map(t =>
        '<a class="tab ' + (t.key === active ? 'active' : '') + '" href="' + t.href + '" data-nav data-tab="' + t.key + '">' +
        A.icon(t.icon) + '<span>' + t.label + '</span></a>'
      ).join('');
      document.body.appendChild(nav);
      const placeInk = () => {
        const ink = nav.querySelector('.tab-ink');
        const el = nav.querySelector('.tab.active');
        if (!el) { ink.style.opacity = '0'; return; }
        ink.style.opacity = '1';
        ink.style.width = el.offsetWidth + 'px';
        ink.style.transform = 'translateX(' + (el.offsetLeft - 6) + 'px)';
      };
      requestAnimationFrame(placeInk);
      addEventListener('resize', placeInk, { passive: true });
    }
    document.addEventListener('aura:session', () => {
      const slot = U.qs('#auraUserSlot');
      if (slot) slot.innerHTML = U.userChipHTML();
    });
    U.bindNav();
  };

  U.refreshUser = function () {
    const slot = U.qs('#auraUserSlot');
    if (slot) slot.innerHTML = U.userChipHTML();
  };

  /* ——————————————— 页面入场 ——————————————— */
  U.enter = function () {
    if (!A.store.motionOK()) return;
    const veil = document.createElement('div');
    veil.className = 'page-enter';
    document.body.appendChild(veil);
    requestAnimationFrame(() => setTimeout(() => {
      veil.classList.add('done');
      setTimeout(() => veil.remove(), 700);
    }, 60));
  };

  /* ——————————————— 滚动 reveal ——————————————— */
  U.reveal = function () {
    const items = U.qsa('.reveal');
    if (!items.length) return;
    if (!('IntersectionObserver' in window) || !A.store.motionOK()) {
      items.forEach(el => el.classList.add('in'));
      return;
    }
    const io = new IntersectionObserver((entries) => {
      entries.forEach(en => {
        if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); }
      });
    }, { threshold: .12, rootMargin: '0px 0px -6% 0px' });
    items.forEach((el, i) => {
      if (!el.style.getPropertyValue('--d')) el.style.setProperty('--d', (Math.min(i, 8) * .06) + 's');
      io.observe(el);
    });
  };

  /* ——————————————— 范围滑块 ——————————————— */
  U.bindRange = function (el, cb) {
    if (!el) return;
    const update = () => {
      const v = parseFloat(el.value);
      el.style.setProperty('--p', v + '%');
      if (cb) cb(v);
    };
    el.addEventListener('input', update);
    update();
  };

  /* ——————————————— 图表 ——————————————— */
  U.lineChart = function (host, data, opts) {
    if (!host) return;
    opts = opts || {};
    const W = 640, H = 190, padL = 26, padR = 18, padT = 22, padB = 32;
    const innerW = W - padL - padR, innerH = H - padT - padB;
    const values = data.map(d => d.value);
    const max = 5;
    const pts = data.map((d, i) => {
      const x = padL + (data.length === 1 ? innerW / 2 : i * innerW / (data.length - 1));
      const y = padT + innerH - (Math.max(0.4, Math.min(max, d.value)) / max) * innerH;
      return { x, y, label: d.label, value: d.value };
    });
    const smooth = (points) => {
      if (points.length < 2) return '';
      let d = 'M ' + points[0].x + ' ' + points[0].y;
      for (let i = 0; i < points.length - 1; i++) {
        const p0 = points[i - 1] || points[i], p1 = points[i], p2 = points[i + 1], p3 = points[i + 2] || p2;
        const cp1x = p1.x + (p2.x - p0.x) / 6, cp1y = p1.y + (p2.y - p0.y) / 6;
        const cp2x = p2.x - (p3.x - p1.x) / 6, cp2y = p2.y - (p3.y - p1.y) / 6;
        d += ' C ' + cp1x + ' ' + cp1y + ', ' + cp2x + ' ' + cp2y + ', ' + p2.x + ' ' + p2.y;
      }
      return d;
    };
    const line = smooth(pts);
    const area = line ? line + ' L ' + pts[pts.length - 1].x + ' ' + (padT + innerH) + ' L ' + pts[0].x + ' ' + (padT + innerH) + ' Z' : '';
    const gridY = [1, 2, 3, 4, 5].map(v => {
      const y = padT + innerH - (v / max) * innerH;
      return '<line x1="' + padL + '" y1="' + y + '" x2="' + (W - padR) + '" y2="' + y + '" stroke="rgba(255,255,255,.055)" stroke-width="1"/>';
    }).join('');
    const labels = pts.map((p, i) => {
      const anchor = i === 0 ? 'start' : (i === pts.length - 1 ? 'end' : 'middle');
      return '<text x="' + p.x + '" y="' + (H - 10) + '" text-anchor="' + anchor + '" fill="rgba(234,230,219,.42)" font-size="9.5" letter-spacing="1">' + A.util.esc(p.label) + '</text>';
    }).join('');
    const dots = pts.map(p =>
      '<circle cx="' + p.x + '" cy="' + p.y + '" r="3" fill="var(--ac)" stroke="#0a1014" stroke-width="1.4" opacity=".9"/>'
    ).join('');
    const empty = data.every(d => !d.value);
    const html =
      '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" style="width:100%;height:auto;display:block" aria-label="情绪曲线">' +
      '<defs><linearGradient id="moodFill" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" stop-color="var(--ac)" stop-opacity=".32"/>' +
      '<stop offset="1" stop-color="var(--ac)" stop-opacity="0"/>' +
      '</linearGradient></defs>' +
      gridY +
      (empty ? '<line x1="' + padL + '" y1="' + (padT + innerH * .55) + '" x2="' + (W - padR) + '" y2="' + (padT + innerH * .55) + '" stroke="var(--ac)" stroke-opacity=".28" stroke-dasharray="5 7" stroke-width="1.2"/>'
        : '') +
      (area ? '<path d="' + area + '" fill="url(#moodFill)"/>' : '') +
      (line ? '<path d="' + line + '" fill="none" stroke="var(--ac)" stroke-width="1.7" stroke-linecap="round" filter="drop-shadow(0 0 8px rgba(var(--ac-rgb),.5))"/>' : '') +
      dots + labels +
      '</svg>' +
      (empty ? '<div class="faint" style="position:absolute;inset:0;display:grid;place-items:center;font-size:11px;letter-spacing:.16em;pointer-events:none">记录第一篇手账，曲线会在这里生长</div>' : '');
    host.innerHTML = html;
    host.style.position = 'relative';
  };

  U.moodData = function (days, entries) {
    const out = [];
    const today = new Date();
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(today); d.setDate(today.getDate() - i);
      const key = A.util.dateKey(d);
      const e = (entries || []).filter(x => A.util.dateKey(x.createdAt) === key);
      const mood = e.length ? e.reduce((s, x) => s + (A.diaryMood(x.mood).score || 0), 0) / e.length : 0;
      out.push({ label: i === 0 ? '今天' : (d.getMonth() + 1) + '/' + d.getDate(), value: mood, count: e.length });
    }
    return out;
  };

  U.donut = function (host, data, centerLabel, centerSub) {
    if (!host) return;
    const total = data.reduce((s, d) => s + d.value, 0) || 1;
    let a0 = -Math.PI / 2;
    const R = 58, r = 38, cx = 80, cy = 80;
    const arcs = data.map(d => {
      const a1 = a0 + (d.value / total) * Math.PI * 2;
      const large = a1 - a0 > Math.PI ? 1 : 0;
      const p = (rad, ang) => [cx + rad * Math.cos(ang), cy + rad * Math.sin(ang)];
      const [x0, y0] = p(R, a0), [x1, y1] = p(R, a1), [x2, y2] = p(r, a1), [x3, y3] = p(r, a0);
      const dstr = 'M ' + x0 + ' ' + y0 + ' A ' + R + ' ' + R + ' 0 ' + large + ' 1 ' + x1 + ' ' + y1 +
        ' L ' + x2 + ' ' + y2 + ' A ' + r + ' ' + r + ' 0 ' + large + ' 0 ' + x3 + ' ' + y3 + ' Z';
      a0 = a1;
      return '<path d="' + dstr + '" fill="' + d.color + '" opacity=".92"/>';
    }).join('');
    host.innerHTML = '<div style="position:relative;width:160px;height:160px;margin-inline:auto">' +
      '<svg viewBox="0 0 160 160" width="160" height="160" style="display:block">' +
      '<circle cx="80" cy="80" r="58" fill="none" stroke="rgba(255,255,255,.07)" stroke-width="20"/>' +
      arcs + '</svg>' +
      '<div style="position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;line-height:1.2">' +
      '<strong style="font-family:var(--font-serif);font-size:22px;font-weight:500;color:var(--ink)">' + A.util.esc(centerLabel || '') + '</strong>' +
      '<span style="font-size:9px;letter-spacing:.2em;color:var(--dim);margin-top:6px">' + A.util.esc(centerSub || '') + '</span></div></div>';
  };

  U.empty = function (icon, title, sub) {
    return '<div style="padding:48px 20px;text-align:center">' +
      '<div style="width:52px;height:52px;margin:0 auto 16px;border-radius:50%;display:grid;place-items:center;background:rgba(var(--ac-rgb),.09);border:1px solid rgba(var(--ac-rgb),.18);color:var(--ac)">' + (A.icon(icon) || '') + '</div>' +
      '<div class="serif" style="font-size:16px;letter-spacing:.1em">' + A.util.esc(title || '这里还很安静') + '</div>' +
      '<div class="faint" style="font-size:11px;letter-spacing:.1em;margin-top:7px">' + A.util.esc(sub || '') + '</div></div>';
  };

  U.eqHTML = function (n) {
    return '<div class="eq">' + Array.from({ length: n || 5 }, () => '<i></i>').join('') + '</div>';
  };

  /* ——————————————— 图片压缩（手账插图） ——————————————— */
  U.readImage = function (file, cb) {
    if (!file) return;
    if (!/^image\//.test(file.type)) { U.toast('请选择图片文件'); return; }
    if (file.size > 12 * 1024 * 1024) { U.toast('图片请小于 12 MB'); return; }
    const fr = new FileReader();
    fr.onload = () => {
      const img = new Image();
      img.onload = () => {
        const max = 900;
        const scale = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * scale);
        c.height = Math.round(img.height * scale);
        const x = c.getContext('2d');
        x.drawImage(img, 0, 0, c.width, c.height);
        cb(c.toDataURL('image/jpeg', .72));
      };
      img.onerror = () => U.toast('图片读取失败');
      img.src = fr.result;
    };
    fr.onerror = () => U.toast('图片读取失败');
    fr.readAsDataURL(file);
  };

  U.boot = function (opts) {
    opts = opts || {};
    U.enter();
    U.mountChrome(opts);
    U.reveal();
    if (A.player && A.player.init) A.player.init();
    document.addEventListener('aura:track', (e) => {
      const t = e.detail && e.detail.track;
      if (t) U.applyMood(t.emotion);
    });
    const cur = A.player && A.player.current && A.player.current();
    if (cur) U.applyMood(cur.emotion);
  };

  // 脚本只在内页/首页底部加载，此时 body 已存在；统一在这里注册一次，
  // 保证不调用 U.boot 的页面（如首页星核）也能获得静态壳缓存。
  U.registerCache();
})(window.AURA = window.AURA || {});
