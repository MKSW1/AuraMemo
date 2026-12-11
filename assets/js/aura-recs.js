/* ==========================================================================
   AuraMemo · aura-recs.js
   本地可解释推荐：听歌画像 + 收藏/歌单/最近播放 + 云端曲库候选。
   不依赖后端；每日稳定，同一天内刷新只换候选顺序，不凭空造曲。
   ========================================================================== */
(function (A) {
  'use strict';
  if (!A || !A.store || !A.data) return;
  const R = A.recs = {};
  const emotionKeys = ['warm', 'cool', 'passion'];

  function hash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0) / 4294967296;
  }
  function dayKey() {
    const d = new Date();
    return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  }
  function uniqTracks(list) {
    const out = [], seen = new Set();
    (list || []).forEach(t => {
      if (!t || !t.id || seen.has(String(t.id))) return;
      seen.add(String(t.id)); out.push(t);
    });
    return out;
  }
  function candidatePool() {
    const pool = [];
    (A.tracks || []).forEach(t => pool.push(t));
    if (A.store.favoriteTracks) pool.push.apply(pool, A.store.favoriteTracks());
    if (A.store.playlists) {
      A.store.playlists().forEach(pl => {
        (pl.tracks || []).forEach(t => pool.push(t));
      });
    }
    if (A.store.recentTracks) A.store.recentTracks().forEach(x => pool.push(x.track));
    if (A.cloudRec && A.cloudRec.tracks) pool.push.apply(pool, A.cloudRec.tracks);
    return uniqTracks(pool);
  }

  /* 听歌画像：最近播放 ×3、收藏 ×5、自建歌单 ×2、听完的曲目 ×1.5。
     特征拆到情绪 / 艺人 / 标签 / BPM / 能量，做一条可解释的权重链。 */
  function profile() {
    const p = {
      emotion: { warm: 1, cool: 1, passion: 1 },
      artist: {}, tag: {}, bpm: {}, energy: {}, ids: {},
      favoriteIds: new Set(A.store.favorites ? A.store.favorites() : []),
      recentIds: new Set(), firstIds: new Set()
    };
    const bump = (obj, key, n) => { if (key) obj[key] = (obj[key] || 0) + n; };
    const profileTrack = (t, weight) => {
      if (!t) return;
      const id = String(t.id || '');
      if (id) p.ids[id] = (p.ids[id] || 0) + weight;
      if (emotionKeys.includes(t.emotion)) bump(p.emotion, t.emotion, weight);
      bump(p.artist, t.artist, weight);
      (t.tags || []).forEach(tag => bump(p.tag, tag, weight * .7));
      const bpm = Number(t.bpm) || 70;
      bump(p.bpm, Math.round(bpm / 10) * 10, weight);
      const en = Number(t.energy) || .55;
      bump(p.energy, en < .38 ? 'low' : (en > .7 ? 'high' : 'mid'), weight);
    };
    const listen = A.store.listenTracks ? A.store.listenTracks() : {};
    Object.keys(listen).forEach(id => {
      const rec = listen[id] || {};
      const t = A.data.byId(id) || (A.qq && A.qq.cached && A.qq.cached(id));
      if (!t) return;
      profileTrack(t, 1.4 + Math.min(2.2, (rec.count || 0) * .35));
      p.firstIds.add(id);
    });
    const recent = A.store.recentTracks ? A.store.recentTracks() : [];
    recent.forEach((x, i) => {
      profileTrack(x.track, Math.max(.55, 3.2 - i * .16));
      if (x.track) p.recentIds.add(String(x.track.id));
    });
    (A.store.favoriteTracks ? A.store.favoriteTracks() : []).forEach(t => profileTrack(t, 5));
    (A.store.playlists ? A.store.playlists() : []).forEach(pl => {
      (pl.tracks || []).forEach(t => profileTrack(t, 1.8));
    });
    return p;
  }

  function affinity(t, p) {
    let s = 0;
    if (!t) return -999;
    s += (p.emotion[t.emotion] || 0) * 1.1;
    s += (p.artist[t.artist] || 0) * 1.8;
    (t.tags || []).forEach(tag => { s += (p.tag[tag] || 0) * .65; });
    const bpm = Math.round((Number(t.bpm) || 70) / 10) * 10;
    s += (p.bpm[bpm] || 0) * .55;
    const en = Number(t.energy) || .55;
    s += (p.energy[en < .38 ? 'low' : (en > .7 ? 'high' : 'mid')] || 0) * .5;
    return s;
  }

  function pick(excludeIds, limit, seed, opts) {
    opts = opts || {};
    const p = profile();
    const day = dayKey();
    const pool = candidatePool().filter(t => !excludeIds.has(String(t.id)));
    const scored = pool.map(t => {
      let score = affinity(t, p);
      const id = String(t.id);
      /* 已听过的不要重复塞满首页；但“很久没听”的可以低权重回归。 */
      if (p.recentIds.has(id)) score -= 4;
      if (p.favoriteIds.has(id)) score -= 2;
      if (t.source === 'qq_rec') score += .8;
      if (t.streamUrl && A.access && A.access.isMember && A.access.isMember()) score += .4;
      /* 换一组必须能看见变化：种子项权重高于强画像的轻微差距，
         但仍然只从真实候选池里挑选，不凭空造曲。 */
      score += hash(id + day + seed) * 4.8;
      if (opts.previous && opts.previous.has(id)) score -= 9;
      if (opts.preferUnheard && p.ids[id]) score -= 6;
      return { t, score };
    }).sort((a, b) => b.score - a.score);
    /* 同一首歌可能同时来自本地曲库与 QQ 导入，按“歌名+歌手”去重，避免首页出现两张一样的卡。 */
    const seenKey = new Set();
    return scored.filter(x => {
      const key = (x.t.title || '') + '|' + (x.t.artist || '');
      if (seenKey.has(key)) return false;
      seenKey.add(key);
      return true;
    }).slice(0, limit).map(x => x.t);
  }

  R.build = function (seed, previousIds) {
    seed = String(seed || '0');
    const previous = new Set((previousIds || []).map(String));
    const p = profile();
    const favorites = A.store.favoriteTracks ? A.store.favoriteTracks() : [];
    const recent = A.store.recentTracks ? A.store.recentTracks() : [];
    const used = new Set();
    /* 猜你喜欢：先避开已收藏，优先“画像相近但还没听过”的曲目。 */
    const forYou = pick(new Set(A.store.favorites ? A.store.favorites() : []), 8, seed, { preferUnheard: true, previous });
    forYou.forEach(t => used.add(String(t.id)));
    /* 最初的心动：收藏顺序最靠前的 6 首 + 最早听过的曲目，形成回忆侧栏。 */
    const firstFav = favorites.filter(t => !used.has(String(t.id))).slice(0, 6);
    const early = [];
    Object.keys(A.store.listenTracks ? A.store.listenTracks() : {}).forEach(id => {
      const rec = A.store.listenTracks()[id];
      const t = A.data.byId(id) || favorites.find(x => String(x.id) === String(id));
      if (t && !used.has(String(t.id)) && !firstFav.some(x => String(x.id) === String(t.id))) early.push({ t, at: rec.firstAt || '' });
    });
    early.sort((a, b) => String(a.at).localeCompare(String(b.at)));
    const memories = firstFav.concat(early.slice(0, 4).map(x => x.t)).slice(0, 6);
    memories.forEach(t => used.add(String(t.id)));
    /* 因为你在听：用最近三首的艺人/情绪做一条“接下来”带，解释得出来。 */
    const because = [];
    const recentTracks = recent.slice(0, 3).map(x => x.track).filter(Boolean);
    recentTracks.forEach(t => {
      candidatePool().forEach(c => {
        if (!c || used.has(String(c.id))) return;
        const sameArtist = c.artist && c.artist === t.artist;
        const sameMood = c.emotion === t.emotion;
        if ((sameArtist || sameMood) && because.length < 6) {
          if (!because.some(x => String(x.id) === String(c.id))) because.push(c);
        }
      });
    });
    return {
      forYou: forYou.slice(0, 8),
      memories: memories.slice(0, 6),
      because: because.slice(0, 6),
      reasons: {
        forYou: '根据你最近听过的情绪、艺人和收藏习惯挑选',
        memories: '你最早收藏与最早听过的声音',
        because: recentTracks.length ? '因为你在听《' + recentTracks[0].title + '》' : '沿着你最近的声音继续'
      }
    };
  };

  R.forYou = function (seed) { return R.build(seed).forYou; };
  R.memories = function () { return R.build().memories; };
})(window.AURA);
