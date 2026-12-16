// Multi-user smoke test: boots the server on a scratch port with a temp DB.
// Covers bootstrap admin, invite-only registration, per-user isolation
// (config + call key routing), key reset, disable, and rate limiting.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = 18010;
const BOOT_KEY = 'test-bootstrap-key';
const base = `http://127.0.0.1:${PORT}`;
const dbPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'muse-skel-')), 'data.db');
let pass = 0, fail = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' ' + extra : ''}`);
  ok ? pass++ : fail++;
};

const proc = spawn('node', [path.join(here, '..', 'server.mjs')], {
  env: { ...process.env, PORT: String(PORT), MUSE_API_KEY: BOOT_KEY, DB_PATH: dbPath },
  stdio: ['ignore', 'pipe', 'pipe'],
});
proc.stderr.on('data', (d) => process.stderr.write('[server] ' + d));

async function call(method, p, { body, cookie, bearer } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (cookie) headers.cookie = cookie;
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  const r = await fetch(base + p, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let json = {};
  try { json = JSON.parse(text); } catch {}
  const setCookie = r.headers.get('set-cookie') || '';
  const m = setCookie.match(/session_token=([0-9a-f]+)/);
  return { status: r.status, json, text, cookie: m ? `session_token=${m[1]}` : null };
}
const chat = (bearer, content, extra = {}) =>
  call('POST', '/v1/chat/completions', {
    bearer, body: { messages: [{ role: 'user', content }], ...extra },
  });

try {
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(base + '/health')).ok) break; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  const health = await (await fetch(base + '/health')).json();
  check('health multiUser', health.ok === true && health.multiUser === true);

  // Bootstrap gating
  check('needs bootstrap', (await call('GET', '/admin/api/bootstrap-status')).json.needsBootstrap === true);
  check('register closed pre-bootstrap',
    (await call('POST', '/admin/api/register', { body: { username: 'x1user', password: 'password1' } })).status === 403);
  check('bootstrap wrong key 401',
    (await call('POST', '/admin/api/bootstrap', { body: { key: 'wrong', username: 'admin1', password: 'adminpass1' } })).status === 401);
  const boot = await call('POST', '/admin/api/bootstrap',
    { body: { key: BOOT_KEY, username: 'admin1', password: 'adminpass1' } });
  check('bootstrap admin ok', boot.status === 200 && boot.json.user.role === 'admin' && Boolean(boot.cookie));
  const adminCookie = boot.cookie;
  check('bootstrap twice 409',
    (await call('POST', '/admin/api/bootstrap', { body: { key: BOOT_KEY, username: 'admin2', password: 'adminpass1' } })).status === 409);

  // Existing deployment key keeps working as admin call key
  const adminChat = await chat(BOOT_KEY, '管理员你好');
  const adminContent = adminChat.json.choices?.[0]?.message?.content || '';
  check('admin chat via bootstrap key + user tag',
    adminChat.status === 200 && adminContent.includes('[用户: admin1]') && adminContent.includes('未导号'));

  // Invite-only registration
  check('register without invite 403',
    (await call('POST', '/admin/api/register', { body: { username: 'user2', password: 'userpass22' } })).status === 403);
  check('register bad invite 403',
    (await call('POST', '/admin/api/register', { body: { invite: 'inv-nope', username: 'user2', password: 'userpass22' } })).status === 403);
  const inv = await call('POST', '/admin/api/admin/invites', { cookie: adminCookie, body: {} });
  check('admin creates invite', inv.status === 200 && inv.json.invite.startsWith('inv-'));
  const reg = await call('POST', '/admin/api/register',
    { body: { invite: inv.json.invite, username: 'user2', password: 'userpass22' } });
  check('register with invite ok + key issued',
    reg.status === 200 && reg.json.apiKey.startsWith('sk-muse-') && Boolean(reg.cookie));
  const user2Cookie = reg.cookie;
  let user2Key = reg.json.apiKey;
  check('invite reuse 403',
    (await call('POST', '/admin/api/register', { body: { invite: inv.json.invite, username: 'user3', password: 'userpass33' } })).status === 403);

  // Login / auth
  check('login wrong password 401',
    (await call('POST', '/admin/api/login', { body: { username: 'user2', password: 'wrongpass' } })).status === 401);
  check('me without session 401', (await call('GET', '/admin/api/me')).status === 401);
  check('non-admin blocked from admin api',
    (await call('GET', '/admin/api/admin/users', { cookie: user2Cookie })).status === 403);

  // Per-user config isolation
  await call('POST', '/admin/api/me/config',
    { cookie: user2Cookie, body: { model: 'user2-model', accountCookie: 'fake-cookie-value' } });
  const me2 = await call('GET', '/admin/api/me', { cookie: user2Cookie });
  check('user2 config saved, secret not echoed',
    me2.json.config.model === 'user2-model' && me2.json.config.accountConfigured === true &&
    !JSON.stringify(me2.json).includes('fake-cookie-value'));
  const meAdmin = await call('GET', '/admin/api/me', { cookie: adminCookie });
  check('admin config unaffected by user2',
    meAdmin.json.config.model === 'muse-skeleton' && meAdmin.json.config.accountConfigured === false);

  // Call routing isolation
  const models2 = await call('GET', '/v1/models', { bearer: user2Key });
  check('user2 models shows own model', models2.json.data?.[0]?.id === 'user2-model');
  const chat2 = await chat(user2Key, '我是二号');
  const content2 = chat2.json.choices?.[0]?.message?.content || '';
  check('user2 chat routed + tagged', chat2.status === 200 && content2.includes('[用户: user2]'));
  check('bad call key 401', (await chat('sk-muse-wrong', 'hi')).status === 401);
  const stream = await chat(user2Key, '流式', { stream: true });
  check('stream SSE', stream.text.includes('chat.completion.chunk') && stream.text.includes('[DONE]'));

  // Chat page + session streaming chat + admin config copy UI
  const chatPage = await (await fetch(base + '/chat')).text();
  check('chat page served with token import',
    chatPage.includes('导入 Token') && chatPage.includes('muse-chat-token') && chatPage.includes('新建会话'));
  const adminPage = await (await fetch(base + '/admin')).text();
  check('admin config copy UI',
    adminPage.includes('供其他 API') && adminPage.includes('复制配置 JSON') && adminPage.includes('snippet'));
  const sessChat = await call('POST', '/admin/api/me/chat', {
    cookie: user2Cookie,
    body: { messages: [{ role: 'user', content: '会话聊天' }], stream: true },
  });
  check('session chat SSE + user tag',
    sessChat.status === 200 && sessChat.text.includes('[用户: user2]') && sessChat.text.includes('[DONE]'));
  check('session chat without login 401',
    (await call('POST', '/admin/api/me/chat',
      { body: { messages: [{ role: 'user', content: 'hi' }] } })).status === 401);
  check('bad body 400', (await call('POST', '/v1/chat/completions',
    { bearer: user2Key, body: { messages: [] } })).status === 400);

  // Key reset invalidates old key
  const reset = await call('POST', '/admin/api/me/reset-key', { cookie: user2Cookie, body: {} });
  check('reset key issued', reset.status === 200 && reset.json.apiKey.startsWith('sk-muse-'));
  check('old key dead after reset', (await chat(user2Key, 'hi')).status === 401);
  user2Key = reset.json.apiKey;
  check('new key works', (await chat(user2Key, 'hi')).status === 200);

  // Admin user list / rate limit / disable
  const users = await call('GET', '/admin/api/admin/users', { cookie: adminCookie });
  const u2 = users.json.users.find((u) => u.username === 'user2');
  check('admin lists users without secrets',
    users.json.users.length === 2 && u2 && !JSON.stringify(users.json).includes('fake-cookie-value'));
  await call('POST', `/admin/api/admin/users/${u2.id}/rate-limit`,
    { cookie: adminCookie, body: { perMin: 2 } });
  await chat(user2Key, 'rl1'); await chat(user2Key, 'rl2');
  check('rate limit 429', (await chat(user2Key, 'rl3')).status === 429);
  await call('POST', `/admin/api/admin/users/${u2.id}/rate-limit`,
    { cookie: adminCookie, body: { perMin: 60 } });
  await call('POST', `/admin/api/admin/users/${u2.id}/disable`,
    { cookie: adminCookie, body: { disabled: true } });
  check('disabled user call 403', (await chat(user2Key, 'hi')).status === 403);
  check('disabled user session dead', (await call('GET', '/admin/api/me', { cookie: user2Cookie })).status === 401);
  check('disabled user login 403',
    (await call('POST', '/admin/api/login', { body: { username: 'user2', password: 'userpass22' } })).status === 403);
  await call('POST', `/admin/api/admin/users/${u2.id}/disable`,
    { cookie: adminCookie, body: { disabled: false } });
  check('re-enabled user call ok', (await chat(user2Key, 'hi')).status === 200);

  // Secrets encrypted at rest: raw DB must not contain the fake cookie
  const raw = fs.readFileSync(dbPath);
  check('cookie encrypted at rest', !raw.includes(Buffer.from('fake-cookie-value')));
} finally {
  proc.kill();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
