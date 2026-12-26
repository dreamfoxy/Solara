import { jsonResponse } from "../../_utils/response.ts";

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
  const { request } = context;
  const segments = [
    "token=",
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (isHttpsRequest(request)) {
    segments.push("Secure");
  }
  return jsonResponse({
    success: true,
    message: "Logged out"
  }, 200, {
    "Set-Cookie": segments.join("; "),
  });
}
