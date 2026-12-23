import { jsonResponse } from "../../_utils/response.ts";

// 获取当前登录用户信息（从中间件已注入的 context.user 读取）
export async function onRequestGet(context: any): Promise<Response> {
  const user = (context as any).user;
  if (!user) {
    return jsonResponse({ error: "Not authenticated" }, 401);
  }

  return jsonResponse({
    success: true,
    user: { id: user.id, username: user.username }
  });
}
