import { jsonResponse } from "../../_utils/response.ts";

export async function onRequestPost(context: any): Promise<Response> {
  return jsonResponse({
    success: true,
    message: "Logged out"
  }, 200, {
    "Set-Cookie": `token=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
  });
}
