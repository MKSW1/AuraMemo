/* ==========================================================================
   AuraMemo · aura-api.js
   与本地 Node 服务对话：账号 / 邮箱激活 / 公开曲库 / 管理员接口
   - 同源访问，Cookie 为 HttpOnly，前端无需保存密码
   - 非 http(s) 打开（file://）时自动降级为纯本地演示模式
   ========================================================================== */
(function (A) {
  'use strict';

  const HTTP = /^http(s)?:/.test(location.protocol);
  const API = '/api';

  class ApiError extends Error {
    constructor(code, message, status) {
      super(message || code || '请求失败');
      this.name = 'ApiError';
      this.code = code || 'API_ERROR';
      this.status = status || 0;
    }
  }

  async function request(path, opts) {
    const o = opts || {};
    if (!HTTP) throw new ApiError('OFFLINE', '当前以本地文件方式打开，账号服务不可用');
    const init = {
      method: o.method || 'GET',
      credentials: 'same-origin',
      headers: Object.assign({ 'Accept': 'application/json' }, o.headers || {})
    };
    if (o.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(o.body);
    }
    let res;
    try {
      res = await fetch(API + path, init);
    } catch (e) {
      throw new ApiError('NETWORK', '连接本地服务失败，请确认 server 已启动（node server.mjs）');
    }
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok || (data && data.ok === false)) {
      throw new ApiError((data && (data.code || data.message)) || 'HTTP_' + res.status,
        (data && data.message) || '请求失败', res.status);
    }
    return data || { ok: true };
  }

  const get = (p) => request(p);
  const post = (p, body) => request(p, { method: 'POST', body: body || {} });
  const patch = (p, body) => request(p, { method: 'PATCH', body: body || {} });
  const del = (p) => request(p, { method: 'DELETE' });

  A.api = {
    HTTP, API, ApiError,
    request, get, post, patch, del,
    async health() { return get('/health'); },
    async config() { return get('/config'); }
  };

  /* ————————————————————— 账号 ————————————————————— */
  let hydratePromise = null;
  A.auth = {
    available: HTTP,

    me() { return get('/auth/me'); },
    register(payload) { return post('/auth/register', payload); },
    login(payload) { return post('/auth/login', payload); },
    logout() { return post('/auth/logout', {}); },
    resend(email) { return post('/auth/resend', { email }); },
    updateProfile(payload) { return patch('/auth/me', payload); },
    activationUrlFrom(text) {
      const m = String(text || '').match(/https?:\/\/[^\s"'<>]+\/api\/auth\/activate[^\s"'<>]*/);
      return m ? m[0] : '';
    },
    isAdmin() {
      const s = A.store && A.store.session && A.store.session();
      return !!(s && s.logged && s.role === 'admin');
    },
    localUser() {
      const s = A.store && A.store.session && A.store.session();
      if (!s || !s.logged) return null;
      return {
        id: s.serverUserId || null, email: s.email || s.account || '', name: s.name,
        role: s.role || 'user', status: 'active', avatarSeed: s.avatarSeed,
        sign: s.sign || '', provider: s.provider
      };
    },

    /*
      用服务端 Session 校准本地登录态。
      - 服务端有登录：把 role / id / email 写回 localStorage，刷新页面身份显示
      - 服务端 401 且本地是邮箱账号：清掉本地态，避免“看似登录但接口全 401”
      - 本地手机号/QQ 演示账号不受影响
    */
    async hydrate() {
      if (!HTTP) return null;
      if (hydratePromise) return hydratePromise;
      hydratePromise = (async () => {
        try {
          const data = await this.me();
          const u = data.user;
          if (!u) {
            const s0 = A.store.session();
            if (s0 && s0.logged && (s0.provider === 'email' || s0.serverUserId)) {
              A.store.logout({ silent: true });
            }
            A.auth.user = null;
            return null;
          }
          const s = A.store.session();
          // 本地手机号 / QQ 演示账号优先，避免被同一浏览器里的邮箱 Cookie 顶掉
          if (s && s.logged && s.provider !== 'email' && !s.serverUserId) {
            A.auth.user = u;
            return null;
          }
          const patch = {
            name: u.name, displayName: u.name, avatarSeed: u.avatarSeed || (u.name || '').slice(0, 1) || '声',
            provider: 'email', email: u.email, account: u.email,
            serverUserId: u.id, role: u.role, status: u.status, sign: u.sign || ''
          };
          /* 浏览器里还留着上一个账号的会话与手账时，先清账号级数据再换成
             新账号；否则 A 的本地数据会被当作 B 的“较新修改”上传。 */
          const prevServerId = s && s.serverUserId ? Number(s.serverUserId) : 0;
          if (A.store.resetAccountScoped && prevServerId && prevServerId !== Number(u.id)) {
            A.store.resetAccountScoped(u.id);
          }
          /* 服务端有图才覆盖；没有图时保留本机独立头像备份，避免登录后
             头像从图片退回成昵称首字的默认图形。 */
          if (u.avatar) patch.avatar = u.avatar;
          if (s && s.logged) {
            A.store.updateSession(patch);
          } else {
            A.store.login(Object.assign({
              logged: true, since: new Date(u.createdAt || Date.now()).toISOString()
            }, patch));
          }
          /* 服务端有图时顺手写进本机独立头像键：主状态因体积大写入失败时，
             本机下一次启动仍能显示图片，不必等 /auth/me 再回来。 */
          if (u.avatar && A.store.setAvatar) A.store.setAvatar(u.avatar);
          A.auth.user = u;
          return u;
        } catch (e) {
          if (e.status === 401) {
            const s = A.store.session();
            if (s && s.logged && (s.provider === 'email' || s.serverUserId)) {
              A.store.logout({ silent: true });
            }
          }
          A.auth.user = null;
          return null;
        } finally {
          hydratePromise = null;
        }
      })();
      return hydratePromise;
    },

    async requireAdmin() {
      let u = await this.hydrate();
      if (!u) u = this.localUser();
      if (!u || u.role !== 'admin') {
        throw new ApiError('FORBIDDEN', '需要管理员账号');
      }
      return u;
    }
  };

  /* ————————————————————— 第三方歌单 ————————————————————— */
  A.api.playlists = {
    /* 服务端只解析链接/JSON 为歌曲题录，音频地址仍由 A.qq 批量获取。 */
    import(url, tracks, name) {
      return post('/playlists/import', { url: url || '', tracks: tracks || undefined, name: name || '' });
    }
  };

  /* ————————————————————— 公开曲库 ————————————————————— */
  A.songs = {
    async sync() {
      const data = await get('/songs');
      const list = Array.isArray(data.songs) ? data.songs : [];
      if (A.data && A.data.syncServerTracks) A.data.syncServerTracks(list, true);
      return list;
    }
  };

  /* ————————————————————— 管理员 ————————————————————— */
  A.admin = {
    overview() { return get('/admin/overview'); },
    songs() { return get('/admin/songs'); },
    createSong(payload) { return post('/admin/songs', payload); },
    deleteSong(id) { return del('/admin/songs/' + encodeURIComponent(id)); },
    smtp() { return get('/admin/smtp'); },
    saveSmtp(payload) { return post('/admin/smtp', payload); },
    testSmtp(payload) { return post('/admin/smtp/test', payload || {}); }
  };

  /*
     启动时轻量同步曲库。不阻塞页面首屏：
     - 本地已有 cache 时，aura-data.js 已先用 cache 注册曲目
     - 网络同步成功后再覆盖缓存，管理端导入的歌曲下一次刷新即可用
  */
  function bootSync() {
    if (!HTTP) return;
    /* 服务端 Cookie 可能比 localStorage 活得久：启动时先对一次 /auth/me，
       如果账号还在，就把本地会话补回来，收藏/歌单的云端键也能继续对上。 */
    if (A.auth && A.auth.hydrate) A.auth.hydrate().catch(() => {});
    /* 未登录 / 游客不拉云端曲库，也不保留上次登录留在内存或缓存里的云端曲目。 */
    if (!A.access || !A.access.isMember()) {
      if (A.data && A.data.clearCloudTracks) A.data.clearCloudTracks();
      return;
    }
    A.songs.sync().catch(() => {});
  }
  document.addEventListener('aura:session', () => {
    if (!HTTP) return;
    if (A.access && A.access.isMember()) A.songs.sync().catch(() => {});
    else if (A.data && A.data.clearCloudTracks) A.data.clearCloudTracks();
  });
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootSync, { once: true });
  } else {
    setTimeout(bootSync, 0);
  }
})(window.AURA = window.AURA || {});
