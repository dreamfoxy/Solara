-- Solara 多用户数据库建表脚本
-- 适用于 Cloudflare D1（Cloudflare Pages）或兼容 SQLite 的数据库
-- 在 Cloudflare Dashboard 的 D1 数据库 Query 标签页中执行

-- 1. 用户表
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

-- 2. 播放数据表（原 playback_store，增加 user_id 隔离）
CREATE TABLE IF NOT EXISTS playback_store (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value TEXT,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(user_id, key)
);

-- 3. 收藏数据表（原 favorites_store，增加 user_id 隔离）
CREATE TABLE IF NOT EXISTS favorites_store (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value TEXT,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(user_id, key)
);

-- 4. 索引
CREATE INDEX IF NOT EXISTS idx_playback_user ON playback_store(user_id);
CREATE INDEX IF NOT EXISTS idx_favorites_user ON favorites_store(user_id);
CREATE INDEX IF NOT EXISTS idx_users_username ON users(username);

-- 说明：
-- 所有用户的播放列表、收藏、设置等数据都按 user_id 隔离存储，
-- 不同用户之间的数据完全独立，互不可见。
