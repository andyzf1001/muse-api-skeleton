// muse-api-skeleton: OpenAI-compatible API skeleton, multi-user edition.
// Zero dependencies, Node >= 22 (node:sqlite). Mock driver only: no account
// imported, no login to muse.ai, no real cookies pre-seeded.
//
// Multi-user model:
//   - Registration is invite-only (closed by default). The first admin is
//     bootstrapped with the pre-existing deployment key (MUSE_API_KEY env
//     or ./key.txt), which also becomes the admin's initial call API key so
//     existing clients keep working.
//   - Each user has their own config: model, driver, call API key (stored
//     as SHA-256 hash, resettable, plaintext shown once), and account
//     cookie/session (AES-256-GCM encrypted at rest, write-only, never
//     echoed back, never logged).
//   - /v1/* calls route by Bearer key to that user's config; disabled
//     users are rejected and per-user rate limits apply.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createDriver } from './drivers/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8010);
const HOST = process.env.HOST || '0.0.0.0';
const DEFAULT_MODEL = process.env.MODEL_ID || 'muse-skeleton';
const DB_PATH = process.env.DB_PATH || path.join(here, 'data.db');
const SESSION_TTL_MS = 7 * 24 * 3600 * 1000;
const INVITE_TTL_MS = 7 * 24 * 3600 * 1000;

function loadBootstrapKey() {
  if (process.env.MUSE_API_KEY) return process.env.MUSE_API_KEY.trim();
  try {
    return fs.readFileSync(path.join(here, 'key.txt'), 'utf8').trim();
  } catch {
    return '';
  }
}
const BOOTSTRAP_KEY = loadBootstrapKey();
if (!BOOTSTRAP_KEY) {
  console.error('FATAL: no bootstrap key (set MUSE_API_KEY or create key.txt)');
  process.exit(1);
}

// Master key for encrypting per-user cookie/session. Derived from the
// deployment key so no extra secret file is needed; rotating key.txt
// after users store secrets would make them undecryptable (they are
// write-only placeholders until a real driver exists).
const MASTER_KEY = crypto.createHash('sha256')
  .update('muse-api-skeleton-master:' + (process.env.MASTER_KEY || BOOTSTRAP_KEY))
  .digest();

