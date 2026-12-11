/* ==========================================================================
   AuraMemo · aura-cloud-recs.js
   登录用户的云端推荐：按收藏情绪选择关键词，拉取 QQ 音乐真实可播放曲目。
   只缓存最近一批题录与真实封面；游客不注册、不展示。
   ========================================================================== */
(function (A) {
  'use strict';

  const KEY = 'auramemo.cloudRecs.v1';
  const MAX = 10;
  const TTL = 6 * 60 * 60 * 1000;
  const DAY = 86400000;
  const QUERY = {
    warm: ['华语', '华语 温暖', '落日 华语'],
    cool: ['纯音乐', '钢琴', '华语 安静'],
    passion: ['华语 热歌', '摇滚', '华语 电子']
  };
  let loading = null;
  let batchTurn = 0;

  function dayIndex() { return Math.floor(Date.now() / DAY); }

  function dayKey() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function isMember() { return !!(A.access && A.access.isMember()); }

  function moodSeed(force) {
    try {
      const favs = A.store.favoriteTracks ? A.store.favoriteTracks() : [];
      const count = { warm: 0, cool: 0, passion: 0 };
      favs.forEach(t => { if (t && count[t.emotion] != null) count[t.emotion]++; });
      let best = 'warm';
      Object.keys(count).forEach(k => { if (count[k] > count[best]) best = k; });
      const list = QUERY[best] || QUERY.warm;
      const rotateKey = 'auramemo.cloudRecs.rotate.' + best;
      const dayKeyName = 'auramemo.cloudRecs.day.' + best;
      let i = Number(localStorage.getItem(rotateKey)) || 0;
      try {
        if (force) {
          /* “换一批”不只清缓存：同一天同一关键词换页会拿到同一批结果，
             这里同时转动关键词，再配合 pageNo 把推荐真正换开。 */
          i = (i + 1) % list.length;
          localStorage.setItem(rotateKey, String(i));
          localStorage.setItem(dayKeyName, dayKey());
        } else if (localStorage.getItem(dayKeyName) !== dayKey()) {
          i = (i + 1) % list.length;
          localStorage.setItem(dayKeyName, dayKey());
          localStorage.setItem(rotateKey, String(i));
        }
      } catch (e) { }
      return { mood: best, query: list[i % list.length] || list[0] };
    } catch (e) {
      return { mood: 'warm', query: '华语' };
    }
  }

  function readCache() {
    try {
      const data = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (!data || !Array.isArray(data.tracks) || !data.tracks.length) return null;
      if (Date.now() - (data.at || 0) > TTL) return null;
      return data;
    } catch (e) { return null; }
  }

  function saveCache(tracks, query) {
    try {
      localStorage.setItem(KEY, JSON.stringify({
        at: Date.now(), query: query || '',
        tracks: tracks.slice(0, MAX).map(t => ({
          id: t.id, title: t.title, artist: t.artist, album: t.album, emotion: t.emotion,
          mood: t.mood, duration: t.duration, bpm: t.bpm, key: t.key, mode: t.mode,
          energy: t.energy, seed: t.seed, tags: t.tags, intro: t.intro,
          cover: t.cover, coverFallback: t.coverFallback, streamUrl: t.streamUrl,
          qqMid: t.qqMid, albumMid: t.albumMid, singerMid: t.singerMid, source: 'qq_rec'
        }))
      }));
    } catch (e) { }
  }

  function register(tracks) {
    if (!isMember() || !A.data || !A.data.addCloudTracks) return [];
    return A.data.addCloudTracks(tracks, 'qq_rec');
  }

  A.cloudRec = {
    tracks: [],
    lastError: '',
    hydrate() {
      if (!isMember()) return [];
      const cached = readCache();
      if (!cached) return [];
      this.tracks = register(cached.tracks);
      return this.tracks;
    },
    async load(force) {
      if (!isMember()) return [];
      const cached = readCache();
      if (!force && cached) {
        this.tracks = register(cached.tracks);
        return this.tracks;
      }
      if (loading) return loading;
      const { query } = moodSeed(!!force);
      const pageNo = force ? 1 + (batchTurn++ % 3) : 1;
      loading = (async () => {
        try {
          const found = await A.qq.search(query, pageNo);
          const candidates = (found || []).filter(t => t && t.id && t.cover).slice(0, MAX);
          if (!candidates.length) throw new Error(A.qq.lastError || '云端暂时没有可推荐曲目');
          /* 同一批推荐不要原样再铺一次；能筛出新鲜曲目就只展示新的。 */
          const seen = new Set(this.tracks.map(t => t.id));
          const fresh = candidates.filter(t => !seen.has(t.id));
          const list = (fresh.length ? fresh : candidates).slice(0, MAX);
          this.lastError = '';
          this.tracks = register(list);
          saveCache(list, query + '#' + pageNo);
          try { document.dispatchEvent(new CustomEvent('aura:cloudrecs', { detail: { tracks: this.tracks } })); } catch (e) { }
          return this.tracks;
        } catch (e) {
          this.lastError = (e && e.message) || '云端暂时没有可推荐曲目';
          if (cached) {
            this.tracks = register(cached.tracks);
            return this.tracks;
          }
          throw e;
        } finally {
          loading = null;
        }
      })();
      return loading;
    },
    refresh() { return this.load(true); },
    has() { return this.tracks.length > 0; },
    daily() {
      if (!this.tracks.length) return [];
      const n = this.tracks.length;
      const start = dayIndex() % n;
      return this.tracks.slice(start).concat(this.tracks.slice(0, start));
    },
    hero() {
      const list = this.daily();
      return list.length ? list[0] : null;
    },
    dayKey
  };

  A.cloudRec.hydrate();
})(window.AURA = window.AURA || {});
