import { jsonResponse } from "../_utils/response.ts";
import { getDb } from "../_utils/db.ts";
import { getUserFromRequest } from "../_utils/auth.ts";

const JSON_HEADERS = {
  "Content-Type": "application/json",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

type StorageData = Record<string, string | null>;

type JsonBody = {
  data?: Record<string, unknown>;
  keys?: unknown;
};

const FAVORITE_KEYS = new Set([
  "favoriteSongs",
  "currentFavoriteIndex",
  "favoritePlayMode",
  "favoritePlaybackTime",
]);

const TABLES = {
  playback: "playback_store",
  favorites: "favorites_store",
} as const;

type TableName = (typeof TABLES)[keyof typeof TABLES];

function getTableForKey(key: string): TableName {
  if (FAVORITE_KEYS.has(key)) {
    return TABLES.favorites;
  }
  return TABLES.playback;
}

async function ensureTables(db: any): Promise<void> {
  if (!db) return;
  await db.batch([
    db.prepare(
      "CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP)"
    ),
    db.prepare(
      "CREATE TABLE IF NOT EXISTS playback_store (id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))), user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, key TEXT NOT NULL, value TEXT, updated_at TEXT DEFAULT CURRENT_TIMESTAMP, UNIQUE(user_id, key))"
    ),
    db.prepare(
      "CREATE TABLE IF NOT EXISTS favorites_store (id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))), user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, key TEXT NOT NULL, value TEXT, updated_at TEXT DEFAULT CURRENT_TIMESTAMP, UNIQUE(user_id, key))"
    ),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_playback_user ON playback_store(user_id)"),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_favorites_user ON favorites_store(user_id)"),
  ]);
}

async function handleGet(request: Request, context: any): Promise<Response> {
  const { env } = context;
  const db = getDb(env);
  const url = new URL(request.url);

  if (!db) {
    return jsonResponse({ d1Available: false, data: {} });
  }

  const statusOnly = url.searchParams.get("status");
  if (statusOnly) {
    return jsonResponse({ d1Available: true });
  }

  await ensureTables(db);

  const user = await getUserFromRequest(request, env);
  const userId = user?.id;
  if (!userId) {
    return jsonResponse({ error: "Not authenticated" }, 401);
  }

  const keysParam = url.searchParams.get("keys") || "";
  const keys = keysParam
    .split(",")
    .map((key) => key.trim())
    .filter(Boolean);

  const data: StorageData = {};
  let rows: Array<{ key: string; value: string | null }> = [];

  if (keys.length > 0) {
    const groupedKeys = keys.reduce(
      (acc, key) => {
        const table = getTableForKey(key);
        acc[table].push(key);
        return acc;
      },
      { [TABLES.playback]: [] as string[], [TABLES.favorites]: [] as string[] }
    );

    const results: Array<{ key: string; value: string | null }> = [];
    for (const [table, tableKeys] of Object.entries(groupedKeys)) {
      if (tableKeys.length === 0) continue;
      const placeholders = tableKeys.map(() => "?").join(",");
      const statement = db.prepare(
        `SELECT key, value FROM ${table} WHERE user_id = ? AND key IN (${placeholders})`
      ).bind(userId, ...tableKeys);
      const result = await statement.all();
      const rowsResult = (result as any).results || result.results || [];
      results.push(...rowsResult);
    }
    rows = results;
    keys.forEach((key) => {
      data[key] = null;
    });
  } else {
    const playbackResult = await db.prepare(
      `SELECT key, value FROM playback_store WHERE user_id = ?`
    ).bind(userId).all();
    const favoriteResult = await db.prepare(
      `SELECT key, value FROM favorites_store WHERE user_id = ?`
    ).bind(userId).all();
    rows = [
      ...(((playbackResult as any).results || playbackResult.results || []) as any[]),
      ...(((favoriteResult as any).results || favoriteResult.results || []) as any[]),
    ];
  }

  rows.forEach((row) => {
    if (!row || typeof row.key !== "string") return;
    data[row.key] = row.value;
  });

  return jsonResponse({ d1Available: true, data });
}

