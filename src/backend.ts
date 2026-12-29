// Client for the optional save/short-link backend (Cloudflare Pages Functions +
// KV). Everything degrades gracefully: if the backend isn't available (e.g. the
// single-file offline build, or before KV is configured), callers fall back to
// the self-contained #b= link.

import { type GameData, type ItemKey, canonKey, resolveKey } from "./data";
import type { Build } from "./model";
import { decodeBuild, encodeBuild } from "./share";

/** Save a build server-side; returns a short id, or null if unavailable. */
export async function saveBuildRemote(build: Build): Promise<string | null> {
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}api/builds`, {
      method: "POST",
      body: encodeBuild(build),
      headers: { "content-type": "text/plain" },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { id?: string };
    return data.id ?? null;
  } catch {
    return null;
  }
}

/** Load a build by short id; returns the Build, or null if missing/unavailable. */
export async function loadBuildRemote(id: string): Promise<Build | null> {
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}api/builds/${encodeURIComponent(id)}`);
    if (!res.ok) return null;
    const data = (await res.json()) as { code?: string };
    return data.code ? decodeBuild(data.code) : null;
  } catch {
    return null;
  }
}

export interface SharedCheck {
  n: number;
  by: string | null;
  at: number;
}
export interface SharedList {
  build: Build;
  checks: Record<ItemKey, SharedCheck>;
}

/** Create a shared checklist for a build. Returns its id, or an error message. */
export async function createList(build: Build): Promise<{ id: string } | { error: string }> {
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}api/lists`, {
      method: "POST",
      body: encodeBuild(build),
      headers: { "content-type": "text/plain" },
    });
    if (res.status === 503 || res.status === 404) {
      return { error: "Shared checklists aren't set up on this server yet." };
    }
    const data = (await res.json()) as { id?: string; error?: string };
    return data.id ? { id: data.id } : { error: data.error || "Couldn't create the list." };
  } catch {
    return { error: "Couldn't reach the server." };
  }
}

/** Load a shared checklist. null = not found; "offline" = server unreachable. */
export async function loadList(id: string): Promise<SharedList | null | "offline"> {
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}api/lists/${encodeURIComponent(id)}`, {
      cache: "no-store",
    });
    if (res.status === 404) return null;
    if (!res.ok) return "offline";
    const data = (await res.json()) as { code?: string; checks?: Record<ItemKey, SharedCheck> };
    const build = data.code ? decodeBuild(data.code) : null;
    return build ? { build, checks: data.checks || {} } : null;
  } catch {
    return "offline";
  }
}

/** Send changed "have" amounts (null = clear) to a shared checklist. */
export async function pushChecks(
  id: string,
  changes: { key: ItemKey; n: number | null }[],
  by: string
): Promise<boolean> {
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}api/lists/${encodeURIComponent(id)}/checks`, {
      method: "POST",
      body: JSON.stringify({ by, changes }),
      headers: { "content-type": "application/json" },
    });
    return res.ok;
  } catch {
    return false;
  }
}

export interface InventoryResult {
  totals: Record<ItemKey, number>; // keyed by canonical plan keys
  distinct: number;
  source: string;
}

export interface EquipItem {
  slot: string;
  key: ItemKey; // resolved to a key present in gamedata when possible
  tier: number | null;
  rarity: string | null;
  name: string | null;
}
export interface EquipPreset {
  name: string;
  items: EquipItem[];
}
export interface EquipmentResult {
  presets: EquipPreset[];
  items: EquipItem[]; // first preset's items (convenience)
  count: number;
}

type RawEquip = { slot?: string; key?: string; tier?: number | null; rarity?: string | null; name?: string | null };

/** Pull a player's equipped gear (all presets) from Bitjita via our proxy.
 *  Returns null on failure. Item keys are resolved into the gamedata namespace. */
export async function pullEquipment(
  data: GameData,
  player: string
): Promise<EquipmentResult | null> {
  try {
    const res = await fetch(
      `${import.meta.env.BASE_URL}api/equipment?player=${encodeURIComponent(player)}`
    );
    if (!res.ok) return null;
    const d = (await res.json()) as { presets?: { name?: string; items?: RawEquip[] }[]; items?: RawEquip[] };
    const map = (arr?: RawEquip[]): EquipItem[] =>
      (arr || [])
        .filter((x) => x && x.key)
        .map((x) => ({
          slot: x.slot || "",
          key: resolveKey(data, x.key as ItemKey),
          tier: x.tier ?? null,
          rarity: x.rarity ?? null,
          name: x.name ?? null,
        }));
    let presets: EquipPreset[] = (d.presets || []).map((p, i) => ({
      name: p.name || `Preset ${i + 1}`,
      items: map(p.items),
    }));
    if (!presets.length && d.items) presets = [{ name: "Equipped", items: map(d.items) }];
    const count = presets.reduce((s, p) => s + p.items.length, 0);
    return { presets, items: presets[0]?.items ?? [], count };
  } catch {
    return null;
  }
}

export interface Region {
  id: number;
  name: string;
}
export interface MarketOrder {
  price: number;
  qty: number;
  claim: string;
  regionId: number;
  region: string;
  owner: string;
}
export interface MarketData {
  id: string;
  name: string;
  tier: number;
  sell: MarketOrder[];
  buy: MarketOrder[];
  updated: number | null;
}

/** List of market regions. */
export async function fetchRegions(): Promise<Region[]> {
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}api/market?regions=1`);
    if (!res.ok) return [];
    const d = (await res.json()) as { regions?: Region[] };
    return d.regions ?? [];
  } catch {
    return [];
  }
}

/** Buy/sell orders for an item (numeric id), across all regions. */
export async function fetchMarket(itemId: string): Promise<MarketData | null> {
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}api/market?item=${encodeURIComponent(itemId)}`);
    if (!res.ok) return null;
    return (await res.json()) as MarketData;
  } catch {
    return null;
  }
}

export interface PlayerSkill {
  name: string;
  level: number;
}
export interface PlayerProfile {
  name: string | null;
  skills: PlayerSkill[];
}

/** Pull a player's profile (name + skill levels) from Bitjita. Null on failure. */
export async function pullPlayer(player: string): Promise<PlayerProfile | null> {
  try {
    const res = await fetch(
      `${import.meta.env.BASE_URL}api/player?player=${encodeURIComponent(player)}`
    );
    if (!res.ok) return null;
    const d = (await res.json()) as { name?: string | null; skills?: PlayerSkill[] };
    return { name: d.name ?? null, skills: Array.isArray(d.skills) ? d.skills : [] };
  } catch {
    return null;
  }
}

/** Pull a claim's on-hand storage from Bitjita (via our proxy) and map it to
 *  canonical plan keys. Returns null on failure. */
export async function pullInventory(
  data: GameData,
  claim: string
): Promise<InventoryResult | null> {
  try {
    const res = await fetch(
      `${import.meta.env.BASE_URL}api/inventory?claim=${encodeURIComponent(claim)}`
    );
    if (!res.ok) return null;
    const d = (await res.json()) as { totals?: Record<string, number>; source?: string };
    const totals: Record<ItemKey, number> = {};
    for (const [k, q] of Object.entries(d.totals || {})) {
      const ck = canonKey(data, k);
      totals[ck] = (totals[ck] || 0) + (q || 0);
    }
    return { totals, distinct: Object.keys(totals).length, source: d.source || "" };
  } catch {
    return null;
  }
}
