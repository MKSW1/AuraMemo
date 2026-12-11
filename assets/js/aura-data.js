/* ==========================================================================
   AuraMemo · aura-data.js
   曲库 / 情绪光谱 / 歌单 / 榜单 / 社区种子数据 + 程序化封面
   —— 所有音乐均为原创虚拟作品，歌词为项目原创文本；可接入真实 QQ 音乐 API。
   ========================================================================== */
(function (A) {
  'use strict';

  /* —————————————— 情绪 → 光谱（与 index.html 三种配色严格对应） —————————————— */
  A.moods = {
    warm: {
      key: 'warm', name: '熔金', en: 'MOLTEN GOLD', css: '#f5b352', css2: '#63d9ff',
      rgb: '245,179,82', rgb2: '99,217,255',
      label: '温暖 · 治愈', desc: '像日落落在肩上，慢下来，让呼吸变轻。',
      spectrum: 'gold'
    },
    cool: {
      key: 'cool', name: '冰蓝', en: 'GLACIER BLUE', css: '#7cd6ff', css2: '#8f9bff',
      rgb: '124,214,255', rgb2: '143,155,255',
      label: '清冷 · 静谧', desc: '雨声、低频与一小片安静的海。',
      spectrum: 'ice'
    },
    passion: {
      key: 'passion', name: '绯红', en: 'CRIMSON PULSE', css: '#ff5d73', css2: '#4ce6cf',
      rgb: '255,93,115', rgb2: '76,230,207',
      label: '热烈 · 心动', desc: '心跳过速的瞬间，把勇气调到最大。',
      spectrum: 'red'
    }
  };

  const lyr = (s) => s.split('\n').map(x => x.trim()).filter(Boolean);

  /* —————————————— 曲库：只保留一首常驻单曲 ——————————————
     早期 12 首内置 WebAudio 合成声景已全部移除。它们并非静态音频，
     而是在手机端实时合成，既占音频线程也容易产生底噪。现在播放器
     只有这一首本地打包的 We Never；云端 / QQ 歌单仍按需加载。 */
  const WE_NEVER_ID = 'srv_we_never_sugarpro';
  A.tracks = [
    {
      id: WE_NEVER_ID, title: 'We Never', artist: 'SugarPro', album: 'We Never',
      emotion: 'cool', mood: '电子', bpm: 120, key: 60, mode: 'minor', energy: .62, seed: 901,
      duration: 162, tags: ['电子', '常驻单曲', 'We Never'],
      intro: '只留下这一首。让低频和回声，重新把房间填满。',
      streamUrl: '/media/kitt%20-%20We%20Never%20%5Bmqms2%5D.mp3',
      cover: '',
      source: 'local', local: true,
      lyrics: lyr(`We never
We never
We never
We never
We never
We never
We never
We never
We never choose
Always wishing for something to come true
We never choose
Always wishing for something to come true
Why can you do
I maybe know love got you
Love got you
Love got you~
Love got you
Love got you~~
We never
We never
We never
We never
We never
We never
We never
We never
We never
We never
We never choose
We never choose
Always wishing for something to come true
Why can you do
I maybe you know love got you
Love got you
We never choose
Always wishing for something to come true
Why can you do
I maybe you know love got you
Love got you
Love got you
Love got you
Love got you
We never
We never
We never
We never
We never
We never
We never, never, never...
We never choose`)
    }
  ];

  A.data = {
    tracks: A.tracks,
    byId(id) { return A.tracks.find(t => t.id === id) || null; },
    moodOf(track) { return A.moods[track && track.emotion] || A.moods.warm; },
    byMood(emotion) { return A.tracks.filter(t => t.emotion === emotion); },
    random(excludeId) {
      const pool = A.tracks.filter(t => t.id !== excludeId);
      if (!pool.length) return A.data.byId(A.data.defaultTrackId) || A.tracks[0] || null;
      return pool[Math.floor(Math.random() * pool.length)];
    },
    nextOf(id) {
      const i = A.tracks.findIndex(t => t.id === id);
      return A.tracks[(i + 1) % A.tracks.length] || A.tracks[0];
    },
    prevOf(id) {
      const i = A.tracks.findIndex(t => t.id === id);
      return A.tracks[(i - 1 + A.tracks.length) % A.tracks.length] || A.tracks[0];
    },
    duration(track) { return track ? track.duration : 0; },
    lyricAt(track, progress) {
      if (!track) return { index: -1, text: '' };
      if (Array.isArray(track.lyricLines) && track.lyricLines.length) {
        let idx = -1;
        for (let i = 0; i < track.lyricLines.length; i++) {
          const line = track.lyricLines[i] || {};
          if (Number(line.t) <= progress + .02) idx = i;
          else break;
        }
        return { index: idx, text: idx >= 0 ? String((track.lyricLines[idx] || {}).text || '') : '' };
      }
      const lyrics = Array.isArray(track.lyrics) ? track.lyrics : [];
      if (!lyrics.length) return { index: -1, text: '' };
      const duration = Number(track.duration);
      if (!Number.isFinite(duration) || duration <= 0) return { index: -1, text: '' };
      const start = 0.08, end = 0.92;
      const span = end - start;
      const n = lyrics.length;
      let idx = Math.floor(((progress / duration) - start) / span * n);
      idx = Math.max(0, Math.min(n - 1, idx));
      return { index: idx, text: lyrics[idx] };
    },
    lyricTimes(track) {
      if (!track) return [];
      if (Array.isArray(track.lyricLines) && track.lyricLines.length) {
        return track.lyricLines.map((line, i) => ({
          t: Number.isFinite(Number(line && line.t)) ? Number(line.t) : 0,
          text: String((line && line.text) || ''),
          index: i
        }));
      }
      /* 旧版 QQ 曲目/云端 lastTrack 可能没有 lyrics 字段；这里必须兜底成空数组，
         否则 renderLyrics -> lyricTimes 会中途抛错，导致后面的进度、播放图标、
         队列全部停更，表现为“切歌后标题变了但时间条和歌词不动”。 */
      const lyrics = Array.isArray(track.lyrics) ? track.lyrics : [];
      const n = lyrics.length, start = 0.08, end = 0.92;
      return lyrics.map((text, i) => ({ t: (start + (end - start) * i / Math.max(1, n - 1)) * track.duration, text, index: i }));
    }
  };

  A.data.defaultTrackId = WE_NEVER_ID;

  /* —————————————— 服务端曲库（管理员导入） —————————————— */
  const SERVER_CACHE_KEY = 'auramemo.serverTracks.v112';
  const SERVER_TRACK_IDS = new Set();

  function normalizeServerTrack(raw) {
    if (!raw || !raw.id) return null;
    const tags = Array.isArray(raw.tags) ? raw.tags : String(raw.tags || '').split(/[,，]/).filter(Boolean);
    const lyrics = Array.isArray(raw.lyrics) ? raw.lyrics : String(raw.lyrics || '').split(/\r?\n/).filter(Boolean);
    return {
      id: String(raw.id),
      title: raw.title || '未命名声部',
      artist: raw.artist || '未知声部',
      album: raw.album || '管理员导入',
      emotion: ['warm', 'cool', 'passion'].includes(raw.emotion) ? raw.emotion : 'warm',
      mood: raw.mood || '温暖',
      duration: Math.max(20, Number(raw.duration) || 200),
      bpm: Math.max(30, Number(raw.bpm) || 70),
      key: Number(raw.key) || 57,
      mode: raw.mode || 'major',
      energy: Number(raw.energy) || .55,
      seed: Number(raw.seed) || 600,
      tags: tags.map(x => String(x).trim()).filter(Boolean).slice(0, 8),
      lyrics: lyrics.map(x => String(x).trim()).filter(Boolean).slice(0, 80),
      intro: raw.intro || '',
      streamUrl: raw.streamUrl || '',
      cover: raw.coverUrl || '',
      source: 'server',
      server: true
    };
  }

  function saveServerCache(list) {
    try {
      const clean = list.map(t => ({
        id: t.id, title: t.title, artist: t.artist, album: t.album, emotion: t.emotion,
        mood: t.mood, duration: t.duration, bpm: t.bpm, key: t.key, mode: t.mode,
        energy: t.energy, seed: t.seed, tags: t.tags, lyrics: t.lyrics, intro: t.intro,
        streamUrl: t.streamUrl, coverUrl: t.cover
      }));
      localStorage.setItem(SERVER_CACHE_KEY, JSON.stringify(clean.slice(0, 80)));
    } catch (e) { }
  }

  A.data.syncServerTracks = function (list, persist) {
    // 云端曲库只对已登录账号开放；游客不能把公开曲库拉进本地曲目表。
    if (A.access && !A.access.isMember()) {
      A.data.clearCloudTracks();
      return [];
    }
    const normalized = (Array.isArray(list) ? list : []).map(normalizeServerTrack).filter(Boolean);
    // 本地保留的一首常驻单曲与云端曲目共用 id：登录后合并元数据，
    // 但不要把它替换成“云端专属”，否则退出登录会把这首也清掉。
    for (let i = A.tracks.length - 1; i >= 0; i--) {
      const t = A.tracks[i];
      if (t && !t.local && (t.source === 'server' || SERVER_TRACK_IDS.has(t.id))) A.tracks.splice(i, 1);
    }
    normalized.forEach(t => {
      const old = A.data.byId(t.id);
      if (old && old.local) {
        Object.assign(old, t, { local: true, source: 'local', server: false });
      } else if (!old) {
        A.tracks.push(t);
        SERVER_TRACK_IDS.add(t.id);
      }
    });
    if (persist) saveServerCache(normalized);
    document.dispatchEvent(new CustomEvent('aura:tracks', { detail: { count: normalized.length } }));
    return normalized;
  };

  A.data.addServerTrack = function (raw, persist) {
    const t = normalizeServerTrack(raw);
    if (!t) return null;
    const old = A.data.byId(t.id);
    if (old && old.local) {
      Object.assign(old, t, { local: true, source: 'local', server: false });
      SERVER_TRACK_IDS.delete(t.id);
      if (persist !== false) saveServerCache([t]);
      document.dispatchEvent(new CustomEvent('aura:tracks', { detail: { updated: old } }));
      return old;
    }
    if (old && (old.source === 'server' || SERVER_TRACK_IDS.has(old.id))) {
      Object.assign(old, t);
    } else {
      A.tracks.push(t);
    }
    SERVER_TRACK_IDS.add(t.id);
    if (persist !== false) saveServerCache(A.tracks.filter(x => x.source === 'server' || SERVER_TRACK_IDS.has(x.id)));
    document.dispatchEvent(new CustomEvent('aura:tracks', { detail: { added: t } }));
    return t;
  };

  A.data.serverTrackIds = () => A.tracks.filter(t => t.source === 'server').map(t => t.id);

  /* 云端推荐曲目：只把当前一份推荐（最多 6 首）注册进内存，方便播放器、
     收藏和首页共用一个 id。它们和导入歌单一样属于云端曲目，游客会被清掉。 */
  A.data.addCloudTracks = function (list, source) {
    const added = [];
    (Array.isArray(list) ? list : []).forEach(raw => {
      if (!raw || !raw.id || !raw.title) return;
      const track = Object.assign({}, raw, {
        source: source || raw.source || 'qq_rec',
        imported: true,
        cover: raw.cover || '',
        streamUrl: raw.streamUrl || ''
      });
      const old = A.data.byId(track.id);
      if (old) Object.assign(old, track);
      else A.tracks.push(track);
      added.push(track);
    });
    if (added.length) document.dispatchEvent(new CustomEvent('aura:tracks', { detail: { count: added.length, cloudRec: true } }));
    return added;
  };

  /* 退出登录 / 游客模式时，把云端曲目从内存曲库摘掉，但保留本机导入
     的个人歌单；localStorage 里的服务端缓存不删，重新登录后下一次
     sync 会恢复，未登录时不会再从缓存把服务端曲库带回界面。 */
  A.data.clearCloudTracks = function () {
    let changed = false;
    for (let i = A.tracks.length - 1; i >= 0; i--) {
      const t = A.tracks[i];
      if (!t || t.source === 'qq_import') continue;
      if (t.source === 'server' || t.source === 'qq_rec' || t.source === 'preview' ||
          t.server === true || t.imported === true || t.qqMid || /^qq_/.test(String(t.id))) {
        A.tracks.splice(i, 1);
        changed = true;
      }
    }
    if (changed) document.dispatchEvent(new CustomEvent('aura:tracks', { detail: { cleared: true } }));
    return changed;
  };

  // 首屏先用缓存注册曲目：即使 player.trackId 指向已导入歌曲，也不会出现“找不到 track”
  try {
    const cached = JSON.parse(localStorage.getItem(SERVER_CACHE_KEY) || '[]');
    cached.forEach(t => {
      const n = normalizeServerTrack(t);
      if (n && !A.data.byId(n.id)) { A.tracks.push(n); SERVER_TRACK_IDS.add(n.id); }
    });
  } catch (e) { }


  /* —————————————— 歌单：只保留常驻单曲 —————————————— */
  A.playlists = [
    { id: 'pl-we-never', name: 'We Never · 常驻单曲', desc: '这一次，只留下这一首。', mood: 'cool', seed: 401, ids: [WE_NEVER_ID] }
  ];
  A.getPlaylist = function (id) {
    const pl = A.playlists.find(p => p.id === id);
    if (!pl) return null;
    return Object.assign({}, pl, { tracks: pl.ids.map(i => A.data.byId(i)).filter(Boolean) });
  };

  /* —————————————— 第三方歌单（本地持久化） ——————————————
     导入的曲目跟随账号浏览器保存，不写服务端。只存题录和当前播放地址；
     播放地址是 QQ 的临时直链，过期后下次导入/重新搜索即可刷新，不会把
     整个歌单变成服务端公共曲库。 */
  const IMPORT_CACHE_KEY = 'auramemo.importedPlaylists.v1';
  /* 一个第三方歌单可能超过 240 首；旧上限会让服务端恢复后只留下尾段
     曲目。这里按浏览器 localStorage 的实际容量放宽，完整歌单仍以
     SQLite 为主副本。 */
  const IMPORT_MAX_TRACKS = 1200;

  function normalizeImportedTrack(raw) {
    if (!raw || !raw.id || !raw.title) return null;
    return {
      id: String(raw.id),
      title: String(raw.title),
      artist: raw.artist || '未知艺术家',
      album: raw.album || '第三方歌单',
      emotion: ['warm', 'cool', 'passion'].includes(raw.emotion) ? raw.emotion : 'warm',
      mood: raw.mood || '温暖',
      bpm: Math.max(30, Number(raw.bpm) || 78),
      key: Number(raw.key) || 57,
      mode: raw.mode || 'major',
      energy: Number(raw.energy) || .55,
      seed: Number(raw.seed) || 700,
      duration: Math.max(20, Number(raw.duration) || 210),
      tags: Array.isArray(raw.tags) ? raw.tags.slice(0, 6) : [],
      lyrics: Array.isArray(raw.lyrics) ? raw.lyrics : [],
      intro: raw.intro || '从第三方歌单导入',
      qqMid: String(raw.qqMid || '').replace(/^qq_/, ''),
      mediaMid: String(raw.mediaMid || raw.media_mid || ''),
      albumMid: raw.albumMid || '',
      singerMid: raw.singerMid || '',
      cover: raw.cover || '',
      coverFallback: raw.coverFallback || '',
      streamUrl: raw.streamUrl || '',
      source: 'qq_import',
      imported: true
    };
  }

  function saveImported() {
    try {
      const tracks = A.tracks.filter(t => t && t.source === 'qq_import')
        .map(t => ({
          id: t.id, title: t.title, artist: t.artist, album: t.album, emotion: t.emotion,
          mood: t.mood, bpm: t.bpm, key: t.key, mode: t.mode, energy: t.energy, seed: t.seed,
          duration: t.duration, tags: t.tags, intro: t.intro, qqMid: t.qqMid,
          mediaMid: t.mediaMid || '', albumMid: t.albumMid, singerMid: t.singerMid, cover: t.cover,
          coverFallback: t.coverFallback, streamUrl: t.streamUrl
        })).slice(-IMPORT_MAX_TRACKS);
      const playlists = A.playlists.filter(p => p && p.imported)
        .map(p => ({ id: p.id, name: p.name, desc: p.desc, mood: p.mood, seed: p.seed, ids: p.ids }))
        .slice(-12);
      localStorage.setItem(IMPORT_CACHE_KEY, JSON.stringify({ tracks, playlists }));
    } catch (e) { }
  }

  A.data.addImportedPlaylist = function (payload) {
    const list = (payload && payload.tracks || []).map(normalizeImportedTrack).filter(Boolean);
    if (!list.length) return null;
    list.forEach(t => {
      const old = A.data.byId(t.id);
      if (old) Object.assign(old, t);
      else A.tracks.push(t);
    });
    const pid = 'imp_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
    const first = list[0];
    const pl = {
      id: pid,
      name: (payload && payload.name) || '导入歌单',
      desc: '导入 · ' + ((payload && payload.provider) || '第三方') + ' · ' + list.length + ' 首',
      mood: first.emotion || 'warm',
      seed: 700 + A.playlists.length,
      ids: list.map(t => t.id),
      imported: true
    };
    A.playlists.unshift(pl);
    /* 导入的歌单同时写入用户歌单状态，保证歌单页、个人中心和导出数据
       与曲库抽屉看到的是同一份，而不是只存在 A.playlists 的内存镜像。 */
    try {
      if (A.store && A.store.importPlaylist) {
        A.store.importPlaylist({
          id: pid, name: pl.name, desc: pl.desc, provider: (payload && payload.provider) || '',
          tracks: list, createdAt: pl.createdAt, updatedAt: pl.updatedAt
        });
      }
    } catch (e) { }
    saveImported();
    document.dispatchEvent(new CustomEvent('aura:tracks', { detail: { count: list.length, imported: true } }));
    document.dispatchEvent(new CustomEvent('aura:playlists', { detail: { playlist: pl } }));
    return pl;
  };

  A.data.removeImportedPlaylist = function (id, opts) {
    const pl = A.playlists.find(p => p.id === id && p.imported);
    if (!pl) return false;
    A.playlists = A.playlists.filter(p => p.id !== id);
    const stillUsed = new Set(A.playlists.reduce((ids, p) => ids.concat(p.ids || []), []));
    A.tracks = A.tracks.filter(t => t.source !== 'qq_import' || stillUsed.has(t.id));
    /* 从歌单页删除时，同步删掉 A.playlists 的镜像；反向删除时 skipStore
       避免和 A.store.deletePlaylist 互相递归。 */
    if (!(opts && opts.skipStore) && A.store && A.store.playlist) {
      const storePl = A.store.playlist(id);
      if (storePl && storePl.imported) A.store.deletePlaylist(id, { skipImport: true });
    }
    saveImported();
    document.dispatchEvent(new CustomEvent('aura:playlists', { detail: { removed: id } }));
    return true;
  };

  A.data.updateImportedPlaylistMeta = function (id, patch) {
    const pl = A.playlists.find(p => p.id === id && p.imported);
    if (!pl) return false;
    if (patch && patch.name != null) pl.name = String(patch.name).slice(0, 24);
    if (patch && patch.desc != null) pl.desc = String(patch.desc).slice(0, 80);
    if (patch && Array.isArray(patch.ids)) pl.ids = patch.ids.slice();
    if (patch && patch.updatedAt) pl.updatedAt = patch.updatedAt;
    saveImported();
    return true;
  };

  /* 旧版本只把导入歌单写进 A.playlists；升级后补齐到 A.store，
     这样歌单页和个人中心也能继续看到历史导入，而不是“更新后消失”。 */
  A.data.migrateImportedPlaylists = function () {
    if (!A.store || !A.store.importPlaylist) return 0;
    let count = 0;
    A.playlists.filter(p => p && p.imported).forEach(pl => {
      if (A.store.playlist(pl.id)) return;
      const tracks = (pl.ids || []).map(id => A.data.byId(id)).filter(Boolean);
      if (!tracks.length) return;
      A.store.importPlaylist({
        id: pl.id, name: pl.name, desc: pl.desc, provider: 'legacy-import',
        tracks, createdAt: pl.createdAt, updatedAt: pl.updatedAt
      });
      count++;
    });
    return count;
  };

  /* 从服务端恢复收藏/歌单时，导入歌单的曲目也必须回到 A.tracks，
     否则歌单页只有 id、播放器找不到题录，点开会是空的。只合并题录，
     不重新上传，也不把曲目发布成公共曲库。 */
  A.data.restoreLibraryPlaylists = function (playlists) {
    const owned = (Array.isArray(playlists) ? playlists : []).filter(p => p && p.imported && p.id);
    let restored = 0;
    owned.forEach(p => {
      const list = (Array.isArray(p.tracks) ? p.tracks : []).map(normalizeImportedTrack).filter(Boolean);
      if (!list.length) return;
      list.forEach(t => {
        const old = A.data.byId(t.id);
        if (old) Object.assign(old, t);
        else A.tracks.push(t);
      });
      let meta = A.playlists.find(x => x.id === p.id);
      const nextMeta = {
        id: p.id,
        name: p.name || '导入歌单',
        desc: p.desc || ('导入 · ' + list.length + ' 首'),
        mood: p.mood || list[0].emotion || 'warm',
        seed: Number(p.seed) || (700 + A.playlists.length),
        ids: list.map(t => t.id),
        imported: true,
        createdAt: p.createdAt || '',
        updatedAt: p.updatedAt || ''
      };
      if (meta) Object.assign(meta, nextMeta);
      else { meta = nextMeta; A.playlists.push(meta); }
      restored++;
    });
    if (restored) {
      saveImported();
      document.dispatchEvent(new CustomEvent('aura:tracks', { detail: { restored: restored, imported: true } }));
      document.dispatchEvent(new CustomEvent('aura:playlists', { detail: { restored: restored } }));
    }
    return restored;
  };

  // 首屏注册已导入的曲目和歌单；即使上次停在导入曲目，也不会出现找不到 track。
  try {
    const data = JSON.parse(localStorage.getItem(IMPORT_CACHE_KEY) || 'null');
    if (data && Array.isArray(data.tracks)) {
      data.tracks.map(normalizeImportedTrack).filter(Boolean).forEach(t => {
        if (!A.data.byId(t.id)) A.tracks.push(t);
      });
    }
    if (data && Array.isArray(data.playlists)) {
      data.playlists.forEach(p => {
        if (!p || !p.id || A.playlists.some(x => x.id === p.id)) return;
        A.playlists.push(Object.assign({ imported: true }, p));
      });
    }
  } catch (e) { }

  A.charts = [
    { id: 'all', name: '常驻单曲', desc: '只留下这一首，反复播放也不会腻', ids: [WE_NEVER_ID] }
  ];

  /* —————————————— 社区种子 —————————————— */
  A.seedPosts = [
    {
      id: 'c1', author: '林间声部', avatarSeed: '林', campus: '河南农业大学', time: '12 分钟前',
      content: '傍晚在操场走了七圈，耳机里一直循环《We Never》。风把云吹成橘色的时候，忽然觉得这一周也没有那么难。',
      trackId: WE_NEVER_ID, topic: '#黄昏歌单', likes: 24, liked: false,
      comments: [{ user: '晚风信笺', text: '第七圈的时候，记得抬头。' }, { user: '小满', text: '同款耳机歌单，收藏了。' }]
    },
    {
      id: 'c2', author: '白噪花园', avatarSeed: '白', campus: '郑州大学', time: '1 小时前',
      content: '雨下了一整晚。把《We Never》的音量调到 30%，窗外的雨声和低频叠在一起，世界终于安静了。',
      trackId: WE_NEVER_ID, topic: '#深夜歌单', likes: 41, liked: false,
      comments: [{ user: '夜航星', text: '30% 是刚刚好的比例。' }]
    },
    {
      id: 'c3', author: '小满', avatarSeed: '满', campus: '河南农业大学', time: '昨天',
      content: '在图书馆门口捡到一张手写的歌单，上面只有一句话：“如果今天很累，就听《We Never》。” 谢谢你，陌生人。',
      trackId: WE_NEVER_ID, topic: '#校园音乐', likes: 33, liked: false,
      comments: [{ user: '林间声部', text: '是我写的。祝你今晚好梦。' }]
    }
  ];

  /* —————————————— 程序化封面 / 头像 —————————————— */
  const coverCache = new Map();
  const avatarCache = new Map();
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  /* 全站唯一的兜底封面：与水墨 A 应用图标同一套视觉。所有曲目在
     没有封面、封面地址失效、或图片加载失败时都会落到这一张，避免
     列表里出现黑块、半张图或破图。 */
  const DEFAULT_COVER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 600 600">
<defs>
  <radialGradient id="fbg" cx="34%" cy="24%" r="88%">
    <stop offset="0" stop-color="#292219"/>
    <stop offset=".48" stop-color="#101317"/>
    <stop offset="1" stop-color="#06080a"/>
  </radialGradient>
  <radialGradient id="fglow" cx="50%" cy="38%" r="56%">
    <stop offset="0" stop-color="#d8bd8c" stop-opacity=".28"/>
    <stop offset=".55" stop-color="#b89968" stop-opacity=".08"/>
    <stop offset="1" stop-color="#b89968" stop-opacity="0"/>
  </radialGradient>
  <linearGradient id="fink" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#f6eddb"/>
    <stop offset=".55" stop-color="#d9c8a9"/>
    <stop offset="1" stop-color="#a99678"/>
  </linearGradient>
  <filter id="fgrain"><feTurbulence type="fractalNoise" baseFrequency=".72" numOctaves="3" stitchTiles="stitch"/><feColorMatrix type="saturate" values="0"/><feComponentTransfer><feFuncA type="linear" slope=".18"/></feComponentTransfer></filter>
</defs>
<rect width="600" height="600" fill="url(#fbg)"/>
<circle cx="300" cy="280" r="250" fill="url(#fglow)"/>
<g fill="none" stroke="#e9dfcb" stroke-opacity=".18">
  <circle cx="300" cy="280" r="205" stroke-width="1"/>
  <circle cx="300" cy="280" r="168" stroke-width=".8" opacity=".7"/>
  <circle cx="300" cy="280" r="132" stroke-width=".6" opacity=".45"/>
</g>
<text x="300" y="350" text-anchor="middle" fill="url(#fink)"
      font-family="Georgia,'Times New Roman','Songti SC',serif"
      font-size="210" font-weight="700" letter-spacing="2">A</text>
<text x="300" y="458" text-anchor="middle" fill="#eee4d3" fill-opacity=".82"
      font-family="Georgia,'Times New Roman','Songti SC',serif"
      font-size="19" letter-spacing="7">AURA MEMO</text>
<text x="300" y="486" text-anchor="middle" fill="#cbb896" fill-opacity=".52"
      font-family="Arial,sans-serif" font-size="9" letter-spacing="4">S H E N G J I · D E F A U L T</text>
<rect width="600" height="600" fill="url(#fgrain)" opacity=".14" style="mix-blend-mode:soft-light"/>
</svg>`;
  let defaultCoverUri = '';

  A.art = {
    defaultCover() {
      if (!defaultCoverUri) {
        defaultCoverUri = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(DEFAULT_COVER_SVG);
      }
      return defaultCoverUri;
    },
    brokenCovers: new Set(),
    probedCovers: new Set(),
    probeCover(url) {
      if (!url || this.probedCovers.has(url) || /^data:/i.test(url)) return;
      this.probedCovers.add(url);
      const probe = new Image();
      probe.onload = () => { this.brokenCovers.delete(url); };
      probe.onerror = () => { this.brokenCovers.add(url); };
      probe.src = url;
    },
    cover(track) {
      if (!track) return this.defaultCover();
      /* 云端曲目（QQ 音乐 / 管理员上传）有真实网络封面时优先使用；
         没有封面、或这个地址已经加载失败过，立即换成统一默认封面。 */
      const cover = typeof track.cover === 'string' ? track.cover.trim() : '';
      if (cover) {
        if (this.brokenCovers.has(cover)) return this.defaultCover();
        this.probeCover(cover);
        return cover;
      }
      if (coverCache.has(track.id)) return coverCache.get(track.id);
      const m = A.moods[track.emotion] || A.moods.warm;
      const seed = track.seed || 1;
      const rnd = (n) => ((seed * 9301 + n * 49297) % 233280) / 233280;
      const title = esc(track.title);
      const char0 = esc(track.title.slice(0, 1));
      const char1 = esc(track.title.slice(1, 2));
      const pad = String(track.id).toUpperCase();
      const rot = (rnd(3) - .5) * 20;
      const cx = 300 + (rnd(1) - .5) * 70, cy = 250 + (rnd(2) - .5) * 60;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 600 600">
<defs>
  <radialGradient id="bg" cx="32%" cy="24%" r="86%">
    <stop offset="0" stop-color="${m.css}" stop-opacity=".22"/>
    <stop offset=".52" stop-color="#10171d"/>
    <stop offset="1" stop-color="#060a0d"/>
  </radialGradient>
  <radialGradient id="orb" cx="38%" cy="32%" r="70%">
    <stop offset="0" stop-color="${m.css}" stop-opacity=".95"/>
    <stop offset=".45" stop-color="${m.css}" stop-opacity=".28"/>
    <stop offset="1" stop-color="${m.css}" stop-opacity="0"/>
  </radialGradient>
  <linearGradient id="line" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="${m.css2}" stop-opacity=".8"/>
    <stop offset="1" stop-color="${m.css}" stop-opacity=".15"/>
  </linearGradient>
  <filter id="grain"><feTurbulence type="fractalNoise" baseFrequency=".8" numOctaves="3" stitchTiles="stitch"/><feColorMatrix type="saturate" values="0"/><feComponentTransfer><feFuncA type="linear" slope=".22"/></feComponentTransfer></filter>
</defs>
<rect width="600" height="600" fill="url(#bg)"/>
<circle cx="${cx}" cy="${cy}" r="210" fill="url(#orb)"/>
<g fill="none" stroke="url(#line)" opacity=".5">
  <circle cx="${cx}" cy="${cy}" r="182" stroke-width="1"/>
  <circle cx="${cx}" cy="${cy}" r="154" stroke-width=".8" opacity=".7"/>
  <circle cx="${cx}" cy="${cy}" r="126" stroke-width=".6" opacity=".5"/>
  <ellipse cx="${cx}" cy="${cy}" rx="240" ry="88" stroke-width=".7" opacity=".45" transform="rotate(${rot} ${cx} ${cy})"/>
</g>
<path d="M ${cx - 150} ${cy + 10} Q ${cx} ${cy - 130} ${cx + 150} ${cy + 10}" fill="none" stroke="${m.css}" stroke-opacity=".7" stroke-width="1.2"/>
<circle cx="${cx + 150}" cy="${cy + 10}" r="2.6" fill="${m.css2}"/>
<text x="46" y="530" fill="#eae6db" fill-opacity=".92" font-family="'Noto Serif SC','Songti SC',serif" font-size="34" letter-spacing="6">${title}</text>
<text x="47" y="566" fill="${m.css}" fill-opacity=".72" font-family="'Space Grotesk',sans-serif" font-size="10" letter-spacing="4">${esc(track.artist).toUpperCase()} · ${pad}</text>
<text x="516" y="64" fill="#eae6db" fill-opacity=".24" font-family="'Marcellus',serif" font-size="11" letter-spacing="3" text-anchor="end">AURA MEMO</text>
<text x="46" y="128" fill="${m.css}" fill-opacity=".20" font-family="'Noto Serif SC','Songti SC',serif" font-size="92" letter-spacing="0">${char0}${char1 ? '<tspan x="46" dy="96" fill-opacity=".12">' + char1 + '</tspan>' : ''}</text>
<rect width="600" height="600" fill="#000" opacity="0" filter="url(#grain)"/>
<rect width="600" height="600" fill="url(#grain)" opacity=".16" style="mix-blend-mode:soft-light"/>
</svg>`;
      const uri = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
      coverCache.set(track.id, uri);
      return uri;
    },
    avatar(nameSeed) {
      const key = String(nameSeed || 'A');
      if (avatarCache.has(key)) return avatarCache.get(key);
      const hash = [...key].reduce((a, c) => a + c.charCodeAt(0), 0);
      const h1 = (hash * 37) % 360, h2 = (h1 + 58) % 360;
      const char = esc(key.slice(0, 1).toUpperCase());
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 160 160">
<defs><linearGradient id="a" x1="0" y1="0" x2="1" y2="1">
<stop offset="0" stop-color="hsl(${h1},46%,46%)"/><stop offset="1" stop-color="hsl(${h2},52%,24%)"/>
</linearGradient>
<radialGradient id="b" cx="30%" cy="24%" r="80%"><stop offset="0" stop-color="#fff" stop-opacity=".5"/><stop offset=".5" stop-color="#fff" stop-opacity="0"/></radialGradient></defs>
<rect width="160" height="160" fill="url(#a)"/>
<circle cx="128" cy="30" r="60" fill="url(#b)" opacity=".7"/>
<circle cx="80" cy="80" r="52" fill="none" stroke="#fff" stroke-opacity=".16" stroke-width="1"/>
<text x="80" y="98" text-anchor="middle" fill="#f4efe2" fill-opacity=".92" font-family="'Noto Serif SC','Songti SC',serif" font-size="46">${char}</text>
</svg>`;
      const uri = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
      avatarCache.set(key, uri);
      return uri;
    }
  };

  /* 任何一张封面图加载失败（QQ 封面 403、跨域、404、半张图）都在捕获阶段
     换成统一默认封面。document 上挂一次，后续动态插入的列表也生效。 */
  if (!window.__auraCoverFallbackBound) {
    window.__auraCoverFallbackBound = true;
    document.addEventListener('error', (e) => {
      const img = e.target;
      if (!img || img.tagName !== 'IMG' || img.dataset.auraDefaultCover === '1') return;
      const src = img.currentSrc || img.src || '';
      if (src && /^(https?:)?\/\//i.test(src)) A.art.brokenCovers.add(src);
      img.dataset.auraDefaultCover = '1';
      try { img.classList.add('is-default-cover'); } catch (err) { }
      img.src = A.art.defaultCover();
    }, true);
  }

  /* —————————————— 图标 —————————————— */
  const I = (d, extra = '') => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" ${extra}>${d}</svg>`;
  A.icons = {
    play: I('<path d="M8 5.6l11 6.4-11 6.4V5.6z" fill="currentColor" stroke="none"/>'),
    pause: I('<path d="M9 5.5v13M15 5.5v13" stroke-width="1.9"/>'),
    prev: I('<path d="M6 5.5v13"/><path d="M18 6.2L9 12l9 5.8V6.2z" fill="currentColor" stroke="none"/>'),
    next: I('<path d="M18 5.5v13"/><path d="M6 6.2L15 12 6 17.8V6.2z" fill="currentColor" stroke="none"/>'),
    heart: I('<path d="M12 20s-7.2-4.4-7.2-9.5A4.1 4.1 0 0 1 12 7.4a4.1 4.1 0 0 1 7.2 3.1C19.2 15.6 12 20 12 20z"/>'),
    heartFill: I('<path d="M12 20s-7.2-4.4-7.2-9.5A4.1 4.1 0 0 1 12 7.4a4.1 4.1 0 0 1 7.2 3.1C19.2 15.6 12 20 12 20z" fill="currentColor" stroke="none"/>'),
    home: I('<path d="M4 10.5L12 4l8 6.5V20h-5v-6H9v6H4V10.5z"/>'),
    compass: I('<circle cx="12" cy="12" r="8.5"/><path d="M15.5 8.5l-2 5-5 2 2-5 5-2z"/>'),
    users: I('<circle cx="9" cy="8.6" r="3.1"/><path d="M3.5 20c0-3.2 2.4-5.4 5.5-5.4S14.5 16.8 14.5 20"/><circle cx="17" cy="9.4" r="2.2"/><path d="M16 14.4c2.6.2 4.5 2.3 4.5 5.2"/>'),
    book: I('<path d="M5 4.5h12a2 2 0 0 1 2 2V20H7a2 2 0 0 1-2-2V4.5z"/><path d="M5 17.5h14"/><path d="M8.5 8h7M8.5 11.5h4.5"/>'),
    user: I('<circle cx="12" cy="8.3" r="3.5"/><path d="M4.8 20c.5-3.7 3.2-5.8 7.2-5.8s6.7 2.1 7.2 5.8"/>'),
    search: I('<circle cx="10.8" cy="10.8" r="6.4"/><path d="M15.6 15.6L21 21"/>'),
    plus: I('<path d="M12 5.5v13M5.5 12h13"/>'),
    x: I('<path d="M6 6l12 12M18 6L6 18"/>'),
    chevron: I('<path d="M9 5.5L15.5 12 9 18.5"/>'),
    arrowLeft: I('<path d="M19 12H5"/><path d="M11 6l-6 6 6 6"/>'),
    more: I('<circle cx="5.5" cy="12" r="1.3" fill="currentColor"/><circle cx="12" cy="12" r="1.3" fill="currentColor"/><circle cx="18.5" cy="12" r="1.3" fill="currentColor"/>'),
    volume: I('<path d="M4 9.5v5h3.5l4.5 3.8V5.7L7.5 9.5H4z"/><path d="M15.5 8.8a4.8 4.8 0 0 1 0 6.4"/><path d="M18 6.5a8 8 0 0 1 0 11"/>'),
    volumeOff: I('<path d="M4 9.5v5h3.5l4.5 3.8V5.7L7.5 9.5H4z"/><path d="M16 9.5l4.5 5M20.5 9.5l-4.5 5"/>'),
    shuffle: I('<path d="M4 6.5h3.2c4.2 0 5.4 11 9.6 11H20"/><path d="M17 14.5L20 17.5 17 20.5"/><path d="M4 17.5h3.2c1.6 0 2.8-1.7 3.9-4"/><path d="M14.4 9c1.2-.8 2.6-1.5 4.6-1.5H20"/><path d="M17 4.5L20 7.5 17 10.5"/>'),
    repeat: I('<path d="M4 9a5 5 0 0 1 5-5h10"/><path d="M16 1.8L19.5 4 16 6.2"/><path d="M20 15a5 5 0 0 1-5 5H5"/><path d="M8 17.8L4.5 20 8 22.2"/>'),
    list: I('<path d="M9 6.5h11M9 12h11M9 17.5h11"/><circle cx="4.6" cy="6.5" r="1.2" fill="currentColor" stroke="none"/><circle cx="4.6" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="4.6" cy="17.5" r="1.2" fill="currentColor" stroke="none"/>'),
    settings: I('<circle cx="12" cy="12" r="3.1"/><path d="M19.2 13.6a7.6 7.6 0 0 0 0-3.2l1.8-1.2-1.9-3.3-2.1.7a7.6 7.6 0 0 0-2.8-1.6L14 2h-4l-.2 2.4a7.6 7.6 0 0 0-2.8 1.6l-2.1-.7L3 8.6l1.8 1.2a7.6 7.6 0 0 0 0 3.2L3 15.4l1.9 3.3 2.1-.7a7.6 7.6 0 0 0 2.8 1.6L10 22h4l.2-2.4a7.6 7.6 0 0 0 2.8-1.6l2.1.7L21 15.4l-1.8-1.8z"/>'),
    logout: I('<path d="M10 4H5.5v16H10"/><path d="M14.5 8l4 4-4 4"/><path d="M8.5 12h10"/>'),
    edit: I('<path d="M4 20h4l11-11-4-4L4 16v4z"/><path d="M14.5 5.5l4 4"/>'),
    trash: I('<path d="M4.5 7h15"/><path d="M9 7V4.5h6V7"/><path d="M6.5 7l.9 12.5h9.2L17.5 7"/><path d="M10 10.5v6M14 10.5v6"/>'),
    image: I('<rect x="3.5" y="5" width="17" height="14" rx="2.4"/><circle cx="8.6" cy="10" r="1.6"/><path d="M5 17l4.2-4.5 3.4 3 2.8-2.6 3.6 4.1"/>'),
    sun: I('<circle cx="12" cy="12" r="3.6"/><path d="M12 2.5v2.6M12 18.9v2.6M2.5 12h2.6M18.9 12h2.6M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M18.7 5.3l-1.8 1.8M7.1 16.9l-1.8 1.8"/>'),
    cloud: I('<path d="M7 17.5h10a4 4 0 0 0 .5-8 5.6 5.6 0 0 0-10.7-1.6A4.5 4.5 0 0 0 7 17.5z"/>'),
    rain: I('<path d="M7 15.5h10a4 4 0 0 0 .5-8 5.6 5.6 0 0 0-10.7-1.6A4.5 4.5 0 0 0 7 15.5z"/><path d="M8 18.5l-1 2.5M12 18.5l-1 2.5M16 18.5l-1 2.5"/>'),
    leaf: I('<path d="M5 19c0-8 5-13 14-13 0 9-5 14-14 13z"/><path d="M4.5 20c3-6 7-9 12-11"/>'),
    flame: I('<path d="M12 21c-4 0-7-2.6-7-6.3 0-3.3 2.4-5.6 3.5-8.2 1.5 2.2 2.4 3.1 3.4 3.4 0-2.8.6-5.2 2.1-6.9 0 4.4 5 6.4 5 11.7 0 3.7-3 6.3-7 6.3z"/>'),
    check: I('<path d="M5 12.5l4.3 4.3L19 6.5"/>'),
    music: I('<path d="M9 18V6.2l11-2.2v11.6"/><circle cx="6.2" cy="18.2" r="3"/><circle cx="17.2" cy="15.6" r="3"/>'),
    expand: I('<path d="M9 4.5H4.5V9M15 4.5h4.5V9M15 19.5h4.5V15M9 19.5H4.5V15"/>'),
    sparkle: I('<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3z"/><path d="M19 16.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2z"/>'),
    clock: I('<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5.4l3.6 2.1"/>'),
    comment: I('<path d="M20.5 11.5c0 4.2-3.8 7.5-8.5 7.5-1 0-2-.2-2.9-.5L4 20.5l1.2-3.9A7.4 7.4 0 0 1 3.5 11.5C3.5 7.3 7.5 4 12 4s8.5 3.3 8.5 7.5z"/>'),
    send: I('<path d="M20.5 3.5L3.5 10.5l6.5 3 3 7 7.5-17z"/><path d="M10 13.5L20 4"/>'),
    lock: I('<rect x="5" y="10.5" width="14" height="10" rx="2.2"/><path d="M8.5 10.5V7.5a3.5 3.5 0 0 1 7 0v3"/>'),
    mail: I('<rect x="3.5" y="5.5" width="17" height="13" rx="2.2"/><path d="M4.5 7l7.5 5.6L19.5 7"/>'),
    shield: I('<path d="M12 3l7 2.8v5.2c0 4.2-2.7 7.4-7 9.2-4.3-1.8-7-5-7-9.2V5.8L12 3z"/><path d="M8.7 12l2.2 2.2 4.4-4.4"/>'),
    upload: I('<path d="M12 16V4.5"/><path d="M7.5 9l4.5-4.5L16.5 9"/><path d="M5 16.5v2.8h14v-2.8"/>'),
    database: I('<ellipse cx="12" cy="5.5" rx="7" ry="3"/><path d="M5 5.5v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6"/><path d="M5 11.5v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6"/>'),
    phone: I('<rect x="7" y="2.5" width="10" height="19" rx="2.6"/><path d="M10.5 18.5h3"/>'),
    moon: I('<path d="M19.5 14.5a8 8 0 0 1-10-10 8.5 8.5 0 1 0 10 10z"/>'),
    wind: I('<path d="M4 8.5h9.5a3.2 3.2 0 1 0-3.2-3.2"/><path d="M4 12.5h13a3.2 3.2 0 1 1-3.2 3.2"/><path d="M4 16.5h7"/>'),
    share: I('<circle cx="6" cy="12" r="2.4"/><circle cx="18" cy="6" r="2.4"/><circle cx="18" cy="18" r="2.4"/><path d="M8.2 10.8l7.6-3.6M8.2 13.2l7.6 3.6"/>'),
    pin: I('<path d="M12 21s6.5-5.6 6.5-10.5a6.5 6.5 0 1 0-13 0C5.5 15.4 12 21 12 21z"/><circle cx="12" cy="10.4" r="2.3"/>'),
    qq: I('<circle cx="12" cy="12" r="8.8"/><path d="M8.2 14.6c1-1.2 2.2-1.9 3.8-1.9s2.8.7 3.8 1.9"/><circle cx="9" cy="9.8" r="1" fill="currentColor" stroke="none"/><circle cx="15" cy="9.8" r="1" fill="currentColor" stroke="none"/>')
  };

  A.icon = (name) => (A.icons[name] || '');

  /* —————————————— 工具 —————————————— */
  A.util = {
    fmt(sec) {
      sec = Math.max(0, Math.floor(sec || 0));
      const m = Math.floor(sec / 60), s = sec % 60;
      return m + ':' + String(s).padStart(2, '0');
    },
    fmtCn(sec) {
      sec = Math.max(0, Math.floor(sec || 0));
      const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
      return (h > 0 ? h + ' 小时 ' : '') + m + ' 分钟';
    },
    relTime(ts) {
      const diff = Date.now() - new Date(ts).getTime();
      if (diff < 0) return '刚刚';
      const m = Math.floor(diff / 60000);
      if (m < 1) return '刚刚';
      if (m < 60) return m + ' 分钟前';
      const h = Math.floor(m / 60);
      if (h < 24) return h + ' 小时前';
      const d = Math.floor(h / 24);
      if (d === 1) return '昨天';
      if (d < 7) return d + ' 天前';
      return new Date(ts).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
    },
    esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); },
    pad(n) { return String(n).padStart(2, '0'); },
    dateKey(d) {
      const x = new Date(d);
      return x.getFullYear() + '-' + A.util.pad(x.getMonth() + 1) + '-' + A.util.pad(x.getDate());
    }
  };
})(window.AURA = window.AURA || {});
