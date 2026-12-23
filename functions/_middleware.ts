const PUBLIC_PATH_PATTERNS = [
  /^\/login(?:\/|$)/,
  /^\/api\/login(?:\/|$)/,
  /^\/api\/auth\/register(?:\/|$)/,
];

const PUBLIC_FILE_EXTENSIONS = new Set([
  ".css", ".js", ".png", ".svg", ".jpg", ".jpeg", ".gif", ".webp",
  ".ico", ".txt", ".map", ".json", ".woff", ".woff2",
]);

function hasPublicExtension(pathname: string): boolean {
  const lastDotIndex = pathname.lastIndexOf(".");
  if (lastDotIndex === -1) return false;
  const extension = pathname.slice(lastDotIndex).toLowerCase();
  return PUBLIC_FILE_EXTENSIONS.has(extension);
}

function isPublicPath(pathname: string): boolean {
  return (
    PUBLIC_PATH_PATTERNS.some((pattern) => pattern.test(pathname)) ||
    hasPublicExtension(pathname)
  );
}

async function authMiddleware(context: any) {
  const { request, env, next } = context;

  // 未设置 JWT_SECRET 时退化为旧的单密码模式（向后兼容）
  if (!env.JWT_SECRET) {
    const password = env.PASSWORD;
    if (typeof password !== "string") {
      return context.next();
    }
    const url = new URL(request.url);
    if (url.hostname === "127.0.0.1" || url.hostname === "localhost") {
      return context.next();
    }
    const pathname = url.pathname;
    if (isPublicPath(pathname)) {
      return context.next();
    }

    const cookieHeader = request.headers.get("Cookie") || "";
    const cookies: Record<string, string> = {};
    cookieHeader.split(";").forEach((part) => {
      const separatorIndex = part.indexOf("=");
      if (separatorIndex === -1) return;
      const key = part.slice(0, separatorIndex).trim();
      const value = part.slice(separatorIndex + 1).trim();
      if (key) cookies[key] = value;
    });

    if (cookies.auth && cookies.auth === btoa(password)) {
      return context.next();
    }

    if (pathname.startsWith("/proxy") || pathname.startsWith("/api/") || pathname.startsWith("/palette")) {
      return new Response(JSON.stringify({ error: "Unauthorized", message: "Login required" }), {
        status: 401,
        headers: { "Content-Type": "application/json; charset=utf-8" },
      });
    }

    const loginUrl = new URL("/login", url);
    return Response.redirect(loginUrl.toString(), 302);
  }

  // 多用户模式：基于 JWT 的认证
  const url = new URL(request.url);
  const pathname = url.pathname;

  if (isPublicPath(pathname)) {
    return context.next();
  }

  const token =
    request.headers.get("authorization")?.replace("Bearer ", "")
    || request.headers.get("cookie")?.match(/token=([^;]+)/)?.[1];

  if (!token) {
    if (pathname.startsWith("/api/")) {
      return new Response(JSON.stringify({ error: "Unauthorized", message: "Login required" }), {
        status: 401,
        headers: { "Content-Type": "application/json; charset=utf-8" },
      });
    }
    return Response.redirect(new URL("/login", url).toString(), 302);
  }

  let payload: any;
  try {
    payload = await verifyTokenFromEnv(token, env.JWT_SECRET);
    (context as any).user = { id: payload.userId, username: payload.username };
  } catch {
    if (pathname.startsWith("/api/")) {
      return new Response(JSON.stringify({ error: "Unauthorized", message: "Invalid or expired token" }), {
        status: 401,
        headers: { "Content-Type": "application/json; charset=utf-8" },
      });
    }
    return Response.redirect(new URL("/login", url).toString(), 302);
  }

  return context.next();
}

async function verifyTokenFromEnv(token: string, secret: string): Promise<any> {
  const encoder = new TextEncoder();
  const keyData = encoder.encode(secret);
  const key = await crypto.subtle.importKey(
    "raw",
    keyData,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"]
  );

  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Invalid token format");

  const decodeBase64Url = (str: string) => {
    let base64 = str.replace(/-/g, "+").replace(/_/g, "/");
    while (base64.length % 4) base64 += "=";
    return atob(base64);
  };

  const headerPayload = decodeBase64Url(parts[0]) + "." + decodeBase64Url(parts[1]);
  const signature = decodeBase64Url(parts[2]);

  const data = encoder.encode(headerPayload);
  const sigData = encoder.encode(signature);

  const valid = await crypto.subtle.verify(
    { name: "HMAC", hash: "SHA-256" },
    key,
    sigData
  );

  if (!valid) throw new Error("Invalid signature");

  return JSON.parse(decodeBase64Url(parts[1]));
}

async function i18nMiddleware(context: any) {
  const { env, next } = context;
  const response = await next();
  const language = env.language || env.LANGUAGE;

  if (language === "ENG" && response.headers.get("content-type")?.includes("text/html")) {
    return new HTMLRewriter().on("head", {
      element(element: any) {
        element.prepend(`<script>window.SITE_LANGUAGE = "ENG";</script>`, { html: true });
      }
    }).transform(response);
  }

  return response;
}

export const onRequest = [authMiddleware, i18nMiddleware];
