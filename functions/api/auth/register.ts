import { jsonResponse } from "../../_utils/response.ts";
import { hashPassword } from "../../_utils/crypto.ts";
import { getDb } from "../../_utils/db.ts";

type RegisterBody = {
  username?: string;
  password?: string;
};

export async function onRequestPost(context: any): Promise<Response> {
  const { request, env } = context;
  const db = getDb(env);
  if (!db) {
    return jsonResponse({ error: "Database not configured" }, 500);
  }

  let body: RegisterBody;
  try {
    body = (await request.json()) as RegisterBody;
  } catch {
    return jsonResponse({ error: "Invalid JSON" }, 400);
  }

  const { username, password } = body;
  if (!username || !password) {
    return jsonResponse({ error: "Username and password are required" }, 400);
  }
  if (typeof username !== "string" || typeof password !== "string") {
    return jsonResponse({ error: "Username and password must be strings" }, 400);
  }
  if (username.length < 3 || username.length > 32) {
    return jsonResponse({ error: "Username must be 3-32 characters" }, 400);
  }
  if (password.length < 6) {
    return jsonResponse({ error: "Password must be at least 6 characters" }, 400);
  }

  const existing = await db.prepare(
    "SELECT id FROM users WHERE username = ?1"
  ).bind(username).first();

  if (existing) {
    return jsonResponse({ error: "Username already exists" }, 409);
  }

  const passwordHash = await hashPassword(password);

  const result = await db.prepare(
    "INSERT INTO users (username, password_hash) VALUES (?1, ?2) RETURNING id, username, created_at"
  ).bind(username, passwordHash).first();

  if (!result) {
    return jsonResponse({ error: "Failed to create user" }, 500);
  }

  return jsonResponse({
    success: true,
    user: { id: result.id, username: result.username }
  }, 201);
}
