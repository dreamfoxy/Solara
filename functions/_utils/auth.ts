import { verifyToken } from "./jwt.ts";

export type AuthUser = { id: string; username: string };

/**
 * 从请求头 / Cookie 中提取并验证 JWT，返回当前用户。
 * 中间件的 context.user 在部分 Pages 运行时不会传递到处理器，
 * 因此各处理器统一通过此函数自行解析，保证多用户隔离可靠。
 */
export async function getUserFromRequest(
  request: Request,
  env: any
): Promise<AuthUser | null> {
  const authHeader = request.headers.get("authorization") || "";
  const cookieHeader = request.headers.get("cookie") || "";

  const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  const cookieMatch = cookieHeader.match(/(?:^|;\s*)token=([^;]+)/);
  const token = bearer || (cookieMatch ? cookieMatch[1] : "");

  if (!token) return null;

  try {
    const payload = await verifyToken(token, env?.JWT_SECRET || "");
    if (!payload || !payload.userId) return null;
    return { id: payload.userId, username: payload.username };
  } catch {
    return null;
  }
}