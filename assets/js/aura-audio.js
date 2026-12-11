/* ==========================================================================
   AuraMemo · aura-audio.js
   播放核心：本地/云端真实音频统一走 <audio> 原生媒体管线。
   内置合成声景已随 12 首旧曲一起下线；AudioContext 只在确有非流媒体
   曲目需要合成时才按需创建，平时播放不会额外占用音频线程。
   ========================================================================== */
(function (A) {
  'use strict';

  const AC = window.AudioContext || window.webkitAudioContext;
  const midi2f = (m) => 440 * Math.pow(2, (m - 69) / 12);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  const SCALES = {
    major: [0, 2, 4, 5, 7, 9, 11],
    minor: [0, 2, 3, 5, 7, 8, 10],
    pent: [0, 2, 4, 7, 9]
  };

  /* 云端曲目在当前标签页内跨页保留：QQ 音乐搜索结果进入播放页后仍能取到题录与音频地址 */
  const CLOUD_KEY = 'auramemo_qq_tracks';
  const cloudCache = new Map();
  const lyricLoading = new Map();
  try {
    const saved = JSON.parse(sessionStorage.getItem(CLOUD_KEY) || '[]');
    if (Array.isArray(saved)) saved.forEach(t => { if (t && t.id) cloudCache.set(t.id, t); });
  } catch (e) { }
  function rememberCloud(list) {
    try {
      list.forEach(t => { if (t && t.id) cloudCache.set(t.id, t); });
      sessionStorage.setItem(CLOUD_KEY, JSON.stringify(Array.from(cloudCache.values()).slice(-40)));
    } catch (e) { }
  }

  /* QQ 搜索只给题录，没有情绪/封面/BPM。这里在进入曲库时补一层轻量元数据：
     专辑封面用 albummid，缺专辑时退回歌手头像；情绪按标题/专辑/歌手关键词
     做启发式分类；BPM/调式由 songmid 生成稳定值，保证同一首歌每次一致。 */
  function qqSeed(text) {
    let n = 0;
    const s = String(text || 'qq');
    for (let i = 0; i < s.length; i++) n = (n * 31 + s.charCodeAt(i)) >>> 0;
    return n;
  }
  const QQ_COOL = /(中国风|古风|国风|青花|花田|东风|红颜|江湖|长安|故人|天涯|相思|琵琶|琴|剑|墨|诗|戏|楼台|烛火|烟雨|江南|山海|雪|月|夜|海|雨|风|梦|静|慢|纯音乐|钢琴|轻音乐|吟唱|民谣|治愈)/;
  const QQ_PASSION = /(爱|恋|告白|心跳|热|火|燃|舞|摇滚|嘻哈|说唱|电音|狂欢|派对|夏日|青春|奔跑|冲|炸|燃|热血|节奏|鼓点)/;
  function normalizeStreamUrl(raw) {
    /* 线上页面/APK 是 HTTPS；QQ /song/url 有时仍回 http 的 M500 地址。
       若不在赋值前升级成 https，Android WebView 会把它当混合内容拦掉，
       表现为“切换云端音乐后 code 4”。 */
    return String(raw || '').trim().replace(/^http:\/\/([^/]*qq\.com)/i, 'https://$1');
  }
  function qqMeta(s, index, mid) {
    const title = String(s.songname || s.name || s.title || '').trim();
    const artist = String((s.singer && s.singer.map(x => x.name).filter(Boolean).join(' / ')) || s.artist || 'QQ 音乐').trim();
    const album = String(s.albumname || s.album || '').trim();
    const text = title + ' ' + album + ' ' + artist;
    let emotion = 'warm';
    if (QQ_COOL.test(text)) emotion = 'cool';
    else if (QQ_PASSION.test(text)) emotion = 'passion';
    const seed = qqSeed(mid || title || index);
    const bpm = emotion === 'passion' ? 108 + (seed % 26)
      : emotion === 'cool' ? 86 + (seed % 28)
      : 68 + (seed % 22);
    const key = 45 + (seed % 25);
    const mode = emotion === 'passion' || emotion === 'cool' ? 'minor' : 'major';
    const energy = emotion === 'passion' ? .78 : emotion === 'cool' ? .48 : .58;
    const tags = [emotion === 'warm' ? '治愈' : '情感'];
    if (QQ_COOL.test(text)) tags.push('中国风');
    if (/live|现场|演唱会/i.test(text)) tags.push('现场');
    const lead = artist.split(/\s*\/\s*|\s*[、,，&]\s*/)[0];
    if (lead && lead !== 'QQ 音乐' && tags.length < 4) tags.push(lead.slice(0, 12));
    if (!tags.length) tags.push('QQ音乐');
    return {
      emotion, mood: A.moods[emotion].label, bpm, key, mode, energy,
      seed: 500 + index, tags: tags.slice(0, 4)
    };
  }
  function qqCover(s) {
    const albumMid = String(s.albummid || s.albumMid || '').trim();
    const singerMid = String((s.singer && s.singer[0] && s.singer[0].mid) || s.singermid || s.singerMid || '').trim();
    const cover = albumMid
      ? 'https://y.qq.com/music/photo_new/T002R500x500M000' + albumMid + '.jpg?max_age=2592000'
      : (singerMid ? 'https://y.qq.com/music/photo_new/T001R500x500M000' + singerMid + '.jpg?max_age=2592000' : '');
    const coverFallback = albumMid && singerMid
      ? 'https://y.qq.com/music/photo_new/T001R500x500M000' + singerMid + '.jpg?max_age=2592000'
      : '';
    return { cover, coverFallback, singerMid };
  }
  const PROGRESSIONS = {
    warm: [[0, 4, 7], [7, 11, 14], [9, 12, 16], [5, 9, 12]],
    cool: [[0, 3, 7], [8, 12, 15], [3, 7, 10], [10, 14, 17]],
    passion: [[0, 3, 7], [5, 8, 12], [10, 14, 17], [3, 7, 10]]
  };
  const ARP = {
    warm: [0, 2, 4, 2, 0, 4, 2, 4],
    cool: [0, null, 2, null, 4, null, 2, null],
    passion: [0, 1, 2, 3, 4, 5, 3, 2]
  };

  class AuraAudio {
    constructor() {
      this.ctx = null;
      this.master = null;
      this.analyser = null;
      this.comp = null;
      this.convolver = null;
      this.revGain = null;
      this.bus = null;
      this.revSend = null;
      this.track = null;
      this.plan = null;
      this.playing = false;
      /* 用户播放意图。与 playing 分开：<audio>.play() 在换源/报错时
         可能先被拒绝并把 playing 置 false，但用户其实仍想继续听。
         失败重试拿到 MP3 后据此恢复播放，而不是留在暂停态。 */
      this.wantPlay = false;
      /* 单曲循环交给 <audio>.loop 原生处理：后台 WebView 的 JS 定时器会被
         系统节流，靠 ended 回调 seek(0)+play() 续播时经常停在曲尾不动。
         原生 loop 不依赖 JS，锁屏/后台也能无缝接上。 */
      this.loop = false;
      this.pos = 0;
      this.startAt = null;
      this.timer = null;
      this.step = 0;
      this.nextTime = 0;
      this.volume = .55;
      this.streamEl = null;
      this.streamMonitor = null;
      this.streamMonitorSrc = null;
      this.streamSink = null;
      this.streamMediaStream = null;
      this.streamFreq = null;
      this.streamWave = null;
      this.streamSilentFrames = 0;
      this.freq = null;
      this.wave = null;
      this._loadToken = 0;
      /* 播放状态必须由真实 <audio> 事件驱动，不能只靠 playTrack 的同步赋值。
         否则自动播放被拦截、播放地址过期或网络卡住时，页面会一直显示“正在播放”，
         进度却停在 0:00。 */
      this._playToken = 0;
      this._stallTimer = null;
      this._stallStart = 0;
      this._urlRecovery = null;
      this._recoverTrackId = '';
      this._recoverCount = 0;
      this._suppressPauseUntil = 0;
      this._lastAudioNotice = 0;
      this._lastPlayingNotice = 0;
      /* 安卓 WebView 对 m4a 的兼容性不稳定；QQ 搜索批量返回的是 m4a。
         播放前先换 MP3 的异步任务，以及“已经因格式失败重试过”的标记。 */
      this._mp3Resolve = null;
      this._mp3FallbackTried = false;
      /* 首次触摸/点击时同步解锁 AudioContext：移动端浏览器要求 Web Audio
         必须在真实用户手势内创建或 resume，否则 <audio> 在走时间但没有声音。 */
      this._unlock = () => {
        if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => { });
        document.removeEventListener('pointerdown', this._unlock, true);
      };
      document.addEventListener('pointerdown', this._unlock, true);
    }

    ensure() {
      if (this.ctx) return this.ctx;
      if (!AC) return null;
      const ctx = this.ctx = new AC();
      const comp = this.comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -18; comp.knee.value = 20; comp.ratio.value = 2.5;
      comp.attack.value = .01; comp.release.value = .28;

      const master = this.master = ctx.createGain();
      master.gain.value = 0;

      const analyser = this.analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = .78;
      this.freq = new Uint8Array(analyser.frequencyBinCount);
      this.wave = new Uint8Array(analyser.fftSize);

      /* 30 Hz 高通削掉次声/直流，16 kHz 低通压掉合成器最上沿的嘶声。
         这两只滤波器常驻，不参与逐音符分配，开销可以忽略。 */
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass'; hp.frequency.value = 30; hp.Q.value = .5;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass'; lp.frequency.value = 16000; lp.Q.value = .4;
      master.connect(hp); hp.connect(lp); lp.connect(comp);
      comp.connect(analyser); analyser.connect(ctx.destination);

      /* 干净混响：用两条短延迟 + 阻尼反馈替代“白噪声当脉冲响应”的卷积。
         原来的 Convolver 会把整段白噪声尾音铺进背景，听起来就是持续底噪；
         反馈延迟只保留可听的回声，CPU 也比卷积低得多。 */
      const revIn = this.convolver = ctx.createGain();
      const revGain = this.revGain = ctx.createGain();
      revGain.gain.value = .2;
      const revL = ctx.createDelay(1); revL.delayTime.value = .17;
      const revR = ctx.createDelay(1); revR.delayTime.value = .27;
      const revDamp = ctx.createBiquadFilter();
      revDamp.type = 'lowpass'; revDamp.frequency.value = 1250; revDamp.Q.value = .3;
      const revFb = ctx.createGain(); revFb.gain.value = .24;
      const panL = ctx.createStereoPanner(); panL.pan.value = -.55;
      const panR = ctx.createStereoPanner(); panR.pan.value = .55;
      revIn.connect(revL); revIn.connect(revR);
      revL.connect(revDamp); revDamp.connect(revFb); revFb.connect(revL);
      revL.connect(panL); revR.connect(panR);
      panL.connect(revGain); panR.connect(revGain);
      revGain.connect(master);

      // 页面可见性监听放到模块级，只绑定一次；不能被内页路由的页面作用域清理
      return ctx;
    }

    resume() {
      /* 纯流媒体不依赖 AudioContext；每次切页都去 ensure() 会白白建一张
         压缩/滤波/混响图，既增加启动耗时，也容易和系统媒体管线抢线程。 */
      if (this.isStream() || !this.track) return;
      const ctx = this.ensure();
      if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => { });
    }

    setVolume(v) {
      this.volume = clamp(v, 0, 1);
      /* 真实音频元素直接输出到系统扬声器，不再经过 Web Audio 的 master，
         所以音量要同时写回元素本身。暂停时置 0，恢复播放时再抬回来。 */
      if (this.streamEl) {
        try { this.streamEl.volume = this.playing ? this.volume * .72 : 0; } catch (e) { }
      }
      if (this.master && this.ctx) {
        const target = this.playing && !this.isStream() ? this.volume * .72 : 0;
        const t = this.ctx.currentTime;
        this.master.gain.cancelScheduledValues(t);
        this.master.gain.setTargetAtTime(target, t, .18);
      }
    }

    /* 单曲循环开关。只影响真实流媒体的原生 loop；合成声景仍由上层 tick 处理。 */
    setLoop(on) {
      this.loop = !!on;
      if (this.streamEl) {
        try { this.streamEl.loop = this.loop; } catch (e) { }
      }
    }

    _emitPlaybackState(name, track, extra) {
      try {
        document.dispatchEvent(new CustomEvent(name, {
          detail: Object.assign({ trackId: track && track.id, position: this.position() }, extra || {})
        }));
      } catch (e) { }
    }

    _notify(kind, message) {
      const now = Date.now();
      if (now - this._lastAudioNotice < 6000) return;
      this._lastAudioNotice = now;
      try {
        document.dispatchEvent(new CustomEvent('aura:audio' + kind, {
          detail: { message: message || '', trackId: this.track && this.track.id }
        }));
      } catch (e) { }
    }

    _clearStallWatch() {
      if (this._stallTimer) clearTimeout(this._stallTimer);
      this._stallTimer = null;
      this._stallStart = 0;
    }

    /* 起播后若真实 currentTime 不走，说明地址/网络/自动播放出了问题。
       给真实音频 9 秒；移动网络首次缓冲经常超过 3.6 秒，阈值太短会把
       正常加载误判成“超时”，然后连续换源、弹提示。 */
    _startStallWatch(track, from) {
      this._clearStallWatch();
      if (!track || !track.streamUrl || !this.streamEl) return;
      const el = this.streamEl;
      const id = track.id;
      const token = this._playToken;
      this._stallStart = Number(from) || 0;
      this._stallTimer = setTimeout(() => {
        this._stallTimer = null;
        if (token !== this._playToken || !this.wantPlay || this.streamEl !== el ||
          !el || el._auraTrackId !== id || el._auraDisposed) return;
        if (el.currentTime > this._stallStart + .25) return;
        this._recoverStream('stalled');
      }, 9000);
    }

    _notePlaying(track) {
      if (!track || this.track !== track) return;
      this.playing = true;
      this._clearStallWatch();
      const now = Date.now();
      if (now - this._lastPlayingNotice < 450) return;
      this._lastPlayingNotice = now;
      this._emitPlaybackState('aura:audioresumed', track, { reason: 'playing' });
    }

    /* 一次失败要同时收口音频、播放器状态和 UI，避免出现“暂停图标 + 0:00”。 */
    _failStream(reason, err) {
      this._clearStallWatch();
      this.playing = false;
      this.wantPlay = false;
      try {
        if (this.streamEl && !this.streamEl.paused) this.streamEl.pause();
      } catch (e) { }
      this.setVolume(this.volume);
      const at = this.position();
      if (Number.isFinite(at)) this.pos = at;
      const code = err && err.code;
      const message = err && err.message || '';
      this._emitPlaybackState('aura:audiopaused', this.track, {
        reason: reason || 'error', code: code || 0, message
      });
      /* 只让“真正失败”派发 audioerror；stalled 由播放器统一提示一次，
         否则同一首歌会同时弹出“加载超时”和“格式不支持”两条 toast。 */
      if (reason === 'error') {
        const src = this.streamEl ? (this.streamEl.currentSrc || this.streamEl.src || '') : '';
        try {
          document.dispatchEvent(new CustomEvent('aura:audioerror', {
            detail: { code: code || 0, message, src, fatal: true }
          }));
        } catch (e) { }
      }
    }

    /* QQ 缓存的播放地址会过期。出错或卡住时按 qqMid 换一次新地址；
       只有一次机会，避免坏网络下无限重试。 */
    _recoverStream(reason, err, opts) {
      const track = this.track;
      const el = this.streamEl;
      if (!track || !el) {
        this._failStream(reason === 'stalled' ? 'stalled' : 'error', err);
        return;
      }
      /* 背景正在换地址时用户又按了播放：把意图记下来，让这次换址完成后
         直接起播，不要把它当成“二次失败”。 */
      if (this._urlRecovery) {
        this.wantPlay = true;
        return;
      }
      if (!A.qq || !A.qq.songUrl || (!track.qqMid && !track.title)) {
        this._failStream(reason === 'stalled' ? 'stalled' : 'error', err);
        return;
      }
      this._mp3Resolve = null;
      if (this._recoverTrackId !== track.id) {
        this._recoverTrackId = track.id;
        this._recoverCount = 0;
      }
      if (this._recoverCount >= 1) {
        this._failStream('stalled', err);
        return;
      }
      this._recoverCount++;
      this._clearStallWatch();
      const wanted = this.wantPlay;
      if (wanted) this._notify('loading', '播放地址可能已过期，正在重新获取');
      const from = Number(this.position()) || 0;
      const target = from > .5 ? from : 0;
      const token = this._playToken;
      this._urlRecovery = this._freshStreamFor(track).then(url => {
        if (this.track !== track || this.streamEl !== el || token !== this._playToken) return '';
        if (!url) return '';
        const next = normalizeStreamUrl(url);
        track.streamUrl = next;
        track.streamUrlAt = Date.now();
        track._auraMp3Resolved = /\.mp3(\?|$)/i.test(next);
        el._auraTrackId = track.id;
        el._auraSrc = this._streamSrc(next, track.qqMid);
        el._auraUrlRetryTried = true;
        el._auraSeekTo = target > 0 ? target : null;
        this._disposeStreamMonitor();
        this._suppressPauseUntil = Date.now() + 1200;
        el.src = el._auraSrc;
        try { el.load(); } catch (e) { }
        if (!this.wantPlay) {
          this.playing = false;
          return next;
        }
        this.playing = true;
        this.wantPlay = true;
        this._playToken++;
        this._startStallWatch(track, target);
        const retryPlay = el.play();
        if (retryPlay && retryPlay.catch) {
          retryPlay.catch(e => {
            if (this.streamEl === el && this.track === track) {
              this._failStream(e && e.name === 'NotAllowedError' ? 'blocked' : 'error', e);
            }
          });
        }
        return next;
      }).catch(() => '').finally(() => {
        this._urlRecovery = null;
      });
      this._urlRecovery.then(url => {
        if (!url && this.track === track && this.streamEl === el && token === this._playToken) {
          this._failStream(reason === 'stalled' ? 'stalled' : 'error', err);
        }
      }).catch(() => { });
    }

    buildPlan(track) {
      const emo = track.emotion || 'warm';
      return {
        emo,
        root: track.key || 57,
        scale: SCALES[track.mode] || SCALES.major,
        chords: PROGRESSIONS[emo] || PROGRESSIONS.warm,
        arp: ARP[emo] || ARP.warm,
        bpm: track.bpm || 70,
        energy: track.energy == null ? .55 : track.energy,
        stepDur: 60 / (track.bpm || 70) / 2
      };
    }

    load(track, progress) {
      if (!track) return;
      const same = this.track && this.track.id === track.id;
      this.track = track;
      this.plan = this.buildPlan(track);
      this.pos = clamp(progress || 0, 0, track.duration || 0);
      this._playToken++;
      this._clearStallWatch();
      this._lastPlayingNotice = 0;
      if (!same) {
        this._recoverTrackId = '';
        this._recoverCount = 0;
        this._flacFallbackTried = false;
      }
      /* 每次显式加载都允许一次新的格式重试，避免上一首失败后把下一首
         也永久标记成“已重试”。 */
      this._mp3FallbackTried = false;

      // 真实音频模式：不创建 AudioContext，直接使用原生 <audio>。
      /* 收藏/歌单里保存的是「歌名 + 歌手 + QQ songmid」这套题录，
         不是某一次请求拿到的临时播放地址。每次从这些入口播放时都重新
         解析一次；旧 streamUrl 只作为网络失败时的兜底，不再直接起播。 */
      if (this._shouldRefreshStream(track)) {
        this._refreshThenLoad(track, this.pos);
        return;
      }
      if (track.streamUrl) {
        /* 安卓 WebView 先换 MP3，不再拿 QQ 批量接口返回的 m4a 去试错。
           m4a 在部分国产 ROM 上会直接报 MEDIA_ERR_SRC_NOT_SUPPORTED。 */
        if (this._needsMp3(track)) {
          this._refreshThenLoad(track, this.pos);
          return;
        }
        this._setupStream(track, this.pos);
        return;
      }
      const ctx = this.ensure();
      if (!ctx) return;
      if (this.streamEl) this._teardownStream();

      if (same && this.playing) {
        this.seek(this.pos);
      }
    }

    _isAndroidWebView() {
      return /AuraMemoAndroid/i.test(navigator.userAgent || '');
    }

    /* QQ 搜索的 /song/urls 返回 m4a；安卓 WebView 只认 MP3 更稳。
       直接播放地址和同源代理地址都算已处理，避免重复请求。 */
    _needsMp3(track) {
      if (!track || !track.qqMid || !A.qq || !A.qq.songUrl) return false;
      if (!this._isAndroidWebView()) return false;
      const src = String(track.streamUrl || '');
      if (!src) return false;
      if (/\.mp3(\?|$)/i.test(src)) return false;
      /* 只有当前地址确实不是 MP3 才需要预解析；如果上游又把地址换回
         m4a，清掉旧标记后重新处理，不能直接播放。 */
      track._auraMp3Resolved = false;
      return true;
    }

    /* 收藏 / 歌单里的 QQ 曲目，身份应该是「歌名 + 歌手 + songmid」，
       而不是添加收藏那一刻的临时 vkey 地址。每次显式 load 都刷新一次。 */
    _shouldRefreshStream(track) {
      if (!track || !A.qq || !A.qq.songUrl) return false;
      const source = String(track.source || '');
      const url = String(track.streamUrl || '');
      return !!(track.qqMid || /^qq_/i.test(String(track.id || '')) || /^qq/i.test(source) ||
        /(^|\/\/)([^/]*\.)?qq\.com\//i.test(url));
    }

    /* 用当前最新 Cookie 重新解析播放地址：
       1) 有 songmid 时先按 mid 取 type=128 MP3，速度快且不会串歌；
       2) mid 失效、缺 mediaMid，或旧导入只有题录时，按「歌名 + 歌手」
          重新搜索，挑最匹配的一条，再取其最新地址。
       旧 streamUrl 不参与首选，只在全部刷新失败时由调用方兜底。 */
    async _freshStreamFor(track) {
      if (!track || !A.qq) return '';
      const title = String(track.title || '').trim();
      const artist = String(track.artist || '').trim();
      const idMid = String(track.id || '').replace(/^qq_/, '').trim();
      const rawMid = String(track.qqMid || '').replace(/^qq_/, '').trim();
      const oldMid = rawMid || idMid;
      const oldMedia = String(track.mediaMid || oldMid || '').trim();
      const midLooksValid = /^[0-9A-Za-z]{8,20}$/.test(oldMid);
      const mp3Only = this._isAndroidWebView();

      if (oldMid && midLooksValid && A.qq.songUrl) {
        try {
          const url = await A.qq.songUrl(oldMid, oldMedia, { mp3Only, fresh: true });
          if (url) {
            track._auraResolvedFrom = 'mid';
            return normalizeStreamUrl(url);
          }
        } catch (e) {
          console.info('[AuraMemo] 按 songmid 刷新失败，尝试按歌名搜索', e && e.message);
        }
      }

      if (title && A.qq.search) {
        try {
          const found = await A.qq.search([title, artist].filter(Boolean).join(' '), 1, { allowGuest: true, fresh: true });
          const hit = A.qq._pickImportedMatch ? A.qq._pickImportedMatch(track, found) : (found && found[0]);
          if (hit) {
            const hitMid = String(hit.qqMid || '').replace(/^qq_/, '').trim();
            const hitMedia = String(hit.mediaMid || hitMid || '').trim();
            let url = '';
            if (hitMid && A.qq.songUrl) {
              url = await A.qq.songUrl(hitMid, hitMedia, { mp3Only, fresh: true });
            }
            if (!url) url = String(hit.streamUrl || '').trim();
            if (url) {
              track.qqMid = hitMid || track.qqMid;
              track.mediaMid = hitMedia || track.mediaMid;
              if (hit.albumMid) track.albumMid = hit.albumMid;
              if (hit.singerMid) track.singerMid = hit.singerMid;
              if (hit.cover) track.cover = hit.cover;
              if (hit.coverFallback) track.coverFallback = hit.coverFallback;
              track._auraResolvedFrom = 'search';
              return normalizeStreamUrl(url);
            }
          }
        } catch (e) {
          console.info('[AuraMemo] 按歌名刷新播放地址失败', e && e.message);
        }
      }
      return '';
    }

    /* 刷新地址期间 play() 只记录播放意图，不落回合成器，也不会先响
       一小段旧音频；刷新完成后恢复进度并自动起播。 */
    _refreshThenLoad(track, progress) {
      const id = track.id;
      const token = this._playToken;
      if (this._mp3Resolve && this._mp3Resolve.id === id && this._mp3Resolve.token === token) return;
      if (this.streamEl) {
        try { this.streamEl.pause(); } catch (e) { }
      }
      const pending = { id, token, promise: null };
      this._mp3Resolve = pending;
      const task = this._freshStreamFor(track).then(url => normalizeStreamUrl(url));
      pending.promise = task;
      const finish = (url) => {
        if (this.track !== track || token !== this._playToken) return;
        this._mp3Resolve = null;
        if (!url) {
          /* 刷新失败时允许用旧地址最后试一次；旧地址若是 m4a，仍交给
             <audio> 的 error 监听做一次 MP3 恢复。 */
          const fallback = String(track.streamUrl || '').trim();
          if (!fallback) {
            this._failStream('error', new Error('STREAM_UNAVAILABLE'));
            return;
          }
          url = fallback;
          track._auraMp3Resolved = /\.mp3(\?|$)/i.test(url);
        } else {
          track.streamUrl = url;
          track.streamUrlAt = Date.now();
          track._auraMp3Resolved = /\.mp3(\?|$)/i.test(url);
        }
        this._setupStream(track, this.pos);
        if (this.wantPlay) {
          this.playing = true;
          this.play();
        } else {
          this.playing = false;
        }
      };
      task.then(finish).catch(() => finish(''));
    }

    /* 安卓端让音频走同源代理：QQ vkey 可能绑定服务端出口 IP，
       手机用 5G 时直连会 403，浏览器只报 code 4；代理后由服务端
       用自己的 IP 取流并转发 Range，不会再出现“换 MP3 也没用”。 */
    _streamSrc(raw, midHint) {
      const input = String(raw || '').trim();
      if (!input) return '';
      if (!this._isAndroidWebView() || !A.qq || !A.qq.proxyAudio) return normalizeStreamUrl(input);
      /* 代理时保留原始协议：服务端可以用 HTTP 回源，避免个别 QQ CDN
         主机不支持 HTTPS 时被 normalizeStreamUrl 升级后直接失败。 */
      const proxied = A.qq.proxyAudio(input, midHint || (this.track && this.track.qqMid));
      if (proxied && proxied !== input) return proxied;
      return normalizeStreamUrl(input);
    }

    _setupStream(track, progress) {
      try {
        if (!this.streamEl) {
          this.streamEl = new Audio();
          /* 原生 loop 由 aura-player 按循环模式同步；这里先按当前状态落一次，
             避免「先切单曲循环、再加载新歌」的瞬间丢掉 loop 标记。 */
          this.streamEl.loop = !!this.loop;
          /* 不强制 CORS：QQ 的音频 CDN 虽然通常带 ACAO，但部分运营商/代理
             在 206 Range 上会丢掉 CORS 头，crossOrigin='anonymous' 会让
             <audio> 直接报 MEDIA_ERR_SRC_NOT_SUPPORTED（code 4）。悦耳优先，
             频谱失败时已有合成兜底，不再为旁路牺牲播放兼容性。 */
          this.streamEl.preload = this.playing ? 'auto' : 'metadata';
          this.streamEl.volume = this.playing ? this.volume * .72 : 0;
          try { this.streamEl.setAttribute('playsinline', ''); } catch (e) { }
          const el = this.streamEl;
          el.addEventListener('ended', () => {
            if (el._auraTrackId !== (this.track && this.track.id)) return;
            document.dispatchEvent(new CustomEvent('aura:trackend', { detail: { trackId: this.track && this.track.id } }));
          });
          /* 有些 WebView 要等 metadata 就绪后才允许 captureStream；
             这里再兜底补一次频谱旁路，失败也不影响歌曲出声。 */
          el.addEventListener('loadedmetadata', () => {
            const d = Number(el.duration);
            if (d && isFinite(d) && this.track && el._auraTrackId === this.track.id &&
              Math.abs(d - Number(this.track.duration || 0)) > .5) {
              this.track.duration = d;
              try {
                document.dispatchEvent(new CustomEvent('aura:trackmeta', {
                  detail: { trackId: this.track.id, duration: d }
                }));
              } catch (e) { }
            }
            if (!this.streamMonitor) this._attachStreamMonitor();
          });
          /* 真实元素才是“有没有在响”的唯一事实来源。playing / pause 事件
             会回写播放器中枢，修复自动播放被拒、系统暂停、地址过期后
             UI 仍显示暂停图标且进度停在 0:00 的不同步。 */
          el.addEventListener('playing', () => {
            if (el._auraDisposed || this.streamEl !== el) return;
            if (el._auraTrackId !== (this.track && this.track.id)) return;
            this._notePlaying(this.track);
          });
          el.addEventListener('pause', () => {
            if (el._auraDisposed || this.streamEl !== el) return;
            if (Date.now() < this._suppressPauseUntil) return;
            if (el._auraTrackId !== (this.track && this.track.id)) return;
            if (!this.playing) return;
            /* 自然播到结尾时 Chromium 会先把 paused 置真、补一个 pause 事件，
               这不是用户按暂停。以前这里会把 playing / wantPlay 一起清掉，
               后台单曲循环于是在曲尾变成“暂停”，必须回前台手动点继续。
               曲尾直接交给 ended / 原生 loop，不翻转播放意图。 */
            const dur = Number(el.duration);
            if (el.ended || (isFinite(dur) && dur > 0 && el.currentTime >= dur - .28)) {
              this.pos = el.currentTime;
              return;
            }
            this.playing = false;
            this.wantPlay = false;
            this.pos = this.position();
            this._clearStallWatch();
            this._emitPlaybackState('aura:audiopaused', this.track, { reason: 'pause' });
          });
          el.addEventListener('timeupdate', () => {
            if (el._auraDisposed || this.streamEl !== el) return;
            if (el._auraTrackId !== (this.track && this.track.id)) return;
            this.pos = el.currentTime;
            if (this._stallStart && el.currentTime > this._stallStart + .25) this._clearStallWatch();
          });
          el.addEventListener('error', () => {
            /* 主动切歌/销毁时清空 src 也会触发一次 error，忽略这类“假故障”。 */
            if (el._auraDisposed || this.streamEl !== el) return;
            const err = el.error;
            const src = el.currentSrc || el.src || '';
            /* QQ 曲目在安卓 WebView 报 code 4，不把技术错误直接抛给用户；
               先按 qqMid 取一次 MP3 并换源。成功则用户只会听到一次极短的
               加载，不会看到“不支持该音频格式”。 */
            if (err && err.code === 4 && this.track && this.track.qqMid && !this._mp3FallbackTried) {
              this._mp3FallbackTried = true;
              this._recoverTrackId = this.track.id;
              this._recoverCount = 0;
              console.info('[AuraMemo] 音频格式不兼容，自动换 MP3 音源');
              this._recoverStream('error', err, { mp3Only: true });
              return;
            }
            /* 部分手机浏览器/WebView 不支持 FLAC（错误码 4）。若同目录有
               同名 MP3，自动降级一次，避免用户看到“无法播放”。 */
            if (err && err.code === 4 && /\.flac(\?.*)?$/i.test(src) && !this._flacFallbackTried) {
              const mp3 = src.replace(/\.flac(\?.*)?$/i, '.mp3$1');
              if (mp3 && mp3 !== src) {
                this._flacFallbackTried = true;
                console.info('[AuraMemo] FLAC 不受支持，尝试 MP3 副本', mp3);
                el._auraSrc = mp3;
                el.src = mp3;
                try { el.load(); } catch (e) { }
                if (this.wantPlay) {
                  this.playing = true;
                  const flacPlay = el.play();
                  if (flacPlay && flacPlay.catch) {
                    flacPlay.catch(e => {
                      if (this.streamEl === el && this.track === track) {
                        this._failStream(e && e.name === 'NotAllowedError' ? 'blocked' : 'error', e);
                      }
                    });
                  }
                } else {
                  this.playing = false;
                }
                return;
              }
            }
            /* 服务端恢复的导入歌单可能已经是几天前的播放地址。QQ 直链
               过期时按 qqMid 换一次新地址；其它本地/公网直链直接收口成暂停态。 */
            console.warn('[AuraMemo] 音频元素加载失败', err ? { code: err.code, message: err.message } : null, src);
            this._recoverStream('error', err);
          });
        }
        const el = this.streamEl;
        const changedTrack = el._auraTrackId !== track.id;
        el._auraTrackId = track.id;
        if (changedTrack) this._suppressPauseUntil = Date.now() + 1200;
        /* 移动端在 src 刚赋值、metadata 尚未就绪时写 currentTime，浏览器会把
           这次 seek 丢掉并从头播放；跨页 handoff 就会表现为“切过去又从 0 开始”。
           这里记录目标位置，等 loadedmetadata/canplay 后再 seek 一次。 */
        el._auraSeekApply = function () {
          const to = el._auraSeekTo;
          if (to == null || el.readyState < 1) return;
          const max = (isFinite(el.duration) && el.duration > 0) ? el.duration : to;
          try { el.currentTime = Math.min(Math.max(0, to), Math.max(0, max - .05)); } catch (e) { }
          el._auraSeekTo = null;
        };
        if (!el._auraSeekBound) {
          el._auraSeekBound = true;
          el.addEventListener('loadedmetadata', () => { if (el._auraSeekApply) el._auraSeekApply(); });
          el.addEventListener('canplay', () => { if (el._auraSeekApply) el._auraSeekApply(); });
        }
        const target = Math.min(Math.max(0, progress || 0), Math.max(0, (track.duration || 0) - .05));
        const nextSrc = this._streamSrc(track.streamUrl, track.qqMid);

        /* 同一个地址绝不重复赋值 src：每次赋值都会让 WebView 重新发 Range、
           丢掉已缓冲的数据并在音乐中间“重新起播”，正是切页/恢复后听到
           一顿一顿的直接原因之一。只有地址真的变了才重建流。 */
        if (el._auraSrc !== nextSrc) {
          el._auraSrc = nextSrc;
          el._auraUrlRetryTried = false;
          el._auraSeekTo = target > 0 ? target : null;
          this._suppressPauseUntil = Date.now() + 1200;
          /* 换 src 会让旧 captureStream 的音轨结束，必须先拆掉旁路，
             否则新歌有声音但频谱停在上一首。 */
          this._disposeStreamMonitor();
          el.src = nextSrc;
          /* 频谱旁路等 loadedmetadata 再挂：刚赋 src 就 captureStream 有些
             WebView 会拿到一条尚未出声的空轨，也避免在起播瞬间多一层
             WebAudio 图。metadata 之前频谱用合成兜底。 */
        } else if (target > 0 && Math.abs(el.currentTime - target) > .35) {
          el._auraSeekTo = target;
        } else if (!target && el.currentTime > 1) {
          el.currentTime = 0;
        }

        if (el._auraSeekTo != null) {
          if (el.readyState >= 1) el._auraSeekApply();
          else { try { el.currentTime = el._auraSeekTo; } catch (e) { } }
        }
      } catch (e) { console.warn('[AuraMemo] 音频加载失败', e); }
    }

    /* 真实音频改为 <audio> 直接输出到系统，不再被 createMediaElementSource
       接管。这样后台/锁屏时 AudioContext 即使被系统限流或挂起，歌曲本身
       仍由 WebView 的原生媒体管线持续出声，不会跟着 JS 一起“一顿一顿”。
       频谱通过 captureStream 旁路采集：只连接到零增益节点，既拿到真实频谱，
       又不会产生第二路声音。 */
    _attachStreamMonitor() {
      if (this.streamMonitor || !this.streamEl || !this.ctx) return;
      /* 安卓真机上 <audio> 已经直接交给系统媒体管线，频谱再用 captureStream
         接一层 WebAudio 只会把音频重新卷进 AudioContext；锁屏/后台一旦被限流，
         反而拖累歌曲本身。安卓端固定走合成频谱，优先保证不断音。 */
      if (typeof navigator !== 'undefined' && /AuraMemoAndroid/i.test(navigator.userAgent || '')) return;
      try {
        if (typeof this.streamEl.captureStream !== 'function') return;
        const ms = this.streamEl.captureStream();
        if (!ms) return;
        if (!ms.getAudioTracks || !ms.getAudioTracks().length) return;
        const monitor = this.ctx.createAnalyser();
        monitor.fftSize = 512;
        monitor.smoothingTimeConstant = .78;
        const src = this.ctx.createMediaStreamSource(ms);
        const sink = this.ctx.createGain();
        sink.gain.value = 0;
        src.connect(monitor);
        monitor.connect(sink);
        sink.connect(this.ctx.destination);
        this.streamMediaStream = ms;
        this.streamMonitor = monitor;
        this.streamMonitorSrc = src;
        this.streamSink = sink;
        this.streamFreq = new Uint8Array(monitor.frequencyBinCount);
        this.streamWave = new Uint8Array(monitor.fftSize);
        this.streamSilentFrames = 0;
      } catch (e) {
        console.info('[AuraMemo] 频谱旁路不可用，使用合成频谱', e && e.message);
        this.streamMonitor = null;
      }
    }

    _disposeStreamMonitor() {
      const monSrc = this.streamMonitorSrc;
      const mon = this.streamMonitor;
      const sink = this.streamSink;
      const ms = this.streamMediaStream;
      this.streamMonitor = null;
      this.streamMonitorSrc = null;
      this.streamSink = null;
      this.streamMediaStream = null;
      this.streamFreq = null;
      this.streamWave = null;
      try { if (monSrc) monSrc.disconnect(); } catch (e) { }
      try { if (mon) mon.disconnect(); } catch (e) { }
      try { if (sink) sink.disconnect(); } catch (e) { }
      try {
        if (ms) ms.getTracks().forEach(t => { try { t.stop(); } catch (e) { } });
      } catch (e) { }
    }

    _teardownStream() {
      if (!this.streamEl) return;
      this._clearStallWatch();
      const el = this.streamEl;
      this.streamEl = null;
      this._disposeStreamMonitor();
      el._auraDisposed = true;
      el._auraSrc = '';
      try { el.pause(); el.removeAttribute('src'); el.load(); } catch (e) { }
    }

    isStream() { return !!(this.track && this.track.streamUrl && this.streamEl); }

    /* 内页路由替换 body 后调用：只修复“播放状态还在、但调度器不在了”的情况。
       正常情况下 timer 仍然存活，不会重启动画/音频，避免切页产生一次可听见的断点。 */
    reconcile() {
      if (!this.playing) return;
      if (this.isStream()) {
        if (this.streamEl.paused) {
          const retryPlay = this.streamEl.play();
          if (retryPlay && retryPlay.catch) retryPlay.catch(e => this._failStream(
            e && e.name === 'NotAllowedError' ? 'blocked' : 'error', e
          ));
        }
        return;
      }
      const ctx = this.ensure();
      if (!ctx) return;
      ctx.resume().catch(() => { });
      if (this.timer || !this.plan) return;
      this.pos = this.position();
      this.startAt = ctx.currentTime - this.pos;
      this.startTransport();
    }

    play() {
      if (!this.track) return null;
      this.wantPlay = true;
      /* 正在把 m4a 换成 MP3：只记录播放意图，等换源完成后再 play()。
         否则这里会落到合成器/空 <audio>，用户看到播放键却没声音。 */
      if (this._mp3Resolve && this._mp3Resolve.id === this.track.id) {
        this.playing = true;
        return null;
      }
      this.playing = true;
      if (this.isStream()) {
        /* <audio> 直接走系统媒体管线；不需要 resume AudioContext。 */
        try { this.streamEl.preload = 'auto'; } catch (e) { }
        this.setVolume(this.volume);
        this._startStallWatch(this.track, this.position());
        const promise = this.streamEl.play();
        if (promise && promise.then) {
          promise.then(() => {
            /* 真正的起播以 <audio> 的 playing 事件为准；promise 只用来
               捕获自动播放被拒、地址失效等失败。 */
          }).catch(e => {
            if (!this.streamEl) return;
            /* 如果后台正在换新地址，保留播放意图，等换址完成再起播。 */
            if (this._urlRecovery) { this.wantPlay = true; return; }
            /* play() 的 NotSupportedError 也统一走一次 MP3 恢复，
               不再把 code 4 直接冒泡成“浏览器不支持”。 */
            if (this.track && this.track.qqMid && !this._mp3FallbackTried) {
              this._mp3FallbackTried = true;
              this._recoverTrackId = this.track.id;
              this._recoverCount = 0;
              this._recoverStream('error', e, { mp3Only: true });
              return;
            }
            this._failStream(e && e.name === 'NotAllowedError' ? 'blocked' : 'error', e);
          });
        }
        return promise;
      }
      const ctx = this.ensure();
      if (!ctx) { this.playing = false; return null; }
      ctx.resume().catch(() => { });
      if (this.pos >= this.track.duration) this.pos = 0;
      this.startAt = ctx.currentTime - this.pos;
      this.startTransport();
      this.setVolume(this.volume);
      this._notePlaying(this.track);
      return null;
    }

    pause(opts) {
      opts = opts || {};
      this.wantPlay = false;
      if (!this.playing) return;
      this.pos = this.position();
      this.playing = false;
      this._clearStallWatch();
      if (this.isStream()) { try { this.streamEl.pause(); } catch (e) { } }
      else this.stopTransport();
      this.setVolume(this.volume);
      if (!opts.silent) this._emitPlaybackState('aura:audiopaused', this.track, { reason: 'pause' });
    }

    toggle() { this.playing ? this.pause() : this.play(); return this.playing; }

    seek(sec) {
      sec = clamp(sec, 0, this.track ? this.track.duration : 0);
      this.pos = sec;
      if (this.isStream()) {
        try { this.streamEl.currentTime = sec; } catch (e) { }
        return;
      }
      if (this.playing && this.ctx) {
        this.stopTransport();
        this.startAt = this.ctx.currentTime - sec;
        this.startTransport();
      }
    }

    position() {
      if (this.isStream()) {
        return this.streamEl ? this.streamEl.currentTime : this.pos;
      }
      if (this.playing && this.ctx && this.startAt != null) {
        return clamp(this.ctx.currentTime - this.startAt, 0, this.track ? this.track.duration : 0);
      }
      return this.pos;
    }

    startTransport() {
      const ctx = this.ctx;
      const plan = this.plan;
      if (!ctx || !plan) return;
      this.stopTransport(true);

      const bus = this.bus = ctx.createGain();
      bus.gain.value = 0;
      bus.connect(this.master);
      const revSend = this.revSend = ctx.createGain();
      revSend.gain.value = .3;
      revSend.connect(this.convolver);

      const t = ctx.currentTime;
      bus.gain.setTargetAtTime(1, t, .22);

      const stepDur = plan.stepDur;
      this.step = Math.floor(this.pos / stepDur);
      this.nextTime = t + .06;

      /* 不再创建持续白噪声底。内置曲目的遮罩感由 pad / pluck 的尾音承担；
         原来的 2 秒噪声循环既是持续嘶声，又会在循环接缝处每 2 秒“咔”一下。 */

      /* 这个 setInterval 的生命周期必须跟 AudioContext 一样长，不能进入内页
         路由的 page capture；否则切页 cleanup 会静默清掉它，界面仍显示在播放。 */
      const startTimer = () => {
        /* 每 250ms 补一次，单次至少向前排 8 秒。原来的 6 秒窗口在后台
           定时器被压到 1 秒、或主线程偶发卡顿时余量不够，容易在换拍处
           出现空档；8 秒能覆盖更长的调度抖动，也不会堆出过多音符。 */
        this.timer = setInterval(() => this._tick(), 250);
        this._tick();
      };
      if (A.router && typeof A.router.untracked === 'function') A.router.untracked(startTimer);
      else startTimer();
    }

    stopTransport(immediate) {
      if (this.timer) { clearInterval(this.timer); this.timer = null; }
      if (this.bus && this.ctx) {
        const bus = this.bus, t = this.ctx.currentTime;
        bus.gain.cancelScheduledValues(t);
        bus.gain.setTargetAtTime(0, t, .16);
        const disarm = () => setTimeout(() => { try { bus.disconnect(); } catch (e) { } }, 700);
        if (A.router && typeof A.router.untracked === 'function') A.router.untracked(disarm);
        else disarm();
      }
      this.bus = null; this.revSend = null;
    }

    _tick() {
      if (!this.playing || !this.ctx || !this.plan || !this.bus) return;
      /* 后台被系统挂起 AudioContext 时，定时器每次醒来都尝试恢复一次；
         恢复成功后下面会按真实位置重新对齐调度，不会补发过期音符。 */
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => { });
      const now = this.ctx.currentTime;
      const stepDur = this.plan.stepDur;

      /* 定时器被后台限流或主线程卡住后，nextTime 可能已经落在过去。
         这时绝不把一堆“过期音符”同时塞进去（会变成连环爆音/卡顿），
         而是把调度指针直接对齐到当前真实播放位置，再往后正常排。 */
      if (!this.nextTime || this.nextTime < now - .08) {
        this.nextTime = now + .05;
        this.step = Math.floor(this.position() / stepDur);
      }

      /* 8 秒提前量：即使后台定时器被压到 1 秒，仍有足够余量。 */
      const horizon = now + 8;
      let guard = 0;
      while (this.nextTime < horizon && guard++ < 64) {
        this._scheduleStep(this.step, this.nextTime);
        this.step++;
        this.nextTime += stepDur;
      }
    }

    _scheduleStep(step, t) {
      const p = this.plan;
      const bar = Math.floor(step / 8);
      const inBar = step % 8;
      const chord = p.chords[bar % p.chords.length];
      const beatDur = p.stepDur * 2;

      if (inBar === 0) this._pad(chord, t, beatDur * 4);
      if (inBar === 0 || inBar === 4) this._bass(chord[0] - 12, t, beatDur * 1.6);

      // 琶音
      const arpNote = p.arp[inBar];
      if (arpNote != null && (p.energy > .25)) {
        const oct = (inBar % 4 === 2) ? 24 : 12;
        const note = chord[arpNote % chord.length] + oct;
        this._pluck(note, t, p.stepDur * (p.emo === 'cool' ? 3.2 : 1.4), p.emo);
      }

      // 打击：只保留 passion 的轻鼓；不再使用噪声 hi-hat / shaker
      if (p.emo === 'passion') {
        if (inBar === 0 || inBar === 3 || inBar === 4) this._kick(t, .14 * p.energy);
      }

      // 稀疏高音旋律
      if (p.emo !== 'passion' && inBar === 6 && Math.random() < .45) {
        const scale = p.scale;
        const deg = scale[Math.floor(Math.random() * scale.length)];
        this._melody(p.root + 24 + deg, t, beatDur * 3);
      }
    }

    _env(gainNode, t, attack, hold, release, peak) {
      const g = gainNode.gain;
      g.setValueAtTime(.0001, t);
      g.exponentialRampToValueAtTime(Math.max(peak, .0002), t + attack);
      g.setTargetAtTime(.0001, t + attack + hold, release / 3.2);
    }

    _voice(freq, t, dur, opts) {
      const ctx = this.ctx;
      const o = ctx.createOscillator();
      o.type = opts.type || 'sine';
      o.frequency.setValueAtTime(freq, t);
      if (opts.bendTo) o.frequency.exponentialRampToValueAtTime(opts.bendTo, t + (opts.bendTime || .3));
      if (opts.detune) o.detune.value = opts.detune;
      const g = ctx.createGain();
      this._env(g, t, opts.attack || .02, opts.hold == null ? dur : opts.hold, opts.release || .3, opts.gain || .05);
      let dest = g;
      let filter = null;
      if (opts.filter) {
        const f = filter = ctx.createBiquadFilter();
        f.type = opts.filterType || 'lowpass';
        f.frequency.setValueAtTime(opts.filter, t);
        f.Q.value = opts.q || .7;
        g.connect(f); dest = f;
      }
      let pan = null;
      if (ctx.createStereoPanner) {
        pan = ctx.createStereoPanner();
        pan.pan.value = opts.pan || 0;
        dest.connect(pan); dest = pan;
      }
      o.connect(g);
      dest.connect(this.bus);
      let rev = null;
      if (this.revSend) {
        rev = ctx.createGain(); rev.gain.value = opts.rev == null ? .16 : opts.rev;
        dest.connect(rev); rev.connect(this.revSend);
      }
      /* 音符结束后主动拆掉整条子图。只靠 bus 断开会把这些节点留在
         音频图里等 GC，长时间播放/拖动进度会积累出不必要的卡顿。 */
      o.onended = () => {
        [o, g, filter, pan, rev].forEach(n => { try { if (n) n.disconnect(); } catch (e) { } });
      };
      o.start(t);
      o.stop(t + dur + (opts.release || .3) + .1);
    }

    _pad(chord, t, dur) {
      const p = this.plan;
      const base = p.root;
      chord.forEach((n, i) => {
        const f = midi2f(base + n);
        const pan = (i - 1) * .28;
        this._voice(f, t, dur, { type: 'sine', gain: .026, attack: 1.1, hold: dur - .4, release: 2.2, filter: 950, q: .6, pan, rev: .28, detune: 5 });
        this._voice(f, t, dur, { type: 'triangle', gain: .012, attack: 1.4, hold: dur - .4, release: 2.4, filter: 700, q: .5, pan: -pan, rev: .32, detune: -6 });
      });
    }

    _bass(note, t, dur) {
      this._voice(midi2f(note), t, dur, { type: 'sine', gain: .075, attack: .06, hold: dur * .6, release: .9, filter: 260, q: .8, rev: .1 });
    }

    _pluck(note, t, dur, emo) {
      const f = midi2f(this.plan.root + note);
      const type = emo === 'passion' ? 'triangle' : (emo === 'warm' ? 'sine' : 'triangle');
      const rev = emo === 'cool' ? .36 : .22;
      this._voice(f, t, dur, { type, gain: emo === 'passion' ? .045 : .04, attack: .008, hold: dur * .55, release: dur * .9, filter: emo === 'cool' ? 1800 : 3200, q: .5, pan: (Math.random() - .5) * .5, rev });
      if (emo === 'passion') {
        this._voice(f * 2, t, dur * .6, { type: 'sine', gain: .016, attack: .005, hold: dur * .3, release: .4, rev: .18, pan: .3 });
      }
    }

    _melody(note, t, dur) {
      this._voice(midi2f(note), t, dur, { type: 'sine', gain: .022, attack: .5, hold: dur * .5, release: 1.6, filter: 2400, q: .3, rev: .32, pan: (Math.random() - .5) * .6 });
    }

    _kick(t, gain) {
      const ctx = this.ctx;
      const o = ctx.createOscillator(); o.type = 'sine';
      o.frequency.setValueAtTime(120, t); o.frequency.exponentialRampToValueAtTime(42, t + .22);
      const g = ctx.createGain();
      g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(gain, t + .008); g.gain.exponentialRampToValueAtTime(.0001, t + .32);
      o.connect(g); g.connect(this.bus); o.start(t); o.stop(t + .35);
      let rev = null;
      if (this.revSend) { rev = ctx.createGain(); rev.gain.value = .05; g.connect(rev); rev.connect(this.revSend); }
      o.onended = () => { [o, g, rev].forEach(n => { try { if (n) n.disconnect(); } catch (e) { } }); };
    }

    /* 内置声景不再使用任何白噪声源：原来的持续 noise loop 和短噪声
       hi-hat / shaker 都已移除，只保留音符与干净的延迟混响。 */

    getFreq() {
      if (this.isStream()) {
        if (!this.streamMonitor || !this.playing) return null;
        try {
          this.streamMonitor.getByteFrequencyData(this.streamFreq);
          let peak = 0;
          for (let i = 0; i < this.streamFreq.length; i += 8) {
            if (this.streamFreq[i] > peak) peak = this.streamFreq[i];
          }
          if (peak === 0) {
            this.streamSilentFrames++;
            /* captureStream 在部分 WebView 只能拿到一条静音轨；连续 6 帧
               都没有能量就判定旁路失效，交给合成频谱，避免播放页死条。 */
            if (this.streamSilentFrames >= 6) return null;
          } else {
            this.streamSilentFrames = 0;
          }
          return this.streamFreq;
        } catch (e) { return null; }
      }
      if (!this.analyser || !this.playing) return null;
      this.analyser.getByteFrequencyData(this.freq);
      return this.freq;
    }

    getWave() {
      if (this.isStream()) {
        if (!this.streamMonitor || !this.playing) return null;
        try {
          this.streamMonitor.getByteTimeDomainData(this.streamWave);
          return this.streamWave;
        } catch (e) { return null; }
      }
      if (!this.analyser || !this.playing) return null;
      this.analyser.getByteTimeDomainData(this.wave);
      return this.wave;
    }

    /* 个别 WebView 不支持 captureStream 的 CORS 媒体，拿不到真实频谱时
       用一条与当前曲目 BPM/情绪同步的合成频谱兜底，避免播放页变成死条纹。 */
    _syntheticBands(n, out) {
      const t = this.position() || 0;
      const bpm = (this.plan && this.plan.bpm) || 80;
      const energy = this.plan && this.plan.energy != null ? this.plan.energy : .55;
      const phase = 2 * Math.PI * (t * bpm / 60);
      for (let i = 0; i < n; i++) {
        const x = (i + .5) / n;
        const arch = Math.sin(Math.PI * x);
        const wave = .5 + .5 * Math.sin(phase + i * .55 + Math.sin(phase * .5 + i * .17) * .8);
        out[i] = clamp((.10 + .62 * Math.pow(arch, .75)) * (.55 + .45 * wave) * (.7 + energy * .55), 0, 1);
      }
      return out;
    }

    /* 复用输出数组，避免频谱每帧分配新对象 */
    bandsInto(n, out) {
      n = n || 24;
      out = out || new Array(n);
      const data = this.getFreq();
      if (!data) {
        if (this.isStream() && this.playing &&
          (!this.streamMonitor || this.streamSilentFrames >= 6)) return this._syntheticBands(n, out);
        out.fill(0); return out;
      }
      const usable = Math.floor(data.length * .6);
      const per = Math.max(1, Math.floor(usable / n));
      for (let i = 0; i < n; i++) {
        let sum = 0;
        const base = i * per;
        for (let j = 0; j < per; j++) sum += data[base + j];
        out[i] = Math.min(1, (sum / per) / 180);
      }
      return out;
    }

    bands(n) {
      return this.bandsInto(n, new Array(n || 24));
    }

    level() {
      const data = this.getFreq();
      if (!data) return 0;
      let sum = 0;
      for (let i = 0; i < 32; i++) sum += data[i];
      return Math.min(1, (sum / 32) / 150);
    }
  }

  A.audio = new AuraAudio();

  // 移动端 / 公网 HTTPS 下，AudioContext 常因 autoplay policy 处于 suspended。
  // 在第一次真实触摸/点击时解锁一次；否则真实音频会“进度在走但没有声音”。
  const unlockAudio = () => {
    const audio = A.audio;
    if (!audio || !audio.ctx) return;
    audio.ctx.resume().then(() => {
      if (audio.ctx.state !== 'suspended') {
        document.removeEventListener('pointerdown', unlockAudio, true);
        document.removeEventListener('touchend', unlockAudio, true);
      }
    }).catch(() => { });
  };
  document.addEventListener('pointerdown', unlockAudio, true);
  document.addEventListener('touchend', unlockAudio, true);

  // 后台播放策略：切到后台/锁屏时不 suspend AudioContext。安卓端音乐由
  // AuraPlaybackService 维持前台进程，若这里挂起 Web Audio，<audio> 仍会
  // 走时间但没有声音；回到前台只做一次 resume 兜底。
  document.addEventListener('visibilitychange', () => {
    const audio = A.audio;
    if (!audio || !audio.ctx) return;
    if (!document.hidden && audio.playing) audio.ctx.resume().catch(() => { });
  });

  /* —————————————————————— QQ 音乐 API 适配层（可选） —————————————————————— */
  A.qq = {
    base() {
      const raw = A.store.apiBase();
      /* 本机 3300 的直连地址统一走 AuraMemo 同源代理：这样局域网/公网用户
         不需要能访问 3300，也不会各自带着自己的 Cookie 打 QQ 接口。
         所有播放请求由服务端串行排队，继续共用服务器上那一份 Cookie。 */
      if (!raw || /^https?:\/\/(127\.0\.0\.1|localhost):3300\/?$/i.test(raw)) return '/api/qq/api';
      return String(raw).replace(/\/+$/, '');
    },
    ready() { return !!this.base(); },
    /* 只允许把 QQ CDN 的播放地址包成同源代理，避免开放代理/SSRF。
       已经是代理地址时原样返回，防止二次编码。 */
    proxyAudio(raw, mid) {
      const url = String(raw || '').trim();
      if (!url) return '';
      if (/^\/api\/audio\/qq\?/i.test(url)) return url;
      try {
        const parsed = new URL(url, location.href);
        if (!/^https?:$/.test(parsed.protocol)) return url;
        if (!/(^|\.)qq\.com$/i.test(parsed.hostname)) return url;
        /* 带上 qqMid：vkey 过期时服务端能就地换一条新地址，用户听不到中断 */
        const songMid = String(mid || '').trim();
        return '/api/audio/qq?url=' + encodeURIComponent(url)
          + (songMid ? '&mid=' + encodeURIComponent(songMid) : '');
      } catch (e) {
        return url;
      }
    },
    lastError: '',
    decorate(track) {
      if (!track) return track;
      const meta = qqMeta(
        { songname: track.title, albumname: track.album, singer: [{ name: track.artist }] },
        0,
        track.qqMid || track.id
      );
      Object.assign(track, meta);
      if (!track.cover) {
        const c = qqCover({ albummid: track.albumMid, singer: track.singerMid ? [{ mid: track.singerMid }] : [] });
        track.cover = c.cover;
        track.coverFallback = c.coverFallback || '';
      }
      return track;
    },
    async _get(path, params) {
      const base = this.base();
      if (!base) throw new Error('NO_API');
      const qs = params ? '?' + new URLSearchParams(params).toString() : '';
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 15000);
      try {
        const res = await fetch(base + path + qs, { signal: ctl.signal, credentials: 'omit' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return await res.json();
      } finally { clearTimeout(timer); }
    },
    async search(keyword, pageNo, opts) {
      if (A.access && !A.access.isMember() && !(opts && opts.allowGuest)) {
        this.lastError = '登录后才能试听云端曲库';
        return [];
      }
      if (!this.ready()) return [];
      this.lastError = '';
      pageNo = Math.max(1, Number(pageNo) || 1);
      try {
        const params = { keywords: keyword, key: keyword, pageNo, pageSize: 20 };
        if (opts && opts.fresh) params._t = Date.now();
        const data = await this._get('/search', params);
        const list = (data && (data.data?.list || data.data?.song?.list || data.list || data.songs ||
          (Array.isArray(data.data) ? data.data : null))) || [];
        const tracks = list.slice(0, 10).map((s, i) => {
          const mid = s.songmid || s.mid || s.id || '';
          const meta = qqMeta(s, i, mid);
          const art = qqCover(s);
          return Object.assign({
            id: 'qq_' + (mid || i),
            title: s.songname || s.name || s.title || '未命名',
            artist: (s.singer && s.singer.map(x => x.name).filter(Boolean).join(' / ')) || s.artist || 'QQ 音乐',
            album: s.albumname || s.album || '',
            duration: Math.max(20, Number(s.interval || s.duration) || 210),
            tags: meta.tags, lyrics: [], intro: '来自 QQ 音乐曲库',
            qqMid: mid,
            mediaMid: String(s.media_mid || s.mediaMid || s.strMediaMid || mid || ''),
            albumMid: String(s.albummid || ''),
            singerMid: art.singerMid,
            cover: art.cover,
            coverFallback: art.coverFallback
          }, meta);
        });
        const mids = tracks.map(t => t.qqMid).filter(Boolean);
        let urls = {};
        try {
          urls = await this.songUrls(mids);
        } catch (e) {
          this.lastError = (e && e.message) || '批量取播放地址失败';
          console.warn('[AuraMemo] QQ 音乐批量取播放地址失败', e);
        }
        tracks.forEach(t => { t.streamUrl = urls[t.qqMid] || ''; });
        const playable = tracks.filter(t => !!t.streamUrl);
        if (!playable.length && !this.lastError) this.lastError = '没有返回可播放地址';
        rememberCloud(playable);
        return playable;
      } catch (e) {
        this.lastError = (e && e.message) || '搜索失败';
        console.warn('[AuraMemo] QQ 音乐搜索失败', e);
        return [];
      }
    },
    _trackFromImported(raw, index, mid) {
      const pseudo = {
        songname: raw.title,
        albumname: raw.album || '',
        singer: [{ name: raw.artist || 'QQ 音乐', mid: raw.singerMid || '' }],
        albummid: raw.albummid || '',
        interval: raw.duration || 210
      };
      const meta = qqMeta(pseudo, index, mid);
      const art = qqCover(pseudo);
      return Object.assign({
        id: 'qq_' + mid,
        title: raw.title,
        artist: raw.artist || 'QQ 音乐',
        album: raw.album || '',
        duration: Math.max(20, Number(raw.duration) || 210),
        tags: meta.tags, lyrics: [], intro: '从第三方歌单导入',
        qqMid: mid,
        mediaMid: String(raw.mediaMid || raw.media_mid || raw.strMediaMid || mid || ''),
        albumMid: String(raw.albummid || ''),
        singerMid: raw.singerMid || art.singerMid,
        cover: raw.cover || art.cover,
        coverFallback: art.coverFallback,
        source: 'qq_import'
      }, meta);
    },
    /* 文本/网易云题录回查时，搜索首条经常是翻唱或同名歌。这里按
       “标题相似 + 歌手匹配”挑一条，优先保留用户原文的歌手版本。 */
    _pickImportedMatch(raw, list) {
      const norm = s => String(s || '').toLowerCase()
        .replace(/[\s\u00a0()（）\[\]【】·,，.。\-—_/\\]/g, '');
      const title = norm(raw && raw.title);
      const artist = norm(raw && raw.artist);
      let best = null;
      let bestScore = -1;
      (list || []).forEach((t) => {
        if (!t) return;
        const nt = norm(t.title);
        const na = norm(t.artist);
        let score = 0;
        if (title && nt === title) score += 100;
        else if (title && nt && (nt.includes(title) || title.includes(nt))) score += 80;
        else {
          const chars = new Set(nt);
          let common = 0;
          chars.forEach(c => { if (title.includes(c)) common++; });
          score += Math.min(60, common * 8);
        }
        if (artist) {
          const artistHit = na.includes(artist) || artist.includes(na) ||
            na.split(/[\/&]/).some(x => x && (artist.includes(x) || x.includes(artist)));
          if (artistHit) score += 40;
        }
        if (score > bestScore) { bestScore = score; best = t; }
      });
      return best || (list && list[0]) || null;
    },
    /* 第三方歌单导入：服务端只解析题录；QQ 歌单用 songmid 批量取地址，
       缺少 songmid 的曲目（网易云 / 通用 JSON）按“歌名 + 歌手”回查 QQ，
       最多回查 20 首，避免一次导入把接口打爆。 */
    async importPlaylist(url, onStatus, inlineTracks) {
      /* 导入的是用户自己的歌单，普通账号/游客都能用；真正的外链地址仍由
         服务端解析，不会因为没登录就被挡在入口。 */
      if (!this.ready()) throw new Error('当前环境未连接 QQ 音乐服务');
      if (!A.api || !A.api.playlists) throw new Error('歌单服务未加载');
      const payload = inlineTracks
        ? await A.api.playlists.import('', inlineTracks)
        : await A.api.playlists.import(url);
      const raws = Array.isArray(payload.tracks) ? payload.tracks : [];
      if (!raws.length) throw new Error('歌单没有返回曲目');
      const direct = [], missing = [];
      raws.forEach((raw, i) => {
        const mid = String(raw.songmid || raw.mid || '').trim();
        const directUrl = String(raw.streamUrl || raw.url || raw.audio || raw.audioUrl || '').trim();
        if (/^https?:\/\//i.test(directUrl)) {
          const t = this._trackFromImported(raw, i, mid || ('imp' + i));
          t.id = raw.id || ('qq_imp_' + i + '_' + Date.now().toString(36));
          t.source = 'qq_import';
          t.imported = true;
          t.streamUrl = directUrl;
          if (!t.cover && raw.cover) t.cover = raw.cover;
          direct.push(t);
        } else if (mid) direct.push(this._trackFromImported(raw, i, mid));
        else missing.push(raw);
      });

      let urls = {};
      if (direct.length) {
        try {
          urls = await this.songUrls(direct.map(t => t.qqMid), (done, total) => {
            if (onStatus) onStatus({ phase: 'urls', done, total });
          });
        } catch (e) { this.lastError = (e && e.message) || '批量取播放地址失败'; }
      }
      direct.forEach(t => { if (!t.streamUrl) t.streamUrl = urls[t.qqMid] || ''; });
      const playable = direct.filter(t => !!t.streamUrl);

      /* 文本歌单没有 songmid，只能逐首回查；60 首以内全部导入，
         用 4 个 worker 并发，避免一次性串行等太久。 */
      const resolveLimit = Math.min(60, missing.length);
      const matched = new Array(resolveLimit);
      let cursor = 0;
      let matchedDone = 0;
      const worker = async () => {
        while (true) {
          const idx = cursor++;
          if (idx >= resolveLimit) return;
          const raw = missing[idx];
          try {
            const found = await this.search([raw.title, raw.artist].filter(Boolean).join(' '), 1, { allowGuest: true });
            matched[idx] = this._pickImportedMatch(raw, found);
          } catch (e) {
            this.lastError = (e && e.message) || '匹配失败';
          }
          matchedDone++;
          if (onStatus) onStatus({ phase: 'match', done: matchedDone, total: resolveLimit, title: raw.title });
        }
      };
      const workers = [];
      for (let i = 0; i < Math.min(4, resolveLimit); i++) workers.push(worker());
      await Promise.all(workers);
      matched.filter(Boolean).forEach(t => playable.push(t));

      if (!playable.length && this.lastError) throw new Error(this.lastError);
      rememberCloud(playable);
      return {
        name: payload.name || '导入歌单',
        provider: payload.provider || 'json',
        tracks: playable,
        skipped: Math.max(0, raws.length - playable.length)
      };
    },
    cached(id) {
      const t = cloudCache.get(id) || null;
      return t ? this.decorate(t) : null;
    },
    /* 分享链接只带 songmid（qq_0042...）。收件人可能从未搜索过这首歌，
       本地缓存里没有题录与播放地址；这里按 mid 取一次详情并补 128k 地址，
       让“打开链接就能看到对应歌曲”成立。 */
    async detail(mid) {
      const id = String(mid || '').trim();
      if (!id || !this.ready()) return null;
      try {
        const data = await this._get('/song', { songmid: id });
        const s = data && data.data && data.data.track_info;
        if (!s) return null;
        const pseudo = {
          songname: s.name || s.title || '未命名',
          albumname: (s.album && (s.album.name || s.album.title)) || '',
          albummid: (s.album && s.album.mid) || '',
          singer: Array.isArray(s.singer) ? s.singer : [],
          interval: s.interval || 210
        };
        const meta = qqMeta(pseudo, 0, id);
        const art = qqCover(pseudo);
        const track = Object.assign({
          id: 'qq_' + id,
          title: pseudo.songname,
          artist: (pseudo.singer.map(x => x.name).filter(Boolean).join(' / ')) || 'QQ 音乐',
          album: pseudo.albumname,
          duration: Math.max(20, Number(s.interval) || 210),
          tags: meta.tags,
          lyrics: [],
          intro: '来自好友分享的 QQ 音乐',
          qqMid: id,
          mediaMid: String((s.file && s.file.media_mid) || id),
          albumMid: pseudo.albummid,
          singerMid: art.singerMid,
          cover: art.cover,
          coverFallback: art.coverFallback,
          source: 'qq_rec'
        }, meta);
        try {
          const urls = await this.songUrls([id]);
          track.streamUrl = urls[id] || '';
        } catch (e) { track.streamUrl = ''; }
        rememberCloud([track]);
        return track;
      } catch (e) {
        return null;
      }
    },
    async resolveShare(id) {
      const raw = String(id || '').trim();
      if (!raw) return null;
      const local = A.data.byId(raw) || this.cached(raw);
      if (local && local.streamUrl) return local;
      if (/^qq_/.test(raw)) {
        const fresh = await this.detail(raw.replace(/^qq_/, ''));
        if (fresh) return fresh;
      }
      return local || null;
    },
    /* 兼容旧缓存：早期 QQ 搜索结果只有歌曲名/歌手，没有 albummid，
       所以唱片中心一直空着。这里在进入播放时按“歌名 + 歌手”回查一次，
       把专辑封面、情绪标签和歌手头像兜底补进旧曲目；新搜索不需要。 */
    async hydrateMeta(track) {
      if (!track || track.cover || !this.ready()) return false;
      /* 只处理带 QQ songmid 的云端曲目；内置声景没有 qqMid，不能拿 w01
         去 QQ 搜索。 */
      const mid = track.qqMid
        ? String(track.qqMid).trim()
        : (/^qq_/.test(String(track.id || '')) ? String(track.id).replace(/^qq_/, '').trim() : '');
      if (!mid) return false;
      const keyword = [track.title, track.artist].filter(Boolean).join(' ').trim();
      if (!keyword) return false;
      try {
        const data = await this._get('/search', { keywords: keyword, key: keyword, pageNo: 1, pageSize: 10 });
        const list = (data && (data.data?.list || data.data?.song?.list || data.list || data.songs ||
          (Array.isArray(data.data) ? data.data : null))) || [];
        const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
        let hit = list.find(s => String(s.songmid || s.mid || s.id || '') === mid);
        if (!hit) hit = list.find(s => clean(s.songname || s.name || s.title) === clean(track.title));
        if (!hit) return false;
        const meta = qqMeta(hit, 0, mid);
        const art = qqCover(hit);
        Object.assign(track, meta, art, {
          album: hit.albumname || track.album || '',
          qqMid: mid
        });
        rememberCloud([track]);
        return true;
      } catch (e) {
        return false;
      }
    },
    /* QQMusicApi 的 /song/urls 支持 id=mid1,mid2,...。一次塞 500 个 mid
       会把上游 URL 撑爆并让 3300 服务崩溃，所以按 10 首一组串行取；
       500 首也能稳定取完，不会再把曲库服务打挂。 */
    async songUrls(mids, onProgress) {
      const ids = Array.from(new Set((mids || []).filter(Boolean)));
      if (!ids.length || !this.ready()) return {};
      const batches = [];
      for (let i = 0; i < ids.length; i += 10) batches.push(ids.slice(i, i + 10));
      const out = {};
      let failed = 0;
      for (let b = 0; b < batches.length; b++) {
        const batch = batches[b];
        try {
          const data = await this._get('/song/urls', { id: batch.join(',') });
          if (data && data.result && data.result !== 100) {
            throw new Error(data.errMsg || '取播放地址失败');
          }
          const root = data && data.data !== undefined ? data.data : data;
          const asUrl = v => (typeof v === 'string' && /^https?:/.test(v) ? v : '');
          if (Array.isArray(root)) {
            root.forEach(item => {
              if (!item || typeof item === 'string') return;
              const mid = item.songmid || item.mid;
              const url = asUrl(item.url) || asUrl(item.playUrl) || asUrl(item.url128);
              if (mid && url && batch.includes(mid)) out[mid] = url;
            });
          } else if (root && typeof root === 'object') {
            Object.keys(root).forEach(mid => {
              if (!batch.includes(mid)) return;
              const val = root[mid];
              const url = asUrl(val) || (val && typeof val === 'object'
                ? asUrl(val.url) || asUrl(val.playUrl) || asUrl(val.url128) : '');
              if (url) out[mid] = url;
            });
          }
        } catch (e) {
          failed++;
          this.lastError = (e && e.message) || '批量取播放地址失败';
          console.warn('[AuraMemo] QQ 音乐批量取播放地址失败', e);
        }
        if (onProgress) onProgress(b + 1, batches.length);
      }
      if (!Object.keys(out).length && failed) throw new Error(this.lastError || '批量取播放地址失败');
      return out;
    },
    parseLrc(raw, track) {
      if (!raw || typeof raw !== 'string') return [];
      const out = [];
      const title = track && track.title ? String(track.title).trim() : '';
      raw.split(/\r?\n/).forEach(line => {
        const times = [];
        const re = /\[(\d{1,3}):(\d{1,2}(?:\.\d+)?)\]/g;
        let m;
        while ((m = re.exec(line))) {
          times.push(parseInt(m[1], 10) * 60 + parseFloat(m[2]));
        }
        const text = line.replace(re, '').trim();
        if (!text || !times.length) return;
        /* QQ 的 LRC 前面常带制作名单（作词/作曲/编曲/录音/混音等），
           它们不是歌词，不能混进歌词面板。 */
        if (/^(作词|作曲|编曲|制作人|制作|监制|出品|发行|策划|统筹|混音|录音|母带|吉他|贝斯|鼓|合声|和声|弦乐|键盘|Program|词|曲|OP|SP)[^：:\n]{0,10}\s*[：:]/i.test(text)) return;
        if (title && text.startsWith(title + ' - ')) return;
        times.forEach(t => out.push({ t, text }));
      });
      out.sort((a, b) => a.t - b.t);
      return out;
    },
    async enrich(track) {
      if (!track || !track.qqMid || !this.ready()) return track;
      if (track.lyricLines && track.lyricLines.length && track.lyricVersion === 3) return track;
      if (lyricLoading.has(track.id)) return lyricLoading.get(track.id);
      const task = (async () => {
        try {
          const raw = await this.lyric(track.qqMid);
          const lines = this.parseLrc(raw, track);
          if (lines.length) {
            track.lyricLines = lines;
            track.lyrics = lines.map(line => line.text);
            track.lyricVersion = 3;
            rememberCloud([track]);
          }
        } catch (e) {
          console.warn('[AuraMemo] QQ 歌词加载失败', e);
        }
        return track;
      })();
      lyricLoading.set(track.id, task);
      try { return await task; }
      finally { lyricLoading.delete(track.id); }
    },
    async songUrl(mid, mediaMid, opts) {
      if (!this.ready() || !mid) return '';
      const mp3Only = !!(opts && opts.mp3Only);
      const fresh = !!(opts && opts.fresh);
      const id = String(mid).trim();
      const media = String(mediaMid || id).trim();
      const asUrl = v => (typeof v === 'string' && /^https?:/.test(v) ? normalizeStreamUrl(v) : '');
      const readUrl = (root) => {
        if (!root) return '';
        if (typeof root === 'string') return asUrl(root);
        if (Array.isArray(root)) {
          const first = root[0];
          if (typeof first === 'string') return asUrl(first);
          return first && (asUrl(first.url) || asUrl(first.playUrl) || asUrl(first.url128)) || '';
        }
        if (typeof root === 'object') {
          /* /song/url 返回 { data: "http..." }，/song/urls 返回
             { data: { [songmid]: url } }；两种都兼容。 */
          const keyed = root[id] || root[media] || root[String(mid)];
          if (typeof keyed === 'string') return asUrl(keyed);
          if (keyed && typeof keyed === 'object') {
            return asUrl(keyed.url) || asUrl(keyed.playUrl) || asUrl(keyed.url128) || '';
          }
          if (root.data !== undefined) {
            const nested = readUrl(root.data);
            if (nested) return nested;
          }
          return asUrl(root.url) || asUrl(root.playUrl) || asUrl(root.url128) || '';
        }
        return '';
      };

      /* Android 浏览器/WebView 对 QQ 默认返回的 m4a 兼容性差（常见
         MEDIA_ERR_SRC_NOT_SUPPORTED，code 4）。这里优先向 QQ 请求
         M500 前缀的 128k MP3；失败再退回原来的 /song/urls 链接。 */
      try {
        const params = { id, type: '128', mediaId: media };
        /* 恢复时绕过服务端 45 秒 /song/url 缓存，避免拿到刚失效的 vkey。 */
        if (fresh) params._t = Date.now();
        const data = await this._get('/song/url', params);
        const url = readUrl(data && data.data !== undefined ? data.data : data);
        if (url) return url;
      } catch (e) {
        console.info('[AuraMemo] MP3 播放地址获取失败', e && e.message);
      }

      /* 恢复流程明确要 MP3 时，不再静默回退 m4a：
         回退只会让 Android WebView 再报一次 code 4。 */
      if (mp3Only) return '';

      try {
        const data = await this._get('/song/urls', { id });
        const url = readUrl(data && data.data !== undefined ? data.data : data);
        if (url) return url;
      } catch (e) {
        console.warn('[AuraMemo] 获取播放地址失败', e);
      }
      return '';
    },
    async lyric(mid) {
      if (!this.ready()) return null;
      try {
        const data = await this._get('/lyric', { songmid: mid, mid });
        const raw = (data.data && (data.data.lyric || data.data.lrc)) || data.lyric || '';
        return raw;
      } catch (e) { return null; }
    }
  };
})(window.AURA = window.AURA || {});
