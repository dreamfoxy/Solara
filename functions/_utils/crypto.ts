const encoder = new TextEncoder();

export async function hashPassword(password: string): Promise<string> {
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
      salt: encoder.encode("solara-salt-v1"),
      iterations: 100000,
      hash: "SHA-256",
    },
    key,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
  const hashBuffer = await crypto.subtle.sign("HMAC", derived, encoder.encode(password));
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function comparePassword(password: string, storedHash: string): Promise<boolean> {
  const computed = await hashPassword(password);
  // 使用时间恒等比较防止时序攻击
  if (computed.length !== storedHash.length) return false;
  let result = 0;
  for (let i = 0; i < computed.length; i++) {
    result |= computed.charCodeAt(i) ^ storedHash.charCodeAt(i);
  }
  return result === 0;
}
