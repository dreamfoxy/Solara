const DEFAULT_API_BASE_URL = "https://music-api.gdstudio.xyz/api.php";
const KUWO_HOST_PATTERN = /(^|\.)kuwo\.cn$/i;
const SAFE_RESPONSE_HEADERS = ["content-type", "cache-control", "accept-ranges", "content-length", "content-range", "etag", "last-modified", "expires"];

const BROWSER_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MAX_UPSTREAM_ATTEMPTS = 6;
const RETRY_BASE_DELAY_MS = 350;
const RETRY_MAX_DELAY_MS = 1200;

// 备用音源：标准 Meting 协议。GD 音乐台宕机/被拦截时自动切换。
// 第一顺位为自建 Worker（自有可控），其后为公共服务兜底。
const FALLBACK_PROVIDERS = [
  { name: "meting.liveling.top", baseUrl: "https://meting.liveling.top/api", supportsSearch: true },
  { name: "163.hyc.moe", baseUrl: "https://163.hyc.moe/api", supportsSearch: false },
];

const TYPE_MAP: Record<string, string> = {
  url: "url",
  search: "search",
  playlist: "playlist",
  lyric: "lrc",
  pic: "pic",
};

function createCorsHeaders(init?: Headers): Headers {
  const headers = new Headers();
  if (init) {
    for (const [key, value] of init.entries()) {
      if (SAFE_RESPONSE_HEADERS.includes(key.toLowerCase())) {
        headers.set(key, value);
      }
    }
  }
  if (!headers.has("Cache-Control")) {
    headers.set("Cache-Control", "no-store");
  }
  headers.set("Access-Control-Allow-Origin", "*");
  return headers;
}

function handleOptions(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,HEAD,OPTIONS",
      "Access-Control-Allow-Headers": "*",
      "Access-Control-Max-Age": "86400",
    },
  });
}

function isAllowedKuwoHost(hostname: string): boolean {
  if (!hostname) return false;
  return KUWO_HOST_PATTERN.test(hostname);
}

function normalizeKuwoUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl);
    if (!isAllowedKuwoHost(parsed.hostname)) {
      return null;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    parsed.protocol = "http:";
    return parsed;
  } catch {
    return null;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function shouldRetryUpstream(status: number, text: string): boolean {
  const trimmed = text.trim();
  if (status !== 200 || !trimmed) return true;
  if (trimmed.startsWith("<")) return true;
  if (trimmed.includes("__CF$cv$params") || trimmed.includes("challenge-platform")) return true;
  if (trimmed.includes('"error"') || trimmed.includes('"status":0')) return true;
  if (trimmed === "[]") return true;
  return false;
}

function isHardFailure(status: number): boolean {
  return status === 500 || status === 502 || status === 521 || status === 522 || status === 524;
}

async function fetchUpstreamWithRetry(apiUrl: URL): Promise<{ upstream: Response; responseText: string; success: boolean }> {
  let lastUpstream: Response | null = null;
  let lastText = "";

  for (let attempt = 1; attempt <= MAX_UPSTREAM_ATTEMPTS; attempt++) {
    try {
      const upstream = await fetch(apiUrl.toString(), {
        headers: {
          "User-Agent": BROWSER_USER_AGENT,
          "Accept": "application/json, text/plain, */*",
        },
      });
      lastUpstream = upstream;
      lastText = await upstream.text();

      if (!shouldRetryUpstream(upstream.status, lastText)) {
        return { upstream, responseText: lastText, success: true };
      }

      if (isHardFailure(upstream.status)) {
        console.warn(`[Upstream DOWN] status=${upstream.status}, switching to fallback immediately`);
        break;
      }

      console.warn(`[Upstream RETRY] attempt ${attempt}/${MAX_UPSTREAM_ATTEMPTS}, status=${upstream.status}, body=${lastText.slice(0, 80)}`);
    } catch (err) {
      console.warn(`[Upstream ERROR] attempt ${attempt}/${MAX_UPSTREAM_ATTEMPTS}`, err);
      if (attempt === MAX_UPSTREAM_ATTEMPTS) break;
    }

    if (attempt < MAX_UPSTREAM_ATTEMPTS) {
      await sleep(Math.min(RETRY_BASE_DELAY_MS * attempt, RETRY_MAX_DELAY_MS));
    }
  }

  return { upstream: lastUpstream as Response, responseText: lastText, success: false };
}

function toHttps(raw: string): string {
  return typeof raw === "string" ? raw.replace(/^http:\/\//i, "https://") : "";
}

function extractSongId(rawUrl: string): string {
  try {
    return new URL(rawUrl).searchParams.get("id") || "";
  } catch {
    const match = rawUrl.match(/[?&]id=([^&]+)/);
    return match ? decodeURIComponent(match[1]) : "";
  }
}

// Meting 搜索结果 -> Solara 搜索结果
function convertSearchItems(items: any[], count: number): string {
  return JSON.stringify(items.slice(0, count).map((item) => {
    const id = extractSongId(item.url || "");
    return {
      id,
      name: item.title || "",
      artist: item.author || "",
      album: "",
      pic_id: toHttps(item.pic || ""),
      url_id: id,
      lyric_id: id,
      source: "netease",
    };
  }).filter((item) => item.id));
}

// Meting 歌单结果 -> Solara 雷达所需的网易云原始结构
function convertPlaylistItems(items: any[], limit: number): string {
  const tracks = items.slice(0, limit).map((item) => {
    const id = extractSongId(item.url || "");
    const pic = toHttps(item.pic || "");
    return {
      id,
      name: item.title || "",
      ar: [{ name: item.author || "" }],
      al: { name: "", pic, picUrl: pic, pic_str: pic },
    };
  }).filter((track) => track.id);
  return JSON.stringify({ playlist: { tracks } });
}

async function fetchFromFallback(url: URL): Promise<{ text: string; provider: string } | null> {
  const types = url.searchParams.get("types") || "";
  const metingType = TYPE_MAP[types];
  if (!metingType) return null;

  const source = url.searchParams.get("source") || "netease";
  if (source !== "netease") {
    console.warn(`[Fallback] source=${source} not supported by fallback providers`);
    return null;
  }

  for (const provider of FALLBACK_PROVIDERS) {
    if (types === "search" && !provider.supportsSearch) continue;

    try {
      const apiUrl = new URL(provider.baseUrl);
      apiUrl.searchParams.set("server", "netease");
      apiUrl.searchParams.set("type", metingType);
      if (types === "search") {
        apiUrl.searchParams.set("keyword", url.searchParams.get("name") || "");
      } else {
        apiUrl.searchParams.set("id", url.searchParams.get("id") || "");
      }

      const resp = await fetch(apiUrl.toString(), {
        headers: {
          "User-Agent": BROWSER_USER_AGENT,
          "Accept": "application/json, text/plain, */*",
        },
        redirect: "manual",
      });

      let converted: string | null = null;

      if (types === "url" || types === "pic") {
        let location = resp.headers.get("location") || "";
        if (!location && resp.status === 200 && resp.url && resp.url !== apiUrl.toString()) {
          location = resp.url;
        }
        // 兜底：部分运行时 manual 模式拿不到 Location，改用 follow 读取最终 URL
        if (!location) {
          try {
            const followed = await fetch(apiUrl.toString(), {
              headers: { "User-Agent": BROWSER_USER_AGENT },
              redirect: "follow",
            });
            if (followed.url && followed.url !== apiUrl.toString()) {
              location = followed.url;
            }
            if (followed.body) await followed.body.cancel();
          } catch {
            // ignore
          }
        }
        if (location) {
          converted = types === "url"
            ? JSON.stringify({
                url: location,
                br: Number(url.searchParams.get("br")) || 320,
                from: provider.name,
              })
            : JSON.stringify({ url: toHttps(location) });
        }
      } else if (types === "search" || types === "playlist") {
        if (resp.status === 200) {
          const text = await resp.text();
          try {
            const data = JSON.parse(text);
            if (Array.isArray(data) && data.length > 0) {
              converted = types === "search"
                ? convertSearchItems(data, Number(url.searchParams.get("count")) || 20)
                : convertPlaylistItems(data, Math.min(Number(url.searchParams.get("limit")) || 20, 200));
            }
          } catch {
            console.warn(`[Fallback] ${provider.name} returned non-JSON for ${types}`);
          }
        }
      } else if (types === "lyric") {
        if (resp.status === 200) {
          const text = await resp.text();
          if (text && !text.trim().startsWith("<") && !text.includes('"error"')) {
            converted = JSON.stringify({ lyric: text });
          }
        }
      }

      if (converted) {
        console.log(`[Fallback OK] ${provider.name} types=${types}`);
        return { text: converted, provider: provider.name };
      }
      console.warn(`[Fallback FAIL] ${provider.name} types=${types} status=${resp.status}`);
    } catch (err) {
      console.warn(`[Fallback ERROR] ${provider.name} types=${types}`, err);
    }
  }

  return null;
}

async function proxyKuwoAudio(targetUrl: string, request: Request): Promise<Response> {
  const normalized = normalizeKuwoUrl(targetUrl);
  if (!normalized) {
    return new Response("Invalid target", { status: 400 });
  }

  const init: RequestInit = {
    method: request.method,
    headers: {
      "User-Agent": request.headers.get("User-Agent") ?? "Mozilla/5.0",
      "Referer": "https://www.kuwo.cn/",
    },
  };

  const rangeHeader = request.headers.get("Range");
  if (rangeHeader) {
    (init.headers as Record<string, string>)["Range"] = rangeHeader;
  }

  const upstream = await fetch(normalized.toString(), init);
  const headers = createCorsHeaders(upstream.headers);
  if (!headers.has("Cache-Control")) {
    headers.set("Cache-Control", "public, max-age=3600");
  }

  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers,
  });
}

