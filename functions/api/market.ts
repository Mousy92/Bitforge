// GET /api/market?regions=1            -> list of regions
// GET /api/market?item=<numericId>     -> normalized buy/sell orders for an item
// Proxies Bitjita's market endpoints (Cloudflare edge can reach them) and returns
// a slim, CORS-enabled shape. Orders carry region/claim/owner so the client can
// filter to a specific region.

const BITJITA = "https://bitjita.com";

function json(obj: unknown, status = 200, cache = 0): Response {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "access-control-allow-origin": "*",
  };
  if (cache) headers["cache-control"] = `public, max-age=${cache}`;
  return new Response(JSON.stringify(obj), { status, headers });
}

async function getJSON(url: string): Promise<any | null> {
  try {
    const res = await fetch(url, {
      headers: { "user-agent": "bitforge/1.0 (+bitforge.mousyhub.com)", accept: "application/json" },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function normOrder(o: any) {
  return {
    price: Number(o.priceThreshold ?? o.price ?? 0),
    qty: Number(o.quantity ?? 0),
    claim: String(o.claimName ?? ""),
    regionId: Number(o.regionId ?? 0),
    region: String(o.regionName ?? ""),
    owner: String(o.ownerUsername ?? ""),
  };
}

export async function onRequestGet(context: any): Promise<Response> {
  const url = new URL(context.request.url);

  if (url.searchParams.get("regions")) {
    const data = await getJSON(`${BITJITA}/api/regions`);
    if (!Array.isArray(data)) return json({ error: "regions unavailable" }, 502);
    return json({ regions: data.map((r: any) => ({ id: Number(r.regionId), name: String(r.regionName) })) }, 200, 3600);
  }

  const item = (url.searchParams.get("item") || "").trim();
  if (!/^\d{1,20}$/.test(item)) return json({ error: "invalid item id" }, 400);

  const data = await getJSON(`${BITJITA}/api/market/item/${item}`);
  if (!data) return json({ error: "market unavailable or no such item" }, 502);

  const sell = (Array.isArray(data.sellOrders) ? data.sellOrders : []).map(normOrder).sort((a, b) => a.price - b.price);
  const buy = (Array.isArray(data.buyOrders) ? data.buyOrders : []).map(normOrder).sort((a, b) => b.price - a.price);
  return json(
    {
      id: item,
      name: data.item?.name ?? "",
      tier: data.item?.tier ?? -1,
      sell,
      buy,
      updated: data.stats?.lastUpdated ?? null,
    },
    200,
    45
  );
}
