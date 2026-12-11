/* ==========================================================================
   AuraMemo · server/server.mjs
   本地服务：静态站 + SQLite 账号库 + 邮箱激活 + 管理员曲库 + QQ 音乐桥
   - 零框架，只用 node:http / node:sqlite（Node ≥ 22.5）
   - 同源访问，会话 Cookie 为 HttpOnly，前端不接触密码
   - 音频/视频支持 Range，桌面壳与安卓壳都能拖进度

   启动：npm start            → http://127.0.0.1:8765/
   环境：PORT（默认 8765）、AURAMEMO_DB（默认 database/auramemo.db）
   ========================================================================== */
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const PORT = Number(process.env.PORT || 8765);
const HOST = process.env.HOST || '0.0.0.0';
const DB_PATH = path.resolve(ROOT, process.env.AURAMEMO_DB || 'database/auramemo.db');
const MEDIA_DIR = path.join(ROOT, 'database', 'media');
const QQ_API_BASE = (process.env.QQ_API_BASE || 'http://127.0.0.1:3300').replace(/\/+$/, '');

const VERSION = '1.1.23';
const SESSION_COOKIE = 'aura_sid';
const SESSION_TTL = 30 * 24 * 3600 * 1000;
const MAX_JSON = 12 * 1024 * 1024;
const MAX_LIBRARY = 10 * 1024 * 1024;
const MAX_AVATAR = 512 * 1024;

