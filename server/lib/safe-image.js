/**
 * 安全图片抓取工具 —— 防止 SSRF 与响应体过大
 *   - 仅允许 http/https
 *   - 拒绝 localhost / 私网 / 链路本地 / 保留地址（同时检查字面量 IP 与 DNS 解析结果）
 *   - 手动跟随最多 3 次重定向，每一跳都重新校验
 *   - 流式读取并限制最大字节数（默认 5MB）
 *   - 仅接受 image/* 内容类型
 */

'use strict';

const dns = require('dns').promises;
const net = require('net');

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const FETCH_TIMEOUT_MS = 15000;

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata',
  'metadata.google.internal',
]);

function isPrivateIPv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true;                          // 0.0.0.0/8
  if (a === 10) return true;                         // 10.0.0.0/8
  if (a === 127) return true;                        // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true;           // 169.254.0.0/16 link-local
  if (a === 172 && b >= 16 && b <= 31) return true;  // 172.16.0.0/12
  if (a === 192 && b === 168) return true;           // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a >= 224) return true;                         // multicast / reserved
  return false;
}

function isPrivateIPv6(ip) {
  const lower = ip.toLowerCase();
  if (lower === '::' || lower === '::1') return true;
  if (lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd')) return true;
  // IPv4-mapped IPv6: ::ffff:127.0.0.1
  const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIPv4(mapped[1]);
  return false;
}

function isBlockedIp(ip) {
  if (net.isIPv4(ip)) return isPrivateIPv4(ip);
  if (net.isIPv6(ip)) return isPrivateIPv6(ip);
  return true;
}

async function validateImageUrl(rawUrl) {
  let target;
  try {
    target = new URL(rawUrl);
  } catch {
    return { ok: false, status: 400, error: 'Invalid image URL' };
  }

  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    return { ok: false, status: 400, error: 'Unsupported protocol' };
  }

  const hostname = target.hostname.toLowerCase();
  if (!hostname || BLOCKED_HOSTNAMES.has(hostname) || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    return { ok: false, status: 400, error: 'Blocked hostname' };
  }

  // 字面量 IP 直接校验
  const literal = hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(literal)) {
    if (isBlockedIp(literal)) {
      return { ok: false, status: 400, error: 'Blocked address' };
    }
    return { ok: true, url: target };
  }

  // 域名：解析所有 A/AAAA 记录，任一命中私网即拒绝
  try {
    const records = await dns.lookup(hostname, { all: true, verbatim: true });
    if (!Array.isArray(records) || records.length === 0) {
      return { ok: false, status: 400, error: 'Unresolvable hostname' };
    }
    for (const record of records) {
      if (isBlockedIp(record.address)) {
        return { ok: false, status: 400, error: 'Blocked address' };
      }
    }
  } catch {
    return { ok: false, status: 400, error: 'Unresolvable hostname' };
  }

  return { ok: true, url: target };
}

/**
 * 抓取图片（带 SSRF 防护与大小限制）
 * @returns {Promise<{ok: true, buffer: ArrayBuffer, contentType: string} | {ok: false, status: number, error: string}>}
 */
async function fetchSafeImage(rawUrl) {
  let current = rawUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const validation = await validateImageUrl(current);
    if (!validation.ok) return validation;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    let upstream;
    try {
      upstream = await fetch(validation.url.toString(), {
        signal: controller.signal,
        redirect: 'manual',
      });
    } catch {
      clearTimeout(timeoutId);
      return { ok: false, status: 502, error: 'Failed to fetch image' };
    }

    // 重定向：校验 Location 后继续下一跳
    if (upstream.status >= 300 && upstream.status < 400) {
      clearTimeout(timeoutId);
      const location = upstream.headers.get('location');
      if (!location) {
        return { ok: false, status: 502, error: 'Upstream redirect without location' };
      }
      if (hop === MAX_REDIRECTS) {
        return { ok: false, status: 502, error: 'Too many redirects' };
      }
      current = new URL(location, validation.url).toString();
      continue;
    }

    if (!upstream.ok) {
      clearTimeout(timeoutId);
      return { ok: false, status: upstream.status, error: `Upstream request failed with status ${upstream.status}` };
    }

    const contentType = upstream.headers.get('content-type') || '';
    if (!contentType.startsWith('image/')) {
      clearTimeout(timeoutId);
      return { ok: false, status: 415, error: 'Unsupported content type' };
    }

    const declaredLength = Number.parseInt(upstream.headers.get('content-length') || '', 10);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_IMAGE_BYTES) {
      clearTimeout(timeoutId);
      return { ok: false, status: 413, error: 'Image too large' };
    }

    // 流式读取并限制大小
    const chunks = [];
    let total = 0;
    try {
      if (!upstream.body) {
        return { ok: false, status: 502, error: 'Empty upstream body' };
      }
      const reader = upstream.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_IMAGE_BYTES) {
          try { await reader.cancel(); } catch {}
          return { ok: false, status: 413, error: 'Image too large' };
        }
        chunks.push(value);
      }
    } catch {
      return { ok: false, status: 502, error: 'Failed to read image' };
    } finally {
      clearTimeout(timeoutId);
    }

    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { ok: true, buffer: merged.buffer, contentType };
  }

  return { ok: false, status: 502, error: 'Too many redirects' };
}

module.exports = { fetchSafeImage, validateImageUrl, isBlockedIp };
