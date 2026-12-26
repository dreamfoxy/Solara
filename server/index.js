/**
 * Solara 独立 Node.js 服务器
 * 替代 wrangler pages dev，完全不依赖 Cloudflare/Wrangler
 *
 * 路由结构（与 Cloudflare Pages Functions 对齐）：
 *   GET  /                  → index.html（需要认证）
 *   GET  /login             → login.html（公开）
 *   POST /api/auth/register → 注册（多用户模式）
 *   POST /api/auth/login    → 登录（多用户：username+password；单密码：password）
 *   POST /api/auth/logout   → 登出
 *   GET  /api/auth/me       → 当前用户
 *   POST /api/login         → 旧单密码登录（兼容保留）
 *   GET/POST/DELETE /api/storage → 数据持久化（SQLite，按 user_id 隔离）
 *   GET  /proxy             → 音乐 API 代理（带内存缓存）
 *   GET  /palette           → 专辑封面调色板分析（带内存缓存）
 *   /css, /js, 图标等       → 前端静态资源（仅白名单目录，不暴露 server/functions 源码）
 *
 * 认证模式：
 *   - 配置 JWT_SECRET → 多用户模式（JWT + HttpOnly Cookie）
 *   - 仅配置 PASSWORD → 单密码模式（兼容旧部署）
 *   - 两者都未配置    → 开放访问（无认证，不建议公网部署）
 */

'use strict';

const express      = require('express');
const cookieParser = require('cookie-parser');
const path         = require('path');
const fs           = require('fs');

const createAuthMiddleware = require('./routes/auth');
const createAuthApiRouter  = require('./routes/auth-api');
const createLoginRouter    = require('./routes/login');
const createStorageRouter  = require('./routes/storage');
const createProxyRouter    = require('./routes/proxy');
const createPaletteRouter  = require('./routes/palette');
const { LEGACY_USER_ID, LEGACY_USERNAME } = require('./routes/auth-api');
const db = require('./db');

const PORT     = parseInt(process.env.PORT  || '8787', 10);
const HOST     = process.env.HOST || '0.0.0.0';
const PASSWORD = process.env.PASSWORD || null;
const ROOT_DIR = path.join(__dirname, '..');  // 项目根目录（index.html, css/, js/ 等）

// 多用户模式判定：显式配置 JWT_SECRET 即启用
const MULTIUSER = Boolean(process.env.JWT_SECRET && process.env.JWT_SECRET.length > 0);
// 未启用多用户且未配置密码 → 开放访问（单密码模式的空密码分支）
const OPEN_ACCESS = !MULTIUSER && PASSWORD === null;

// 单密码 / 开放模式：确保本地固定用户存在（storage 表的外键依赖 users 表）
if (!MULTIUSER) {
  db.ensureLocalUser(LEGACY_USER_ID);
}

const app = express();

// ─── 基础中间件 ────────────────────────────────────────────────────────────────
app.disable('x-powered-by');
app.use(cookieParser());
app.use(express.json({ limit: '10mb' }));

// ─── 公开路由（在认证中间件之前）──────────────────────────────────────────────

// POST /api/login（旧单密码登录接口，兼容保留）
app.use('/api/login', createLoginRouter(PASSWORD));

// GET /login → 提供 login.html
app.get('/login', (req, res) => {
  res.sendFile(path.join(ROOT_DIR, 'login.html'));
});

// ─── 认证中间件（公开路径会被自动跳过，见 routes/auth.js）───────────────────
app.use(createAuthMiddleware({ password: PASSWORD, multiuser: MULTIUSER }));

// 单密码 / 开放模式下为后续路由注入固定用户身份，保持与多用户模式一致的数据隔离逻辑
app.use((req, res, next) => {
  if (!MULTIUSER && !req.user) {
    req.user = { id: LEGACY_USER_ID, username: LEGACY_USERNAME };
  }
  next();
});

// /api/auth/*（login/register/logout 在中间件中为公开路径；/me 需要已认证，依赖上面的 req.user）
app.use('/api/auth', createAuthApiRouter({ multiuser: MULTIUSER, password: PASSWORD }));

// ─── 受保护的 API 路由 ──────────────────────────────────────────────────────────
app.use('/api/storage', createStorageRouter());
app.use('/proxy',       createProxyRouter());
app.use('/palette',     createPaletteRouter());

// ─── 前端静态资源（仅白名单目录/文件，避免暴露 server/、functions/ 等后端源码）──
const STATIC_DIRS = ['css', 'js'];
for (const dir of STATIC_DIRS) {
  app.use(`/${dir}`, express.static(path.join(ROOT_DIR, dir), {
    dotfiles: 'ignore',
    index: false,
  }));
}

const STATIC_FILES = [
  'favicon.png', 'favicon.svg', 'manifest.json', 'login.html', 'register.html',
];
for (const file of STATIC_FILES) {
  app.get(`/${file}`, (req, res) => {
    res.sendFile(path.join(ROOT_DIR, file));
  });
}

// ─── 主页（index.html，需要已通过认证中间件）──────────────────────────────────
app.get('/', (req, res) => {
  res.sendFile(path.join(ROOT_DIR, 'index.html'));
});
app.get('/index.html', (req, res) => {
  res.sendFile(path.join(ROOT_DIR, 'index.html'));
});

// ─── 404 兜底 ──────────────────────────────────────────────────────────────────
app.use((req, res) => {
  res.status(404).send('Not Found');
});

// ─── 启动 ──────────────────────────────────────────────────────────────────────
app.listen(PORT, HOST, () => {
  const mode = MULTIUSER ? 'multi-user (JWT)' : (OPEN_ACCESS ? 'open access' : 'single password');
  console.log('');
  console.log('  🌟 Solara Standalone Server');
  console.log('  ─────────────────────────────────────');
  console.log(`  Ready on http://${HOST}:${PORT}`);
  console.log(`  Auth mode: ${mode}`);
  if (MULTIUSER) {
    console.log('  Registration: enabled (POST /api/auth/register)');
  }
  console.log('  ─────────────────────────────────────');
  console.log('');
});