/* ————————————————————————— 数据库 ————————————————————————— */
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
fs.mkdirSync(MEDIA_DIR, { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 4000;

CREATE TABLE IF NOT EXISTS users (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  email              TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name       TEXT NOT NULL,
  password_hash      TEXT NOT NULL,
  role               TEXT NOT NULL DEFAULT 'user',
  status             TEXT NOT NULL DEFAULT 'pending',
  activation_token   TEXT,
  activation_expires INTEGER,
  created_at         INTEGER NOT NULL,
  activated_at       INTEGER,
  last_login         INTEGER,
  avatar_seed        TEXT DEFAULT '声',
  sign               TEXT DEFAULT '',
  provider           TEXT NOT NULL DEFAULT 'email',
  avatar_data        TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS libraries (
  owner_key  TEXT PRIMARY KEY,
  user_id    INTEGER,
  payload    TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS user_states (
  user_id    INTEGER PRIMARY KEY,
  payload    TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  rev        INTEGER NOT NULL DEFAULT 1,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS listen_devices (
  user_id     INTEGER NOT NULL,
  device_key  TEXT NOT NULL,
  payload     TEXT NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (user_id, device_key),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS songs (
  id           TEXT PRIMARY KEY,
  title        TEXT NOT NULL,
  artist       TEXT NOT NULL DEFAULT '未知声部',
  album        TEXT DEFAULT '',
  emotion      TEXT NOT NULL DEFAULT 'warm',
  mood         TEXT DEFAULT '温暖',
  duration     INTEGER NOT NULL DEFAULT 200,
  bpm          INTEGER DEFAULT 70,
  song_key     INTEGER DEFAULT 57,
  mode         TEXT DEFAULT 'major',
  energy       REAL DEFAULT 0.55,
  seed         INTEGER DEFAULT 0,
  tags         TEXT DEFAULT '[]',
  lyrics       TEXT DEFAULT '[]',
  intro        TEXT DEFAULT '',
  stream_url   TEXT DEFAULT '',
  cover_url    TEXT DEFAULT '',
  source       TEXT DEFAULT 'admin',
  uploaded_by  INTEGER,
  created_at   INTEGER NOT NULL,
  is_public    INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_exp ON sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_libraries_user ON libraries(user_id);
`);

db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());

/* ————————————————————————— 基础工具 ————————————————————————— */
class HttpError extends Error {
  constructor(status, code, message) {
    super(message || code || 'ERROR');
    this.status = status || 500;
    this.code = code || 'ERROR';
  }
}

const now = () => Date.now();

function json(res, status, body, headers) {
  const text = JSON.stringify(body);
  res.writeHead(status, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    'X-Content-Type-Options': 'nosniff'
  }, headers || {}));
  res.end(text);
}

function readBody(req, limit = MAX_JSON) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new HttpError(413, 'PAYLOAD_TOO_LARGE', '请求体超过上限'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (e) { reject(new HttpError(400, 'BAD_JSON', '请求体不是合法 JSON')); }
    });
    req.on('error', reject);
  });
}

/* ————————————————————————— 密码 / 会话 ————————————————————————— */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return 'scrypt$' + salt + '$' + hash;
}

function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  try {
    const expect = Buffer.from(parts[2], 'hex');
    const got = crypto.scryptSync(String(password), parts[1], expect.length);
    return expect.length === got.length && crypto.timingSafeEqual(expect, got);
  } catch (e) { return false; }
}

function parseCookies(req) {
  const out = {};
  String(req.headers.cookie || '').split(';').forEach((pair) => {
    const i = pair.indexOf('=');
    if (i < 0) return;
    const k = pair.slice(0, i).trim();
    if (k) out[k] = decodeURIComponent(pair.slice(i + 1).trim());
  });
  return out;
}

const PUBLIC_USER_COLS = `id, email, display_name, role, status, created_at, activated_at,
  avatar_seed, sign, provider, avatar_data`;

function publicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    name: row.display_name,
    role: row.role,
    status: row.status,
    createdAt: row.created_at,
    activatedAt: row.activated_at || null,
    avatarSeed: row.avatar_seed || '声',
    sign: row.sign || '',
    provider: row.provider || 'email',
    avatar: row.avatar_data || ''
  };
}

function currentUser(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token) return null;
  const row = db.prepare(
    `SELECT u.${PUBLIC_USER_COLS.replace(/, /g, ', u.')}, s.expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token = ?`
  ).get(token);
  if (!row) return null;
  if (Number(row.expires_at) < now()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }
  return publicUser(row);
}

function requireUser(req) {
  const user = currentUser(req);
  if (!user) throw new HttpError(401, 'UNAUTHENTICATED', '请先登录');
  return user;
}

function requireAdmin(req) {
  const user = requireUser(req);
  if (user.role !== 'admin') throw new HttpError(403, 'FORBIDDEN', '需要管理员账号');
  return user;
}

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const t = now();
  db.prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?,?,?,?)')
    .run(token, userId, t, t + SESSION_TTL);
  return token;
}

function sessionCookie(token, maxAgeSec) {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}`;
}

/* ————————————————————————— SMTP / 激活邮件 ————————————————————————— */
const SMTP_KEYS = {
  host: 'mail.smtp.host',
  port: 'mail.smtp.port',
  secure: 'mail.smtp.ssl.enable',
  starttls: 'mail.smtp.starttls.enable',
  user: 'mail.username',
  pass: 'mail.password',
  fromName: 'mail.fromName',
  expireHours: 'mail.activate.expireHours'
};

function getSetting(key, fallback = '') {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row && row.value != null ? row.value : fallback;
}

function setSetting(key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, String(value == null ? '' : value));
}

function smtpConfig() {
  const host = getSetting(SMTP_KEYS.host);
  const port = Number(getSetting(SMTP_KEYS.port, '465')) || 465;
  const user = getSetting(SMTP_KEYS.user);
  const pass = getSetting(SMTP_KEYS.pass);
  const secure = String(getSetting(SMTP_KEYS.secure, 'true')) === 'true';
  const starttls = String(getSetting(SMTP_KEYS.starttls, 'false')) === 'true';
  const fromName = getSetting(SMTP_KEYS.fromName, '声迹 AuraMemo') || '声迹 AuraMemo';
  const expireHours = Math.min(720, Math.max(1, Number(getSetting(SMTP_KEYS.expireHours, '24')) || 24));
  return {
    host, port, user, pass, secure, starttls, fromName, expireHours,
    configured: !!(host && port && user && pass)
  };
}

function publicSmtp(cfg) {
  const c = cfg || smtpConfig();
  return {
    host: c.host,
    port: c.port,
    user: c.user,
    fromName: c.fromName,
    expireHours: c.expireHours,
    secure: c.secure,
    starttls: c.starttls,
    passSet: !!c.pass,
    configured: c.configured
  };
}

let nodemailer = null;
async function mailer(cfg) {
  if (!nodemailer) {
    try { nodemailer = (await import('nodemailer')).default; } catch (e) { return null; }
  }
  if (!cfg.configured) return null;
  return nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: { user: cfg.user, pass: cfg.pass },
    ...(cfg.starttls && !cfg.secure ? { requireTLS: true } : {})
  });
}

function activationEmailHtml(cfg, user, link) {
  return `<div style="font-family:-apple-system,'Segoe UI',sans-serif;background:#0b0d10;padding:32px">
  <div style="max-width:520px;margin:0 auto;background:#12151a;border:1px solid #23272e;border-radius:18px;padding:28px;color:#e9e6e1">
    <div style="font-size:13px;letter-spacing:.28em;color:#9aa0a6">AURA MEMO · 声迹</div>
    <h1 style="font-size:22px;font-weight:500;margin:18px 0 10px">还有一步，就可以开始记录</h1>
    <p style="font-size:13px;line-height:1.9;color:#b9b6b0">
      ${user.name}，欢迎来到声迹。点击下面的按钮完成邮箱验证，账号即刻可用。
      链接 ${cfg.expireHours} 小时内有效。
    </p>
    <p style="margin:26px 0">
      <a href="${link}" style="display:inline-block;padding:12px 26px;border-radius:999px;background:#f5b352;color:#100407;text-decoration:none;font-size:14px">验证并激活</a>
    </p>
    <p style="font-size:11px;color:#7d848c;line-height:1.8">如果按钮无法点击，请复制链接到浏览器打开：<br>${link}</p>
  </div>
</div>`;
}

async function sendActivation(user, link) {
  const cfg = smtpConfig();
  const transport = await mailer(cfg);
  if (!transport) {
    return { mailSent: false, mailError: cfg.configured ? '邮件发送组件不可用' : 'SMTP 未配置，可直接点击激活链接' };
  }
  try {
    await transport.sendMail({
      from: `"${cfg.fromName}" <${cfg.user}>`,
      to: user.email,
      subject: '声迹 AuraMemo · 验证你的邮箱',
      text: `欢迎来到声迹。请在 ${cfg.expireHours} 小时内打开链接完成验证：${link}`,
      html: activationEmailHtml(cfg, user, link)
    });
    return { mailSent: true, mailError: '' };
  } catch (e) {
    return { mailSent: false, mailError: e.message || '邮件发送失败' };
  }
}

function baseUrlOf(req) {
  const proto = (req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
  const host = req.headers['x-forwarded-host'] || req.headers.host || `127.0.0.1:${PORT}`;
  return `${proto}://${host}`;
}

/* ————————————————————————— 静态资源 ————————————————————————— */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json'
};

const CACHEABLE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.ico', '.mp3', '.m4a', '.aac', '.wav', '.flac', '.mp4', '.webm', '.woff2', '.woff', '.ttf', '.svg']);

function resolveStatic(pathname) {
  let p = decodeURIComponent(pathname);
  if (p === '/' || p === '') p = '/index.html';
  if (p.includes('\0')) return null;
  const clean = path.posix.normalize(p);
  if (clean.startsWith('..')) return null;

  /* /media/* 映射到 database/media/*（内置音频与背景视频都在库里） */
  if (clean.startsWith('/media/')) {
    const rel = clean.slice('/media/'.length);
    if (rel.includes('..')) return null;
    return { file: path.join(MEDIA_DIR, rel), media: true };
  }
  /* 根目录只放行 html / sw.js / 图标，其余目录一律白名单 */
  const first = clean.split('/')[1] || '';
  if (first === 'assets' || first === 'pages') {
    return { file: path.join(ROOT, clean), media: false };
  }
  if (/^\/[A-Za-z0-9._-]+\.html$/.test(clean) || clean === '/sw.js' || clean === '/favicon.ico') {
    return { file: path.join(ROOT, clean), media: false };
  }
  return null;
}

async function serveStatic(req, res, pathname) {
  const target = resolveStatic(pathname);
  if (!target) return json(res, 404, { ok: false, code: 'NOT_FOUND', message: '资源不存在' });

  let stat;
  try { stat = await fsp.stat(target.file); } catch (e) { return json(res, 404, { ok: false, code: 'NOT_FOUND', message: '资源不存在' }); }
  if (!stat.isFile()) return json(res, 404, { ok: false, code: 'NOT_FOUND', message: '资源不存在' });

  const ext = path.extname(target.file).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const etag = `W/"${stat.size}-${Math.floor(stat.mtimeMs)}"`;

  const headers = {
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Last-Modified': stat.mtime.toUTCString(),
    'ETag': etag,
    'X-Content-Type-Options': 'nosniff'
  };
  if (CACHEABLE_EXT.has(ext)) {
    headers['Cache-Control'] = 'public, max-age=604800';
  } else {
    headers['Cache-Control'] = 'no-store, no-cache, must-revalidate, max-age=0';
  }

  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers);
    return res.end();
  }

  /* Range：音视频拖动进度、桌面壳里切歌都依赖 206 */
  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
    if (m) {
      let start = m[1] === '' ? null : Number(m[1]);
      let end = m[2] === '' ? null : Number(m[2]);
      if (start == null && end != null) {
        start = Math.max(0, stat.size - end);
        end = stat.size - 1;
      } else {
        if (start == null) start = 0;
        if (end == null || end >= stat.size) end = stat.size - 1;
      }
      if (start > end || start >= stat.size) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
        return res.end();
      }
      headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
      headers['Content-Length'] = end - start + 1;
      res.writeHead(206, headers);
      if (req.method === 'HEAD') return res.end();
      return fs.createReadStream(target.file, { start, end }).pipe(res);
    }
  }

  headers['Content-Length'] = stat.size;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  return fs.createReadStream(target.file).pipe(res);
}

