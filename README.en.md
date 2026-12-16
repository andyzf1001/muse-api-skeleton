# muse-api-skeleton

[中文](README.md) | [English](README.en.md)

A **skeleton** for an OpenAI-compatible API service: multi-user
management, a chat page, an admin UI, and an extensible driver layer.
Zero dependencies; Node.js >= 22 is all you need.

> ⚠️ **What this is (read first)**
>
> - This is a skeleton/test build with **no account imported**: the
>   default mock driver returns simulated replies. It does not represent
>   any real model and is not connected to any real account.
> - Account cookies/sessions are configured by each user themselves in
>   the admin UI. This project never pre-seeds or collects anyone's
>   login state.
> - If someone later implements a browser driver that reverse-engineers
>   a web UI: upstream changes can break it at any time and accounts
>   risk **being banned**. Test only with throwaway accounts, never a
>   primary account; prefer official APIs.

## Features

- **OpenAI-compatible API**: `GET /v1/models` and
  `POST /v1/chat/completions` (non-streaming + streaming SSE). Any
  OpenAI-compatible client works with base_url + api_key + model.
- **Chat page** at `/chat`: import a call token (API key) to chat, or
  chat directly after logging in to the admin UI. Streaming replies,
  model picker, conversation list/create/delete, basic Markdown
  rendering, light/dark themes, mobile-friendly. The token and
  conversations live only in your browser; the token is shown masked
  (prefix only), never in full.
- **Admin UI** at `/admin`: login / invite registration, per-user
  config, call-key reset, API test, and one-click copy of the
  OpenAI-compatible config (base_url, model, config JSON, and
  curl/Python/JS snippets).
- **Multi-user**: invite-only registration (closed by default). Each
  user has their own model name, driver, call API key, and account
  cookie/session. Calls route by Bearer key to that user's config, so
  users never cross. Admins can disable/enable users, set rate limits,
  and issue invites.
- **Driver abstraction**: the `mock` driver works out of the box; the
  `browser` driver is a documented placeholder you can implement.

## Quick start

### Run locally

```bash
git clone <this-repo-url>
cd muse-api-skeleton
# Generate a deployment key (needed to bootstrap the first admin)
openssl rand -hex 24 > key.txt && chmod 600 key.txt
node server.mjs            # listens on 0.0.0.0:8010 by default
node test/smoke.mjs        # optional: local smoke test (temp DB)
```

Open:

- Chat page: http://localhost:8010/chat
- Admin UI: http://localhost:8010/admin
- Health check: http://localhost:8010/health

### Bootstrap the first admin

While the service has no users, the admin UI shows a bootstrap form:
enter the deployment key (contents of `key.txt`) and choose an admin
username/password. That deployment key also becomes the admin's
**initial call API key**; reset it later in the admin UI if you like.
`/v1/*` calls are unavailable until bootstrap completes.

### Invite registration

Admins generate invite codes in the admin UI (valid 7 days, single
use). New users register with an invite code + username + password and
receive their own call API key, shown once — save it. Without an
invite code, registration is closed.

### Deploy on a server (systemd example)

Put the code anywhere on the server (e.g. `/opt/muse-api-skeleton/`),
generate `key.txt`, then create a systemd unit:

```ini
# /etc/systemd/system/muse-api-skeleton.service
[Unit]
Description=muse-api-skeleton
After=network.target

[Service]
WorkingDirectory=/opt/muse-api-skeleton
ExecStart=/usr/bin/node server.mjs
Environment=PORT=8010
Restart=always
User=www-data

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now muse-api-skeleton
curl http://127.0.0.1:8010/health
```

For public exposure, put an HTTPS reverse proxy (Nginx/Caddy/etc.) in
front and restrict access to the admin UI.

## Chat by importing a token

1. Get your call API key from the admin UI: after bootstrap, the
   deployment key is the admin's initial call key; regular users get
   their own call key at registration (shown once — save it).
2. Open the chat page at `/chat`, click "Import Token", paste the
   call API key, and connect. The token stays in your browser and is
   shown masked (prefix only), never in full.
3. Once connected, pick a model and chat (streaming replies).
   Conversations are stored locally in the browser and can be
   created/deleted. Alternatively, log in to the admin UI first and
   open the chat page to chat directly, no token import needed.
4. The same call key works in any OpenAI-compatible client (see API
   examples below); the admin UI copies the config in one click.

## Configuration

Environment variables:

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `8010` | Listen port |
| `HOST` | `0.0.0.0` | Listen address |
| `MODEL_ID` | `muse-skeleton` | Default model name for new users |
| `DB_PATH` | `./data.db` | SQLite database path |
| `MUSE_API_KEY` | read `./key.txt` | Deployment key (admin bootstrap) |
| `MASTER_KEY` | derived from deployment key | Source for encrypting user cookies/sessions; changing it makes stored secrets undecryptable |

Per-user config (admin UI → My config):

- **Model name**: returned by `/v1/models`, selectable on the chat page.
- **Driver**: `mock` (simulated replies) or `browser` (placeholder;
  fails loudly until implemented).
- **Account cookie / session**: fill in your own; blank means unchanged.
  Stored encrypted, write-only, clearable in one click.
- **Call API key**: plaintext shown once at registration/reset; only a
  SHA-256 hash is stored. Resetting invalidates the old key immediately.
