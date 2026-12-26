/**
 * 登录接口 —— 旧单密码模式（兼容保留）
 * POST /api/login
 *
 * 注意：多用户模式请使用 POST /api/auth/login（见 routes/auth-api.js）。
 * 本接口在未配置 PASSWORD 时直接成功；配置了 PASSWORD 时签发 auth Cookie。
 */

'use strict';

const { Router } = require('express');

const MAX_AGE_SECONDS = 48 * 60 * 60; // 48 小时

/**
 * @param {string|null} password
 * @returns {import('express').Router}
 */
module.exports = function createLoginRouter(password) {
  const router = Router();

  router.post('/', async (req, res) => {
    const body = req.body || {};
    const providedPassword = typeof body.password === 'string' ? body.password : '';

    // 未配置密码时直接成功
    if (typeof password !== 'string') {
      return res.json({ success: true });
    }

    if (providedPassword === password) {
      const encoded = Buffer.from(password).toString('base64'); // 等价于 btoa(password)
      const proto = req.headers['x-forwarded-proto'];
      const isHttps = req.secure || (proto && String(proto).split(',')[0].trim().toLowerCase() === 'https');

      const cookieParts = [
        `auth=${encoded}`,
        `Max-Age=${MAX_AGE_SECONDS}`,
        'Path=/',
        'SameSite=Lax',
        'HttpOnly',
      ];
      if (isHttps) cookieParts.push('Secure');

      res.setHeader('Set-Cookie', cookieParts.join('; '));
      return res.json({ success: true });
    }

    return res.status(401).json({ success: false });
  });

  return router;
};
