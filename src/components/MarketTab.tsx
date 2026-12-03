import { useEffect, useMemo, useState } from "react";
import type { GameData } from "../data";
import { type MarketData, type MarketOrder, type Region, fetchMarket, fetchRegions } from "../backend";

// Regional market tracker. Pick a region, build a watchlist of items, and see
// the best buy/sell prices (and orders) in that region — pulled from Bitjita.

const REGION_LS = "bitforge:marketregion";
const WATCH_LS = "bitforge:watchlist";

interface Watch {
  id: string;
  name: string;
  tier: number;
}
type Cell = MarketData | null | "loading";

function inRegion(o: MarketOrder, region: number): boolean {
  return region === 0 || o.regionId === region;
}
function best(orders: MarketOrder[], region: number, kind: "sell" | "buy"): MarketOrder | null {
  const r = orders.filter((o) => inRegion(o, region));
  if (!r.length) return null;
  return kind === "sell"
    ? r.reduce((a, b) => (b.price < a.price ? b : a))
    : r.reduce((a, b) => (b.price > a.price ? b : a));
}
const fmt = (n: number) => n.toLocaleString();

export function MarketTab({ data }: { data: GameData }) {
  const [regions, setRegions] = useState<Region[]>([]);
  const [region, setRegion] = useState<number>(() => {
    try {
      return Number(localStorage.getItem(REGION_LS)) || 0;
    } catch {
      return 0;
    }
  });
  const [watch, setWatch] = useState<Watch[]>(() => {
    try {
      const r = localStorage.getItem(WATCH_LS);
      return r ? (JSON.parse(r) as Watch[]) : [];
    } catch {
      return [];
    }
  });
  const [cells, setCells] = useState<Record<string, Cell>>({});
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [tierFilter, setTierFilter] = useState<number | null>(null);

  useEffect(() => {
    fetchRegions().then(setRegions);
  }, []);
  function pickRegion(r: number) {
    setRegion(r);
    try {
      localStorage.setItem(REGION_LS, String(r));
    } catch {
      /* ignore */
    }
  }
  function persistWatch(next: Watch[]) {
    setWatch(next);
    try {
      localStorage.setItem(WATCH_LS, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  }

  async function load(id: string) {
    setCells((c) => ({ ...c, [id]: "loading" }));
    const d = await fetchMarket(id);
    setCells((c) => ({ ...c, [id]: d }));
  }
  // Load any watched item that isn't loaded yet.
  useEffect(() => {
    for (const w of watch) if (cells[w.id] === undefined) load(w.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watch]);
  async function refreshAll() {
    setBusy(true);
    await Promise.all(watch.map((w) => load(w.id)));
    setBusy(false);
  }

  function addItem(id: string, name: string, tier: number) {
    if (watch.some((w) => w.id === id)) return;
    persistWatch([...watch, { id, name, tier }]);
    setQ("");
  }
  function removeItem(id: string) {
    persistWatch(watch.filter((w) => w.id !== id));
  }

  // Item search over our catalog (skip packages / untradeable cruft).
  const results = useMemo(() => {
    const term = q.trim().toLowerCase();
    if (!term) return [];
    const out: { id: string; name: string; tier: number }[] = [];
    for (const [key, it] of Object.entries(data.items)) {
      if (it.tag === "Package") continue;
      if (tierFilter != null && it.t !== tierFilter) continue;
      if (!it.n.toLowerCase().includes(term)) continue;
      out.push({ id: key.slice(1), name: it.n, tier: it.t });
    }
    // name-start matches first, then alphabetical; the dropdown scrolls.
    return out.sort((a, b) => {
      const as = a.name.toLowerCase().startsWith(term) ? 0 : 1;
      const bs = b.name.toLowerCase().startsWith(term) ? 0 : 1;
      return as - bs || a.name.localeCompare(b.name);
    });
  }, [q, data, tierFilter]);

  const shownWatch = tierFilter == null ? watch : watch.filter((w) => w.tier === tierFilter);

  const regionName = region === 0 ? "all regions" : regions.find((r) => r.id === region)?.name ?? "region";

  return (
    <main className="layout single">
      <div className="panel">
        <div className="panel-head">
          <h2>Market tracker</h2>
          <div className="spacer" />
          <label className="calc-conf">
            <span className="muted small">Region</span>
            <select value={region} onChange={(e) => pickRegion(Number(e.target.value))}>
              <option value={0}>All regions</option>
              {regions.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="hint">
          Watch items and see the best <b>buy</b> and <b>sell</b> prices in {regionName}, from{" "}
          <a href="https://bitjita.com" target="_blank" rel="noreferrer">
            Bitjita
          </a>{" "}
          market orders. Prices are in hexcoin.
        </p>

        <div className="tier-row" style={{ marginBottom: 10 }}>
          <span>Tier</span>
          <button className={tierFilter === null ? "tchip on" : "tchip"} onClick={() => setTierFilter(null)}>
            Any
          </button>
          {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((t) => (
            <button
              key={t}
              className={tierFilter === t ? "tchip on" : "tchip"}
              onClick={() => setTierFilter(tierFilter === t ? null : t)}
            >
              {t}
            </button>
          ))}
        </div>

        <div className="calc-lookup">
          <input
            className="search"
            placeholder="🔍 Add an item to watch… (e.g. rough leather, plank, ingot)"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          {results.length > 0 && (
            <ul className="calc-lookup-results">
              {results.length > 80 && (
                <li className="cl-count">{results.length} matches — scroll, or refine your search</li>
              )}
              {results.slice(0, 120).map((r) => (
                <li key={r.id}>
                  <button onClick={() => addItem(r.id, r.name, r.tier)}>
                    <span className="cl-name">
                      {r.name}
                      {r.tier > 0 && <span className="m-tier">T{r.tier}</span>}
                    </span>
                    <span className="cl-rate">+ watch</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {watch.length > 0 && (
          <div className="market-bulk">
            <button className="btn ghost small" disabled={busy} onClick={refreshAll}>
              {busy ? "Refreshing…" : "↻ Refresh prices"}
            </button>
          </div>
        )}

        {watch.length === 0 ? (
          <p className="calc-note" style={{ marginTop: 16 }}>
            Add items above to start tracking their market prices. Switch region any time — prices
            update to that region's orders.
          </p>
        ) : shownWatch.length === 0 ? (
          <p className="calc-note" style={{ marginTop: 16 }}>
            No watched items at tier {tierFilter}. Clear the tier filter to see the rest.
          </p>
        ) : (
          <div className="market-list">
            {shownWatch.map((w) => (
              <MarketRow
                key={w.id}
                w={w}
                cell={cells[w.id]}
                region={region}
                onRemove={() => removeItem(w.id)}
              />
            ))}
          </div>
        )}
      </div>
    </main>
  );
}

function MarketRow({
  w,
  cell,
  region,
  onRemove,
}: {
  w: Watch;
  cell: Cell;
  region: number;
  onRemove: () => void;
}) {
  const [open, setOpen] = useState(false);
  const d = cell && cell !== "loading" ? cell : null;
  const sellBest = d ? best(d.sell, region, "sell") : null;
  const buyBest = d ? best(d.buy, region, "buy") : null;
  const sellList = d ? d.sell.filter((o) => inRegion(o, region)) : [];
  const buyList = d ? d.buy.filter((o) => inRegion(o, region)) : [];
  const spread = sellBest && buyBest ? sellBest.price - buyBest.price : null;

  return (
    <div className="market-row">
      <div className="mr-head" onClick={() => setOpen((o) => !o)}>
        <span className="mr-chev">{open ? "▾" : "▸"}</span>
        <span className="mr-name">
          {w.name}
          {w.tier > 0 && <span className="m-tier">T{w.tier}</span>}
        </span>
        <span className="spacer" />
        {cell === "loading" ? (
          <span className="muted small">loading…</span>
        ) : (
          <>
            <span className="mr-price sell" title="Lowest sell (cheapest to buy)">
              {sellBest ? fmt(sellBest.price) : "—"}
              <em>sell</em>
            </span>
            <span className="mr-price buy" title="Highest buy (best to sell into)">
              {buyBest ? fmt(buyBest.price) : "—"}
              <em>buy</em>
            </span>
          </>
        )}
        <button
          className="mr-x"
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          title="Stop watching"
        >
          ×
        </button>
      </div>
      {open && d && (
        <div className="mr-body">
          {spread != null && (
            <div className="mr-spread muted small">
              spread {fmt(spread)} · {sellList.length} sell / {buyList.length} buy orders
            </div>
          )}
          <div className="mr-orders">
            <div className="mr-col">
              <div className="mr-col-h sell">Sell (buy from)</div>
              {sellList.slice(0, 10).map((o, i) => (
                <OrderLine key={i} o={o} showRegion={region === 0} />
              ))}
              {!sellList.length && <div className="muted small">no sell orders</div>}
            </div>
            <div className="mr-col">
              <div className="mr-col-h buy">Buy (sell to)</div>
              {buyList.slice(0, 10).map((o, i) => (
                <OrderLine key={i} o={o} showRegion={region === 0} />
              ))}
              {!buyList.length && <div className="muted small">no buy orders</div>}
            </div>
          </div>
        </div>
      )}
      {open && cell === null && <div className="mr-body muted small">No market data for this item.</div>}
    </div>
  );
}

function OrderLine({ o, showRegion }: { o: MarketOrder; showRegion: boolean }) {
  return (
    <div className="mr-order">
      <span className="mr-o-price">{fmt(o.price)}</span>
      <span className="mr-o-qty">×{fmt(o.qty)}</span>
      <span className="mr-o-claim" title={o.owner ? `${o.claim} · ${o.owner}` : o.claim}>
        {o.claim}
        {showRegion && o.region ? ` (${o.region})` : ""}
      </span>
    </div>
  );
}
