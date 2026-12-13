export async function onRequest(): Promise<Response> {
  const targets = [
    "https://solara-meting.dreamfoxy.workers.dev/api?server=netease&type=url&id=33894312&debug=1",
    "https://solara-meting.dreamfoxy.workers.dev/api?server=netease&type=search&keyword=周杰伦&debug=1",
  ];
  const out: any[] = [];
  for (const t of targets) {
    try {
      const r = await fetch(t, {
        redirect: "manual",
        headers: { "User-Agent": "Mozilla/5.0" },
      });
      const text = await r.text();
      out.push({ url: t, status: r.status, location: r.headers.get("location"), body: text.slice(0, 250) });
    } catch (e: any) {
      out.push({ url: t, error: e?.message || String(e) });
    }
  }
  return new Response(JSON.stringify(out, null, 2), {
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
