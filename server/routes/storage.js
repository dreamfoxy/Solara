/**
 * 存储接口 —— 与 Cloudflare Pages Functions 版本对齐
 * GET  /api/storage          读取（全量或指定 keys），按当前用户 user_id 隔离
 * GET  /api/storage?status=1 可用性检查
 * POST /api/storage          批量写入
 * DELETE /api/storage        批量删除
 */

'use strict';

const { Router } = require('express');
const db = require('../db');

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type,Authorization',
};

function jsonResponse(res, body, status = 200) {
  return res.status(status).set(JSON_HEADERS).json(body);
}

module.exports = function createStorageRouter() {
  const router = Router();

  // CORS preflight
  router.options('/', (req, res) => {
    res.status(204).set(JSON_HEADERS).end();
  });

  // 当前登录用户（单密码模式下由认证中间件注入 local 用户）
  const getUserId = (req) => (req.user && req.user.id) || null;

  // GET /api/storage
  router.get('/', (req, res) => {
    const userId = getUserId(req);
    if (!userId) {
      return jsonResponse(res, { error: 'Not authenticated' }, 401);
    }

    const { status, keys: keysParam } = req.query;

    // 可用性检查（放在鉴权之后，避免匿名探测）
    if (status !== undefined) {
      return jsonResponse(res, { d1Available: true });
    }

    const keys = keysParam
      ? String(keysParam).split(',').map(k => k.trim()).filter(Boolean)
      : [];

    try {
      const data = keys.length > 0 ? db.getMany(userId, keys) : db.getAll(userId);
      return jsonResponse(res, { d1Available: true, data });
    } catch (err) {
      console.error('[Storage GET]', err);
      return jsonResponse(res, { error: 'Internal error' }, 500);
    }
  });

  // POST /api/storage
  router.post('/', (req, res) => {
    const userId = getUserId(req);
    if (!userId) {
      return jsonResponse(res, { error: 'Not authenticated' }, 401);
    }

    const body = req.body || {};
    const payload = body.data && typeof body.data === 'object' && !Array.isArray(body.data)
      ? body.data
      : null;

    if (!payload) {
      return jsonResponse(res, { error: 'Invalid payload' }, 400);
    }

    const entries = Object.entries(payload).filter(([key]) => Boolean(key));
    if (entries.length === 0) {
      return jsonResponse(res, { d1Available: true, updated: 0 });
    }

    try {
      const updated = db.setMany(userId, entries);
      return jsonResponse(res, { d1Available: true, updated });
    } catch (err) {
      console.error('[Storage POST]', err);
      return jsonResponse(res, { error: 'Internal error' }, 500);
    }
  });

  // DELETE /api/storage
  router.delete('/', (req, res) => {
    const userId = getUserId(req);
    if (!userId) {
      return jsonResponse(res, { error: 'Not authenticated' }, 401);
    }

    const body = req.body || {};
    const keys = Array.isArray(body.keys)
      ? body.keys.filter(k => typeof k === 'string' && Boolean(k))
      : [];

    if (keys.length === 0) {
      return jsonResponse(res, { d1Available: true, deleted: 0 });
    }

    try {
      const deleted = db.deleteMany(userId, keys);
      return jsonResponse(res, { d1Available: true, deleted });
    } catch (err) {
      console.error('[Storage DELETE]', err);
      return jsonResponse(res, { error: 'Internal error' }, 500);
    }
  });

  return router;
};
