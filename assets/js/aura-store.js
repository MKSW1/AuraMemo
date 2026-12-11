/* ==========================================================================
   AuraMemo · aura-store.js
   本地状态：登录态 / 播放进度 / 收藏 / 手账 / 社区 / 听歌时长 / 设置
   （完全离线，不向任何第三方发送账号信息）
   ========================================================================== */
(function (A) {
  'use strict';

  const KEY = 'auramemo.state.v1';
  const BACKUP_KEY = KEY + '.backup';
  /* 头像和听歌统计单独留一份小备份：主状态包含歌单/曲目快照，体积大；
     某些机型写主状态失败时，不能连带把头像和听歌时长一起丢掉。 */
  const AVATAR_KEY = 'auramemo.avatar.v1';
  const LISTEN_KEY = 'auramemo.listen.v1';
  const DEVICE_LISTEN_KEY = 'auramemo.listen.device.v1';
  const CLOUD_META_KEY = 'auramemo.cloud.v1';
  let avatarBackup = '';
  let listenBackup = null;
  let deviceListen = null;
  let deviceListenOwner = 0;
  let cloudMeta = { userId: 0, rev: 0, updatedAt: 0 };
  /* 用户主动清理 localStorage 后重新登录，必须能从云端恢复；这份标记
     只记录“本机曾经有过主状态”，不做业务判断。 */
  let hadLocalState = false;
  /* 电脑浏览器保留完整动效；Android/WebView 与窄屏默认收敛。 */
  function isDesktopLike() {
    try {
      if (window.AuraNative) return false;
      const fine = !!(window.matchMedia && matchMedia('(pointer:fine)').matches);
      return fine && innerWidth >= 900;
    } catch (e) { return true; }
  }
  const nowISO = () => new Date().toISOString();
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const STATE_SECTIONS = ['diary', 'posts', 'player', 'settings'];
  let backupStamp = 0;

  const defaults = () => ({
    v: 1,
    session: null,
    player: { trackId: 'srv_we_never_sugarpro', playing: false, progress: 0, lastTrack: null, volume: .55, shuffle: false, repeat: 'all' },
    fav: ['srv_we_never_sugarpro'],
    favTracks: {},
    playlists: [],
    libraryUpdatedAt: null,
    diary: [],
    diarySeeded: false,
    posts: null,
    listen: { total: 0, days: {}, tracks: {}, recent: [] },
    settings: { apiBase: '', reduceMotion: !isDesktopLike(), motionManual: null, quality: 'auto', theme: 'dark', seenIntro: false },
    createdAt: nowISO(),
    /* 1.1.7：每个数据分区单独带修改时间，账号级云端快照按分区合并。
       听歌累计不放进这个快照，而是按设备保存后由服务端聚合。 */
    sections: { diary: '', posts: '', player: '', settings: '' },
    updatedAt: nowISO()
  });

  let state = defaults();

  function load() {
    try {
      let raw = localStorage.getItem(KEY);
      hadLocalState = !!raw;
      /* 主状态损坏或被异常清空时，从最近一次备份恢复；正常升级只读主状态。 */
      if (!raw) raw = localStorage.getItem(BACKUP_KEY);
      if (raw) {
        const saved = JSON.parse(raw);
        state = Object.assign(defaults(), saved);
        state.player = Object.assign(defaults().player, saved.player || {});
        state.settings = Object.assign(defaults().settings, saved.settings || {});
        state.listen = Object.assign(defaults().listen, saved.listen || {});
        state.listen.tracks = Object.assign({}, state.listen.tracks || {});
        if (!Array.isArray(state.listen.recent)) state.listen.recent = [];
        if (!Array.isArray(state.fav)) state.fav = [];
        if (!Array.isArray(state.diary)) state.diary = [];
        if (!Array.isArray(state.playlists)) state.playlists = [];
        if (!state.favTracks || typeof state.favTracks !== 'object') state.favTracks = {};
        if (state.libraryUpdatedAt === undefined) state.libraryUpdatedAt = null;
        if (state.settings.motionManual === undefined) state.settings.motionManual = null;
        if (!state.settings.theme) state.settings.theme = 'dark';
        state.sections = Object.assign(defaults().sections, saved.sections || {});
        if (!Date.parse(state.updatedAt || '')) state.updatedAt = state.createdAt || nowISO();
        /* 非桌面设备默认收敛动效；电脑端保留完整动效。用户一旦手动切换，
           motionManual 接管，后续启动不再被平台默认值覆盖。 */
        if (state.settings.motionManual === null) state.settings.reduceMotion = !isDesktopLike();
      }
    } catch (e) {
      console.warn('[AuraMemo] 读取本地状态失败，尝试备份。', e);
      try {
        const backup = JSON.parse(localStorage.getItem(BACKUP_KEY) || 'null');
        if (backup) {
          state = Object.assign(defaults(), backup);
          state.player = Object.assign(defaults().player, backup.player || {});
          state.settings = Object.assign(defaults().settings, backup.settings || {});
          state.listen = Object.assign(defaults().listen, backup.listen || {});
        } else {
          state = defaults();
        }
      } catch (e2) {
        state = defaults();
      }
    }
  }

  function save(opts) {
    try {
      /* 每次本地落盘都推进账号快照的“全局修改时间”；云端回填时用
         touch:false，避免把远端刚恢复的数据误标成本机新改动。 */
      if (!opts || opts.touch !== false) state.updatedAt = nowISO();
      saveListenBackup();
      saveDeviceListenBackup();
      const json = JSON.stringify(state);
      localStorage.setItem(KEY, json);
      /* 约每 30 秒留一份镜像，避免一次异常写入/升级把收藏和歌单一起带走。 */
      const stamp = Date.now();
      if (stamp - backupStamp > 30000) {
        backupStamp = stamp;
        localStorage.setItem(BACKUP_KEY, json);
      }
      /* 账号快照落盘后异步排队；A.cloud 尚未初始化时安全跳过。 */
      if (A.cloud && A.cloud.schedule) A.cloud.schedule();
    } catch (e) {
      console.warn('[AuraMemo] 本地存储写入失败（可能超出配额）。', e);
    }
  }

  /* 账号快照只关心会出现在界面上的数据；session/收藏/歌单继续由
     /auth/me 与 /api/library 维护。sections 用于服务端按分区取较新版本。 */
  function markSection(key) {
    if (!state.sections) state.sections = defaults().sections;
    const stamp = nowISO();
    state.sections[key] = stamp;
    state.updatedAt = stamp;
  }

  function saveListenBackup() {
    try {
      const payload = Object.assign({ savedAt: nowISO() }, state.listen || {});
      localStorage.setItem(LISTEN_KEY, JSON.stringify(payload));
    } catch (e) {
      /* 主状态可能也满了；播放器会在下次 flush 再试。 */
    }
  }

  function saveDeviceListenBackup() {
    if (!deviceListen) return;
    try {
      const payload = {
        owner: deviceListenOwner,
        savedAt: nowISO(),
        listen: deviceListen
      };
      localStorage.setItem(DEVICE_LISTEN_KEY, JSON.stringify(payload));
    } catch (e) { }
  }

  function readDeviceListenBackup() {
    try {
      const raw = JSON.parse(localStorage.getItem(DEVICE_LISTEN_KEY) || 'null');
      if (!raw || typeof raw !== 'object' || !raw.listen) return null;
      return {
        owner: Number(raw.owner) || 0,
        listen: Object.assign({ total: 0, days: {}, tracks: {}, recent: [] }, raw.listen)
      };
    } catch (e) { return null; }
  }

  function readCloudMeta() {
    try {
      const raw = JSON.parse(localStorage.getItem(CLOUD_META_KEY) || 'null');
      if (raw && typeof raw === 'object') {
        cloudMeta = {
          userId: Number(raw.userId) || 0,
          rev: Number(raw.rev) || 0,
          updatedAt: Number(raw.updatedAt) || 0
        };
      }
    } catch (e) { cloudMeta = { userId: 0, rev: 0, updatedAt: 0 }; }
  }

  function writeCloudMeta(patch) {
    cloudMeta = Object.assign({}, cloudMeta, patch || {});
    try { localStorage.setItem(CLOUD_META_KEY, JSON.stringify(cloudMeta)); } catch (e) { }
  }

  /* 本机听歌累计与账号聚合值是两本账：state.listen 展示账号总时长，
     deviceListen 只记这台设备贡献了多少。云端把每台设备的累计相加，
     不会因为两台设备都上传“总时长”而重复计数。 */
  function ensureDeviceListen() {
    if (deviceListen && typeof deviceListen === 'object') {
      deviceListen.days = deviceListen.days || {};
      deviceListen.tracks = deviceListen.tracks || {};
      deviceListen.recent = Array.isArray(deviceListen.recent) ? deviceListen.recent : [];
      return deviceListen;
    }
    deviceListen = { total: 0, days: {}, tracks: {}, recent: [], savedAt: nowISO() };
    return deviceListen;
  }
  function bumpDeviceListen(seconds, track) {
    const dev = ensureDeviceListen();
    dev.total = (dev.total || 0) + seconds;
    const day = A.util.dateKey(new Date());
    dev.days[day] = (dev.days[day] || 0) + seconds;
    const id = track && track.id;
    if (id) {
      const rec = dev.tracks[id] || { seconds: 0, count: 0, firstAt: nowISO(), lastAt: nowISO() };
      rec.seconds = (rec.seconds || 0) + seconds;
      rec.lastAt = nowISO();
      dev.tracks[id] = rec;
    }
    dev.savedAt = nowISO();
  }
  function bumpDeviceStart(track) {
    if (!track || !track.id) return;
    const dev = ensureDeviceListen();
    const id = String(track.id);
    const at = nowISO();
    const rec = dev.tracks[id] || { seconds: 0, count: 0, firstAt: at, lastAt: at };
    rec.count = (rec.count || 0) + 1;
    rec.firstAt = rec.firstAt || at;
    rec.lastAt = at;
    dev.tracks[id] = rec;
    dev.recent = dev.recent.filter(x => x && x.id !== id);
    dev.recent.unshift({ id, at, track: trackSnapshot(track), count: rec.count });
    dev.recent = dev.recent.slice(0, 60);
    dev.savedAt = at;
  }

  function readAuxBackups() {
    try { avatarBackup = localStorage.getItem(AVATAR_KEY) || ''; } catch (e) { avatarBackup = ''; }
    try {
      const parsed = JSON.parse(localStorage.getItem(LISTEN_KEY) || 'null');
      listenBackup = parsed && typeof parsed === 'object' ? parsed : null;
    } catch (e) { listenBackup = null; }
    readCloudMeta();
    const storedDevice = readDeviceListenBackup();
    if (storedDevice) {
      deviceListen = storedDevice.listen;
      deviceListenOwner = storedDevice.owner;
    }
  }

  function latestISO(a, b) {
    const ta = Date.parse(a || '') || 0;
    const tb = Date.parse(b || '') || 0;
    return tb > ta ? b : a;
  }

  /* 主状态和独立备份谁更完整就用谁：以 total 为水位线，days/tracks
     取较大值，recent 按曲目 id 去重保留较新的记录，避免重复计数。 */
  function mergeListenBackup() {
    if (!listenBackup) return;
    const target = state.listen || (state.listen = defaults().listen);
    const source = listenBackup;
    if (Number(source.total) > Number(target.total || 0)) target.total = Number(source.total);
    const days = source.days && typeof source.days === 'object' ? source.days : {};
    Object.keys(days).forEach(k => {
      const n = Number(days[k]) || 0;
      if (n > (Number(target.days[k]) || 0)) target.days[k] = n;
    });
    const tracks = source.tracks && typeof source.tracks === 'object' ? source.tracks : {};
    Object.keys(tracks).forEach(id => {
      const a = target.tracks[id] || {};
      const b = tracks[id] || {};
      target.tracks[id] = {
        seconds: Math.max(Number(a.seconds) || 0, Number(b.seconds) || 0),
        count: Math.max(Number(a.count) || 0, Number(b.count) || 0),
        firstAt: a.firstAt ? (b.firstAt ? (Date.parse(a.firstAt) <= Date.parse(b.firstAt) ? a.firstAt : b.firstAt) : a.firstAt) : (b.firstAt || ''),
        lastAt: latestISO(a.lastAt, b.lastAt)
      };
    });
    const recent = Array.isArray(source.recent) ? source.recent : [];
    if (recent.length) {
      const byId = new Map();
      (Array.isArray(target.recent) ? target.recent : []).forEach(x => { if (x && x.id) byId.set(String(x.id), x); });
      recent.forEach(x => {
        if (!x || !x.id) return;
        const id = String(x.id);
        const prev = byId.get(id);
        if (!prev || (Date.parse(x.at || '') || 0) > (Date.parse(prev.at || '') || 0)) byId.set(id, x);
      });
      target.recent = Array.from(byId.values())
        .sort((a, b) => (Date.parse(b.at || '') || 0) - (Date.parse(a.at || '') || 0))
        .slice(0, 60);
    }
  }

  /* 1.1.2 删除了 12 首内置合成声景。旧安装的播放进度、收藏、手账和
     社区草稿仍可能指向 w01…p04；不清掉这些 id，播放器会把已删除的曲目
     当成“上一首”并从合成引擎重建，既出不了声又会重新建 AudioContext。 */
  const LEGACY_TRACK_IDS = new Set([
    'w01', 'w02', 'w03', 'w04',
    'c01', 'c02', 'c03', 'c04',
    'p01', 'p02', 'p03', 'p04'
  ]);
  function migrateLegacyTracks() {
    const fallback = (A.data && A.data.defaultTrackId) || 'srv_we_never_sugarpro';
    let changed = false;
    if (state.player && LEGACY_TRACK_IDS.has(state.player.trackId)) {
      state.player.trackId = fallback;
      state.player.progress = 0;
      state.player.playing = false;
      changed = true;
    }
    if (state.player && state.player.lastTrack && LEGACY_TRACK_IDS.has(state.player.lastTrack.id)) {
      state.player.lastTrack = null;
      changed = true;
    }
    if (Array.isArray(state.fav)) {
      const fav = state.fav.filter(id => !LEGACY_TRACK_IDS.has(id));
      if (fav.length !== state.fav.length) { state.fav = fav; changed = true; }
    }
    if (state.favTracks) {
      Object.keys(state.favTracks).forEach(id => {
        if (LEGACY_TRACK_IDS.has(id)) { delete state.favTracks[id]; changed = true; }
      });
    }
    if (Array.isArray(state.diary)) {
      state.diary.forEach(d => {
        if (d && LEGACY_TRACK_IDS.has(d.trackId)) { d.trackId = fallback; changed = true; }
      });
    }
    if (Array.isArray(state.posts)) {
      state.posts.forEach(p => {
        if (p && LEGACY_TRACK_IDS.has(p.trackId)) { p.trackId = fallback; changed = true; }
      });
    }
    if (Array.isArray(state.playlists)) {
      state.playlists.forEach(pl => {
        if (!pl || typeof pl !== 'object') return;
        /* 当前歌单使用 tracks；旧版导入元数据还可能带 ids。
           以前这里只检查 ids，随后把没有 ids 的普通歌单当成空歌单删掉，
           导致更新后所有自建歌单消失。歌单可以合法为空，不能按空数组删除。 */
        if (Array.isArray(pl.tracks)) {
          const tracks = pl.tracks.filter(t => !(t && LEGACY_TRACK_IDS.has(String(t.id))));
          if (tracks.length !== pl.tracks.length) { pl.tracks = tracks; changed = true; }
        }
        if (Array.isArray(pl.ids)) {
          const ids = pl.ids.filter(id => !LEGACY_TRACK_IDS.has(String(id)));
          if (ids.length !== pl.ids.length) { pl.ids = ids; changed = true; }
        }
      });
      const playlists = state.playlists.filter(pl => pl && typeof pl === 'object');
      if (playlists.length !== state.playlists.length) {
        state.playlists = playlists;
        changed = true;
      }
    }
    if (state.listen && state.listen.tracks) {
      Object.keys(state.listen.tracks).forEach(id => {
        if (LEGACY_TRACK_IDS.has(id)) { delete state.listen.tracks[id]; changed = true; }
      });
    }
    if (state.listen && Array.isArray(state.listen.recent)) {
      const recent = state.listen.recent.filter(id => !LEGACY_TRACK_IDS.has(id));
      if (recent.length !== state.listen.recent.length) { state.listen.recent = recent; changed = true; }
    }
    if (changed) save();
  }

  /* 只把“收藏 + 歌单”送去服务端，不把日记图片、听歌时长等大对象混进去。
     云端副本会在启动后异步恢复；这里保持同步调用，页面逻辑不用等网络。 */
  function librarySnapshot() {
    return {
      v: 1,
      favorites: state.fav.slice(),
      favoriteTracks: clone(state.favTracks || {}),
      playlists: clone(state.playlists || []),
      savedAt: state.libraryUpdatedAt || null
    };
  }

  function cloudSnapshot() {
    return {
      v: 1,
      diary: clone(state.diary || []),
      posts: clone(state.posts || []),
      player: clone(state.player || {}),
      settings: clone(state.settings || {}),
      sections: clone(state.sections || {}),
      updatedAt: state.updatedAt || nowISO()
    };
  }

  function newerStamp(a, b) {
    return (Date.parse(a || '') || 0) >= (Date.parse(b || '') || 0) ? a : b;
  }
  function earlierStamp(a, b) {
    const ta = Date.parse(a || '') || 0;
    const tb = Date.parse(b || '') || 0;
    if (!ta) return b || a || '';
    if (!tb) return a || b || '';
    return ta <= tb ? a : b;
  }

  /* 账号快照回填：默认按分区时间取较新版本；刚清理过浏览器/首次登录时
     直接以云端为准，避免本地自动生成的三篇示例手账盖掉云端真实内容。 */
  function applyCloudState(remote, opts) {
    if (!remote || typeof remote !== 'object') return false;
    const fresh = !!(opts && opts.fresh);
    const mergeLocal = !fresh && !!(opts && opts.mergeLocal);
    const localSections = clone(state.sections || {});
    const remoteSections = remote.sections || {};
    let changed = false;

    if (mergeLocal) {
      /* 旧版本升级第一次上云：保留本地独有的手账/动态，使用并集，
         已存在同 id 的条目以云端为准。之后正常同步走分区时间判断。 */
      const mergeById = (remoteArr, localArr) => {
        const byId = new Map();
        (Array.isArray(remoteArr) ? remoteArr : []).forEach(x => { if (x && x.id) byId.set(String(x.id), x); });
        (Array.isArray(localArr) ? localArr : []).forEach(x => { if (x && x.id && !byId.has(String(x.id))) byId.set(String(x.id), x); });
        return Array.from(byId.values());
      };
      state.diary = mergeById(remote.diary, state.diary);
      state.posts = mergeById(remote.posts, state.posts);
      state.sections.diary = newerStamp(state.sections.diary, remoteSections.diary || remote.updatedAt);
      state.sections.posts = newerStamp(state.sections.posts, remoteSections.posts || remote.updatedAt);
      /* 设置与播放进度没有“可并集”的语义，旧版本升级时以云端较新版本为准。 */
      if (remote.settings) {
        state.settings = Object.assign({}, state.settings, clone(remote.settings));
        state.sections.settings = remoteSections.settings || remote.updatedAt || state.sections.settings;
      }
      if (remote.player) {
        const next = clone(remote.player || {});
        next.playing = false;
        state.player = Object.assign({}, state.player, next);
        state.sections.player = remoteSections.player || remote.updatedAt || state.sections.player;
      }
      changed = true;
    } else {
      STATE_SECTIONS.forEach(key => {
        if (!(key in remote)) return;
        const localMs = Date.parse(localSections[key] || '') || 0;
        const remoteMs = Date.parse(remoteSections[key] || remote.updatedAt || '') || 0;
        if (fresh || remoteMs >= localMs) {
          if (key === 'player') {
            const next = clone(remote.player || {});
            /* 播放状态是瞬时值；云端恢复只恢复曲目和进度，不自动把另一台
               设备的“正在播放”带过来，避免页面显示在播却没有声音。 */
            next.playing = false;
            state.player = Object.assign({}, state.player || {}, next);
          } else {
            state[key] = clone(remote[key]);
          }
          state.sections[key] = remoteSections[key] || remote.updatedAt || nowISO();
          changed = true;
        }
      });
    }

    if (!changed) return false;
    state.updatedAt = remote.updatedAt || nowISO();
    save({ touch: false });
    if (state.settings && A.theme) {
      try {
        if (A.theme.get() !== state.settings.theme) A.theme.apply(state.settings.theme, { persist: false });
        document.documentElement.dataset.reduceMotion = state.settings.reduceMotion ? 'on' : 'off';
      } catch (e) { }
    }
    document.dispatchEvent(new CustomEvent('aura:cloudstate', { detail: { state: cloudSnapshot() } }));
    document.dispatchEvent(new CustomEvent('aura:diary', { detail: { type: 'cloud' } }));
    document.dispatchEvent(new CustomEvent('aura:posts', { detail: { type: 'cloud' } }));
    document.dispatchEvent(new CustomEvent('aura:settings', { detail: Object.assign({}, state.settings) }));
    return true;
  }

  function listenSlice(raw) {
    const src = (raw && typeof raw === 'object') ? raw : {};
    return {
      total: Math.max(0, Number(src.total) || 0),
      days: Object.assign({}, src.days || {}),
      tracks: Object.assign({}, src.tracks || {}),
      recent: Array.isArray(src.recent) ? src.recent.slice(0, 120) : []
    };
  }
  function mergeListenSlice(a, b) {
    const out = listenSlice(a);
    const src = listenSlice(b);
    out.total = Math.max(out.total, src.total);
    Object.keys(src.days).forEach(k => { out.days[k] = Math.max(Number(out.days[k]) || 0, Number(src.days[k]) || 0); });
    Object.keys(src.tracks).forEach(id => {
      const x = out.tracks[id] || {};
      const y = src.tracks[id] || {};
      out.tracks[id] = {
        seconds: Math.max(Number(x.seconds) || 0, Number(y.seconds) || 0),
        count: Math.max(Number(x.count) || 0, Number(y.count) || 0),
        firstAt: earlierStamp(x.firstAt, y.firstAt),
        lastAt: newerStamp(x.lastAt, y.lastAt)
      };
    });
    const byId = new Map(out.recent.map(x => [String(x.id), x]));
    src.recent.forEach(x => {
      if (!x || !x.id) return;
      const prev = byId.get(String(x.id));
      if (!prev || (Date.parse(x.at || '') || 0) >= (Date.parse(prev.at || '') || 0)) byId.set(String(x.id), x);
    });
    out.recent = Array.from(byId.values())
      .sort((x, y) => (Date.parse(y.at || '') || 0) - (Date.parse(x.at || '') || 0))
      .slice(0, 60);
    return out;
  }
  /* 跨设备聚合是“相加”，同设备对齐才是“取大”，两者不能混用。 */
  function sumListenSlice(a, b) {
    const out = listenSlice(a);
    const src = listenSlice(b);
    out.total += src.total;
    Object.keys(src.days).forEach(k => { out.days[k] = (Number(out.days[k]) || 0) + (Number(src.days[k]) || 0); });
    Object.keys(src.tracks).forEach(id => {
      const x = out.tracks[id] || {};
      const y = src.tracks[id] || {};
      out.tracks[id] = {
        seconds: (Number(x.seconds) || 0) + (Number(y.seconds) || 0),
        count: (Number(x.count) || 0) + (Number(y.count) || 0),
        firstAt: earlierStamp(x.firstAt, y.firstAt),
        lastAt: newerStamp(x.lastAt, y.lastAt)
      };
    });
    const byId = new Map(out.recent.map(x => [String(x.id), x]));
    src.recent.forEach(x => {
      if (!x || !x.id) return;
      const prev = byId.get(String(x.id));
      if (!prev || (Date.parse(x.at || '') || 0) >= (Date.parse(prev.at || '') || 0)) byId.set(String(x.id), x);
    });
    out.recent = Array.from(byId.values())
      .sort((x, y) => (Date.parse(y.at || '') || 0) - (Date.parse(x.at || '') || 0))
      .slice(0, 60);
    return out;
  }
  /* 服务端返回的是所有设备累计；减去云端记录的“本机累计”得到其他设备
     的贡献，再加上本机较新的累计，避免本机尚未上传的几秒被覆盖。 */
  function applyListenAggregate(remoteAll, remoteDevice) {
    const all = listenSlice(remoteAll);
    const cloudDev = listenSlice(remoteDevice);
    const localDev = mergeListenSlice(deviceListen || {}, cloudDev);
    const other = {
      total: Math.max(0, all.total - cloudDev.total),
      days: {},
      tracks: {},
      recent: all.recent
    };
    Object.keys(all.days).forEach(k => {
      other.days[k] = Math.max(0, (Number(all.days[k]) || 0) - (Number(cloudDev.days[k]) || 0));
    });
    Object.keys(all.tracks).forEach(id => {
      const a = all.tracks[id] || {};
      const b = cloudDev.tracks[id] || {};
      other.tracks[id] = {
        seconds: Math.max(0, (Number(a.seconds) || 0) - (Number(b.seconds) || 0)),
        count: Math.max(0, (Number(a.count) || 0) - (Number(b.count) || 0)),
        firstAt: a.firstAt || '',
        lastAt: a.lastAt || ''
      };
    });
    const merged = sumListenSlice(other, localDev);
    state.listen = merged;
    deviceListen = localDev;
    deviceListenOwner = Number(cloudMeta.userId) || deviceListenOwner;
    save({ touch: false });
    saveDeviceListenBackup();
    document.dispatchEvent(new CustomEvent('aura:listen', {
      detail: { total: state.listen.total, seconds: 0, trackId: '', source: 'server' }
    }));
  }
  function libraryChanged() {
    state.libraryUpdatedAt = nowISO();
    save();
    if (A.library && A.library.schedule) A.library.schedule();
  }

  function seedDiary() {
    if (state.diarySeeded) return;
    state.diarySeeded = true;
    if (state.diary.length) return;
    const day = (offset) => {
      const d = new Date();
      d.setHours(21, 20, 0, 0);
      d.setDate(d.getDate() - offset);
      return d.toISOString();
    };
    state.diary = [
      {
        id: 'seed1', title: '把黄昏收进口袋', mood: 'heal', weather: '晴',
        text: '今天在操场走了很久，风把云吹成橘色。耳机里是《We Never》，忽然觉得那些没做完的事，可以明天再说。\n\n给自己留了一小段什么都不做的傍晚，原来也是一种完成。',
        trackId: 'srv_we_never_sugarpro', image: null, createdAt: day(1), demo: true
      },
      {
        id: 'seed2', title: '雨天的低频', mood: 'rainy', weather: '雨',
        text: '雨下了一整天，教室里只剩翻页的声音。回宿舍的路上把《We Never》的音量调到 30%，世界就安静下来了。\n\n有点低落，但也不是坏事。',
        trackId: 'srv_we_never_sugarpro', image: null, createdAt: day(3), demo: true
      },
      {
        id: 'seed3', title: '今晚有一点点勇敢', mood: 'sunny', weather: '多云',
        text: '终于把想说的话发出去了。虽然只有一句“在吗”，但按下发送的那一刻，心跳比跑步还快。\n\n《We Never》单曲循环，给自己记一笔勇敢。',
        trackId: 'srv_we_never_sugarpro', image: null, createdAt: day(6), demo: true
      }
    ];
    markSection('diary');
    save();
  }

  function seedPosts() {
    if (state.posts) return;
    const seeds = (A.seedPosts || []).map((p, i) => Object.assign(clone(p), {
      createdAt: new Date(Date.now() - (i * 7 + 1) * 3600 * 1000 * 1.5).toISOString(),
      comments: clone(p.comments || [])
    }));
    state.posts = seeds;
    markSection('posts');
    save();
  }

  readAuxBackups();
  load();
  /* 先把独立备份并回主状态，再让 seedDiary/seedPosts 触发 save()，
     否则空状态会反写备份，把原来的听歌统计覆盖掉。 */
  mergeListenBackup();
  if (!deviceListen) deviceListen = clone(state.listen);
  if (avatarBackup && state.session && !state.session.avatar) state.session.avatar = avatarBackup;
  migrateLegacyTracks();
  seedDiary();
  seedPosts();

  /* 收藏 / 上次播放的云端曲目要从内存消失后仍能恢复，因此保存一份最小题录。
     题录里的 title / artist / qqMid 才是歌曲身份；streamUrl 只是断网时的
     兜底，QQ 曲目真正播放前会由 A.audio 用当前 Cookie 重新解析。
     不存完整歌词与频谱，避免每次 4 秒落盘时把 localStorage 写爆。 */
  function trackSnapshot(track) {
    if (!track || !track.id) return null;
    return {
      id: String(track.id), title: track.title || '未命名声景', artist: track.artist || 'AURA',
      album: track.album || '', emotion: ['warm', 'cool', 'passion'].includes(track.emotion) ? track.emotion : 'warm',
      mood: track.mood || '', duration: Math.max(20, Number(track.duration) || 200),
      bpm: Number(track.bpm) || 70, key: Number(track.key) || 57, mode: track.mode || 'major',
      energy: Number(track.energy) || .55, seed: Number(track.seed) || 600,
      intro: track.intro || '', cover: track.cover || '', coverFallback: track.coverFallback || '',
      streamUrl: track.streamUrl || '', qqMid: track.qqMid || '', mediaMid: track.mediaMid || '',
      albumMid: track.albumMid || '',
      singerMid: track.singerMid || '', source: track.source || '', server: !!track.server,
      imported: !!track.imported, tags: Array.isArray(track.tags) ? track.tags.slice(0, 8) : []
    };
  }

  A.store = {
    KEY,
    get state() { return state; },
    save,
    snapshotTrack: trackSnapshot,
    librarySnapshot,
    cloudSnapshot,
    applyCloudState,
    applyListenAggregate,
    deviceListenSnapshot() {
      if (deviceListenOwner && Number(cloudMeta.userId) && deviceListenOwner !== Number(cloudMeta.userId)) {
        return { total: 0, days: {}, tracks: {}, recent: [] };
      }
      return mergeListenSlice(deviceListen || {}, {});
    },
    setDeviceListen(owner, data) {
      deviceListenOwner = Number(owner) || 0;
      deviceListen = mergeListenSlice(data || {}, {});
      saveDeviceListenBackup();
    },
    get deviceListenOwner() { return deviceListenOwner; },
    get cloudMeta() { return cloudMeta; },
    setCloudMeta: writeCloudMeta,
    get hadLocalState() { return hadLocalState; },
    touchLibrary: libraryChanged,
    applyLibrary(lib, savedAt) {
      if (!lib || typeof lib !== 'object') return false;
      const nextFav = Array.isArray(lib.favorites) ? lib.favorites.map(String) : [];
      const nextTracks = Object.assign({}, state.favTracks || {}, (lib.favoriteTracks && typeof lib.favoriteTracks === 'object') ? lib.favoriteTracks : {});
      const nextPlaylists = Array.isArray(lib.playlists) ? clone(lib.playlists) : [];
      state.fav = Array.from(new Set(nextFav));
      state.favTracks = nextTracks;
      state.playlists = nextPlaylists;
      state.libraryUpdatedAt = savedAt || lib.savedAt || nowISO();
      save();
      document.dispatchEvent(new CustomEvent('aura:library', { detail: { source: 'server', library: lib } }));
      document.dispatchEvent(new CustomEvent('aura:fav', { detail: { source: 'server' } }));
      document.dispatchEvent(new CustomEvent('aura:playlists', { detail: { source: 'server' } }));
      return true;
    },

    /* —— 会话 —— */
    session() { return state.session; },
    /* 头像可能属于游客（session 为空），也可能属于登录用户；统一从
       独立备份兜底，避免服务端 hydrate 只返回昵称时把图片覆盖成字母。 */
    avatar() { return (state.session && state.session.avatar) || avatarBackup || ''; },
    isLogged() { return !!(state.session && state.session.logged); },
    login(user) {
      state.session = Object.assign({
        logged: true, provider: 'qq', account: '', name: '星核旅人',
        avatarSeed: '星', apiBase: '', since: nowISO()
      }, user || {});
      state.session.since = nowISO();
      if (!state.session.avatar && avatarBackup) state.session.avatar = avatarBackup;
      save();
      document.dispatchEvent(new CustomEvent('aura:session', { detail: state.session }));
      return state.session;
    },
    logout(opts) {
      const hadServer = !!(state.session && (state.session.serverUserId || state.session.provider === 'email'));
      state.session = null;
      state.player.playing = false;
      save();
      document.dispatchEvent(new CustomEvent('aura:session', { detail: null }));
      if (hadServer && !(opts && opts.silent) && A.auth && A.auth.logout) {
        A.auth.logout().catch(() => {});
      }
    },
    isAdmin() {
      return !!(state.session && state.session.logged && state.session.role === 'admin');
    },
    updateSession(patch) {
      if (!state.session) return;
      Object.assign(state.session, patch);
      save();
      document.dispatchEvent(new CustomEvent('aura:session', { detail: state.session }));
    },

    /* —— 播放 —— */
    player() { return state.player; },
    patchPlayer(patch) {
      Object.assign(state.player, patch || {});
      markSection('player');
      save();
    },
    saveProgress(trackId, progress) {
      if (state.player.trackId === trackId) {
        state.player.progress = progress;
        state.player.trackId = trackId;
      }
      markSection('player');
      save();
    },

    /* —— 收藏 —— */
    favorites() { return state.fav.slice(); },
    favoriteTracks() {
      return state.fav.map(id => {
        const live = A.data && A.data.byId ? A.data.byId(id) : null;
        const cloud = !live && A.qq && A.qq.cached ? A.qq.cached(id) : null;
        return live || cloud || state.favTracks[id] || null;
      }).filter(t => t && (!A.access || !A.access.isCloud || A.access.isMember() || !A.access.isCloud(t)));
    },
    isFav(id) { return state.fav.includes(id); },
    toggleFav(id, track) {
      if (!id) return false;
      const i = state.fav.indexOf(id);
      if (i >= 0) {
        state.fav.splice(i, 1);
        delete state.favTracks[id];
      } else {
        state.fav.unshift(id);
        const snap = trackSnapshot(track || (A.data && A.data.byId ? A.data.byId(id) : null) ||
          (A.qq && A.qq.cached ? A.qq.cached(id) : null));
        if (snap) state.favTracks[id] = snap;
        else delete state.favTracks[id];
      }
      libraryChanged();
      document.dispatchEvent(new CustomEvent('aura:fav', { detail: { id, fav: i < 0 } }));
      return i < 0;
    },

    /* —— 歌单 —— */
    playlists() { return state.playlists.slice(); },
    playlist(id) { return state.playlists.find(p => p.id === id) || null; },
    createPlaylist(name, desc) {
      const title = String(name || '').trim().slice(0, 24);
      if (!title) return null;
      const item = {
        id: 'pl' + Date.now() + Math.random().toString(36).slice(2, 6),
        name: title,
        desc: String(desc || '').trim().slice(0, 80),
        tracks: [],
        createdAt: nowISO(),
        updatedAt: nowISO()
      };
      state.playlists.unshift(item);
      libraryChanged();
      document.dispatchEvent(new CustomEvent('aura:playlists', { detail: { type: 'create', item } }));
      return item;
    },
    /* 第三方导入的歌单同时写入“我的歌单”，这样歌单页、个人中心和导出
       都能看到同一份数据；同 id 重复导入时更新原条目而不是叠加。 */
    importPlaylist(payload) {
      const list = (payload && payload.tracks || []).map(trackSnapshot).filter(Boolean);
      if (!list.length) return null;
      const now = nowISO();
      const id = String((payload && payload.id) || ('imp_' + Date.now().toString(36)));
      const item = {
        id,
        name: String((payload && payload.name) || '第三方导入歌单').slice(0, 24),
        desc: String((payload && payload.desc) || ('导入 · ' + list.length + ' 首')).slice(0, 80),
        tracks: list,
        createdAt: (payload && payload.createdAt) || now,
        updatedAt: (payload && payload.updatedAt) || now,
        imported: true,
        provider: (payload && payload.provider) || ''
      };
      const old = this.playlist(id);
      if (old) Object.assign(old, item);
      else state.playlists.unshift(item);
      libraryChanged();
      document.dispatchEvent(new CustomEvent('aura:playlists', { detail: { type: 'import', item } }));
      return item;
    },
    updatePlaylist(id, patch) {
      const item = this.playlist(id);
      if (!item) return null;
      if (patch && patch.name != null) {
        const name = String(patch.name).trim().slice(0, 24);
        if (!name) return null;
        item.name = name;
      }
      if (patch && patch.desc != null) item.desc = String(patch.desc).trim().slice(0, 80);
      item.updatedAt = nowISO();
      if (item.imported && A.data && A.data.updateImportedPlaylistMeta) {
        A.data.updateImportedPlaylistMeta(id, { name: item.name, desc: item.desc, updatedAt: item.updatedAt });
      }
      libraryChanged();
      document.dispatchEvent(new CustomEvent('aura:playlists', { detail: { type: 'update', item } }));
      return item;
    },
    deletePlaylist(id, opts) {
      const pl = this.playlist(id);
      const had = !!pl;
      state.playlists = state.playlists.filter(p => p.id !== id);
      if (!had) return false;
      if (pl.imported && !(opts && opts.skipImport) && A.data && A.data.removeImportedPlaylist) {
        A.data.removeImportedPlaylist(id, { skipStore: true });
      }
      libraryChanged();
      document.dispatchEvent(new CustomEvent('aura:playlists', { detail: { type: 'delete', id } }));
      return true;
    },
    addToPlaylist(id, track) {
      const pl = this.playlist(id);
      const snap = trackSnapshot(track || (A.data && A.data.byId ? A.data.byId(track && track.id) : null) ||
        (A.qq && A.qq.cached && track && track.id ? A.qq.cached(track.id) : null));
      if (!pl || !snap) return { ok: false, reason: 'missing' };
      if (pl.tracks.some(t => t.id === snap.id)) return { ok: false, reason: 'duplicate', playlist: pl };
      pl.tracks.unshift(snap);
      pl.updatedAt = nowISO();
      if (pl.imported && A.data && A.data.updateImportedPlaylistMeta) {
        A.data.updateImportedPlaylistMeta(id, { ids: pl.tracks.map(t => t.id), updatedAt: pl.updatedAt });
      }
      libraryChanged();
      document.dispatchEvent(new CustomEvent('aura:playlists', { detail: { type: 'add', playlist: pl, track: snap } }));
      return { ok: true, playlist: pl };
    },
    removeFromPlaylist(id, trackId) {
      const pl = this.playlist(id);
      if (!pl) return false;
      const before = pl.tracks.length;
      pl.tracks = pl.tracks.filter(t => t.id !== trackId);
      pl.updatedAt = nowISO();
      if (pl.imported && A.data && A.data.updateImportedPlaylistMeta) {
        A.data.updateImportedPlaylistMeta(id, { ids: pl.tracks.map(t => t.id), updatedAt: pl.updatedAt });
      }
      if (pl.tracks.length !== before) libraryChanged();
      document.dispatchEvent(new CustomEvent('aura:playlists', { detail: { type: 'remove', playlist: pl, trackId } }));
      return pl.tracks.length !== before;
    },
    playlistTracks(id) {
      const pl = this.playlist(id);
      if (!pl) return [];
      return pl.tracks.map(snap => {
        const live = A.data && A.data.byId ? A.data.byId(snap.id) : null;
        const cloud = !live && A.qq && A.qq.cached ? A.qq.cached(snap.id) : null;
        return live || cloud || snap;
      }).filter(t => t && (!A.access || !A.access.isCloud || A.access.isMember() || !A.access.isCloud(t)));
    },

    /* —— 手账 —— */
    diary() { return state.diary.slice(); },
    addDiary(entry) {
      const item = Object.assign({
        id: 'd' + Date.now(), title: '', text: '', mood: 'sunny', weather: '晴',
        trackId: null, image: null, createdAt: nowISO()
      }, entry || {});
      state.diary.unshift(item);
      state.diarySeeded = true;
      markSection('diary');
      save();
      document.dispatchEvent(new CustomEvent('aura:diary', { detail: { type: 'add', item } }));
      return item;
    },
    updateDiary(id, patch) {
      const item = state.diary.find(d => d.id === id);
      if (!item) return null;
      Object.assign(item, patch || {}, { demo: false });
      markSection('diary');
      save();
      document.dispatchEvent(new CustomEvent('aura:diary', { detail: { type: 'update', item } }));
      return item;
    },
    removeDiary(id) {
      state.diary = state.diary.filter(d => d.id !== id);
      markSection('diary');
      save();
      document.dispatchEvent(new CustomEvent('aura:diary', { detail: { type: 'remove', id } }));
    },

    /* —— 听歌时长 —— */
    addListen(seconds, track) {
      if (!seconds || seconds <= 0) return;
      state.listen.total = (state.listen.total || 0) + seconds;
      const key = A.util.dateKey(new Date());
      state.listen.days[key] = (state.listen.days[key] || 0) + seconds;
      const id = track && track.id;
      if (id) {
        const rec = state.listen.tracks[id] || { seconds: 0, count: 0, firstAt: nowISO(), lastAt: nowISO() };
        rec.seconds = (rec.seconds || 0) + seconds;
        rec.lastAt = nowISO();
        state.listen.tracks[id] = rec;
      }
      state.listen.savedAt = nowISO();
      bumpDeviceListen(seconds, track);
      /* 每 4 秒由播放器 persist() 统一落盘；独立备份也随 save() 写入。
         页面上的累计时长卡片通过事件实时刷新，不必等下次进页面。 */
      document.dispatchEvent(new CustomEvent('aura:listen', {
        detail: { total: state.listen.total, seconds, trackId: id || '' }
      }));
    },
    /* 暂停、切后台、退出页面前强制把统计写进独立备份，避免进程被回收。 */
    flushListen() {
      state.listen.savedAt = nowISO();
      saveListenBackup();
      saveDeviceListenBackup();
      if (A.cloud && A.cloud.flush) A.cloud.flush();
    },
    /* 记录“开始听一首歌”：最近听过与每首曲目的偏好画像都从这里生长。 */
    recordStart(track) {
      if (!track || !track.id) return;
      const id = String(track.id);
      const at = nowISO();
      const rec = state.listen.tracks[id] || { seconds: 0, count: 0, firstAt: at, lastAt: at };
      rec.count = (rec.count || 0) + 1;
      rec.lastAt = at;
      rec.firstAt = rec.firstAt || at;
      state.listen.tracks[id] = rec;
      state.listen.recent = state.listen.recent.filter(x => x && x.id !== id);
      state.listen.recent.unshift({
        id, at, track: trackSnapshot(track), count: rec.count
      });
      state.listen.recent = state.listen.recent.slice(0, 60);
      bumpDeviceStart(track);
      save();
    },
    listenTotal() { return state.listen.total || 0; },
    listenDays() { return state.listen.days || {}; },
    listenTracks() { return state.listen.tracks || {}; },
    recentTracks() {
      return (state.listen.recent || []).map(x => {
        const live = A.data && A.data.byId ? A.data.byId(x.id) : null;
        const cloud = !live && A.qq && A.qq.cached ? A.qq.cached(x.id) : null;
        return { at: x.at, track: live || cloud || (x.track || null) };
      }).filter(x => x.track);
    },

    /* —— 社区 —— */
    posts() { seedPosts(); return state.posts.slice(); },
    addPost(post) {
      const item = Object.assign({
        id: 'p' + Date.now(), author: (state.session && state.session.name) || '匿名声部',
        avatarSeed: (state.session && state.session.avatarSeed) || '声',
        campus: '河南农业大学', content: '', trackId: null, topic: '#此刻',
        likes: 0, liked: false, comments: [], createdAt: nowISO()
      }, post || {});
      state.posts.unshift(item);
      markSection('posts');
      save();
      document.dispatchEvent(new CustomEvent('aura:posts', { detail: { type: 'add', item } }));
      return item;
    },
    toggleLike(id) {
      const p = (state.posts || []).find(x => x.id === id);
      if (!p) return;
      p.liked = !p.liked;
      p.likes = (p.likes || 0) + (p.liked ? 1 : -1);
      markSection('posts');
      save();
      document.dispatchEvent(new CustomEvent('aura:posts', { detail: { type: 'like', item: p } }));
      return p;
    },
    addComment(id, text) {
      const p = (state.posts || []).find(x => x.id === id);
      if (!p || !text) return;
      p.comments = p.comments || [];
      p.comments.push({ user: (state.session && state.session.name) || '我', text });
      markSection('posts');
      save();
      document.dispatchEvent(new CustomEvent('aura:posts', { detail: { type: 'comment', item: p } }));
      return p;
    },
    deletePost(id) {
      state.posts = (state.posts || []).filter(p => p.id !== id);
      markSection('posts');
      save();
    },

    /* —— 设置 —— */
    settings() { return state.settings; },
    setSetting(k, v) {
      state.settings[k] = v;
      markSection('settings');
      save();
    },
    /* 自定义头像以压缩后的 data URL 同时写入独立键和会话状态。
       独立键不依赖体积较大的主状态，App 覆盖升级/清缓存后仍能找回。 */
    setAvatar(data) {
      avatarBackup = data || '';
      try {
        if (avatarBackup) localStorage.setItem(AVATAR_KEY, avatarBackup);
        else localStorage.removeItem(AVATAR_KEY);
      } catch (e) {
        console.warn('[AuraMemo] 头像备份写入失败。', e);
      }
      if (!state.session) state.session = { logged: false };
      state.session.avatar = avatarBackup;
      save();
      document.dispatchEvent(new CustomEvent('aura:session', { detail: { avatarChanged: true } }));
    },
    setMotionReduced(reduced) {
      state.settings.motionManual = !!reduced;
      state.settings.reduceMotion = !!reduced;
      markSection('settings');
      save();
    },
    motionOK() {
      /* 手动选择优先；手动为 null 时按“手机/WebView 默认减少，电脑端默认完整”
         实时判定。不依赖旧版本落盘的 reduceMotion，避免窄屏升级/换设备后被旧值卡住。 */
      if (state.settings.motionManual === true) return false;
      if (state.settings.motionManual === false) return true;
      if (!isDesktopLike()) return false;
      try { return !matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return true; }
    },
    transitionOK() {
      if (state.settings.motionManual === true) return false;
      if (state.settings.motionManual === false) return true;
      if (!isDesktopLike()) return false;
      try { return !matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return true; }
    },
    apiBase() { return (state.session && state.session.apiBase) || state.settings.apiBase || ''; },

    setApiBase(base) {
      state.settings.apiBase = (base || '').trim().replace(/\/+$/, '');
      if (state.session) state.session.apiBase = state.settings.apiBase;
      save();
    },

    /* 同一浏览器切换账号：只清“属于上一个账号”的数据，保留当前登录态和
       设备外观偏好，避免把 A 的手账/动态/歌单/听歌累计带进 B 的账号。 */
    resetAccountScoped(uid) {
      const prev = state;
      const keepTheme = prev.settings && prev.settings.theme;
      const keepMotion = prev.settings && prev.settings.motionManual;
      const keepReduce = prev.settings && prev.settings.reduceMotion;
      const keepQuality = prev.settings && prev.settings.quality;
      const next = defaults();
      next.session = prev.session;
      next.settings = Object.assign(next.settings, {
        theme: keepTheme || 'dark',
        motionManual: keepMotion === undefined ? null : keepMotion,
        reduceMotion: keepReduce === undefined ? next.settings.reduceMotion : keepReduce,
        quality: keepQuality || 'auto'
      });
      next.diary = [];
      next.diarySeeded = true;
      next.posts = [];
      next.fav = [];
      next.favTracks = {};
      next.playlists = [];
      next.libraryUpdatedAt = null;
      next.sections = { diary: '', posts: '', player: '', settings: '' };
      state = next;
      avatarBackup = '';
      listenBackup = { total: 0, days: {}, tracks: {}, recent: [] };
      if (state.session) state.session.avatar = '';
      deviceListen = { total: 0, days: {}, tracks: {}, recent: [] };
      deviceListenOwner = Number(uid) || 0;
      /* 立刻把云端元信息指到新账号：A.cloud 随后拉取时不会再按旧账号
         做一次 fresh 覆盖，也不会把这段空状态算成“新账号的改动”。 */
      cloudMeta = { userId: Number(uid) || 0, rev: 0, updatedAt: 0 };
      try {
        localStorage.removeItem(AVATAR_KEY);
        localStorage.removeItem(LISTEN_KEY);
        localStorage.removeItem(DEVICE_LISTEN_KEY);
      } catch (e) { }
      save({ touch: false });
      document.dispatchEvent(new CustomEvent('aura:diary', { detail: { type: 'account-switch' } }));
      document.dispatchEvent(new CustomEvent('aura:posts', { detail: { type: 'account-switch' } }));
      document.dispatchEvent(new CustomEvent('aura:library', { detail: { type: 'account-switch' } }));
    },

    resetAll() {
      try {
        localStorage.removeItem(KEY);
        localStorage.removeItem(AVATAR_KEY);
        localStorage.removeItem(LISTEN_KEY);
      } catch (e) { }
      avatarBackup = '';
      listenBackup = null;
      state = defaults();
      seedDiary();
      seedPosts();
      save();
      document.dispatchEvent(new CustomEvent('aura:reset'));
    },

    exportData() {
      return {
        exportedAt: nowISO(), session: state.session, fav: state.fav, favTracks: state.favTracks,
        playlists: state.playlists,
        importedPlaylists: (A.playlists || []).filter(p => p && p.imported),
        diary: state.diary.map(d => {
          const copy = Object.assign({}, d);
          if (copy.image) copy.image = '[image omitted]';
          return copy;
        }),
        listen: state.listen, settings: state.settings
      };
    }
  };

  /* 账号能力门禁：游客只能听内置声景和本机导入的歌单；公共云端曲库
     （服务端公开曲 / QQ 推荐 / 云端试听）必须登录后使用。 */
  A.access = {
    isMember() {
      const s = A.store.session();
      return !!(s && s.logged && s.provider !== 'guest');
    },
    isCloud(track) {
      if (!track) return false;
      /* 用户自己从第三方歌单里导入的曲目存在本机，属于个人歌单，
         不再按“云端曲库”拦游客；公共曲库 / QQ 推荐 / 服务端曲仍需要登录。 */
      if (track.source === 'qq_import') return false;
      return track.source === 'server' || track.source === 'qq_rec' || track.source === 'preview' ||
        track.server === true || track.imported === true ||
        !!track.qqMid || /^qq_/.test(String(track.id || ''));
    },
    canPlay(track) {
      return !this.isCloud(track) || this.isMember();
    },
    blockCloud() {
      if (A.ui && A.ui.toast) A.ui.toast('登录后才能试听云端曲库');
      if (!A.ui || !A.ui.go) return false;
      const onLogin = /\/pages\/login\.html$/.test(location.pathname);
      if (onLogin) return false;
      const next = encodeURIComponent(location.pathname.replace(/^\/+/, '') + location.search);
      const target = A.ui.url('pages/login.html?next=' + next);
      setTimeout(() => { try { A.ui.go(target); } catch (e) { location.href = target; } }, 520);
      return false;
    }
  };

  /* 设备级同步键：Android 原生优先用 ANDROID_ID（覆盖安装/清应用数据
     后仍稳定）；浏览器则退化为 localStorage 里的一次性随机键。 */
  let memoryDeviceId = '';
  function deviceId() {
    if (memoryDeviceId) return memoryDeviceId;
    try {
      if (window.AuraNative && typeof window.AuraNative.deviceId === 'function') {
        const native = String(window.AuraNative.deviceId() || '').trim();
        if (native) { memoryDeviceId = native; return native; }
      }
    } catch (e) { }
    try {
      const KEY_ID = 'auramemo.device.id';
      let id = localStorage.getItem(KEY_ID);
      if (!id) {
        id = 'dev_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 12);
        localStorage.setItem(KEY_ID, id);
      }
      memoryDeviceId = id;
      return id;
    } catch (e) {
      memoryDeviceId = 'mem_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
      return memoryDeviceId;
    }
  }
  A.deviceId = deviceId;

  /* ————————— 个人收藏/歌单的服务端持久化 —————————
     启动时先从 SQLite 拉一份云端副本；云端比本地新就回填，
     本地更新更晚才上传。所有改动都通过 A.store.touchLibrary() 触发，
     页面无需知道网络细节。 */
  A.library = (function () {
    const ENDPOINT = '/api/library';
    let ready = false;
    let owner = '';
    let device = '';
    let timer = null;
    let lastSignature = '';
    let generation = 0;
    let localDirtyBeforeHydrate = false;

    function currentOwner() {
      /* 已通过 /auth/me 验证的服务端账号优先，这样换设备也能恢复。 */
      if (A.auth && A.auth.user && A.auth.user.id) return 'u:' + A.auth.user.id;
      device = deviceId();
      if (device) return 'device:' + device;
      const s = A.store.session();
      if (!s || !s.logged || s.provider === 'guest') return '';
      if (s.serverUserId) return 'u:' + s.serverUserId;
      const who = s.account || s.email || s.name || 'local';
      return String(s.provider || 'local') + ':' + String(who);
    }
    function signature() {
      return JSON.stringify(A.store.librarySnapshot());
    }

    /* 首屏尚未完成云端 hydrate 时用户就点了收藏/建歌单：不能直接拿本地
       覆盖云端，否则会把上一次已经入库的收藏和歌单清掉。这里按并集合并，
       同 id 歌单以本地刚改的那份为准。 */
    function mergeLocalDirty(remoteLib, localSnap) {
      const remoteFav = Array.isArray(remoteLib.favorites) ? remoteLib.favorites.map(String) : [];
      const localFav = Array.isArray(localSnap.favorites) ? localSnap.favorites.map(String) : [];
      const favTracks = Object.assign({}, remoteLib.favoriteTracks || {}, localSnap.favoriteTracks || {});
      const localById = new Map((localSnap.playlists || []).map(p => [String(p.id), p]));
      const mergedPlaylists = (remoteLib.playlists || []).map(p => {
        const local = localById.get(String(p.id));
        if (local) localById.delete(String(p.id));
        return local ? clone(local) : clone(p);
      });
      localById.forEach(p => mergedPlaylists.unshift(clone(p)));
      return {
        v: 1,
        favorites: Array.from(new Set(remoteFav.concat(localFav))),
        favoriteTracks: favTracks,
        playlists: mergedPlaylists,
        savedAt: nowISO()
      };
    }
    function endpointFor(method) {
      if (method !== 'GET') return ENDPOINT;
      return ENDPOINT + '?owner=' + encodeURIComponent(owner) +
        (device ? ('&device=' + encodeURIComponent(device)) : '');
    }
    async function request(method, body, keepalive) {
      const opts = {
        method,
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store'
      };
      if (body) {
        /* 带上本地认识的 user id，服务端校验收到的 Cookie 是否同一账号。
           旧账号页面残留的 keepalive PUT 不会把数据写进新账号。 */
        body.owner = currentUserId();
        opts.body = JSON.stringify(body);
      }
      if (keepalive) opts.keepalive = true;
      const res = await fetch(endpointFor(method), opts);
      if (!res.ok) throw new Error('library ' + res.status);
      return res.json();
    }

    function schedule(delay) {
      if (!ready) { localDirtyBeforeHydrate = true; return; }
      owner = currentOwner();
      if (!owner) return;
      clearTimeout(timer);
      timer = setTimeout(flush, delay == null ? 1200 : delay);
    }

    async function flush() {
      clearTimeout(timer);
      timer = null;
      if (!ready) return;
      owner = currentOwner();
      device = deviceId();
      if (!owner) return;
      const snap = A.store.librarySnapshot();
      const sig = JSON.stringify(snap);
      if (sig === lastSignature) return;
      try {
        await request('PUT', { owner, device, library: snap }, false);
        lastSignature = sig;
        document.dispatchEvent(new CustomEvent('aura:librarysynced', { detail: { ok: true } }));
      } catch (e) {
        /* 服务端暂时不在线时保留 localDirty，下一次改动会重试。 */
        console.warn('[AuraMemo] 收藏/歌单云端同步失败', e);
      }
    }

    async function hydrate() {
      const nextOwner = currentOwner();
      if (!nextOwner) {
        ready = false;
        owner = '';
        return;
      }
      owner = nextOwner;
      device = deviceId();
      const gen = ++generation;
      ready = false;
      const localSnap = A.store.librarySnapshot();
      const localMs = Date.parse(localSnap.savedAt || '') || 0;
      let remote;
      try {
        remote = await request('GET', null, false);
      } catch (e) {
        if (gen === generation) ready = false;
        return;
      }
      if (gen !== generation) return;
      const remoteLib = remote && remote.library;
      const remoteMs = Number(remote && remote.updatedAt) || 0;

      if (!remoteLib) {
        ready = true;
        lastSignature = '';
        if (localSnap.favorites.length || localSnap.playlists.length) schedule(0);
        return;
      }

      /* 用户刚打开 App 就点了收藏/建歌单：这笔本地修改要保留，但不能
         因此丢掉云端已有的收藏与歌单。先并集合并，再上传合并结果。 */
      if (localDirtyBeforeHydrate) {
        localDirtyBeforeHydrate = false;
        const merged = mergeLocalDirty(remoteLib, localSnap);
        try {
          if (A.data && A.data.restoreLibraryPlaylists) A.data.restoreLibraryPlaylists(merged.playlists || []);
        } catch (e) { }
        A.store.applyLibrary(merged, merged.savedAt);
        ready = true;
        lastSignature = '';
        schedule(0);
        return;
      }

      const remoteSig = JSON.stringify(remoteLib);
      if (remoteMs > localMs || !localSnap.savedAt) {
        if (remoteSig !== JSON.stringify(localSnap) || !localSnap.savedAt) {
          try {
            if (A.data && A.data.restoreLibraryPlaylists) A.data.restoreLibraryPlaylists(remoteLib.playlists || []);
          } catch (e) { }
          A.store.applyLibrary(remoteLib, new Date(remoteMs || Date.now()).toISOString());
        }
        lastSignature = signature();
      } else if (localMs > remoteMs) {
        lastSignature = '';
        schedule(0);
      } else {
        lastSignature = signature();
      }
      ready = true;
    }

    function flushOnLeave() {
      if (!ready) return;
      owner = currentOwner();
      device = deviceId();
      if (!owner) return;
      const snap = A.store.librarySnapshot();
      const sig = JSON.stringify(snap);
      if (sig === lastSignature) return;
      try {
        const opts = {
          method: 'PUT',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ owner, device, library: snap }),
          keepalive: true
        };
        fetch(ENDPOINT, opts).catch(() => { });
      } catch (e) { }
    }

    ready = false;
    lastSignature = signature();
    document.addEventListener('aura:session', () => {
      generation++;
      ready = false;
      localDirtyBeforeHydrate = false;
      setTimeout(hydrate, 0);
    });
    window.addEventListener('pagehide', flushOnLeave);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushOnLeave();
      else if (!ready) hydrate();
    });
    setTimeout(() => {
      if (A.auth && A.auth.hydrate) A.auth.hydrate().catch(() => { }).then(() => hydrate());
      else hydrate();
    }, 500);

    return {
      hydrate,
      schedule,
      flush,
      get ready() { return ready; },
      get owner() { return owner; }
    };
  })();

  /* ————————— 账号全量快照 / 听歌多设备聚合 —————————
     登录后从 /api/state 拉取账号快照：手账、社区、播放进度、设置。
     本地每次 save() 只做 1.4 秒防抖再上传，避免拖动进度条时打爆网络。
     收藏/歌单仍由上面的 A.library 独立同步，二者互不覆盖。 */
  A.cloud = (function () {
    const ENDPOINT = '/api/state';
    let ready = false;
    let timer = null;
    let lastSignature = '';
    let generation = 0;
    let pendingBeforeHydrate = false;

    function currentUserId() {
      if (A.auth && A.auth.user && A.auth.user.id) return Number(A.auth.user.id) || 0;
      const s = A.store.session();
      if (s && s.logged && s.serverUserId) return Number(s.serverUserId) || 0;
      return 0;
    }
    function signature() {
      return JSON.stringify({
        uid: currentUserId(),
        state: A.store.cloudSnapshot(),
        deviceListen: A.store.deviceListenSnapshot()
      });
    }
    async function request(method, body, keepalive) {
      const opts = {
        method,
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store'
      };
      if (body) {
        /* 带上本地认识的 user id，服务端校验收到的 Cookie 是否同一账号。
           旧账号页面残留的 keepalive PUT 不会把数据写进新账号。 */
        body.owner = currentUserId();
        opts.body = JSON.stringify(body);
      }
      if (keepalive) opts.keepalive = true;
      const res = await fetch(ENDPOINT + '?device=' + encodeURIComponent(deviceId()), opts);
      if (!res.ok) throw new Error('state ' + res.status);
      return res.json();
    }

    function schedule(delay) {
      if (!currentUserId()) return;
      if (!ready) { pendingBeforeHydrate = true; return; }
      clearTimeout(timer);
      timer = setTimeout(flush, delay == null ? 1400 : delay);
    }

    async function flush() {
      clearTimeout(timer);
      timer = null;
      if (!ready) return;
      const uid = currentUserId();
      if (!uid) return;
      const state = A.store.cloudSnapshot();
      const dev = A.store.deviceListenSnapshot();
      const sig = JSON.stringify({ uid, state, deviceListen: dev });
      if (sig === lastSignature) return;
      try {
        const data = await request('PUT', {
          device: deviceId(),
          state,
          deviceListen: dev
        }, false);
        if (data && data.state) {
          A.store.setCloudMeta({ userId: uid, rev: Number(data.rev) || 0, updatedAt: Number(data.updatedAt) || 0 });
          A.store.applyCloudState(data.state, { fresh: false });
          A.store.applyListenAggregate(data.listen, data.deviceListen);
        }
        lastSignature = signature();
        document.dispatchEvent(new CustomEvent('aura:cloudsynced', {
          detail: { ok: true, updatedAt: data && data.updatedAt, rev: data && data.rev }
        }));
      } catch (e) {
        console.warn('[AuraMemo] 账号数据云端同步失败', e);
      }
    }

    async function hydrate() {
      const uid = currentUserId();
      if (!uid) { ready = false; return; }
      const gen = ++generation;
      ready = false;
      let metaUserId = Number(A.store.cloudMeta.userId) || 0;
      /* A.auth 启动校准也可能没走到这里（例如后台恢复会话）：只要云端
         元信息指向另一个账号，先把本地账号级数据清空，避免串号。 */
      if (metaUserId && metaUserId !== uid && A.store.resetAccountScoped) {
        A.store.resetAccountScoped(uid);
        metaUserId = uid;
      }
      const fresh = !A.store.hadLocalState || (metaUserId && metaUserId !== uid);
      const firstUpgrade = !!A.store.hadLocalState && !metaUserId;
      const ownDevice = Number(A.store.deviceListenOwner) === uid;
      let data;
      try {
        data = await request('GET', null, false);
      } catch (e) {
        if (gen === generation) ready = false;
        return;
      }
      if (gen !== generation) return;
      const remoteState = data && data.state;
      const remoteDevice = data && data.deviceListen;
      A.store.setCloudMeta({ userId: uid, rev: Number(data && data.rev) || 0, updatedAt: Number(data && data.updatedAt) || 0 });

      /* 设备累计：同账号旧设备备份与云端取较大值；切换账号则不能把上一个
         账号的累计带过来。首次登录且云端还没有这台设备的记录时，必须保留
         本机已有的听歌累计并尽快上传，否则会被空云端回填成 0。 */
      if (!ownDevice) {
        const localDev = A.store.deviceListenSnapshot();
        const remoteTotal = Number(remoteDevice && remoteDevice.total) || 0;
        if (remoteTotal > 0) {
          A.store.setDeviceListen(uid, mergeListenSlice(localDev, remoteDevice));
        } else {
          A.store.setDeviceListen(uid, localDev);
        }
      } else if (remoteDevice) {
        const localDev = A.store.deviceListenSnapshot();
        A.store.setDeviceListen(uid, mergeListenSlice(localDev, remoteDevice));
      } else {
        A.store.setDeviceListen(uid, A.store.deviceListenSnapshot());
      }

      if (remoteState) {
        A.store.applyCloudState(remoteState, { fresh: fresh, mergeLocal: !fresh && firstUpgrade });
      }
      A.store.applyListenAggregate(
        (data && data.listen) || { total: 0, days: {}, tracks: {}, recent: [] },
        remoteDevice || { total: 0, days: {}, tracks: {}, recent: [] }
      );
      ready = true;
      /* 播放器初始化会等这个事件：先让云端进度/曲目落进 store，再 load/seek，
         避免冷启动时先按默认 progress 0 初始化并反写账号。 */
      document.dispatchEvent(new CustomEvent('aura:cloudready', {
        detail: { uid, fresh, hasState: !!remoteState }
      }));
      const needsUpload = !remoteState || pendingBeforeHydrate || firstUpgrade || !ownDevice;
      pendingBeforeHydrate = false;
      /* 首次登录/首次升级时必须强制上传一次。不能先把 lastSignature 对齐，
         否则 flush() 会认为“没有变化”而跳过，手账与听歌累计都传不上去。 */
      if (needsUpload) {
        lastSignature = '';
        schedule(0);
      } else {
        lastSignature = signature();
      }
    }

    function flushOnLeave() {
      if (!ready) return;
      const uid = currentUserId();
      if (!uid) return;
      const state = A.store.cloudSnapshot();
      const dev = A.store.deviceListenSnapshot();
      try {
        fetch(ENDPOINT + '?device=' + encodeURIComponent(deviceId()), {
          method: 'PUT',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ owner: uid, device: deviceId(), state, deviceListen: dev }),
          keepalive: true
        }).catch(() => { });
      } catch (e) { }
    }

    document.addEventListener('aura:session', () => {
      generation++;
      ready = false;
      pendingBeforeHydrate = false;
      setTimeout(hydrate, 0);
    });
    window.addEventListener('pagehide', flushOnLeave);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        A.store.flushListen();
        flushOnLeave();
      } else if (!ready) hydrate();
    });

    setTimeout(() => {
      if (A.auth && A.auth.hydrate) A.auth.hydrate().catch(() => { }).then(() => hydrate());
      else hydrate();
    }, 520);

    return {
      hydrate,
      schedule,
      flush,
      get ready() { return ready; }
    };
  })();

  /* 页面脚本刚就绪就把游客内存里的云端缓存摘掉；不等 DOMContentLoaded，
     避免液态首页把手账抽屉首帧渲染出服务端曲目。 */
  try {
    if (A.data && A.data.migrateImportedPlaylists) A.data.migrateImportedPlaylists();
  } catch (e) { }
  try {
    if (!A.access.isMember() && A.data && A.data.clearCloudTracks) A.data.clearCloudTracks();
  } catch (e) { }
})(window.AURA = window.AURA || {});

/* ————————— 手账情绪定义（供手账 / 个人中心共用） ————————— */
(function (A) {
  A.diaryMoods = [
    { key: 'heal', label: '治愈', icon: 'sparkle', score: 4.6, emotion: 'warm' },
    { key: 'sunny', label: '晴朗', icon: 'sun', score: 4.0, emotion: 'warm' },
    { key: 'calm', label: '平静', icon: 'leaf', score: 3.5, emotion: 'cool' },
    { key: 'rainy', label: '低落', icon: 'rain', score: 2.2, emotion: 'cool' },
    { key: 'anxious', label: '焦虑', icon: 'cloud', score: 1.6, emotion: 'cool' },
    { key: 'fire', label: '燃', icon: 'flame', score: 4.4, emotion: 'passion' }
  ];
  A.diaryMood = function (key) {
    return A.diaryMoods.find(m => m.key === key) || A.diaryMoods[1];
  };
  A.weathers = ['晴', '多云', '雨', '雪', '风'];
})(window.AURA = window.AURA || {});




