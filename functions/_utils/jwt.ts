const encoder = new TextEncoder();

function decodeBase64Url(str: string): string {
  let base64 = str.replace(/-/g, "+").replace(/_/g, "/");
  while (base64.length % 4) base64 += "=";
  return decodeURIComponent(
    Array.from(atob(base64))
      .map((c) => "%" + c.charCodeAt(0).toString(16).padStart(2, "0"))
      .join("")
  );
}

function encodeBase64Url(str: string): string {
  const bytes = encoder.encode(str);
  const binary = Array.from(bytes)
    .map((b) => String.fromCharCode(b))
    .join("");
  let base64 = btoa(binary);
  return base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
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
  const sigB64 = encodeBase64Url(String.fromCharCode(...Array.from(new Uint8Array(signature))));

  return signingInput + "." + sigB64;
}

export async function verifyToken(token: string, secret: string): Promise<any> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"]
  );

  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Invalid token format");

  const headerPayload = parts[0] + "." + parts[1];
  const signature = decodeBase64Url(parts[2]);

  const data = encoder.encode(headerPayload);
  const sigData = encoder.encode(signature);

  const valid = await crypto.subtle.verify(
    { name: "HMAC", hash: "SHA-256" },
    key,
    sigData
  );

  if (!valid) throw new Error("Invalid signature");

  const payload = JSON.parse(decodeBase64Url(parts[1]));

  // 检查过期时间
  if (payload.exp && Date.now() >= payload.exp * 1000) {
    throw new Error("Token expired");
  }

  return payload;
}
