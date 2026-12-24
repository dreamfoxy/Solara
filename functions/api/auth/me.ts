import { jsonResponse } from "../../_utils/response.ts";
import { getUserFromRequest } from "../../_utils/auth.ts";

// 获取当前登录用户信息（从请求 token 解析，兼容中间件未注入 context.user 的运行时）
export async function onRequestGet(context: any): Promise<Response> {
  const { request, env } = context;
  const user = await getUserFromRequest(request, env);

  if (!user) {
    return jsonResponse({ error: "Not authenticated" }, 401);
  }

  return jsonResponse({
    success: true,
    user: { id: user.id, username: user.username }
  });
}