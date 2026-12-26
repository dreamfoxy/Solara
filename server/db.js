/**
 * 数据库模块 —— 使用 Node.js 22.5+ 内置 node:sqlite 替代 Cloudflare D1
 * 无需任何原生编译，开箱即用
 *
 * 表结构与 Cloudflare 版本（schema.sql）保持一致，支持多用户按 user_id 隔离：
 *   - users           (id, username, password_hash, created_at)
 *   - playback_store  (id, user_id, key, value, updated_at, UNIQUE(user_id, key))
 *   - favorites_store (id, user_id, key, value, updated_at, UNIQUE(user_id, key))
 */

'use strict';

const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
const path = require('path');
const fs = require('fs');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const DB_PATH  = path.join(DATA_DIR, 'solara.db');

// 确保数据目录存在
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const db = new DatabaseSync(DB_PATH);

// 启用 WAL 模式提升写入性能
db.exec("PRAGMA journal_mode = WAL");
db.exec("PRAGMA synchronous = NORMAL");
db.exec("PRAGMA foreign_keys = ON");

// 与 Cloudflare 版本一致的收藏键名集合
const FAVORITE_KEYS = new Set([
  'favoriteSongs',
  'currentFavoriteIndex',
  'favoritePlayMode',
  'favoritePlaybackTime',
]);

function getTableForKey(key) {
  return FAVORITE_KEYS.has(key) ? 'favorites_store' : 'playback_store';
}

function randomId() {
  return crypto.randomBytes(16).toString('hex');
}

// 初始化表（与 schema.sql 对齐）
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id            TEXT PRIMARY KEY,
    username      TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    created_at    TEXT DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS playback_store (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key        TEXT NOT NULL,
    value      TEXT,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(user_id, key)
  );
  CREATE TABLE IF NOT EXISTS favorites_store (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key        TEXT NOT NULL,
    value      TEXT,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(user_id, key)
  );
  CREATE INDEX IF NOT EXISTS idx_playback_user  ON playback_store(user_id);
  CREATE INDEX IF NOT EXISTS idx_favorites_user ON favorites_store(user_id);
  CREATE INDEX IF NOT EXISTS idx_users_username ON users(username);
`);

console.log(`[DB] SQLite initialized at ${DB_PATH}`);

// ─── 用户表 ───────────────────────────────────────────────────────────────────

const _findUserByUsername = db.prepare(
  'SELECT id, username, password_hash FROM users WHERE username = ?'
);
const _findUserById = db.prepare(
  'SELECT id, username, created_at FROM users WHERE id = ?'
);
const _insertUser = db.prepare(
  'INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)'
);
const _updatePasswordHash = db.prepare(
  'UPDATE users SET password_hash = ? WHERE id = ?'
);

function findUserByUsername(username) {
  return _findUserByUsername.get(username) || null;
}

function findUserById(id) {
  return _findUserById.get(id) || null;
}

function createUser(username, passwordHash) {
  const id = randomId();
  try {
    _insertUser.run(id, username, passwordHash);
  } catch (err) {
    if (String(err && err.message).includes('UNIQUE')) {
      const conflict = new Error('Username already exists');
      conflict.code = 'USERNAME_TAKEN';
      throw conflict;
    }
    throw err;
  }
  return { id, username };
}

function updatePasswordHash(userId, passwordHash) {
  _updatePasswordHash.run(passwordHash, userId);
}

/**
 * 单密码 / 开放访问模式使用的固定本地用户（id 与 routes/auth-api.js 的 LEGACY_USER_ID 一致）
 * 该用户不可通过密码登录：password_hash 为无效占位符，comparePassword 永远返回 false
 */
function ensureLocalUser(userId) {
  if (_findUserById.get(userId)) return;
  try {
    _insertUser.run(userId, userId, '!disabled');
  } catch (err) {
    // 并发下已存在则忽略
    if (!String(err && err.message).includes('UNIQUE')) throw err;
  }
}

// ─── 用户数据（按 user_id 隔离） ───────────────────────────────────────────────

const _selectAll = {
  playback_store: db.prepare('SELECT key, value FROM playback_store WHERE user_id = ?'),
  favorites_store: db.prepare('SELECT key, value FROM favorites_store WHERE user_id = ?'),
};

const _upsert = {
  playback_store: db.prepare(
    `INSERT INTO playback_store (id, user_id, key, value, updated_at)
     VALUES (?, ?, ?, ?, datetime('now'))
     ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ),
  favorites_store: db.prepare(
    `INSERT INTO favorites_store (id, user_id, key, value, updated_at)
     VALUES (?, ?, ?, ?, datetime('now'))
     ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ),
};

const _delete = {
  playback_store:  db.prepare('DELETE FROM playback_store  WHERE user_id = ? AND key = ?'),
  favorites_store: db.prepare('DELETE FROM favorites_store WHERE user_id = ? AND key = ?'),
};

/**
 * 按键名批量读取（限定当前用户）
 * @param {string} userId
 * @param {string[]} keys
 * @returns {Record<string, string|null>}
 */
function getMany(userId, keys) {
  const data = {};
  keys.forEach(k => (data[k] = null));

  const grouped = { playback_store: [], favorites_store: [] };
  keys.forEach(key => grouped[getTableForKey(key)].push(key));

  for (const [table, tableKeys] of Object.entries(grouped)) {
    if (tableKeys.length === 0) continue;
    const placeholders = tableKeys.map(() => '?').join(',');
    const stmt = db.prepare(
      `SELECT key, value FROM ${table} WHERE user_id = ? AND key IN (${placeholders})`
    );
    const rows = stmt.all(userId, ...tableKeys);
    rows.forEach(row => (data[row.key] = row.value));
  }

  return data;
}

/**
 * 读取当前用户全部数据
 * @param {string} userId
 * @returns {Record<string, string|null>}
 */
function getAll(userId) {
  const data = {};
  const rows = [
    ..._selectAll.playback_store.all(userId),
    ..._selectAll.favorites_store.all(userId),
  ];
  rows.forEach(row => (data[row.key] = row.value));
  return data;
}

/**
 * 批量写入（限定当前用户）
 * @param {string} userId
 * @param {Array<[string, unknown]>} entries
 * @returns {number}
 */
function setMany(userId, entries) {
  const grouped = { playback_store: [], favorites_store: [] };
  entries.forEach(([key, value]) => {
    grouped[getTableForKey(key)].push([key, value == null ? '' : String(value)]);
  });

  db.exec('BEGIN');
  try {
    for (const [table, pairs] of Object.entries(grouped)) {
      pairs.forEach(([key, value]) => _upsert[table].run(randomId(), userId, key, value));
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return entries.length;
}

/**
 * 批量删除（限定当前用户）
 * @param {string} userId
 * @param {string[]} keys
 * @returns {number}
 */
function deleteMany(userId, keys) {
  const grouped = { playback_store: [], favorites_store: [] };
  keys.forEach(key => grouped[getTableForKey(key)].push(key));

  db.exec('BEGIN');
  try {
    for (const [table, tableKeys] of Object.entries(grouped)) {
      tableKeys.forEach(key => _delete[table].run(userId, key));
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return keys.length;
}

module.exports = {
  findUserByUsername,
  findUserById,
  createUser,
  updatePasswordHash,
  ensureLocalUser,
  getMany,
  getAll,
  setMany,
  deleteMany,
};
