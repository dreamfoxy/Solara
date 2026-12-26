import { jsonResponse } from "../../_utils/response.ts";
import { comparePassword, hashPassword, needsRehash } from "../../_utils/crypto.ts";
import { getDb } from "../../_utils/db.ts";
import { generateToken } from "../../_utils/jwt.ts";

type LoginBody = {
  username?: string;
  password?: string;
  rememberMe?: boolean;
};

// 记住我：7 天；否则会话级（浏览器关闭失效）
const REMEMBER_DAYS = 7;
const SESSION_HOURS = 48;

function isHttpsRequest(request: Request): boolean {
  const proto = request.headers.get("x-forwarded-proto");
  if (proto) {
    return proto.split(",")[0].trim().toLowerCase() === "https";
  }
  try {
    return new URL(request.url).protocol === "https:";
  } catch {
    return false;
  }
}

export async function onRequestPost(context: any): Promise<Response> {
  const { request, env } = context;
  const db = getDb(env);
  if (!db) {
    return jsonResponse({ error: "Database not configured" }, 500);
  }

  let body: LoginBody;
  try {
    body = (await request.json()) as LoginBody;
  } catch {
    return jsonResponse({ error: "Invalid JSON" }, 400);
  }

  const { username, password } = body;
  const rememberMe = Boolean(body.rememberMe);
  if (!username || !password) {
    return jsonResponse({ error: "Username and password are required" }, 400);
  }

  const user = await db.prepare(
    "SELECT id, username, password_hash FROM users WHERE username = ?1"
  ).bind(username).first() as { id: string; username: string; password_hash: string } | null;

  if (!user) {
    return jsonResponse({ error: "Invalid username or password" }, 401);
  }

  const valid = await comparePassword(password, user.password_hash);
  if (!valid) {
    return jsonResponse({ error: "Invalid username or password" }, 401);
  }

  // 旧版固定盐哈希在登录成功后自动升级为每用户随机盐哈希
  if (needsRehash(user.password_hash)) {
    try {
      const upgradedHash = await hashPassword(password);
      await db.prepare("UPDATE users SET password_hash = ?1 WHERE id = ?2")
        .bind(upgradedHash, user.id)
        .run();
    } catch (err) {
      console.warn("[Auth] password hash upgrade failed", err);
    }
  }

  const maxAge = rememberMe ? REMEMBER_DAYS * 24 * 60 * 60 : null;
  const expSeconds = rememberMe ? REMEMBER_DAYS * 24 * 60 * 60 : SESSION_HOURS * 60 * 60;

  const token = await generateToken(
    { userId: user.id, username: user.username, exp: Math.floor(Date.now() / 1000) + expSeconds },
    env.JWT_SECRET || ""
  );

  const cookieSegments = [
    `token=${token}`,
    `Path=/`,
    `HttpOnly`,
    `SameSite=Lax`,
  ];
  // 记住我才写 Max-Age；否则为会话 cookie
  if (maxAge) {
    cookieSegments.push(`Max-Age=${maxAge}`);
  }
  if (isHttpsRequest(request)) {
    cookieSegments.push("Secure");
  }

  // Token 仅通过 HttpOnly Cookie 下发，响应体不返回 token，避免被前端 JS 读取
  return jsonResponse({
    success: true,
    rememberMe: rememberMe,
    expiresIn: rememberMe ? maxAge : null,
    user: { id: user.id, username: user.username }
  }, 200, {
    "Set-Cookie": cookieSegments.join("; "),
  });
}
