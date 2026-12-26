/**
 * 认证工具 —— 与 functions/_utils/crypto.ts、jwt.ts 保持算法兼容
 *   - 密码：PBKDF2-HMAC-SHA256，每用户随机盐，格式 pbkdf2-sha256$<iterations>$<saltHex>$<hashHex>
 *   - 旧版固定盐哈希（solara-salt-v1）仍可校验，登录成功后自动升级
 *   - Token：HS256 JWT，HMAC-SHA256 签名
 */

'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PBKDF2_ITERATIONS = 600000;
const SALT_BYTES = 16;
const HASH_BYTES = 32;
const HASH_PREFIX = 'pbkdf2-sha256';

const LEGACY_SALT = 'solara-salt-v1';
const LEGACY_ITERATIONS = 100000;

function derivePbkdf2(password, salt, iterations, lengthBytes) {
  return new Promise((resolve, reject) => {
    crypto.pbkdf2(password, salt, iterations, lengthBytes, 'sha256', (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

function legacyHashPassword(password) {
  return new Promise((resolve, reject) => {
    // 旧版 WebCrypto deriveKey(HMAC-SHA-256) 派生的密钥长度为 SHA-256 块大小 64 字节，
    // 再对 password 做 HMAC-SHA256
    crypto.pbkdf2(password, LEGACY_SALT, LEGACY_ITERATIONS, 64, 'sha256', (err, derived) => {
      if (err) return reject(err);
      const hmac = crypto.createHmac('sha256', derived).update(password).digest('hex');
      resolve(hmac);
    });
  });
}

function timingSafeEqualStrings(a, b) {
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(SALT_BYTES);
  const derived = await derivePbkdf2(password, salt, PBKDF2_ITERATIONS, HASH_BYTES);
  return `${HASH_PREFIX}$${PBKDF2_ITERATIONS}$${salt.toString('hex')}$${derived.toString('hex')}`;
}

function needsRehash(storedHash) {
  if (typeof storedHash !== 'string' || !storedHash.startsWith(`${HASH_PREFIX}$`)) {
    return true;
  }
  const parts = storedHash.split('$');
  const iterations = Number.parseInt(parts[1] || '', 10);
  return !Number.isFinite(iterations) || iterations < PBKDF2_ITERATIONS;
}

async function comparePassword(password, storedHash) {
  if (typeof storedHash !== 'string' || storedHash.length === 0) {
    return false;
  }

  if (storedHash.startsWith(`${HASH_PREFIX}$`)) {
    const parts = storedHash.split('$');
    if (parts.length !== 4) return false;
    const iterations = Number.parseInt(parts[1], 10);
    if (!Number.isFinite(iterations) || iterations <= 0) return false;
    try {
      const salt = Buffer.from(parts[2], 'hex');
      const expected = parts[3].toLowerCase();
      if (!expected || expected.length % 2 !== 0) return false;
      const computed = (await derivePbkdf2(password, salt, iterations, expected.length / 2)).toString('hex');
      return timingSafeEqualStrings(computed, expected);
    } catch {
      return false;
    }
  }

  const legacy = await legacyHashPassword(password);
  return timingSafeEqualStrings(legacy, storedHash.toLowerCase());
}

// ─── JWT（HS256） ──────────────────────────────────────────────────────────────

function base64UrlEncode(input) {
  return Buffer.from(input).toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function base64UrlDecodeToString(str) {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/')
    .padEnd(str.length + ((4 - (str.length % 4)) % 4), '=');
  return Buffer.from(padded, 'base64').toString('utf8');
}

function base64UrlDecodeToBuffer(str) {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/')
    .padEnd(str.length + ((4 - (str.length % 4)) % 4), '=');
  return Buffer.from(padded, 'base64');
}

function signToken(payload, secret) {
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payloadB64 = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${header}.${payloadB64}`;
  const signature = crypto.createHmac('sha256', secret).update(signingInput).digest();
  return `${signingInput}.${base64UrlEncode(signature)}`;
}

function verifyToken(token, secret) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new Error('Invalid token format');

  const signingInput = `${parts[0]}.${parts[1]}`;
  const expected = crypto.createHmac('sha256', secret).update(signingInput).digest();
  const provided = base64UrlDecodeToBuffer(parts[2]);
  if (expected.length !== provided.length || !crypto.timingSafeEqual(expected, provided)) {
    throw new Error('Invalid signature');
  }

  const payload = JSON.parse(base64UrlDecodeToString(parts[1]));
  if (payload.exp && Date.now() >= payload.exp * 1000) {
    throw new Error('Token expired');
  }
  return payload;
}

// ─── 密钥管理 ──────────────────────────────────────────────────────────────────

let cachedSecret = null;

/**
 * 解析 JWT 密钥：
 *   1. 环境变量 JWT_SECRET
 *   2. 未设置时回退到 PASSWORD（兼容旧部署），并打印告警
 *   3. 都未设置时生成随机密钥并持久化到数据目录，保证重启后会话仍有效
 */
function resolveJwtSecret(dataDir) {
  if (cachedSecret) return cachedSecret;

  const envSecret = process.env.JWT_SECRET;
  if (typeof envSecret === 'string' && envSecret.length > 0) {
    cachedSecret = envSecret;
    return cachedSecret;
  }

  const password = process.env.PASSWORD;
  if (typeof password === 'string' && password.length > 0) {
    console.warn('[Auth] JWT_SECRET 未设置，暂以 PASSWORD 作为 JWT 密钥；建议在 docker-compose 中配置 JWT_SECRET');
    cachedSecret = password;
    return cachedSecret;
  }

  const dir = dataDir || process.env.DATA_DIR || path.join(__dirname, '..', '..', 'data');
  const secretFile = path.join(dir, '.jwt_secret');
  try {
    if (fs.existsSync(secretFile)) {
      const stored = fs.readFileSync(secretFile, 'utf8').trim();
      if (stored.length >= 32) {
        cachedSecret = stored;
        return cachedSecret;
      }
    }
    const generated = crypto.randomBytes(48).toString('base64url');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(secretFile, generated, { mode: 0o600 });
    console.warn(`[Auth] JWT_SECRET 未设置，已生成随机密钥并保存到 ${secretFile}`);
    cachedSecret = generated;
    return cachedSecret;
  } catch (err) {
    console.error('[Auth] 无法持久化 JWT 密钥，使用进程内临时密钥', err);
    cachedSecret = crypto.randomBytes(48).toString('base64url');
    return cachedSecret;
  }
}

module.exports = {
  hashPassword,
  comparePassword,
  needsRehash,
  signToken,
  verifyToken,
  resolveJwtSecret,
};