function encryptSecret(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', MASTER_KEY, iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), enc].map((b) => b.toString('base64')).join(':');
}
function decryptSecret(stored) {
  if (!stored) return '';
  try {
    const [iv, tag, enc] = stored.split(':').map((s) => Buffer.from(s, 'base64'));
    const decipher = crypto.createDecipheriv('aes-256-gcm', MASTER_KEY, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt:${salt.toString('hex')}:${hash.toString('hex')}`;
}
function verifyPassword(password, stored) {
  try {
    const [, saltHex, hashHex] = stored.split(':');
    const expected = Buffer.from(hashHex, 'hex');
    const given = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), 64);
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
  } catch {
    return false;
  }
}
function timingEqualStr(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

// ---------- database ----------
const db = new DatabaseSync(DB_PATH);
try { fs.chmodSync(DB_PATH, 0o600); } catch {}
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user',
  disabled INTEGER NOT NULL DEFAULT 0,
  rate_limit_per_min INTEGER NOT NULL DEFAULT 60,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS user_config (
  user_id INTEGER PRIMARY KEY,
  model TEXT NOT NULL DEFAULT '',
  driver TEXT NOT NULL DEFAULT 'mock',
  api_key_hash TEXT NOT NULL DEFAULT '',
  api_key_prefix TEXT NOT NULL DEFAULT '',
  cookie_enc TEXT NOT NULL DEFAULT '',
  session_enc TEXT NOT NULL DEFAULT '',
  calls INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS invites (
  code_hash TEXT PRIMARY KEY,
  created_by INTEGER NOT NULL,
  used_by INTEGER,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
`);

const q = {
  userCount: db.prepare('SELECT COUNT(*) AS n FROM users'),
  userByName: db.prepare('SELECT * FROM users WHERE username = ?'),
  userById: db.prepare('SELECT * FROM users WHERE id = ?'),
  insertUser: db.prepare(
    'INSERT INTO users (username, password_hash, role, created_at) VALUES (?, ?, ?, ?)'),
  insertConfig: db.prepare(
    'INSERT INTO user_config (user_id, model, driver, api_key_hash, api_key_prefix, updated_at) VALUES (?, ?, ?, ?, ?, ?)'),
  configByUser: db.prepare('SELECT * FROM user_config WHERE user_id = ?'),
  configByKeyHash: db.prepare(
    `SELECT u.*, c.model AS cfg_model, c.driver AS cfg_driver,
            c.cookie_enc, c.session_enc, c.calls
     FROM user_config c JOIN users u ON u.id = c.user_id
     WHERE c.api_key_hash = ?`),
  insertSession: db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)'),
  sessionUser: db.prepare(
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ?`),
  deleteSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
  deleteUserSessions: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
  insertInvite: db.prepare(
    'INSERT INTO invites (code_hash, created_by, expires_at, created_at) VALUES (?, ?, ?, ?)'),
  inviteByHash: db.prepare('SELECT * FROM invites WHERE code_hash = ?'),
  useInvite: db.prepare('UPDATE invites SET used_by = ? WHERE code_hash = ?'),
  listInvites: db.prepare(
    `SELECT i.expires_at, i.created_at, i.used_by, u.username AS used_by_name
     FROM invites i LEFT JOIN users u ON u.id = i.used_by ORDER BY i.created_at DESC LIMIT 50`),
  listUsers: db.prepare(
    `SELECT u.id, u.username, u.role, u.disabled, u.rate_limit_per_min, u.created_at,
            c.model, c.driver, c.api_key_prefix, c.calls,
            (c.cookie_enc != '' OR c.session_enc != '') AS account_configured
     FROM users u LEFT JOIN user_config c ON c.user_id = u.id ORDER BY u.id`),
  setDisabled: db.prepare('UPDATE users SET disabled = ? WHERE id = ?'),
  setRateLimit: db.prepare('UPDATE users SET rate_limit_per_min = ? WHERE id = ?'),
  setPassword: db.prepare('UPDATE users SET password_hash = ? WHERE id = ?'),
  incCalls: db.prepare('UPDATE user_config SET calls = calls + 1 WHERE user_id = ?'),
  totalCalls: db.prepare('SELECT COALESCE(SUM(calls), 0) AS n FROM user_config'),
};

function newCallKey() {
  return 'sk-muse-' + crypto.randomBytes(24).toString('hex');
}
function createUser(username, password, role, initialKey) {
  const info = q.insertUser.run(username, hashPassword(password), role, Date.now());
  const userId = Number(info.lastInsertRowid);
  const key = initialKey || newCallKey();
  q.insertConfig.run(userId, DEFAULT_MODEL, 'mock', sha256(key), key.slice(0, 12), Date.now());
  return { userId, key };
}
function publicUser(u) {
  return { id: u.id, username: u.username, role: u.role, disabled: Boolean(u.disabled) };
}
function configSummary(userId) {
  const c = q.configByUser.get(userId);
  return {
    model: c?.model || DEFAULT_MODEL,
    driver: c?.driver || 'mock',
    apiKeyPrefix: c?.api_key_prefix || '',
    accountConfigured: Boolean(c && (c.cookie_enc || c.session_enc)),
    calls: c?.calls || 0,
  };
}

// Legacy single-user config.json migration, applied to the admin account
// at bootstrap time if the old file is still around.
function migrateLegacyConfig(adminId) {
  const legacyPath = path.join(here, 'config.json');
  let legacy;
  try { legacy = JSON.parse(fs.readFileSync(legacyPath, 'utf8')); } catch { return; }
  const sets = [];
  const vals = [];
  if (legacy.model) { sets.push('model = ?'); vals.push(String(legacy.model)); }
  if (legacy.driver === 'mock' || legacy.driver === 'browser') {
    sets.push('driver = ?'); vals.push(legacy.driver);
  }
  if (legacy.accountCookie) { sets.push('cookie_enc = ?'); vals.push(encryptSecret(String(legacy.accountCookie))); }
  if (legacy.accountSession) { sets.push('session_enc = ?'); vals.push(encryptSecret(String(legacy.accountSession))); }
  if (sets.length) {
    db.prepare(`UPDATE user_config SET ${sets.join(', ')}, updated_at = ? WHERE user_id = ?`)
      .run(...vals, Date.now(), adminId);
  }
  try { fs.renameSync(legacyPath, legacyPath + '.migrated'); } catch {}
}

// ---------- http helpers ----------
function sendJson(res, status, obj, extraHeaders = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}
function apiError(res, status, message, type = 'invalid_request_error') {
  sendJson(res, status, { error: { message, type, code: status } });
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 1024 * 1024) reject(new Error('body too large'));
      else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
async function readJson(req) {
  try { return JSON.parse(await readBody(req)); } catch { return null; }
}
function sessionFromReq(req) {
  const cookie = req.headers.cookie || '';
  const m = cookie.match(/(?:^|;\s*)session_token=([0-9a-f]+)/);
  if (!m) return null;
  const user = q.sessionUser.get(sha256(m[1]), Date.now());
  if (!user || user.disabled) return null;
  return user;
}
function startSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  q.insertSession.run(sha256(token), userId, Date.now() + SESSION_TTL_MS);
  return {
    'set-cookie': `session_token=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL_MS / 1000}`,
  };
}
const USERNAME_RE = /^[A-Za-z0-9_.-]{3,32}$/;

// Per-user rate limiting, in-memory sliding window (per minute).
const rateHits = new Map();
function rateLimited(user) {
  const limit = user.rate_limit_per_min;
  if (!limit || limit <= 0) return false;
  const now = Date.now();
  const hits = (rateHits.get(user.id) || []).filter((t) => now - t < 60000);
  if (hits.length >= limit) { rateHits.set(user.id, hits); return true; }
  hits.push(now);
  rateHits.set(user.id, hits);
  return false;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/health')) {
      return sendJson(res, 200, {
        ok: true,
        service: 'muse-api-skeleton',
        multiUser: true,
        note: '骨架测试版，未导号',
        driver: 'mock',
        ready: true,
      });
    }

    if (url.pathname === '/admin' || url.pathname === '/admin/') {
      const html = fs.readFileSync(path.join(here, 'admin.html'), 'utf8');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(html);
    }

    if (url.pathname === '/chat' || url.pathname === '/chat/') {
      const html = fs.readFileSync(path.join(here, 'chat.html'), 'utf8');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(html);
    }

    if (url.pathname.startsWith('/admin/api/')) {
      const p = url.pathname;

      if (req.method === 'GET' && p === '/admin/api/bootstrap-status') {
        return sendJson(res, 200, { needsBootstrap: q.userCount.get().n === 0 });
      }

      // First admin: only while no users exist, gated by the deployment key.
      if (req.method === 'POST' && p === '/admin/api/bootstrap') {
        if (q.userCount.get().n > 0) return apiError(res, 409, 'already initialized');
        const payload = await readJson(req);
        if (!payload) return apiError(res, 400, 'invalid JSON body');
        if (!timingEqualStr(String(payload.key || '').replace(/\s+/g, ''), BOOTSTRAP_KEY)) {
          return apiError(res, 401, 'invalid bootstrap key', 'authentication_error');
        }
        const username = String(payload.username || '').trim();
        const password = String(payload.password || '');
        if (!USERNAME_RE.test(username)) return apiError(res, 400, '用户名需 3-32 位字母/数字/._-');
        if (password.length < 8) return apiError(res, 400, '密码至少 8 位');
        const { userId } = createUser(username, password, 'admin', BOOTSTRAP_KEY);
        migrateLegacyConfig(userId);
        return sendJson(res, 200,
          { ok: true, user: publicUser(q.userById.get(userId)) },
          startSession(res, userId));
      }

      // Invite-only registration; closed without a valid invite code.
      if (req.method === 'POST' && p === '/admin/api/register') {
        const payload = await readJson(req);
        if (!payload) return apiError(res, 400, 'invalid JSON body');
        const username = String(payload.username || '').trim();
        const password = String(payload.password || '');
        const inviteCode = String(payload.invite || '').trim();
        if (!inviteCode) return apiError(res, 403, '注册未开放，需要邀请码', 'registration_closed');
        const invite = q.inviteByHash.get(sha256(inviteCode));
        if (!invite || invite.used_by || invite.expires_at < Date.now()) {
          return apiError(res, 403, '邀请码无效或已过期', 'registration_closed');
        }
        if (!USERNAME_RE.test(username)) return apiError(res, 400, '用户名需 3-32 位字母/数字/._-');
        if (password.length < 8) return apiError(res, 400, '密码至少 8 位');
        if (q.userByName.get(username)) return apiError(res, 409, '用户名已存在');
        const { userId, key } = createUser(username, password, 'user');
        q.useInvite.run(userId, sha256(inviteCode));
        return sendJson(res, 200,
          { ok: true, user: publicUser(q.userById.get(userId)), apiKey: key },
          startSession(res, userId));
      }

      if (req.method === 'POST' && p === '/admin/api/login') {
        const payload = await readJson(req);
        if (!payload) return apiError(res, 400, 'invalid JSON body');
        const user = q.userByName.get(String(payload.username || '').trim());
        if (!user || !verifyPassword(String(payload.password || ''), user.password_hash)) {
          return apiError(res, 401, '用户名或密码错误', 'authentication_error');
        }
        if (user.disabled) return apiError(res, 403, '账号已被禁用', 'account_disabled');
        return sendJson(res, 200, { ok: true, user: publicUser(user) }, startSession(res, user.id));
      }

      const me = sessionFromReq(req);
      if (!me) return apiError(res, 401, 'login required', 'authentication_error');

      if (req.method === 'POST' && p === '/admin/api/logout') {
        const m = (req.headers.cookie || '').match(/(?:^|;\s*)session_token=([0-9a-f]+)/);
        if (m) q.deleteSession.run(sha256(m[1]));
        return sendJson(res, 200, { ok: true }, {
          'set-cookie': 'session_token=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0',
        });
      }

      if (req.method === 'GET' && p === '/admin/api/me') {
        return sendJson(res, 200, {
          ok: true, user: publicUser(me), config: configSummary(me.id),
          rateLimitPerMin: me.rate_limit_per_min,
        });
      }

      if (req.method === 'POST' && p === '/admin/api/me/config') {
        const payload = await readJson(req);
        if (!payload) return apiError(res, 400, 'invalid JSON body');
        const sets = [];
        const vals = [];
        if (typeof payload.model === 'string' && payload.model.trim()) {
          sets.push('model = ?'); vals.push(payload.model.trim().slice(0, 100));
        }
        if (payload.driver === 'mock' || payload.driver === 'browser') {
          sets.push('driver = ?'); vals.push(payload.driver);
        }
        if (payload.clearAccount) {
          sets.push("cookie_enc = ''", "session_enc = ''");
        } else {
          if (typeof payload.accountCookie === 'string' && payload.accountCookie) {
            sets.push('cookie_enc = ?'); vals.push(encryptSecret(payload.accountCookie));
          }
          if (typeof payload.accountSession === 'string' && payload.accountSession) {
            sets.push('session_enc = ?'); vals.push(encryptSecret(payload.accountSession));
          }
        }
        if (sets.length) {
          db.prepare(`UPDATE user_config SET ${sets.join(', ')}, updated_at = ? WHERE user_id = ?`)
            .run(...vals, Date.now(), me.id);
        }
        return sendJson(res, 200, { ok: true, config: configSummary(me.id) });
      }

      if (req.method === 'POST' && p === '/admin/api/me/reset-key') {
        const key = newCallKey();
        db.prepare('UPDATE user_config SET api_key_hash = ?, api_key_prefix = ?, updated_at = ? WHERE user_id = ?')
          .run(sha256(key), key.slice(0, 12), Date.now(), me.id);
        return sendJson(res, 200, { ok: true, apiKey: key });
      }

      if (req.method === 'POST' && p === '/admin/api/me/password') {
        const payload = await readJson(req);
        if (!payload) return apiError(res, 400, 'invalid JSON body');
        if (!verifyPassword(String(payload.oldPassword || ''), me.password_hash)) {
          return apiError(res, 401, '原密码错误', 'authentication_error');
        }
        const next = String(payload.newPassword || '');
        if (next.length < 8) return apiError(res, 400, '新密码至少 8 位');
        q.setPassword.run(hashPassword(next), me.id);
        q.deleteUserSessions.run(me.id);
        return sendJson(res, 200, { ok: true }, startSession(res, me.id));
      }

      if (req.method === 'POST' && p === '/admin/api/me/test-chat') {
        const payload = await readJson(req);
        const message = String(payload?.message || '你好');
        const cfg = q.configByUser.get(me.id);
        const driver = createDriver(cfg?.driver || 'mock');
        let content = '';
        try {
          for await (const chunk of driver.chat(
            [{ role: 'user', content: message }],
            { user: me.username, accountConfigured: Boolean(cfg && (cfg.cookie_enc || cfg.session_enc)) },
          )) content += chunk;
        } catch (err) {
          return apiError(res, 503, String(err.message || err), 'driver_error');
        }
        return sendJson(res, 200, { ok: true, content });
      }

      // Session-authenticated streaming chat for the /chat page (same SSE
      // chunk shape as /v1/chat/completions, no call key needed).
      if (req.method === 'POST' && p === '/admin/api/me/chat') {
        const payload = await readJson(req);
        if (!payload) return apiError(res, 400, 'invalid JSON body');
        const messages = payload.messages;
        if (!Array.isArray(messages) || messages.length === 0) {
          return apiError(res, 400, 'messages must be a non-empty array');
        }
        if (rateLimited(me)) return apiError(res, 429, 'rate limit exceeded', 'rate_limit_error');
        const cfg = q.configByUser.get(me.id);
        const model = payload.model || cfg?.model || DEFAULT_MODEL;
        const driver = createDriver(cfg?.driver || 'mock');
        const id = 'chatcmpl-' + crypto.randomBytes(12).toString('hex');
        const created = Math.floor(Date.now() / 1000);
        q.incCalls.run(me.id);
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        });
        const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
        send({
          id, object: 'chat.completion.chunk', created, model,
          choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }],
        });
        try {
          for await (const chunk of driver.chat(messages, {
            user: me.username,
            accountConfigured: Boolean(cfg && (cfg.cookie_enc || cfg.session_enc)),
          })) {
            send({
              id, object: 'chat.completion.chunk', created, model,
              choices: [{ index: 0, delta: { content: chunk }, finish_reason: null }],
            });
          }
        } catch (err) {
          send({ error: { message: String(err.message || err), type: 'driver_error' } });
        }
        send({
          id, object: 'chat.completion.chunk', created, model,
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        });
        res.write('data: [DONE]\n\n');
        return res.end();
      }

      // ----- admin only -----
      if (p.startsWith('/admin/api/admin/')) {
        if (me.role !== 'admin') return apiError(res, 403, 'admin only', 'forbidden');

        if (req.method === 'GET' && p === '/admin/api/admin/status') {
          return sendJson(res, 200, {
            ok: true, service: 'muse-api-skeleton', port: PORT,
            users: q.userCount.get().n, totalCalls: q.totalCalls.get().n,
            note: '骨架测试版，未导号',
          });
        }
        if (req.method === 'GET' && p === '/admin/api/admin/users') {
          const users = q.listUsers.all().map((u) => ({
            id: u.id, username: u.username, role: u.role,
            disabled: Boolean(u.disabled), rateLimitPerMin: u.rate_limit_per_min,
            createdAt: u.created_at, model: u.model || DEFAULT_MODEL,
            driver: u.driver || 'mock', apiKeyPrefix: u.api_key_prefix || '',
            calls: u.calls || 0, accountConfigured: Boolean(u.account_configured),
          }));
          return sendJson(res, 200, { ok: true, users });
        }
        const userAction = p.match(/^\/admin\/api\/admin\/users\/(\d+)\/(disable|rate-limit)$/);
        if (req.method === 'POST' && userAction) {
          const target = q.userById.get(Number(userAction[1]));
          if (!target) return apiError(res, 404, 'user not found');
          const payload = await readJson(req);
          if (!payload) return apiError(res, 400, 'invalid JSON body');
          if (userAction[2] === 'disable') {
            if (target.id === me.id) return apiError(res, 400, '不能禁用自己');
            q.setDisabled.run(payload.disabled ? 1 : 0, target.id);
            if (payload.disabled) q.deleteUserSessions.run(target.id);
          } else {
            const perMin = Number(payload.perMin);
            if (!Number.isInteger(perMin) || perMin < 0 || perMin > 100000) {
              return apiError(res, 400, 'perMin 需为 0-100000 整数（0=不限）');
            }
            q.setRateLimit.run(perMin, target.id);
          }
          return sendJson(res, 200, { ok: true });
        }
        if (req.method === 'POST' && p === '/admin/api/admin/invites') {
          const code = 'inv-' + crypto.randomBytes(12).toString('hex');
          const expiresAt = Date.now() + INVITE_TTL_MS;
          q.insertInvite.run(sha256(code), me.id, expiresAt, Date.now());
          return sendJson(res, 200, { ok: true, invite: code, expiresAt });
        }
        if (req.method === 'GET' && p === '/admin/api/admin/invites') {
          const invites = q.listInvites.all().map((i) => ({
            createdAt: i.created_at, expiresAt: i.expires_at,
            usedBy: i.used_by_name || null,
            expired: i.expires_at < Date.now(),
          }));
          return sendJson(res, 200, { ok: true, invites });
        }
        return apiError(res, 404, 'not found');
      }

      return apiError(res, 404, 'not found');
    }

    // ----- OpenAI-compatible API, routed per user by Bearer key -----
    if (!url.pathname.startsWith('/v1/')) return apiError(res, 404, 'not found');
    const authMatch = (req.headers.authorization || '').match(/^Bearer\s+(.+)$/i);
    const caller = authMatch ? q.configByKeyHash.get(sha256(authMatch[1].trim())) : null;
    if (!caller) return apiError(res, 401, 'invalid api key', 'authentication_error');
    if (caller.disabled) return apiError(res, 403, 'account disabled', 'account_disabled');
    if (rateLimited(caller)) return apiError(res, 429, 'rate limit exceeded', 'rate_limit_error');

    const userModel = caller.cfg_model || DEFAULT_MODEL;
    const driver = createDriver(caller.cfg_driver || 'mock');
    const driverOpts = {
      user: caller.username,
      accountConfigured: Boolean(caller.cookie_enc || caller.session_enc),
      // Decrypted only in-process for a future real driver; mock ignores it.
      accountCookie: decryptSecret(caller.cookie_enc),
      accountSession: decryptSecret(caller.session_enc),
    };

    if (req.method === 'GET' && url.pathname === '/v1/models') {
      return sendJson(res, 200, {
        object: 'list',
        data: [{ id: userModel, object: 'model', created: 0, owned_by: 'muse-api-skeleton' }],
      });
    }

    if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
      const payload = await readJson(req);
      if (!payload) return apiError(res, 400, 'invalid JSON body');
      const messages = payload.messages;
      if (!Array.isArray(messages) || messages.length === 0) {
        return apiError(res, 400, 'messages must be a non-empty array');
      }
      const model = payload.model || userModel;
      const id = 'chatcmpl-' + crypto.randomBytes(12).toString('hex');
      const created = Math.floor(Date.now() / 1000);
      q.incCalls.run(caller.id);

      if (payload.stream) {
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        });
        const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
        send({
          id, object: 'chat.completion.chunk', created, model,
          choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }],
        });
        try {
          for await (const chunk of driver.chat(messages, { ...payload, ...driverOpts })) {
            send({
              id, object: 'chat.completion.chunk', created, model,
              choices: [{ index: 0, delta: { content: chunk }, finish_reason: null }],
            });
          }
        } catch (err) {
          send({ error: { message: String(err.message || err), type: 'driver_error' } });
        }
        send({
          id, object: 'chat.completion.chunk', created, model,
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        });
        res.write('data: [DONE]\n\n');
        return res.end();
      }

      let content = '';
      try {
        for await (const chunk of driver.chat(messages, { ...payload, ...driverOpts })) content += chunk;
      } catch (err) {
        return apiError(res, 503, String(err.message || err), 'driver_error');
      }
      return sendJson(res, 200, {
        id, object: 'chat.completion', created, model,
        choices: [
          { index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' },
        ],
        usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      });
    }

    return apiError(res, 404, 'not found');
  } catch (err) {
    console.error(err);
    if (!res.headersSent) apiError(res, 500, 'internal error', 'server_error');
    else res.end();
  }
});

server.listen(PORT, HOST, () => {
  console.log(`muse-api-skeleton listening on ${HOST}:${PORT} multi-user users=${q.userCount.get().n}`);
});
