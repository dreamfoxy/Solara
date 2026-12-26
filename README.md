# 🎶 Solara 2.0（光域） - 多用户版

<p align="center">
  <a href="https://trendshift.io/repositories/23480" target="_blank"><img src="https://trendshift.io/api/badge/trendshift/repositories/23480/daily?language=JavaScript" alt="#1 JavaScript Repository Of The Day" width="250" height="55"/></a>
  <a href="https://trendshift.io/repositories/23480" target="_blank"><img src="https://trendshift.io/api/badge/trendshift/repositories/23480/weekly?language=JavaScript" alt="#2 JavaScript Repository Of The Week" width="250" height="55"/></a>
</p>

> 🚀 **Solara 2.0 重磅进化**：由轻量后端服务支撑的现代化网页音乐播放器。2.0 版本彻底告别单体脚本，迈向现代化工业级模块解耦架构。

本版本在原单用户基础上，**新增多用户支持**：用户注册/登录、JWT 身份认证、按用户隔离的播放列表与收藏夹、跨设备数据漫游。

---

## 🔐 多用户架构

| 模块 | 单用户（原版） | 多用户（本版） |
|------|--------------|--------------|
| 认证 | 单一 `PASSWORD` 环境变量，所有人共享 | 用户名 + 密码注册/登录，JWT Token |
| 数据库 | `playback_store` / `favorites_store` 无 `user_id` | 所有表增加 `user_id`，行级隔离 |
| 前端 | 全部状态在 `localStorage`，无登录态 | 登录态持久化，`localStorage` key 按 `user_id` 隔离 |
| API | `/api/storage` 直接读写所有 key | 中间件校验 JWT，自动注入 `user_id`，所有查询加 `WHERE user_id = ?` |

---

## 🗄️ 数据库建表

在 Cloudflare Dashboard 的 D1 数据库中执行 `schema.sql`：

```sql
-- 创建 users / playback_store / favorites_store 表，全部增加 user_id 隔离
```

文件：`schema.sql`

---

## 🚀 部署

### 环境变量（Vercel / Cloudflare Pages）

在平台控制台添加以下环境变量：

| 变量名 | 说明 | 必填 |
|--------|------|------|
| `JWT_SECRET` | JWT 签名密钥，任意随机字符串，用于签发/验证登录 Token | ✅ |
| `DATABASE_URL` | 数据库连接串（Vercel Postgres 等） | 视平台而定 |
| `PASSWORD` | 旧单密码模式密码（未设置 `JWT_SECRET` 时回退） | ❌ |
| `LANGUAGE` | 界面语言 `ENG` 或中文 | ❌ |

> **重要**：设置 `JWT_SECRET` 后即启用多用户模式；未设置时退化为原单密码模式，向后兼容。

### Cloudflare Pages + D1

1. Fork 或克隆本仓库
2. 在 Cloudflare Dashboard 创建 D1 数据库，执行 `schema.sql` 建表
3. 在 Pages 项目设置 → Functions → Bindings 中绑定 D1 数据库，绑定名为 `DB`
4. 添加环境变量 `JWT_SECRET`
5. 部署

### Vercel

1. 连接 GitHub 仓库 `dreamfoxy/Solara`
2. 添加环境变量 `JWT_SECRET`
3. 如需跨设备数据漫游，需接入 Vercel Postgres 或 Supabase 并相应调整 `functions/_utils/db.ts`

---

## 📖 API 接口

### 认证

| 接口 | 方法 | 路径 | 说明 |
|------|------|------|------|
| 用户注册 | POST | `/api/auth/register` | Body: `{ username, password }` |
| 用户登录 | POST | `/api/auth/login` | Body: `{ username, password }`，返回 Token 并设置 HttpOnly Cookie |
| 用户登出 | POST | `/api/auth/logout` | 清除 Token Cookie |
| 获取当前用户 | GET | `/api/auth/me` | 需登录，返回 `{ id, username }` |

### 存储（需登录）

| 接口 | 方法 | 路径 | 说明 |
|------|------|------|------|
| 获取数据 | GET | `/api/storage?keys=a,b,c` | 按当前用户 `user_id` 查询 |
| 保存数据 | POST | `/api/storage` | Body: `{ data: { key: value } }` |
| 删除数据 | DELETE | `/api/storage` | Body: `{ keys: ["a", "b"] }` |

所有存储接口自动过滤当前登录用户的数据，不同用户数据完全隔离。

---

## 📁 项目结构（多用户改造版）

```
solara/
├── functions/
│   ├── _middleware.ts          # JWT 认证中间件（注入 context.user）
│   ├── _utils/
│   │   ├── response.ts         # JSON 响应工具
│   │   ├── crypto.ts           # PBKDF2 密码哈希
│   │   ├── db.ts               # 数据库连接抽象
│   │   └── jwt.ts              # JWT 签发/验证
│   ├── api/
│   │   ├── auth/
│   │   │   ├── register.ts     # 用户注册
│   │   │   ├── login.ts        # 用户登录（返回 JWT）
│   │   │   ├── logout.ts       # 用户登出
│   │   │   └── me.ts           # 获取当前用户
│   │   ├── storage.ts          # 多用户存储 API（WHERE user_id = ?）
│   │   ├── proxy.ts            # 音频流代理（无变化）
│   │   └── palette.ts          # 封面取色（无变化）
│   └── schema.sql              # 数据库建表脚本
├── js/
│   ├── core/
│   │   └── storage.js          # 多用户存储层（携带 Authorization，key 按 user_id 隔离）
│   └── state.js                # 状态机（增加 userId / token / isAuthenticated）
├── login.html                  # 登录/注册页面（JWT 认证）
├── register.html               # 注册重定向页
├── index.html                  # 播放器主应用（无变化）
├── schema.sql                  # 建表脚本
└── README.md
```

---

## 🔒 安全说明

- 密码使用 PBKDF2-HMAC-SHA-256（600,000 次迭代） + 每用户独立随机盐存储，不存在明文密码；旧版固定盐哈希会在登录成功后自动升级
- JWT 使用 HMAC-SHA-256 签名，默认 48 小时过期（记住我 7 天）
- Token 仅通过 HttpOnly Cookie 下发（HTTPS 下附加 Secure），响应体不返回 token，前端 JS 无法读取
- 所有存储 API 均强制按 `user_id` 过滤，防止越界访问其他用户数据
- 封面取色接口 `/palette` 仅允许 http/https 公网地址，拒绝 localhost/私网/链路本地地址，限制重定向次数与响应体大小（5MB），防止 SSRF
- Node 独立服务器仅暴露前端资源目录（`css/`、`js/` 及图标/清单文件），不会暴露 `server/`、`functions/` 等后端源码

---

## 📄 许可证

本项目采用 CC BY-NC-SA 协议，禁止任何商业化行为，任何衍生项目必须保留本项目地址并以相同协议开源。