async function handlePost(request: Request, context: any): Promise<Response> {
  const { env } = context;
  const db = getDb(env);

  if (!db) {
    return jsonResponse({ d1Available: false, data: {} });
  }

  const user = await getUserFromRequest(request, env);
  const userId = user?.id;
  if (!userId) {
    return jsonResponse({ error: "Not authenticated" }, 401);
  }

  const body = (await request.json().catch(() => ({}))) as JsonBody;
  const payload = body.data && typeof body.data === "object" ? body.data : null;

  if (!payload || Array.isArray(payload)) {
    return jsonResponse({ error: "Invalid payload" }, 400);
  }

  const entries = Object.entries(payload).filter(([key]) => Boolean(key));
  if (entries.length === 0) {
    return jsonResponse({ d1Available: true, updated: 0 });
  }

  await ensureTables(db);

  const groupedStatements: Record<string, any[]> = {
    [TABLES.playback]: [],
    [TABLES.favorites]: [],
  };

  entries.forEach(([key, value]) => {
    const storedValue = value == null ? "" : String(value);
    const table = getTableForKey(key);
    groupedStatements[table].push(
      db.prepare(
        `INSERT INTO ${table} (user_id, key, value, updated_at) VALUES (?1, ?2, ?3, datetime('now')) ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      ).bind(userId, key, storedValue)
    );
  });

  const batches: Promise<unknown>[] = [];
  Object.values(groupedStatements).forEach((statements) => {
    if (statements.length > 0) {
      batches.push(db.batch(statements));
    }
  });

  await Promise.all(batches);
  return jsonResponse({ d1Available: true, updated: entries.length });
}

async function handleDelete(request: Request, context: any): Promise<Response> {
  const { env } = context;
  const db = getDb(env);

  if (!db) {
    return jsonResponse({ d1Available: false });
  }

  const user = await getUserFromRequest(request, env);
  const userId = user?.id;
  if (!userId) {
    return jsonResponse({ error: "Not authenticated" }, 401);
  }

  const body = (await request.json().catch(() => ({}))) as JsonBody;
  const keys = Array.isArray(body.keys)
    ? body.keys.filter((key): key is string => typeof key === "string" && Boolean(key))
    : [];

  if (keys.length === 0) {
    return jsonResponse({ d1Available: true, deleted: 0 });
  }

  await ensureTables(db);

  const groupedStatements: Record<string, any[]> = {
    [TABLES.playback]: [],
    [TABLES.favorites]: [],
  };

  keys.forEach((key) => {
    const table = getTableForKey(key);
    groupedStatements[table].push(
      db.prepare(`DELETE FROM ${table} WHERE user_id = ? AND key = ?`).bind(userId, key)
    );
  });

  const batches: Promise<unknown>[] = [];
  Object.values(groupedStatements).forEach((statements) => {
    if (statements.length > 0) {
      batches.push(db.batch(statements));
    }
  });

  await Promise.all(batches);
  return jsonResponse({ d1Available: true, deleted: keys.length });
}

export async function onRequest(context: any): Promise<Response> {
  const { request } = context;
  const method = (request.method || "GET").toUpperCase();

  if (method === "OPTIONS") {
    return new Response(null, { status: 204, headers: JSON_HEADERS });
  }

  if (method === "GET") {
    return handleGet(request, context);
  }

  if (method === "POST") {
    return handlePost(request, context);
  }

  if (method === "DELETE") {
    return handleDelete(request, context);
  }

  return jsonResponse({ error: "Method not allowed" }, 405);
}

// Vercel 入口（web-style fetch handler）
export async function fetch(request: Request): Promise<Response> {
  return onRequest({ request, env: process.env } as any);
}
