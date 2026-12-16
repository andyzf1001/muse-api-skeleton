# muse-api-skeleton

[中文](README.md) | [English](README.en.md)

一个 OpenAI 兼容 API 服务的**骨架**：多用户管理 + 聊天页面 + 管理 UI +
可扩展的驱动层。零依赖，Node.js >= 22 即可运行。

> ⚠️ **项目定位（先读）**
>
> - 这是骨架/测试版，**未导号**：默认只有 mock 驱动，回复是模拟的，
>   不代表任何真实模型，也没有接入任何真实账号。
> - 账号 cookie/session 由每个用户**自己**在管理页配置，项目不预置、
>   不收集任何人的登录态。
> - 若将来有人实现浏览器驱动去逆向网页版：上游改版即可能失效，账号有
>   **封号风险**，只能用小号测试，绝不上主账号；优先使用官方 API。

## 测试实例

有一个公开的测试实例（邀请制注册，mock 驱动，未导号）：

- 服务地址：https://8010-agq2wptml5xfnwp63fiqovdu6m.instabox.tech
- 聊天页：https://8010-agq2wptml5xfnwp63fiqovdu6m.instabox.tech/chat
- 管理页：https://8010-agq2wptml5xfnwp63fiqovdu6m.instabox.tech/admin
- API Base URL：https://8010-agq2wptml5xfnwp63fiqovdu6m.instabox.tech/v1

测试实例仅供体验接口与页面，注册需要邀请码；不要在上面存放任何
真实账号的 cookie/session 或重要数据，实例可能随时重置或离线。

## 功能

- **OpenAI 兼容接口**：`GET /v1/models`、`POST /v1/chat/completions`
  （非流式 + 流式 SSE），任何 OpenAI 兼容客户端填 base_url + api_key +
  model 即可调用。
- **聊天页面** `/chat`：导入调用 Token（API Key）即可聊天，或已登录
  管理页后直接聊。流式回复、模型选择、会话列表/新建/删除、基础
  Markdown 渲染、深浅色、手机适配。Token 与会话只存浏览器本地，
  Token 只显示前缀、不回显完整值。
- **管理 UI** `/admin`：登录/邀请码注册、我的配置、调用 key 重置、
  接口测试；OpenAI 兼容配置一键复制（base_url、model、配置 JSON、
  curl/Python/JS 示例）。
- **多用户**：注册邀请制（默认关闭公开注册）；每用户独立的模型名、
  驱动、调用 API key、账号 cookie/session；按 Bearer key 路由到对应
  用户配置，互不串号；管理员可禁用/启用用户、设限流、发邀请码。
- **驱动层抽象**：`mock` 驱动开箱可用；`browser` 驱动为占位接口，
  可按下方说明实现真实驱动。

## 快速开始

### 本地运行

```bash
git clone <本仓库地址>
cd muse-api-skeleton
# 生成一个部署 key（首次初始化管理员要用）
openssl rand -hex 24 > key.txt && chmod 600 key.txt
node server.mjs            # 默认监听 0.0.0.0:8010
node test/smoke.mjs        # 可选：本地冒烟测试（临时 DB，不影响正式数据）
```

打开：

- 聊天页：http://localhost:8010/chat
- 管理页：http://localhost:8010/admin
- 健康检查：http://localhost:8010/health

### 初始化管理员

服务还没有任何用户时，打开管理页会出现「首次初始化管理员」：填部署 key
（`key.txt` 内容）、自设管理员用户名和密码。该部署 key 同时成为管理员的
**初始调用 API key**，之后可在管理页重置。初始化完成前 `/v1/*` 调用
不可用（尚无用户）。

### 邀请注册

管理员在管理页「邀请码」生成邀请码（7 天有效、一次性），新用户在管理页
选「邀请码注册」填邀请码 + 用户名 + 密码。注册成功会显示该用户自己的
调用 API key（只显示一次，请保存）。没有邀请码无法注册。

### 部署到服务器（systemd 示例）

把代码放到服务器任意目录（如 `/opt/muse-api-skeleton/`），生成 `key.txt`，
然后建 systemd 服务：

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

对外提供服务时建议套一层 HTTPS 反向代理（Nginx/Caddy 等），并限制
管理页的访问来源。

## 配置说明

环境变量：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PORT` | `8010` | 监听端口 |
| `HOST` | `0.0.0.0` | 监听地址 |
| `MODEL_ID` | `muse-skeleton` | 新用户默认模型名 |
| `DB_PATH` | `./data.db` | SQLite 数据库路径 |
| `MUSE_API_KEY` | 读 `./key.txt` | 部署 key（初始化管理员用） |
| `MASTER_KEY` | 由部署 key 派生 | 加密用户 cookie/session 的主密钥来源；改动后已存密文不可解 |

每用户配置（管理页「我的配置」）：

- **模型名**：`/v1/models` 返回、聊天页可选的模型 id。
- **驱动**：`mock`（模拟回复）或 `browser`（占位，未实现会明确报错）。
- **账号 Cookie / Session**：自己填，留空不改；加密存、只写不回显，
  可一键清除。
- **调用 API Key**：注册/重置时明文只显示一次，库里只存 SHA-256 哈希；
  重置后旧 key 立即失效。
- **限流**：管理员按用户设置（次/分钟，0 = 不限，默认 60）。

## API 调用示例

先在管理页拿到你的调用 API key。通用 OpenAI 兼容配置：

```json
{
  "base_url": "http://localhost:8010/v1",
  "api_key": "你的API_KEY",
  "model": "muse-skeleton"
}
```

管理页「供其他 API / 客户端调用」卡片可一键复制 base_url、model、
配置 JSON 和下面三种示例（完整 key 只在注册/重置后本次填入）。

### curl

```bash
curl http://localhost:8010/v1/chat/completions \
  -H "Authorization: Bearer 你的API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"muse-skeleton","messages":[{"role":"user","content":"你好"}]}'
