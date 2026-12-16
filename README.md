# muse-api-skeleton（骨架测试版，未导号）

自研 muse2api 类调用服务的骨架：OpenAI 兼容接口 + 驱动层抽象 + 多用户管理。
**当前只有 mock 驱动**：不导号、不塞 cookie、不登录 muse.ai、不碰任何真实账号。

## 多用户管理

- **注册邀请制**：默认不开放公开注册，管理员生成邀请码（7 天有效、一次性），
  用户凭邀请码注册。
- **首个管理员初始化**：服务无用户时，在管理页用部署 key（`key.txt` /
  `MUSE_API_KEY`）创建管理员账号；该 key 同时成为管理员的初始调用 key，
  已配置的客户端（如 AI Chat 自定义服务商）不用改。旧单用户 `config.json`
  会在初始化时迁移进管理员配置并改名为 `config.json.migrated`。
- **每用户独立配置**：自己的模型名、驱动选择、调用 API key（可重置，
  明文只显示一次，库里只存 SHA-256 哈希）、账号 cookie/session
  （AES-256-GCM 加密存、只写不回显、不进日志）。
- **调用路由**：`/v1/*` 按 Bearer key 路由到对应用户配置，mock 回复带
  `[用户: 用户名]` 标识可验证隔离；禁用用户拒绝调用，每用户可设限流
  （次/分钟，0=不限）。
- **管理员**：全局状态、用户列表、禁用/启用、限流设置、邀请码管理。
- 密码 scrypt 哈希，会话 token 哈希存库（HttpOnly cookie，7 天）。
- 数据库：`node:sqlite`（零依赖，Node >= 22），文件 `data.db` chmod 600，
  不进仓库。

## 接口

- `GET /health` — 健康检查（免鉴权）
- `GET /v1/models` — 模型列表（Bearer 鉴权，返回该用户模型名）
- `POST /v1/chat/completions` — 聊天补全，非流式 + 流式 SSE（`stream: true`）
- `/admin` — 中文管理 UI（登录/邀请注册/我的配置/管理员）

## 驱动层

- `drivers/mock.js` — 无账号模拟回复（明确提示未导号 + 用户标识 + 回显），
  用于验证 AI Chat 自定义服务商口子等客户端连通性与多用户隔离。
- `drivers/browser.js` — 浏览器驱动**占位**：接口定义与 TODO，未实现真实
  登录抓取。真要做须主人明确批准 + 小号，风险（改版即挂、封号）已写在文件头。
- 驱动按用户配置选择，默认 `mock`。

## 运行

```bash
MUSE_API_KEY=<部署key> node server.mjs
node test/smoke.mjs   # 本地多用户冒烟（临时 DB + 测试 key）
```

部署：Instabox `/data/muse-api-skeleton/`，systemd `muse-api-skeleton`，
端口 8010。免费档 480 分钟停机冷却，期间离线，仅供测试。

## 风险提示

- 本仓库只是骨架：未导号、未实现真实登录抓取，mock 回复不代表真实模型。
- 账号 cookie/session 由每个用户自己在管理页配置，绝不提交进仓库
  （`key.txt`、`config.json`、`data.db` 已在 `.gitignore`）。
- 若将来实现浏览器驱动逆向网页版：上游改版即可能失效，账号有封号风险，
  只能用小号测试，绝不上主账号；优先使用官方 API。