/* ————————————————————————— 曲库序列化 ————————————————————————— */
function parseJsonArray(raw) {
  try {
    const v = JSON.parse(raw || '[]');
    return Array.isArray(v) ? v : [];
  } catch (e) { return []; }
}

function songOut(row) {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    artist: row.artist,
    album: row.album || '',
    emotion: row.emotion || 'warm',
    mood: row.mood || '温暖',
    duration: Number(row.duration) || 200,
    bpm: Number(row.bpm) || 70,
    key: Number(row.song_key) || 57,
    mode: row.mode || 'major',
    energy: Number(row.energy) || 0.55,
    seed: Number(row.seed) || 0,
    tags: parseJsonArray(row.tags),
    lyrics: parseJsonArray(row.lyrics),
    intro: row.intro || '',
    streamUrl: row.stream_url || '',
    coverUrl: row.cover_url || '',
    createdAt: row.created_at
  };
}

/* ————————————————————————— 听歌累计聚合 ————————————————————————— */
function emptySlice() {
  return { total: 0, days: {}, tracks: {}, recent: [] };
}

function normalizeSlice(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    total: Math.max(0, Number(src.total) || 0),
    days: Object.assign({}, src.days || {}),
    tracks: Object.assign({}, src.tracks || {}),
    recent: Array.isArray(src.recent) ? src.recent.slice(0, 120) : []
  };
}

/* 跨设备是“相加”，同一设备才“取大”（与前端 mergeListenSlice 的分工一致） */
function sumSlice(into, raw) {
  const src = normalizeSlice(raw);
  into.total += src.total;
  Object.keys(src.days).forEach((k) => {
    into.days[k] = (Number(into.days[k]) || 0) + (Number(src.days[k]) || 0);
  });
  Object.keys(src.tracks).forEach((id) => {
    const a = into.tracks[id] || { seconds: 0, count: 0, firstAt: '', lastAt: '' };
    const b = src.tracks[id] || {};
    const firstAt = [a.firstAt, b.firstAt].filter(Boolean).sort()[0] || '';
    const lastAt = [a.lastAt, b.lastAt].filter(Boolean).sort().pop() || '';
    into.tracks[id] = {
      seconds: (Number(a.seconds) || 0) + (Number(b.seconds) || 0),
      count: (Number(a.count) || 0) + (Number(b.count) || 0),
      firstAt: firstAt || a.firstAt || b.firstAt || '',
      lastAt: lastAt || a.lastAt || b.lastAt || ''
    };
  });
  const byId = new Map(into.recent.map((x) => [String(x && x.id), x]));
  src.recent.forEach((x) => {
    if (!x || !x.id) return;
    const prev = byId.get(String(x.id));
    if (!prev || (Date.parse(x.at || '') || 0) >= (Date.parse(prev.at || '') || 0)) byId.set(String(x.id), x);
  });
  into.recent = Array.from(byId.values())
    .sort((a, b) => (Date.parse(b.at || '') || 0) - (Date.parse(a.at || '') || 0))
    .slice(0, 60);
  return into;
}

function aggregateListen(userId) {
  const out = emptySlice();
  const rows = db.prepare('SELECT payload FROM listen_devices WHERE user_id = ?').all(userId);
  rows.forEach((r) => {
    try { sumSlice(out, JSON.parse(r.payload)); } catch (e) { }
  });
  return out;
}