- **Rate limit**: set by admins per user (requests/minute, 0 = unlimited,
  default 60).

## API examples

Get your call API key from the admin UI. Generic OpenAI-compatible
config:

```json
{
  "base_url": "http://localhost:8010/v1",
  "api_key": "YOUR_API_KEY",
  "model": "muse-skeleton"
}
```

The admin UI's "for other APIs / clients" card copies base_url, model,
config JSON, and the three snippets below in one click (the full key is
filled in only right after registration/reset).

### curl

```bash
curl http://localhost:8010/v1/chat/completions \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"muse-skeleton","messages":[{"role":"user","content":"Hello"}]}'
```

Streaming: add `"stream": true` to the body; responses are SSE
(`chat.completion.chunk`).

### Python (openai SDK)

```python
from openai import OpenAI

client = OpenAI(base_url="http://localhost:8010/v1", api_key="YOUR_API_KEY")
resp = client.chat.completions.create(
    model="muse-skeleton",
    messages=[{"role": "user", "content": "Hello"}],
)
print(resp.choices[0].message.content)
```

### JavaScript (openai SDK)

```js
import OpenAI from "openai";

const client = new OpenAI({ baseURL: "http://localhost:8010/v1", apiKey: "YOUR_API_KEY" });
const resp = await client.chat.completions.create({
  model: "muse-skeleton",
  messages: [{ role: "user", content: "Hello" }],
});
console.log(resp.choices[0].message.content);
```

Endpoints:

| Endpoint | Auth | Description |
| --- | --- | --- |
| `GET /health` | none | Health check |
| `GET /chat` | imported token or login session | Chat page |
| `GET /admin` | login | Admin UI |
| `GET /v1/models` | Bearer call key | Returns the user's model name |
| `POST /v1/chat/completions` | Bearer call key | Chat completion, streaming or not |

## Project layout

```
.
├── server.mjs          # Entry point: HTTP routes, multi-user, auth, rate limits
├── chat.html           # Chat page (single file, zero dependencies)
├── admin.html          # Admin UI (single file, zero dependencies)
├── drivers/
│   ├── index.js        # Driver factory: picks driver per user config
│   ├── mock.js         # Mock driver: simulated replies, no account
│   └── browser.js      # Browser driver placeholder: interface + TODOs
├── test/smoke.mjs      # Local smoke test
├── package.json
├── README.md           # Chinese documentation
└── README.en.md        # English documentation
```

Runtime files (never committed, see `.gitignore`): `key.txt`
(deployment key), `data.db` (SQLite database), legacy `config.json`
(auto-migrated at bootstrap).

## Extending drivers

The driver interface is tiny: a class with `health()` and an async
generator `chat(messages, opts)` that yields reply text in chunks.
`opts` carries the calling username, whether an account is configured,
and (in-process only) that user's decrypted cookie/session.

Sketch for a real driver (browser example; see TODOs in
`drivers/browser.js`):

1. Launch a headless browser with the user's own configured
   cookie/session login state.
2. Open the target web UI, type the last user message, send it.
3. Watch the page DOM/network stream and `yield` incremental text.
4. Handle login expiry, rate limits, timeouts, and concurrency
   (one in-flight request per account plus a queue is a sane default).
5. Register the driver name in `drivers/index.js`; it then appears in
   the admin UI dropdown.

Reminder: reverse-engineering a web UI risks bans and breakage on
upstream changes. Test with throwaway accounts only, and never put
anyone's primary-account login state into this service.

## Security notes

- Passwords are scrypt-hashed; session tokens are hashed at rest
  (HttpOnly cookie, 7 days).
- Call API keys are stored as SHA-256 hashes only; plaintext is shown
  once at registration/reset. Tokens imported on the chat page stay in
  the browser and are displayed masked.
- User cookies/sessions are AES-256-GCM encrypted at rest, write-only,
  never echoed, never logged. `data.db` is chmod 600.
- Registration is invite-only and closed by default; admins can disable
  users and set rate limits.
- `key.txt`, `config.json`, and `data.db` are in `.gitignore`. Never
  commit them, and never paste real keys/cookies/sessions into chats or
  issues.
- Always terminate HTTPS in front of a public deployment; do not expose
  the admin/chat pages over plain HTTP.

## FAQ

**Why are replies simulated?**
The default mock driver has no account imported; it only verifies the
API, pages, and multi-user isolation. See "Extending drivers" to build
a real one.

**I lost my call API key. Now what?**
The full key is shown once and cannot be recovered. Log in to the admin
UI, reset the key (the old one dies immediately), and update the chat
page token import / your client config with the new key.

**Token import vs login on the chat page?**
Token import uses your call API key via `/v1/*`; login uses the admin
session. Both can chat; conversations are stored locally per identity.

**Why can't I register?**
Registration is invite-only. Ask an admin for an invite code; the first
admin bootstraps with the deployment key.

**Can multiple users use it at once?**
Yes — per-user config and call keys, routed in isolation, with admin
rate limits/disable. With a real driver, per-account concurrency is
bounded by the upstream; don't oversell it.

**Port in use / "no bootstrap key" on startup?**
Change the `PORT` env var; generate `key.txt` first (see Quick start)
or set `MUSE_API_KEY`.

## License

No license has been declared yet; all rights reserved by default.
Check with the repository owner before open-source reuse.
