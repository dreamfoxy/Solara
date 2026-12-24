const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** base64url 字符串 -> 原始字节（避免 UTF-8 往返破坏二进制） */
function base64UrlToBytes(str: string): Uint8Array {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/").padEnd(
    str.length + ((4 - (str.length % 4)) % 4),
    "="
  );
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** 原始字节 -> base64url 字符串 */
function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** base64url -> UTF-8 文本 */
function base64UrlDecodeToString(str: string): string {
  return decoder.decode(base64UrlToBytes(str));
}

function encodeBase64Url(str: string): string {
  return bytesToBase64Url(encoder.encode(str));
}

export async function generateToken(payload: any, secret: string): Promise<string> {
  const header = encodeBase64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payloadB64 = encodeBase64Url(JSON.stringify(payload));
  const signingInput = header + "." + payloadB64;

  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const signature = await crypto.subtle.sign(
    { name: "HMAC", hash: "SHA-256" },
    key,
    encoder.encode(signingInput)
  );
  const sigB64 = bytesToBase64Url(new Uint8Array(signature));

  return signingInput + "." + sigB64;
}

export async function verifyToken(token: string, secret: string): Promise<any> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Invalid token format");

  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"]
  );

  const headerPayload = parts[0] + "." + parts[1];
  const signatureBytes = base64UrlToBytes(parts[2]);
  const data = encoder.encode(headerPayload);

  const valid = await crypto.subtle.verify(
    { name: "HMAC", hash: "SHA-256" },
    key,
    signatureBytes,
    data
  );

  if (!valid) throw new Error("Invalid signature");

  const payload = JSON.parse(base64UrlDecodeToString(parts[1]));

  if (payload.exp && Date.now() >= payload.exp * 1000) {
    throw new Error("Token expired");
  }

  return payload;
}