async function proxyApiRequest(url: URL, request: Request, waitUntil?: (promise: Promise<any>) => void, apiBaseUrl: string = DEFAULT_API_BASE_URL): Promise<Response> {
  const cache = caches.default;

  const cacheUrl = new URL(url.toString());
  cacheUrl.searchParams.delete("s");
  cacheUrl.searchParams.delete("nocache");

  const cacheKey = new Request(cacheUrl.toString(), {
    method: request.method,
    headers: request.headers
  });

  const bypassCache = url.searchParams.get("nocache") === "true";
  if (request.method === "GET" && !bypassCache) {
    try {
      const cachedResponse = await cache.match(cacheKey);
      if (cachedResponse) {
        console.log(`[Cache HIT] ${url.toString()}`);
        const response = new Response(cachedResponse.body, cachedResponse);
        response.headers.set("X-Cache-Status", "HIT");
        response.headers.set("Access-Control-Expose-Headers", "X-Cache-Status");
        return response;
      }
    } catch (err) {
      console.warn(`[Cache ERROR] ${url.toString()}`, err);
    }
  }

  console.log(`[Cache MISS] Fetching from upstream: ${url.toString()}`);

  const apiUrl = new URL(apiBaseUrl);
  url.searchParams.forEach((value, key) => {
    if (key === "target" || key === "callback" || key === "s" || key === "nocache") {
      return;
    }
    apiUrl.searchParams.set(key, value);
  });

  if (!apiUrl.searchParams.has("types")) {
    return new Response("Missing types", { status: 400 });
  }

  const primary = await fetchUpstreamWithRetry(apiUrl);
  let responseText = primary.responseText;
  let upstream = primary.upstream;
  let sourceLabel = "primary";

  if (!primary.success) {
    const fallback = await fetchFromFallback(url);
    if (fallback) {
      responseText = fallback.text;
      sourceLabel = fallback.provider;
      upstream = new Response("ok", { status: 200 });
      console.log(`[API Source] fallback -> ${fallback.provider}`);
    } else {
      console.warn(`[API Source] all providers failed for types=${url.searchParams.get("types")}`);
      const source = url.searchParams.get("source") || "netease";
      if (source !== "netease" && source) {
        // 备用源仅支持 netease，明确告知前端，便于调试台定位
        responseText = JSON.stringify({
          error: `主音源暂时不可用，备用音源暂不支持 ${source}`,
          retryable: true,
          suggest_source: "netease",
        });
        upstream = new Response("ok", { status: 200 });
      }
    }
  }

  const headers = createCorsHeaders(upstream.headers);
  if (!headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json; charset=utf-8");
  }

  headers.set("X-Cache-Status", "MISS");
  headers.set("X-API-Source", sourceLabel);
  headers.set("Access-Control-Expose-Headers", "X-Cache-Status, X-API-Source");

  const isSearch = url.searchParams.get("types") === "search";
  const isEmptyResult = responseText.trim() === "[]";
  const isHtml = responseText.trim().startsWith("<");
  const isError = responseText.includes('"error"') || responseText.includes('"status":0') || isHtml;

  let shouldCache = upstream.status === 200 && request.method === "GET" && !isError && !bypassCache;
  if (isSearch && isEmptyResult) {
    shouldCache = false;
  }

  if (shouldCache) {
    headers.set("Cache-Control", "public, s-maxage=300, max-age=300");
  } else {
    headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
  }

  const response = new Response(responseText, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers,
  });

  if (shouldCache && waitUntil) {
    waitUntil(cache.put(cacheKey, response.clone()));
    console.log(`[Cache PUT] Saved to cache: ${url.toString()}`);
  }

  return response;
}

export async function onRequest({ request, waitUntil, env }: { request: Request; waitUntil: (promise: Promise<any>) => void; env: any }): Promise<Response> {
  const apiBaseUrl = (typeof env?.API_BASE_URL === "string" && env.API_BASE_URL) ? env.API_BASE_URL : DEFAULT_API_BASE_URL;
  if (request.method === "OPTIONS") {
    return handleOptions();
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405 });
  }

  const url = new URL(request.url);
  const target = url.searchParams.get("target");

  if (target) {
    return proxyKuwoAudio(target, request);
  }

  return proxyApiRequest(url, request, waitUntil, apiBaseUrl);
}
