/**
 * 认证中间件
 *
 * 两种模式（与 Cloudflare Pages Functions 版本行为对齐）：
 *   1. 多用户模式（配置了 JWT_SECRET 或已有用户注册）：
 *      校验 HttpOnly Cookie `token` 或 Authorization: Bearer <jwt>，通过后 req.user = { id, username }
 *   2. 单密码模式（兼容旧部署，未配置 JWT_SECRET 且未启用多用户）：
 *      Cookie `auth` === base64(PASSWORD)
 */

'use strict';

const { verifyToken, resolveJwtSecret } = require('../lib/auth');

const PUBLIC_PATH_PATTERNS = [
  /^\/login(?:\/|$)/,
  /^\/register\.html$/,
  /^\/api\/login(?:\/|$)/,
  /^\/api\/auth\/(?:login|register|logout)(?:\/|$)/,
];

// 静态资源后缀：允许匿名访问（登录页需要加载 css/js，PWA 需要 manifest.json）。
// 后端代码通过静态目录收口隔离（见 server/index.js），不依赖后缀过滤。
const PUBLIC_FILE_EXTENSIONS = new Set([
  '.css', '.js', '.json', '.png', '.svg', '.jpg', '.jpeg',
  '.gif', '.webp', '.ico', '.txt', '.map', '.woff', '.woff2',
]);

function hasPublicExtension(pathname) {
  const lastDotIndex = pathname.lastIndexOf('.');
  if (lastDotIndex === -1) return false;
  return PUBLIC_FILE_EXTENSIONS.has(pathname.slice(lastDotIndex).toLowerCase());
}

function isPublicPath(pathname) {
  return (
    PUBLIC_PATH_PATTERNS.some(pattern => pattern.test(pathname)) ||
    hasPublicExtension(pathname)
  );
}

function isApiRequest(pathname) {
  return (
    pathname.startsWith('/api/') ||
    pathname.startsWith('/proxy') ||
    pathname.startsWith('/palette')
  );
}

function extractToken(req) {
  const authHeader = req.headers.authorization || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const cookieToken = req.cookies && typeof req.cookies.token === 'string' ? req.cookies.token : '';
  return bearer || cookieToken || '';
}

/**
 * @param {{ password?: string|null, multiuser?: boolean }} options
 * @returns {import('express').RequestHandler}
 */
module.exports = function createAuthMiddleware(options = {}) {
  const password = typeof options.password === 'string' ? options.password : null;
  const multiuser = Boolean(options.multiuser);
  const jwtSecret = multiuser ? resolveJwtSecret() : null;

  return (req, res, next) => {
    const pathname = req.path || '/';

    // 公开路径直接放行
    if (isPublicPath(pathname)) return next();

    // 多用户模式：JWT 认证
    if (multiuser) {
      const token = extractToken(req);
      if (token) {
        try {
          const payload = verifyToken(token, jwtSecret);
          if (payload && payload.userId) {
            req.user = { id: payload.userId, username: payload.username };
            return next();
          }
        } catch {
          // 落入下方未认证处理
        }
      }
      if (isApiRequest(pathname)) {
        return res.status(401).json({ error: 'Unauthorized', message: 'Login required' });
      }
      return res.redirect(302, '/login');
    }

    // 单密码模式：未配置密码时全部放行
    if (password === null) return next();

    const cookieAuth = req.cookies && req.cookies.auth;
    const expected = Buffer.from(password).toString('base64'); // 等价于 btoa(password)
    if (cookieAuth && cookieAuth === expected) return next();

    if (isApiRequest(pathname)) {
      return res.status(401).json({ error: 'Unauthorized', message: 'Login required' });
    }
    return res.redirect(302, '/login');
  };
};
