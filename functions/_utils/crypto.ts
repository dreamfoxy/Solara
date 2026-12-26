const encoder = new TextEncoder();

// 当前密码哈希参数：PBKDF2-HMAC-SHA256，每用户独立随机盐
const PBKDF2_ITERATIONS = 600000;
const SALT_BYTES = 16;
const HASH_BYTES = 32;
const HASH_PREFIX = "pbkdf2-sha256";

// 旧版固定盐参数，仅用于兼容校验历史哈希（校验成功后会由登录接口自动升级）
const LEGACY_SALT = "solara-salt-v1";
const LEGACY_ITERATIONS = 100000;

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function hexToBytes(hex: string): Uint8Array {
  if (hex.length === 0 || hex.length % 2 !== 0 || /[^0-9a-f]/i.test(hex)) {
    throw new Error("Invalid hex string");
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let result = 0;
  for (let i = 0; i < a.length; i++) {
    result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return result === 0;
}

async function derivePbkdf2(
  password: string,
  salt: Uint8Array,
  iterations: number,
  lengthBytes: number
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    { name: "PBKDF2" },
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    key,
    lengthBytes * 8
  );
  return new Uint8Array(bits);
}

/** 生成新格式哈希：pbkdf2-sha256$<iterations>$<saltHex>$<hashHex> */
export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const derived = await derivePbkdf2(password, salt, PBKDF2_ITERATIONS, HASH_BYTES);
  return `${HASH_PREFIX}$${PBKDF2_ITERATIONS}$${bytesToHex(salt)}$${bytesToHex(derived)}`;
}

/** 旧版哈希算法（固定盐 + 100k 次 PBKDF2 + HMAC），仅用于兼容校验 */
async function legacyHashPassword(password: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    { name: "PBKDF2" },
    false,
    ["deriveKey"]
  );
  const derived = await crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: encoder.encode(LEGACY_SALT),
      iterations: LEGACY_ITERATIONS,
      hash: "SHA-256",
    },
    key,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
  const hashBuffer = await crypto.subtle.sign("HMAC", derived, encoder.encode(password));
  return bytesToHex(new Uint8Array(hashBuffer));
}

/** 是否需要用当前参数重新哈希（旧格式或迭代次数不足） */
export function needsRehash(storedHash: string): boolean {
  if (typeof storedHash !== "string" || !storedHash.startsWith(`${HASH_PREFIX}$`)) {
    return true;
  }
  const parts = storedHash.split("$");
  const iterations = Number.parseInt(parts[1] || "", 10);
  return !Number.isFinite(iterations) || iterations < PBKDF2_ITERATIONS;
}

export async function comparePassword(password: string, storedHash: string): Promise<boolean> {
  if (typeof storedHash !== "string" || storedHash.length === 0) {
    return false;
  }

  if (storedHash.startsWith(`${HASH_PREFIX}$`)) {
    const parts = storedHash.split("$");
    if (parts.length !== 4) return false;
    const iterations = Number.parseInt(parts[1], 10);
    if (!Number.isFinite(iterations) || iterations <= 0) return false;
    try {
      const salt = hexToBytes(parts[2]);
      const expected = parts[3].toLowerCase();
      if (expected.length === 0 || expected.length % 2 !== 0) return false;
      const computed = bytesToHex(
        await derivePbkdf2(password, salt, iterations, expected.length / 2)
      );
      return constantTimeEqual(computed, expected);
    } catch {
      return false;
    }
  }

  // 旧版固定盐哈希：校验通过后由调用方通过 needsRehash() 触发升级
  const legacy = await legacyHashPassword(password);
  return constantTimeEqual(legacy, storedHash.toLowerCase());
}
