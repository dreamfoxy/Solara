import { jsonResponse } from "../../_utils/response.ts";
import { comparePassword } from "../../_utils/crypto.ts";
import { getDb } from "../../_utils/db.ts";
import { generateToken } from "../../_utils/jwt.ts";

type LoginBody = {
  username?: string;
  password?: string;
};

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

  const token = await generateToken(
    { userId: user.id, username: user.username, exp: Math.floor(Date.now() / 1000) + 48 * 60 * 60 },
    env.JWT_SECRET || ""
  );

  const cookieSegments = [
    `token=${token}`,
    `Path=/`,
    `HttpOnly`,
    `SameSite=Lax`,
    `Max-Age=${48 * 60 * 60}`,
  ];

  return jsonResponse({
    success: true,
    user: { id: user.id, username: user.username }
  }, 200, {
    "Set-Cookie": cookieSegments.join("; "),
  });
}