```

流式：请求体加 `"stream": true`，返回 SSE（`chat.completion.chunk`）。

### Python（openai SDK）

```python
from openai import OpenAI

client = OpenAI(base_url="http://localhost:8010/v1", api_key="你的API_KEY")
resp = client.chat.completions.create(
    model="muse-skeleton",
    messages=[{"role": "user", "content": "你好"}],
)
print(resp.choices[0].message.content)
```

### JavaScript（openai SDK）

```js
import OpenAI from "openai";

const client = new OpenAI({ baseURL: "http://localhost:8010/v1", apiKey: "你的API_KEY" });
const resp = await client.chat.completions.create({
  model: "muse-skeleton",
  messages: [{ role: "user", content: "你好" }],
});
console.log(resp.choices[0].message.content);
```

接口一览：

| 接口 | 鉴权 | 说明 |
| --- | --- | --- |
| `GET /health` | 无 | 健康检查 |
| `GET /chat` | 页面内导入 Token 或登录会话 | 聊天页面 |
| `GET /admin` | 登录 | 管理 UI |
| `GET /v1/models` | Bearer 调用 key | 返回该用户的模型名 |
| `POST /v1/chat/completions` | Bearer 调用 key | 聊天补全，非流式/流式 |

## 目录结构

```
.
├── server.mjs          # 服务入口：HTTP 路由、多用户、鉴权、限流
├── chat.html           # 聊天页面（单文件，零依赖）
├── admin.html          # 管理 UI（单文件，零依赖）
├── drivers/
│   ├── index.js        # 驱动工厂：按用户配置选择驱动
│   ├── mock.js         # mock 驱动：模拟回复，未导号
│   └── browser.js      # browser 驱动占位：接口定义与 TODO
├── test/smoke.mjs      # 本地冒烟测试
├── package.json
├── README.md           # 中文文档
└── README.en.md        # English documentation
```

运行时文件（不进仓库，见 `.gitignore`）：`key.txt`（部署 key）、
`data.db`（SQLite 数据库）、旧版 `config.json`（初始化时自动迁移）。

## 驱动扩展说明

驱动接口很小：一个类，提供 `health()` 和异步生成器 `chat(messages, opts)`
逐块 `yield` 回复文本。`opts` 里带调用用户名、是否已配置账号，以及
（仅进程内）解密后的该用户 cookie/session。

实现真实驱动的思路（以浏览器驱动为例，`drivers/browser.js` 有 TODO）：

1. 用无头浏览器加载用户自己配置的 cookie/session 登录态；
2. 打开目标网页版，填入最后一条用户消息并发送；
3. 监听页面 DOM/网络流，逐块把增量文本 `yield` 出去；
4. 处理登录失效、限流、超时与并发（建议单账号单并发 + 队列）；
5. 在 `drivers/index.js` 注册新驱动名，管理页下拉即可选。

再次提醒：逆向网页版有封号与改版失效风险，只能用小号测试，
不要把任何人的主账号登录态放进来。

## 安全说明

- 密码 scrypt 哈希存储；会话 token 哈希存库（HttpOnly cookie，7 天）。
- 调用 API key 只存 SHA-256 哈希，明文只在注册/重置时显示一次；
  聊天页导入的 Token 只存浏览器本地、只显示前缀。
- 用户 cookie/session 以 AES-256-GCM 加密落盘，只写不回显、不进日志；
  数据库文件 `data.db` 权限 600。
- 注册邀请制，默认不开放公开注册；管理员可禁用用户、设限流。
- `key.txt`、`config.json`、`data.db` 已在 `.gitignore`，切勿提交进仓库，
  也不要把任何真实 key/cookie/session 发到聊天或 issue 里。
- 对外部署请务必套 HTTPS；管理页与聊天页不要裸奔在公网 HTTP 上。

## FAQ

**回复为什么是模拟的？**
默认 mock 驱动未导号，只验证接口/页面/多用户隔离。实现真实驱动见
「驱动扩展说明」。

**忘了调用 API key 怎么办？**
完整 key 只显示一次，无法找回。登录管理页重置 key（旧 key 立即失效），
再把新 key 更新到聊天页导入或你的客户端配置里。

**聊天页导入 Token 和登录有什么区别？**
导入 Token 用的是调用 API key，走 `/v1/*` 接口；登录走管理页会话。
两者都能聊天，会话记录分别按身份存在浏览器本地。

**为什么注册不了？**
注册为邀请制，需要管理员生成的邀请码；首个管理员用部署 key 初始化。

**能多用户同时用吗？**
能。每用户独立配置与调用 key，按 key 路由隔离；管理员可限流/禁用。
注意真实驱动下每个账号的并发能力取决于上游，不要超卖。

**端口被占用 / 启动报 no bootstrap key？**
换 `PORT` 环境变量；或先生成 `key.txt`（见快速开始），
或设置 `MUSE_API_KEY` 环境变量。

## 许可证

未声明许可证前，默认保留所有权利；如需开源使用请先与仓库所有者确认。
