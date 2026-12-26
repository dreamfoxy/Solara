/**
 * 安全图片 URL 校验 —— 防止 SSRF 与响应体过大（Cloudflare Workers 版）
 *   - 仅允许 http/https
 *   - 拒绝 localhost / 私网 / 链路本地 / 保留地址（字面量 IP 与常见内部域名）
 *   - 限制响应体大小（默认 5MB）
 */

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata",
  "metadata.google.internal",
]);

function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true;
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateIPv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === "::" || lower === "::1") return true;
  if (lower.startsWith("fe80:") || lower.startsWith("fc") || lower.startsWith("fd")) return true;
  const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIPv4(mapped[1]);
  return false;
}

export function isBlockedIp(ip: string): boolean {
  if (ip.includes(".") && !ip.includes(":")) return isPrivateIPv4(ip);
  if (ip.includes(":")) return isPrivateIPv6(ip);
  return true;
}

export function validateImageUrl(rawUrl: string): { ok: true; url: URL } | { ok: false; error: string } {
  let target: URL;
  try {
    target = new URL(rawUrl);
  } catch {
    return { ok: false, error: "Invalid image URL" };
  }

  if (target.protocol !== "http:" && target.protocol !== "https:") {
    return { ok: false, error: "Unsupported protocol" };
  }

  const hostname = target.hostname.toLowerCase();
  if (
    !hostname ||
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal")
  ) {
    return { ok: false, error: "Blocked hostname" };
  }

  const literal = hostname.replace(/^\[|\]$/g, "");
  if (literal.includes(":") || /^\d+\.\d+\.\d+\.\d+$/.test(literal)) {
    if (isBlockedIp(literal)) {
      return { ok: false, error: "Blocked address" };
    }
  }

  return { ok: true, url: target };
}

/** 读取响应体并限制最大字节数（Cloudflare Workers 的 Response.body 为 ReadableStream） */
export async function readResponseWithLimit(
  response: Response,
  maxBytes: number = MAX_IMAGE_BYTES
): Promise<{ ok: true; buffer: ArrayBuffer } | { ok: false; error: string; status: number }> {
  const declaredLength = Number.parseInt(response.headers.get("content-length") || "", 10);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    return { ok: false, error: "Image too large", status: 413 };
  }

  if (!response.body) {
    return { ok: true, buffer: new ArrayBuffer(0) };
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        // ignore
      }
      return { ok: false, error: "Image too large", status: 413 };
    }
    chunks.push(value);
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, buffer: merged.buffer };
}
