export function getDb(env: any): any {
  // Cloudflare Pages Functions / D1
  if (env.DB && typeof env.DB.prepare === "function") {
    return env.DB;
  }
  // Vercel / Node 环境：env.DB 不存在，返回 null（可在本地扩展为 pg/mysql）
  return null;
}