/* ————————————————————————— 账号接口 ————————————————————————— */
async function apiAuthRegister(req, res) {
  const body = await readBody(req);
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  const displayName = String(body.displayName || '').trim() || email.split('@')[0] || '声迹用户';

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw new HttpError(400, 'BAD_EMAIL', '邮箱格式不正确');
  if (password.length < 6) throw new HttpError(400, 'WEAK_PASSWORD', '密码至少 6 位');
  if (displayName.length > 40) throw new HttpError(400, 'BAD_NAME', '昵称过长');

  const exists = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (exists) throw new HttpError(409, 'EMAIL_TAKEN', '这个邮箱已经注册过了');

  const total = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  const firstAdmin = Number(total) === 0;
  const cfg = smtpConfig();
  const t = now();
  const token = crypto.randomBytes(24).toString('hex');
  const expires = t + cfg.expireHours * 3600 * 1000;

  const info = db.prepare(`INSERT INTO users
      (email, display_name, password_hash, role, status, activation_token, activation_expires,
       created_at, avatar_seed, provider)
    VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(email, displayName, hashPassword(password),
      firstAdmin ? 'admin' : 'user',
      firstAdmin ? 'active' : 'pending',
      firstAdmin ? null : token,
      firstAdmin ? null : expires,
      t, displayName.slice(0, 1) || '声', 'email');

  const user = publicUser(db.prepare(`SELECT ${PUBLIC_USER_COLS} FROM users WHERE id = ?`).get(info.lastInsertRowid));
  const activationUrl = firstAdmin ? '' : `${baseUrlOf(req)}/api/auth/activate?token=${token}`;

  if (firstAdmin) {
    const sid = createSession(user.id);
    return json(res, 200, { ok: true, user, firstAdmin: true, mailSent: false, mailError: '', activationUrl: '' },
      { 'Set-Cookie': sessionCookie(sid, Math.floor(SESSION_TTL / 1000)) });
  }

  const mail = await sendActivation({ name: displayName, email }, activationUrl);
  json(res, 200, {
    ok: true, user, firstAdmin: false,
    mailSent: mail.mailSent, mailError: mail.mailError, activationUrl
  });
}

async function apiAuthResend(req, res) {
  const body = await readBody(req);
  const email = String(body.email || '').trim().toLowerCase();
  const row = db.prepare(`SELECT ${PUBLIC_USER_COLS}, password_hash, activation_token, status FROM users WHERE email = ?`).get(email);
  if (!row) throw new HttpError(404, 'NO_USER', '没有这个邮箱的账号');
  if (row.status === 'active') throw new HttpError(409, 'ALREADY_ACTIVE', '账号已经激活，可直接登录');

  const cfg = smtpConfig();
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare('UPDATE users SET activation_token = ?, activation_expires = ? WHERE id = ?')
    .run(token, now() + cfg.expireHours * 3600 * 1000, row.id);

  const activationUrl = `${baseUrlOf(req)}/api/auth/activate?token=${token}`;
  const mail = await sendActivation({ name: row.display_name, email: row.email }, activationUrl);
  json(res, 200, {
    ok: true, mailSent: mail.mailSent, mailError: mail.mailError,
    activationUrl, email: row.email
  });
}

async function apiAuthActivate(req, res, url) {
  const token = String(url.searchParams.get('token') || '').trim();
  const page = (title, text, ok) => `<!doctype html><meta charset="utf-8">
<title>${title} · 声迹 AuraMemo</title>
<style>
  html,body{height:100%}
  body{margin:0;display:grid;place-items:center;background:radial-gradient(60% 50% at 50% 30%,#1b2027,#0a0c0f 70%);
       font-family:-apple-system,'Segoe UI','Microsoft YaHei',sans-serif;color:#e9e6e1}
  .card{max-width:420px;padding:38px 34px;border-radius:22px;background:rgba(20,24,30,.86);
        border:1px solid rgba(255,255,255,.12);text-align:center;box-shadow:0 30px 80px rgba(0,0,0,.5)}
  .k{font-size:11px;letter-spacing:.32em;color:#8d949c}
  h1{font-size:22px;font-weight:500;margin:18px 0 12px}
  p{font-size:13px;line-height:1.9;color:#b6b3ad;margin:0 0 22px}
  a{display:inline-block;padding:11px 24px;border-radius:999px;background:#f5b352;color:#100407;text-decoration:none;font-size:13px}
  .ok{color:#7cd6ff}.bad{color:#ff8fa3}
</style>
<div class="card"><div class="k">AURA MEMO · 声迹</div>
<h1 class="${ok ? 'ok' : 'bad'}">${title}</h1><p>${text}</p>
<a href="/pages/login.html">前往登录</a></div>`;

  if (!token) {
    res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(page('激活链接无效', '缺少 token，请回到注册页重新发送激活邮件。', false));
  }
  const row = db.prepare('SELECT id, status, activation_expires FROM users WHERE activation_token = ?').get(token);
  if (!row) {
    res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(page('激活链接已失效', '这个链接已经被使用过，或账号已重新发送过激活邮件。', false));
  }
  if (Number(row.activation_expires || 0) && Number(row.activation_expires) < now()) {
    res.writeHead(410, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(page('激活链接已过期', '请回到登录页点击“重新发送激活邮件”，获取新的链接。', false));
  }
  db.prepare("UPDATE users SET status = 'active', activated_at = ?, activation_token = NULL, activation_expires = NULL WHERE id = ?")
    .run(now(), row.id);
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(page('邮箱已验证', '账号已经激活。现在回到登录页，用刚才的邮箱和密码进入声迹。', true));
}

async function apiAuthLogin(req, res) {
  const body = await readBody(req);
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  if (!email || !password) throw new HttpError(400, 'BAD_REQUEST', '请填写邮箱和密码');

  const row = db.prepare(`SELECT ${PUBLIC_USER_COLS}, password_hash FROM users WHERE email = ?`).get(email);
  if (!row || !verifyPassword(password, row.password_hash)) {
    throw new HttpError(401, 'BAD_CREDENTIALS', '邮箱或密码不正确');
  }
  if (row.status !== 'active') {
    throw new HttpError(403, 'NEED_ACTIVATE', '账号还没有激活，请先点击激活邮件里的链接');
  }
  db.prepare('UPDATE users SET last_login = ? WHERE id = ?').run(now(), row.id);
  const sid = createSession(row.id);
  json(res, 200, { ok: true, user: publicUser(row) },
    { 'Set-Cookie': sessionCookie(sid, Math.floor(SESSION_TTL / 1000)) });
}

async function apiAuthMe(req, res) {
  const user = currentUser(req);
  if (!user) return json(res, 401, { ok: false, code: 'UNAUTHENTICATED', message: '未登录' });
  json(res, 200, { ok: true, user });
}

async function apiAuthLogout(req, res) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  json(res, 200, { ok: true }, { 'Set-Cookie': `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0` });
}

async function apiAuthPatch(req, res) {
  const user = requireUser(req);
  const body = await readBody(req);
  const fields = [];
  const values = [];
  if (body.name != null || body.displayName != null) {
    const name = String(body.name != null ? body.name : body.displayName).trim();
    if (!name) throw new HttpError(400, 'BAD_NAME', '昵称不能为空');
    if (name.length > 40) throw new HttpError(400, 'BAD_NAME', '昵称过长');
    fields.push('display_name = ?'); values.push(name);
    fields.push('avatar_seed = ?'); values.push(name.slice(0, 1));
  }
  if (body.sign != null) {
    fields.push('sign = ?'); values.push(String(body.sign).slice(0, 80));
  }
  if (body.avatarSeed != null && String(body.avatarSeed).trim()) {
    fields.push('avatar_seed = ?'); values.push(String(body.avatarSeed).trim().slice(0, 4));
  }
  if (body.avatar != null) {
    const avatar = String(body.avatar);
    if (avatar && avatar.length > MAX_AVATAR) throw new HttpError(413, 'AVATAR_TOO_LARGE', '头像图片过大');
    if (avatar && !/^data:image\//i.test(avatar) && !/^https?:\/\//i.test(avatar)) {
      throw new HttpError(400, 'BAD_AVATAR', '头像格式不支持');
    }
    fields.push('avatar_data = ?'); values.push(avatar);
  }
  if (!fields.length) return json(res, 200, { ok: true, user });
  db.prepare(`UPDATE users SET ${fields.join(', ')} WHERE id = ?`).run(...values, user.id);
  json(res, 200, { ok: true, user: publicUser(db.prepare(`SELECT ${PUBLIC_USER_COLS} FROM users WHERE id = ?`).get(user.id)) });
}

/* ————————————————————————— 收藏 / 歌单 ————————————————————————— */
function ownerUserId(owner, user) {
  const m = /^u:(\d+)$/.exec(String(owner || ''));
  if (m) return Number(m[1]);
  return user ? Number(user.id) : 0;
}

async function apiLibraryGet(req, res, url) {
  const user = currentUser(req);
  const owner = String(url.searchParams.get('owner') || '');
  const device = String(url.searchParams.get('device') || '');
  if (!owner) return json(res, 200, { ok: true, library: null, updatedAt: 0 });

  const ownerId = ownerUserId(owner, user);
  /* 账号隔离：Cookie 里的账号与请求 owner 不一致时不能读别人数据 */
  if (owner.startsWith('u:') && (!user || Number(user.id) !== ownerId)) {
    return json(res, 409, { ok: false, code: 'ACCOUNT_MISMATCH', message: '当前登录账号与请求的账号不一致' });
  }

  const keys = [owner];
  if (owner.startsWith('u:')) keys.push('device:' + device);
  else if (device) keys.push('device:' + device);
  for (const key of keys) {
    if (!key || key === 'device:') continue;
    const row = db.prepare('SELECT payload, updated_at FROM libraries WHERE owner_key = ?').get(key);
    if (row) {
      let library = null;
      try { library = JSON.parse(row.payload); } catch (e) { library = null; }
      return json(res, 200, { ok: true, library, updatedAt: Number(row.updated_at) || 0, owner: key });
    }
  }
  /* 登录账号在此设备上还没有快照时，用设备镜像兜底（ANDROID_ID 找回） */
  if (device) {
    const mirror = db.prepare('SELECT payload, updated_at FROM libraries WHERE owner_key = ?').get('device:' + device);
    if (mirror && user) {
      let library = null;
      try { library = JSON.parse(mirror.payload); } catch (e) { library = null; }
      return json(res, 200, { ok: true, library, updatedAt: Number(mirror.updated_at) || 0, owner: 'device:' + device });
    }
  }
  json(res, 200, { ok: true, library: null, updatedAt: 0 });
}

async function apiLibraryPut(req, res) {
  const user = currentUser(req);
  const body = await readBody(req, MAX_JSON);
  const owner = String(body.owner || '');
  const device = String(body.device || '');
  const library = body.library;
  if (!owner || !library || typeof library !== 'object') {
    throw new HttpError(400, 'BAD_REQUEST', '缺少 owner 或 library');
  }
  const ownerId = ownerUserId(owner, user);
  if (owner.startsWith('u:') && (!user || Number(user.id) !== ownerId)) {
    throw new HttpError(409, 'ACCOUNT_MISMATCH', '当前登录账号与写入的账号不一致');
  }

  const payload = JSON.stringify(library);
  if (Buffer.byteLength(payload) > MAX_LIBRARY) throw new HttpError(413, 'LIBRARY_TOO_LARGE', '收藏与歌单超过 10MB 上限');
  const t = now();

  db.prepare(`INSERT INTO libraries (owner_key, user_id, payload, updated_at) VALUES (?,?,?,?)
      ON CONFLICT(owner_key) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at,
        user_id = COALESCE(excluded.user_id, libraries.user_id)`)
    .run(owner, ownerId || null, payload, t);

  /* 登录账号顺手写一份设备镜像：换页/丢 Cookie 后同一设备还能找回 */
  if (device) {
    db.prepare(`INSERT INTO libraries (owner_key, user_id, payload, updated_at) VALUES (?,?,?,?)
        ON CONFLICT(owner_key) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at,
          user_id = COALESCE(excluded.user_id, libraries.user_id)`)
      .run('device:' + device, ownerId || null, payload, t);
  }
  json(res, 200, { ok: true, updatedAt: t });
}

/* ————————————————————————— 账号全量快照 / 听歌 ————————————————————————— */
async function apiStateGet(req, res, url) {
  const user = requireUser(req);
  const device = String(url.searchParams.get('device') || '');
  const row = db.prepare('SELECT payload, updated_at, rev FROM user_states WHERE user_id = ?').get(user.id);
  const devRow = device
    ? db.prepare('SELECT payload, updated_at FROM listen_devices WHERE user_id = ? AND device_key = ?').get(user.id, device)
    : null;

  let state = null;
  if (row) { try { state = JSON.parse(row.payload); } catch (e) { state = null; } }
  let deviceListen = emptySlice();
  if (devRow) { try { deviceListen = normalizeSlice(JSON.parse(devRow.payload)); } catch (e) { } }

  json(res, 200, {
    ok: true,
    state,
    rev: row ? Number(row.rev) || 0 : 0,
    updatedAt: row ? Number(row.updated_at) || 0 : 0,
    deviceListen,
    deviceUpdatedAt: devRow ? Number(devRow.updated_at) || 0 : 0,
    listen: aggregateListen(user.id)
  });
}

async function apiStatePut(req, res, url) {
  const user = requireUser(req);
  const body = await readBody(req, MAX_JSON);
  const device = String(body.device || url.searchParams.get('device') || '');
  if (body.owner && Number(body.owner) && Number(body.owner) !== Number(user.id)) {
    throw new HttpError(409, 'ACCOUNT_MISMATCH', '当前登录账号与写入的账号不一致');
  }

  const t = now();
  let rev = 0;

  if (body.state && typeof body.state === 'object') {
    const payload = JSON.stringify(body.state);
    if (Buffer.byteLength(payload) > MAX_LIBRARY) throw new HttpError(413, 'STATE_TOO_LARGE', '账号快照超过 10MB 上限');
    db.prepare(`INSERT INTO user_states (user_id, payload, updated_at, rev) VALUES (?,?,?,1)
        ON CONFLICT(user_id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at,
          rev = user_states.rev + 1`)
      .run(user.id, payload, t);
    rev = Number(db.prepare('SELECT rev FROM user_states WHERE user_id = ?').get(user.id).rev) || 1;
  }

  let deviceListen = emptySlice();
  if (device && body.deviceListen && typeof body.deviceListen === 'object') {
    deviceListen = normalizeSlice(body.deviceListen);
    db.prepare(`INSERT INTO listen_devices (user_id, device_key, payload, updated_at) VALUES (?,?,?,?)
        ON CONFLICT(user_id, device_key) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at`)
      .run(user.id, device, JSON.stringify(deviceListen), t);
  } else if (device) {
    const row = db.prepare('SELECT payload FROM listen_devices WHERE user_id = ? AND device_key = ?').get(user.id, device);
    if (row) { try { deviceListen = normalizeSlice(JSON.parse(row.payload)); } catch (e) { } }
  }

  const row = db.prepare('SELECT payload, updated_at, rev FROM user_states WHERE user_id = ?').get(user.id);
  let state = null;
  if (row) { try { state = JSON.parse(row.payload); } catch (e) { state = null; } }

  json(res, 200, {
    ok: true,
    state,
    rev: row ? Number(row.rev) || rev : rev,
    updatedAt: row ? Number(row.updated_at) || t : t,
    deviceListen,
    listen: aggregateListen(user.id)
  });
}

/* ————————————————————————— 公开曲库 ————————————————————————— */
function apiSongsList(req, res) {
  const rows = db.prepare('SELECT * FROM songs WHERE is_public = 1 ORDER BY created_at DESC').all();
  json(res, 200, { ok: true, songs: rows.map(songOut) });
}

/* 第三方歌单导入：服务端只负责把链接/JSON 归一为曲目题录，播放地址仍由前端用 QQ 桥换 */
async function apiPlaylistImport(req, res) {
  const body = await readBody(req, MAX_JSON);
  const inline = Array.isArray(body.tracks) ? body.tracks : null;
  const rawUrl = String(body.url || '').trim();

  if (inline && inline.length) {
    return json(res, 200, { ok: true, name: String(body.name || '导入歌单'), tracks: inline.slice(0, 500) });
  }
  if (!rawUrl) throw new HttpError(400, 'BAD_REQUEST', '缺少歌单链接或曲目');

  /* QQ 歌单/分享链接交给 3300 桥解析；桥没启动时给出可读错误 */
  try {
    const target = QQ_API_BASE + '/playlist/detail?url=' + encodeURIComponent(rawUrl);
    const r = await fetch(target, { headers: { 'Accept': 'application/json' } });
    if (!r.ok) throw new Error('QQ 桥返回 ' + r.status);
    const data = await r.json();
    const tracks = Array.isArray(data.tracks) ? data.tracks : (data.data && data.data.tracks) || [];
    if (!tracks.length) throw new HttpError(422, 'EMPTY_PLAYLIST', '歌单没有解析出曲目');
    return json(res, 200, { ok: true, name: String(body.name || data.name || '导入歌单'), tracks: tracks.slice(0, 500) });
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(502, 'QQ_BRIDGE_OFFLINE', 'QQ 音乐桥未运行，无法解析这个歌单链接');
  }
}

/* ————————————————————————— 管理员 ————————————————————————— */
function apiAdminOverview(req, res) {
  requireAdmin(req);
  const stats = db.prepare(`SELECT
      COUNT(*) AS totalUsers,
      SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS activeUsers,
      SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pendingUsers
    FROM users`).get();
  const totalSongs = db.prepare('SELECT COUNT(*) AS n FROM songs').get().n;
  const songs = db.prepare('SELECT * FROM songs ORDER BY created_at DESC').all().map(songOut);
  const users = db.prepare(`SELECT ${PUBLIC_USER_COLS}, last_login FROM users ORDER BY created_at ASC`).all()
    .map((u) => Object.assign(publicUser(u), { lastLogin: u.last_login || null }));

  json(res, 200, {
    ok: true,
    stats: {
      totalUsers: Number(stats.totalUsers) || 0,
      activeUsers: Number(stats.activeUsers) || 0,
      pendingUsers: Number(stats.pendingUsers) || 0,
      totalSongs: Number(totalSongs) || 0
    },
    smtp: publicSmtp(),
    songs,
    users
  });
}

async function apiAdminCreateSong(req, res) {
  const admin = requireAdmin(req);
  const body = await readBody(req, MAX_JSON);
  const title = String(body.title || '').trim();
  if (!title) throw new HttpError(400, 'BAD_TITLE', '请先填写歌曲标题');

  const id = 'srv_' + crypto.randomBytes(8).toString('hex');
  let streamUrl = String(body.streamUrl || '').trim();

  /* 音频以 dataURL 上传：落盘到 database/media，再过 /media/* 静态对外 */
  if (body.audio && body.audio.dataUrl) {
    const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(String(body.audio.dataUrl));
    if (!m) throw new HttpError(400, 'BAD_AUDIO', '音频数据格式不正确');
    const buf = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]), 'binary');
    if (buf.length > 42 * 1024 * 1024) throw new HttpError(413, 'AUDIO_TOO_LARGE', '音频超过 42 MB');
    const nameHint = String(body.audio.name || '').trim();
    let ext = path.extname(nameHint).toLowerCase();
    if (!ext) {
      const type = String(body.audio.type || m[1] || '');
      ext = type.includes('mpeg') || type.includes('mp3') ? '.mp3'
        : type.includes('mp4') || type.includes('m4a') || type.includes('aac') ? '.m4a'
        : type.includes('wav') ? '.wav'
        : type.includes('flac') ? '.flac'
        : '.mp3';
    }
    if (!/^\.[a-z0-9]{1,5}$/.test(ext)) ext = '.mp3';
    const fileName = id + ext;
    await fsp.writeFile(path.join(MEDIA_DIR, fileName), buf);
    streamUrl = '/media/' + encodeURIComponent(fileName);
  }

  const tags = Array.isArray(body.tags) ? body.tags : String(body.tags || '').split(/[,，]/);
  const lyrics = Array.isArray(body.lyrics) ? body.lyrics : String(body.lyrics || '').split(/\r?\n/);

  db.prepare(`INSERT INTO songs
      (id, title, artist, album, emotion, mood, duration, bpm, song_key, mode, energy, seed,
       tags, lyrics, intro, stream_url, cover_url, source, uploaded_by, created_at, is_public)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)`)
    .run(id, title,
      String(body.artist || '').trim() || '未知声部',
      String(body.album || '').trim(),
      ['warm', 'cool', 'passion'].includes(body.emotion) ? body.emotion : 'warm',
      String(body.mood || '').trim() || '温暖',
      Math.max(20, Number(body.duration) || 200),
      Math.max(30, Number(body.bpm) || 70),
      Number(body.key) || 57,
      String(body.mode || 'major'),
      Number(body.energy) || 0.55,
      Number(body.seed) || Math.floor(Math.random() * 900) + 100,
      JSON.stringify(tags.map((x) => String(x).trim()).filter(Boolean).slice(0, 8)),
      JSON.stringify(lyrics.map((x) => String(x).trim()).filter(Boolean).slice(0, 80)),
      String(body.intro || '').trim(),
      streamUrl, String(body.coverUrl || '').trim(), 'admin', admin.id, now());

  json(res, 200, { ok: true, song: songOut(db.prepare('SELECT * FROM songs WHERE id = ?').get(id)) });
}

async function apiAdminDeleteSong(req, res, id) {
  requireAdmin(req);
  const row = db.prepare('SELECT id, stream_url FROM songs WHERE id = ?').get(id);
  if (!row) throw new HttpError(404, 'NO_SONG', '歌曲不存在');
  db.prepare('DELETE FROM songs WHERE id = ?').run(id);
  /* 只删自己管理的本地音频，外链不动 */
  if (row.stream_url && row.stream_url.startsWith('/media/')) {
    const name = decodeURIComponent(row.stream_url.slice('/media/'.length));
    const file = path.join(MEDIA_DIR, path.basename(name));
    fsp.unlink(file).catch(() => { });
  }
  json(res, 200, { ok: true, id });
}

function apiAdminSmtpGet(req, res) {
  requireAdmin(req);
  json(res, 200, { ok: true, smtp: publicSmtp() });
}

async function apiAdminSmtpSave(req, res) {
  requireAdmin(req);
  const body = await readBody(req);
  if (body.host != null) setSetting(SMTP_KEYS.host, String(body.host).trim());
  if (body.port != null) setSetting(SMTP_KEYS.port, Math.min(65535, Math.max(1, Number(body.port) || 465)));
  if (body.user != null) setSetting(SMTP_KEYS.user, String(body.user).trim());
  if (body.pass) setSetting(SMTP_KEYS.pass, String(body.pass).trim());
  if (body.fromName != null) setSetting(SMTP_KEYS.fromName, String(body.fromName).trim() || '声迹 AuraMemo');
  if (body.expireHours != null) setSetting(SMTP_KEYS.expireHours, Math.min(720, Math.max(1, Number(body.expireHours) || 24)));
  if (body.secure != null) setSetting(SMTP_KEYS.secure, body.secure ? 'true' : 'false');
  if (body.starttls != null) setSetting(SMTP_KEYS.starttls, body.starttls ? 'true' : 'false');
  json(res, 200, { ok: true, smtp: publicSmtp() });
}

async function apiAdminSmtpTest(req, res) {
  const admin = requireAdmin(req);
  const cfg = smtpConfig();
  const transport = await mailer(cfg);
  if (!transport) throw new HttpError(400, 'SMTP_NOT_READY', 'SMTP 还没配置完整（需要主机、端口、发件邮箱与授权码）');
  try {
    await transport.sendMail({
      from: `"${cfg.fromName}" <${cfg.user}>`,
      to: admin.email,
      subject: '声迹 AuraMemo · SMTP 测试',
      text: '如果你收到这封邮件，说明 SMTP 已配置正确，注册激活邮件可以正常发出。'
    });
  } catch (e) {
    throw new HttpError(502, 'SMTP_SEND_FAILED', e.message || '发送失败');
  }
  json(res, 200, { ok: true, mailSent: true, to: admin.email });
}

/* ————————————————————————— QQ 音乐桥 ————————————————————————— */
let qqBridge = null;
try {
  qqBridge = (await import('./qq-login-bridge.mjs')).default;
  qqBridge.watch();
} catch (e) {
  console.warn('[auramemo] QQ 登录桥未加载：' + (e.message || e));
}

async function apiQqLogin(req, res, action) {
  if (!qqBridge) throw new HttpError(503, 'QQ_BRIDGE_MISSING', 'QQ 登录桥模块缺失');
  const status = qqBridge.status ? qqBridge.status() : null;
  const admin = currentUser(req);
  if (action === 'status') {
    const st = await status;
    return json(res, 200, Object.assign({ ok: true }, st, { canManage: !!(admin && admin.role === 'admin') }));
  }
  if (!admin || admin.role !== 'admin') {
    throw new HttpError(403, 'FORBIDDEN', 'QQ 音乐由管理员统一接入');
  }
  if (action === 'open') {
    const st = await qqBridge.open();
    return json(res, 200, Object.assign({ ok: true }, st, { canManage: true }));
  }
  if (action === 'sync') {
    const st = await qqBridge.sync();
    return json(res, 200, Object.assign({ ok: true }, st, { canManage: true }));
  }
  throw new HttpError(404, 'NOT_FOUND', '未知操作');
}

/* /api/qq/api/* → 3300 的 QQMusicApi（Cookie 由登录桥维护在服务端） */
function proxyQqApi(req, res, pathname, url) {
  const rest = pathname.replace(/^\/api\/qq\/api/, '') || '/';
  const target = new URL(QQ_API_BASE + rest + (url.search || ''));
  const headers = Object.assign({}, req.headers);
  delete headers.host;
  delete headers.cookie;
  delete headers.connection;

  const up = http.request({
    protocol: target.protocol === 'https:' ? 'https:' : 'http:',
    hostname: target.hostname,
    port: target.port,
    path: target.pathname + target.search,
    method: req.method,
    headers
  }, (upRes) => {
    const out = Object.assign({}, upRes.headers);
    delete out['transfer-encoding'];
    res.writeHead(upRes.statusCode || 502, out);
    upRes.pipe(res);
  });
  up.setTimeout(20000, () => up.destroy(new Error('QQ 桥超时')));
  up.on('error', (e) => {
    if (res.headersSent) return res.end();
    json(res, 502, { ok: false, code: 'QQ_API_OFFLINE', message: 'QQ 音乐桥（3300）未运行：' + (e.message || '') });
  });
  req.pipe(up);
}

/* /api/audio/qq?url=&mid= → 同源代理 QQ CDN 音频，透传 Range，避免跨域与 code 4
   vkey 只有十几分钟寿命，过期后源站一律回 403；带 mid 时自动向 3300 换新地址重试一次。 */
const QQ_AUDIO_HEADERS = {
  'Accept': '*/*',
  'Accept-Language': 'zh-CN,zh;q=0.9',
  'Accept-Encoding': 'identity', /* 音频按原始字节转发，禁止压缩 */
  'Referer': 'https://y.qq.com/',
  'Origin': 'https://y.qq.com'
};
const QQ_AUDIO_EXPIRED = new Set([401, 403, 404, 410]);
const QQ_AUDIO_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function audioFetch(target, range, ua, signal) {
  const headers = Object.assign({}, QQ_AUDIO_HEADERS, { 'User-Agent': ua || QQ_AUDIO_UA });
  if (range) headers['Range'] = range;
  return fetch(target, { headers, redirect: 'follow', signal });
}

async function resolveFreshAudio(mid) {
  const id = String(mid || '').trim();
  if (!/^[0-9A-Za-z]{8,20}$/.test(id)) return { url: '', reason: 'bad-mid' };
  let api;
  try { api = new URL('/song/url', QQ_API_BASE); } catch (e) { return { url: '', reason: 'bad-base' }; }
  api.searchParams.set('id', id);
  api.searchParams.set('type', '128');
  /* 带 _t 让 3300 绕过 song/url 的分钟级缓存，否则拿到的是同一条失效 vkey */
  api.searchParams.set('_t', String(Date.now()));
  try {
    const r = await fetch(api, { headers: { 'Accept': 'application/json' }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return { url: '', reason: 'api-' + r.status };
    const data = await r.json();
    const fresh = String((data && data.data) || '').trim();
    if (!fresh) return { url: '', reason: 'no-purl' };
    if (!/^https?:\/\//i.test(fresh)) return { url: '', reason: 'no-purl' };
    if (!/(^|\.)qq\.com$/i.test(new URL(fresh).hostname)) return { url: '', reason: 'bad-host' };
    return { url: fresh, reason: '' };
  } catch (e) {
    return { url: '', reason: 'api-error' };
  }
}

async function proxyQqAudio(req, res, url) {
  const raw = String(url.searchParams.get('url') || '').trim();
  if (!raw) throw new HttpError(400, 'BAD_REQUEST', '缺少 url');
  let parsed;
  try { parsed = new URL(raw); } catch (e) { throw new HttpError(400, 'BAD_URL', 'url 不合法'); }
  if (!/^https?:$/.test(parsed.protocol)) throw new HttpError(400, 'BAD_URL', '只代理 http(s) 音频');
  if (!/(^|\.)qq\.com$/i.test(parsed.hostname)) throw new HttpError(403, 'FORBIDDEN_HOST', '只允许代理 QQ 域名');

  const range = req.headers.range || '';
  const ua = req.headers['user-agent'] || QQ_AUDIO_UA;
  let target = parsed.toString();

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 25000);
  let upstream;
  let freshResult = null;
  try {
    upstream = await audioFetch(target, range, ua, ctl.signal);
    if (QQ_AUDIO_EXPIRED.has(upstream.status)) {
      const mid = String(url.searchParams.get('mid') || '').trim();
      freshResult = await resolveFreshAudio(mid);
      if (freshResult.url && freshResult.url !== target) {
        try { if (upstream.body) await upstream.body.cancel(); } catch (e) { }
        console.warn('[auramemo] 音频地址失效(' + upstream.status + ')，已按 mid=' + mid + ' 重新解析');
        target = freshResult.url;
        upstream = await audioFetch(target, range, ua, ctl.signal);
      }
    }
  } catch (e) {
    clearTimeout(timer);
    throw new HttpError(502, 'AUDIO_FETCH_FAILED', '音频拉取失败：' + (e.message || ''));
  }
  clearTimeout(timer);

  if (!upstream.ok) {
    const host = (() => { try { return new URL(target).hostname; } catch (e) { return 'unknown'; } })();
    if (QQ_AUDIO_EXPIRED.has(upstream.status)) {
      /* 地址过期/无版权：明确告知前端去重新解析，不要当服务器故障 */
      try { if (upstream.body) await upstream.body.cancel(); } catch (e) { }
      const noRights = !!(freshResult && freshResult.reason === 'no-purl');
      console.warn('[auramemo] 音频源拒绝 ' + upstream.status + ' ' + host +
        (noRights ? '（重新解析后仍无可用地址：无版权或需要会员）' : '（播放地址已过期）'));
      if (noRights) throw new HttpError(403, 'AUDIO_NO_RIGHTS', '该曲目暂时不可播放（可能无版权或需要会员）');
      throw new HttpError(403, 'AUDIO_EXPIRED', '播放地址已过期，请重新获取');
    }
    throw new HttpError(upstream.status === 416 ? 416 : 502, 'AUDIO_UPSTREAM',
      '音频源返回 ' + upstream.status);
  }
  const out = {
    'Content-Type': upstream.headers.get('content-type') || 'audio/mpeg',
    'Accept-Ranges': 'bytes',
    'Vary': 'Range',
    'Cache-Control': 'public, max-age=600'
  };
  const len = upstream.headers.get('content-length');
  if (len) out['Content-Length'] = len;
  const cr = upstream.headers.get('content-range');
  if (cr) out['Content-Range'] = cr;
  res.writeHead(upstream.status, out);

  if (!upstream.body) return res.end();
  const reader = upstream.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!res.write(Buffer.from(value))) {
        await new Promise((r) => res.once('drain', r));
      }
    }
  } catch (e) {
    /* 客户端拖进度会主动断流，属正常现象 */
  } finally {
    res.end();
  }
}

/* ————————————————————————— 路由 ————————————————————————— */
async function routeApi(req, res, pathname, url) {
  const m = req.method || 'GET';

  if (pathname === '/api/health') {
    return json(res, 200, { ok: true, version: VERSION, now: now(), uptime: Math.round(process.uptime()) });
  }
  if (pathname === '/api/config') {
    const cfg = smtpConfig();
    return json(res, 200, { ok: true, smtp: { configured: cfg.configured }, qq: { apiBase: QQ_API_BASE } });
  }

  if (pathname === '/api/auth/register' && m === 'POST') return apiAuthRegister(req, res);
  if (pathname === '/api/auth/login' && m === 'POST') return apiAuthLogin(req, res);
  if (pathname === '/api/auth/logout' && m === 'POST') return apiAuthLogout(req, res);
  if (pathname === '/api/auth/me' && m === 'GET') return apiAuthMe(req, res);
  if (pathname === '/api/auth/me' && (m === 'PATCH' || m === 'POST')) return apiAuthPatch(req, res);
  if (pathname === '/api/auth/resend' && m === 'POST') return apiAuthResend(req, res);
  if (pathname === '/api/auth/activate' && m === 'GET') return apiAuthActivate(req, res, url);

  if (pathname === '/api/library' && m === 'GET') return apiLibraryGet(req, res, url);
  if (pathname === '/api/library' && m === 'PUT') return apiLibraryPut(req, res);

  if (pathname === '/api/state' && m === 'GET') return apiStateGet(req, res, url);
  if (pathname === '/api/state' && m === 'PUT') return apiStatePut(req, res, url);

  if (pathname === '/api/songs' && m === 'GET') return apiSongsList(req, res);
  if (pathname === '/api/playlists/import' && m === 'POST') return apiPlaylistImport(req, res);

  if (pathname === '/api/admin/overview' && m === 'GET') return apiAdminOverview(req, res);
  if (pathname === '/api/admin/songs' && m === 'GET') {
    requireAdmin(req);
    return json(res, 200, { ok: true, songs: db.prepare('SELECT * FROM songs ORDER BY created_at DESC').all().map(songOut) });
  }
  if (pathname === '/api/admin/songs' && m === 'POST') return apiAdminCreateSong(req, res);
  if (pathname.startsWith('/api/admin/songs/') && m === 'DELETE') {
    return apiAdminDeleteSong(req, res, decodeURIComponent(pathname.slice('/api/admin/songs/'.length)));
  }
  if (pathname === '/api/admin/smtp' && m === 'GET') return apiAdminSmtpGet(req, res);
  if (pathname === '/api/admin/smtp' && m === 'POST') return apiAdminSmtpSave(req, res);
  if (pathname === '/api/admin/smtp/test' && m === 'POST') return apiAdminSmtpTest(req, res);

  if (pathname.startsWith('/api/qq/login/')) {
    return apiQqLogin(req, res, pathname.slice('/api/qq/login/'.length));
  }
  if (pathname.startsWith('/api/qq/api')) return proxyQqApi(req, res, pathname, url);

  if (pathname === '/api/audio/qq' && (m === 'GET' || m === 'HEAD')) return proxyQqAudio(req, res, url);

  throw new HttpError(404, 'NOT_FOUND', '接口不存在：' + pathname);
}

const server = http.createServer(async (req, res) => {
  const started = Date.now();
  let url;
  try { url = new URL(req.url || '/', 'http://' + (req.headers.host || '127.0.0.1')); }
  catch (e) { return json(res, 400, { ok: false, code: 'BAD_URL', message: '地址不合法' }); }
  const pathname = url.pathname;

  try {
    if (pathname.startsWith('/api/')) {
      await routeApi(req, res, pathname, url);
    } else if (req.method === 'GET' || req.method === 'HEAD') {
      await serveStatic(req, res, pathname);
    } else {
      json(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', message: '不支持的请求方法' });
    }
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    if (status >= 500) console.error('[auramemo] ' + req.method + ' ' + pathname + ' →', e);
    if (!res.headersSent) {
      json(res, status, {
        ok: false,
        code: e.code || 'INTERNAL',
        message: e.message || '服务端错误'
      });
    } else {
      try { res.end(); } catch (err) { }
    }
  } finally {
    if (pathname.startsWith('/api/') && statusWorthLogging(res.statusCode)) {
      const ms = Date.now() - started;
      if (ms > 800) console.log(`[auramemo] ${res.statusCode} ${req.method} ${pathname} ${ms}ms`);
    }
  }
});

function statusWorthLogging(code) { return Number(code) >= 400; }

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  AuraMemo · 声迹  ' + VERSION);
  console.log('  ────────────────────────────────────────');
  console.log('  站点   http://127.0.0.1:' + PORT + '/');
  console.log('  数据   ' + DB_PATH);
  console.log('  媒体   ' + MEDIA_DIR);
  console.log('  QQ桥   ' + QQ_API_BASE + (qqBridge ? '（已加载）' : '（未加载）'));
  console.log('  ────────────────────────────────────────');
  console.log('');
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`[auramemo] 端口 ${PORT} 已被占用：先关掉占用它的进程，或用 $env:PORT=8766 换一个端口。`);
    process.exit(1);
  }
  console.error('[auramemo] 服务启动失败：', e);
  process.exit(1);
});

function shutdown(signal) {
  console.log('\n[auramemo] 收到 ' + signal + '，正在关闭…');
  server.close(() => {
    try { db.close(); } catch (e) { }
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
