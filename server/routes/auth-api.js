/**
 * 多用户认证接口 —— 与 Cloudflare Pages Functions 的 /api/auth/* 对齐
 *   POST /api/auth/register  注册（仅多用户模式）
 *   POST /api/auth/login     登录（多用户模式：username+password；单密码模式：password）
 *   POST /api/auth/logout    登出（清除 Cookie）
 *   GET  /api/auth/me        当前用户
 *
 * 多用户模式：JWT 仅通过 HttpOnly Cookie 下发（可选 Secure），响应体不返回 token。
 */

'use strict';

const { Router } = require('express');
const db = require('../db');
const {
  hashPassword,
  comparePassword,
  needsRehash,
  signToken,
  verifyToken,
  resolveJwtSecret,
} = require('../lib/auth');

const REMEMBER_DAYS = 7;
const SESSION_HOURS = 48;
const LEGACY_USER_ID = 'local';
const LEGACY_USERNAME = 'local';

function isHttps(req) {
  const proto = req.headers['x-forwarded-proto'];
  if (proto) return String(proto).split(',')[0].trim().toLowerCase() === 'https';
  return Boolean(req.secure);
}

function buildCookie(req, name, value, { maxAge = null, httpOnly = true } = {}) {
  const parts = [`${name}=${value}`, 'Path=/', 'SameSite=Lax'];
  if (httpOnly) parts.push('HttpOnly');
  if (maxAge !== null) parts.push(`Max-Age=${maxAge}`);
  if (isHttps(req)) parts.push('Secure');
  return parts.join('; ');
}

function appendSetCookie(res, cookie) {
  const existing = res.getHeader('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', cookie);
  } else if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing, cookie]);
  } else {
    res.setHeader('Set-Cookie', [existing, cookie]);
  }
}

/**
 * @param {{ multiuser: boolean, password?: string|null }} options
 */
module.exports = function createAuthApiRouter(options = {}) {
  const multiuser = Boolean(options.multiuser);
  const password = typeof options.password === 'string' ? options.password : null;
  const jwtSecret = resolveJwtSecret();

  const router = Router();

  // ── POST /api/auth/register ────────────────────────────────────────────────
  router.post('/register', async (req, res) => {
    if (!multiuser) {
      return res.status(403).json({ error: 'Registration is disabled in single-password mode' });
    }

    const body = req.body || {};
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const rawPassword = typeof body.password === 'string' ? body.password : '';

    if (!username || !rawPassword) {
      return res.status(400).json({ error: 'Username and password are required' });
    }
    if (username.length < 3 || username.length > 32) {
      return res.status(400).json({ error: 'Username must be 3-32 characters' });
    }
    if (rawPassword.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }

    if (db.findUserByUsername(username)) {
      return res.status(409).json({ error: 'Username already exists' });
    }

    const passwordHash = await hashPassword(rawPassword);
    try {
      const user = db.createUser(username, passwordHash);
      return res.status(201).json({ success: true, user: { id: user.id, username: user.username } });
    } catch (err) {
      if (err && err.code === 'USERNAME_TAKEN') {
        return res.status(409).json({ error: 'Username already exists' });
      }
      console.error('[Auth register]', err);
      return res.status(500).json({ error: 'Failed to create user' });
    }
  });

  // ── POST /api/auth/login ───────────────────────────────────────────────────
  router.post('/login', async (req, res) => {
    const body = req.body || {};
    const rememberMe = Boolean(body.rememberMe);

    // 单密码模式（向后兼容）
    if (!multiuser) {
      if (password === null) {
        // 未配置密码：开放访问
        return res.json({
          success: true,
          rememberMe,
          user: { id: LEGACY_USER_ID, username: LEGACY_USERNAME },
        });
      }
      const provided = typeof body.password === 'string' ? body.password : '';
      if (provided !== password) {
        return res.status(401).json({ success: false, error: 'Invalid password' });
      }
      const encoded = Buffer.from(password).toString('base64');
      appendSetCookie(res, buildCookie(req, 'auth', encoded, { maxAge: REMEMBER_DAYS * 24 * 60 * 60 }));
      return res.json({
        success: true,
        rememberMe,
        user: { id: LEGACY_USER_ID, username: LEGACY_USERNAME },
      });
    }

    // 多用户模式：用户名 + 密码
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const rawPassword = typeof body.password === 'string' ? body.password : '';
    if (!username || !rawPassword) {
      return res.status(400).json({ error: 'Username and password are required' });
    }

    const user = db.findUserByUsername(username);
    if (!user) {
      return res.status(401).json({ error: 'Invalid username or password' });
    }

    const valid = await comparePassword(rawPassword, user.password_hash);
    if (!valid) {
      return res.status(401).json({ error: 'Invalid username or password' });
    }

    // 旧版固定盐哈希自动升级
    if (needsRehash(user.password_hash)) {
      try {
        db.updatePasswordHash(user.id, await hashPassword(rawPassword));
      } catch (err) {
        console.warn('[Auth] password hash upgrade failed', err);
      }
    }

    const expSeconds = rememberMe ? REMEMBER_DAYS * 24 * 60 * 60 : SESSION_HOURS * 60 * 60;
    const token = signToken(
      { userId: user.id, username: user.username, exp: Math.floor(Date.now() / 1000) + expSeconds },
      jwtSecret
    );
    const maxAge = rememberMe ? REMEMBER_DAYS * 24 * 60 * 60 : null;
    appendSetCookie(res, buildCookie(req, 'token', token, { maxAge }));

    return res.json({
      success: true,
      rememberMe,
      expiresIn: maxAge,
      user: { id: user.id, username: user.username },
    });
  });

  // ── POST /api/auth/logout ──────────────────────────────────────────────────
  router.post('/logout', (req, res) => {
    appendSetCookie(res, buildCookie(req, 'token', '', { maxAge: 0 }));
    appendSetCookie(res, buildCookie(req, 'auth', '', { maxAge: 0 }));
    return res.json({ success: true, message: 'Logged out' });
  });

  // ── GET /api/auth/me ───────────────────────────────────────────────────────
  router.get('/me', (req, res) => {
    if (req.user && req.user.id) {
      return res.json({ success: true, user: { id: req.user.id, username: req.user.username } });
    }
    if (!multiuser && password === null) {
      return res.json({ success: true, user: { id: LEGACY_USER_ID, username: LEGACY_USERNAME } });
    }
    return res.status(401).json({ error: 'Not authenticated' });
  });

  return router;
};

module.exports.LEGACY_USER_ID = LEGACY_USER_ID;
module.exports.LEGACY_USERNAME = LEGACY_USERNAME;
