// Upgrade books: the Settlement Research codexes that upgrade a town. Each
// codex consumes one of the tier below, plus five research books and a stack
// of Study Journals. This works out, per book tier, what you need, what you
// already have and what's still missing, as plain totals:
//   - Scholar items (ink, pages, journals, research books, the codex)
//   - Refining supplies (refined items and what they're made of: bricks, firesand…)
//   - Raw materials to gather
// Anything you have is netted top-down, so 12 finished Wood Research means
// 12 fewer journals, refined planks, planks and polish further down.

import {
  type GameData,
  type ItemKey,
  buildingTypeName,
  professionFor,
  recipesFor,
  resolveKey,
} from "./data";

const CODEX_RE = /Settlement Research$/;

export interface Codex {
  key: ItemKey;
  name: string;
  tier: number;
}

/** Every Settlement Research codex, lowest tier first. */
export function settlementCodexes(data: GameData): Codex[] {
  return Object.entries(data.items)
    .filter(([k, v]) => CODEX_RE.test(v.n) && recipesFor(data, k).length > 0)
    .map(([key, v]) => ({ key, name: v.n, tier: v.t }))
    .sort((a, b) => a.tier - b.tier);
}

export type RowKind = "scholar" | "supply" | "raw" | "other";

export interface Row {
  key: ItemKey;
  name: string;
  tier: number;
  kind: RowKind;
  /** short label for scholar rows: Ink, Pages, Study Journals, Research, Codex */
  label: string;
  profession: string;
  craftAt?: string;
  need: number;
  have: number;
  /** still to gather or make */
  missing: number;
  /** what the missing amount takes, one level down */
  inputs: { key: ItemKey; name: string; qty: number }[];
  /** what uses it (item name -> qty), to explain a surprisingly big total */
  usedBy: { name: string; qty: number }[];
  recipeCount: number;
  /** the previous tier's codex: made in the book before (its number), or 0 = bring your own */
  fromBook?: number;
}

export interface Book {
  codex: Codex;
  index: number; // 1-based, lowest tier first
  scholar: Row[];
  supplies: Row[];
  raw: Row[];
  /** share of scholar-item units you have (0-100) */
  pct: number;
  complete: boolean;
}

function labelFor(data: GameData, k: ItemKey, codexKeys: Set<ItemKey>): string {
  if (codexKeys.has(k)) return "Codex";
  const tag = data.items[k]?.tag ?? "";
  if (tag === "Ink") return "Ink";
  if (tag === "Parchment") return "Pages";
  if (tag === "Journal") return "Study Journals";
  if (/Research$/.test(tag)) return "Research";
  return "";
}
const LABEL_ORDER = ["Ink", "Pages", "Study Journals", "Research", "Codex"];

/**
 * Plan the books from `startTier` up to `targetTier` for `count` target
 * codexes. `have` is what you hold (manual amounts and/or pulled storage).
 */
export function planBooks(
  data: GameData,
  codexes: Codex[],
  startTier: number,
  targetTier: number,
  count: number,
  have: Record<ItemKey, number>,
  chosen: Record<ItemKey, number>
): Book[] {
  const chain = codexes.filter((c) => c.tier >= startTier && c.tier <= targetTier);
  const codexKeys = new Set(codexes.map((c) => c.key));
  const left = new Map<ItemKey, number>(
    Object.entries(have).map(([k, n]) => [resolveKey(data, k), Math.max(0, n)])
  );
  const take = (k: ItemKey, want: number) => {
    const got = Math.min(left.get(k) || 0, want);
    left.set(k, (left.get(k) || 0) - got);
    return got;
  };

  const recipeOf = (k: ItemKey) => {
    const recs = recipesFor(data, k);
    if (!recs.length) return undefined;
    return recs[Math.min(chosen[k] ?? 0, recs.length - 1)];
  };
  const matsOf = (k: ItemKey): [ItemKey, number][] =>
    (recipeOf(k)?.mats || []).map(([kind, id, q]) => [resolveKey(data, `${kind}${id}`), q]);
  const nameOf = (k: ItemKey) => data.items[k]?.n ?? k;

  // Codex counts top-down: each codex made uses one of the tier below.
  const codexNeed = new Map<ItemKey, number>();
  const codexHave = new Map<ItemKey, number>();
  {
    let need = Math.max(1, Math.floor(count));
    for (let i = chain.length - 1; i >= 0 && need > 0; i--) {
      const c = chain[i];
      const got = take(c.key, need);
      codexNeed.set(c.key, need);
      codexHave.set(c.key, got);
      const r = recipeOf(c.key);
      const prevQ = matsOf(c.key).find(([k]) => codexKeys.has(k))?.[1] ?? 0;
      need = prevQ * Math.ceil((need - got) / (r?.out || 1));
    }
  }

  return chain.map((codex, ci) => {
    const need = codexNeed.get(codex.key) ?? 0;
    const got = codexHave.get(codex.key) ?? 0;

    // Everything this codex is made from, stopping at the previous codex.
    const depth = new Map<ItemKey, number>();
    const visit = (k: ItemKey, path: Set<ItemKey>): number => {
      if (k !== codex.key && codexKeys.has(k)) {
        depth.set(k, 0);
        return 0;
      }
      const c = depth.get(k);
      if (c !== undefined) return c;
      const mats = matsOf(k);
      if (!mats.length || path.has(k)) {
        depth.set(k, 0);
        return 0;
      }
      const next = new Set(path).add(k);
      let max = 0;
      for (const [m] of mats) max = Math.max(max, visit(m, next) + 1);
      depth.set(k, max);
      return max;
    };
    visit(codex.key, new Set());

    // Supplies: the refined items research books use, and what those are made of.
    // Kept in research order, each refined item followed by its base material
    // and then the smaller additive (e.g. Refined Brick, Brick, Firesand).
    const supplyKeys = new Set<ItemKey>();
    const researchKeys = [...depth.keys()]
      .filter((k) => /Research$/.test(data.items[k]?.tag ?? "") && !codexKeys.has(k))
      .sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
    for (const k of researchKeys) {
      for (const [m] of matsOf(k)) {
        if (labelFor(data, m, codexKeys) || !recipeOf(m)) continue;
        supplyKeys.add(m);
        const parts = matsOf(m).filter(([x]) => recipeOf(x)).sort((a, b) => b[1] - a[1]);
        for (const [x] of parts) supplyKeys.add(x);
      }
    }
    const supplyOrder = new Map([...supplyKeys].map((k, i) => [k, i]));

    // Net top-down: consumers (higher depth) before what they're made from.
    const demand = new Map<ItemKey, number>([[codex.key, need]]);
    const usedBy = new Map<ItemKey, Map<string, number>>();
    const rows: Row[] = [];
    const order = [...depth.keys()].sort((a, b) => depth.get(b)! - depth.get(a)!);
    for (const k of order) {
      const qty = demand.get(k) || 0;
      if (qty <= 0) continue;
      const isCodex = k === codex.key;
      const isPrev = !isCodex && codexKeys.has(k);
      const prevIdx = isPrev ? chain.findIndex((c) => c.key === k) : -1;
      // The previous codex is made in the book before (already netted there).
      const h = isCodex ? got : isPrev && prevIdx >= 0 ? 0 : take(k, qty);
      const missing = qty - h;
      const r = isPrev ? undefined : recipeOf(k);
      const inputs: Row["inputs"] = [];
      if (r && missing > 0) {
        const batches = Math.ceil(missing / (r.out || 1));
        for (const [m, q] of matsOf(k)) {
          demand.set(m, (demand.get(m) || 0) + q * batches);
          if (!usedBy.has(m)) usedBy.set(m, new Map());
          usedBy.get(m)!.set(nameOf(k), (usedBy.get(m)!.get(nameOf(k)) || 0) + q * batches);
          inputs.push({ key: m, name: nameOf(m), qty: q * batches });
        }
      }
      const label = labelFor(data, k, codexKeys);
      const kind: RowKind = label ? "scholar" : supplyKeys.has(k) ? "supply" : r || isPrev ? "other" : "raw";
      rows.push({
        key: k,
        name: nameOf(k),
        tier: data.items[k]?.t ?? 0,
        kind,
        label,
        profession: professionFor(data, k, chosen),
        craftAt: r && r.bt ? buildingTypeName(data, r.bt) || undefined : undefined,
        need: qty,
        have: h,
        missing,
        inputs,
        usedBy: [...(usedBy.get(k) || new Map()).entries()]
          .map(([name, qty]) => ({ name, qty }))
          .sort((a, b) => b.qty - a.qty),
        recipeCount: isPrev ? 0 : recipesFor(data, k).length,
        fromBook: isPrev ? (prevIdx >= 0 ? prevIdx + 1 : 0) : undefined,
      });
    }

    const byLabel = (a: Row, b: Row) =>
      LABEL_ORDER.indexOf(a.label) - LABEL_ORDER.indexOf(b.label) || a.name.localeCompare(b.name);
    const scholar = rows.filter((r) => r.kind === "scholar" && r.fromBook === undefined).sort(byLabel);
    // The previous codex sits just above the codex it goes into.
    const prev = rows.filter((r) => r.fromBook !== undefined);
    const scholarAll = [
      ...scholar.filter((r) => r.label !== "Codex"),
      ...prev,
      ...scholar.filter((r) => r.label === "Codex"),
    ];
    const byProf = (a: Row, b: Row) => a.profession.localeCompare(b.profession) || a.name.localeCompare(b.name);
    const supplies = rows
      .filter((r) => r.kind === "supply")
      .sort((a, b) => supplyOrder.get(a.key)! - supplyOrder.get(b.key)!);
    const raw = rows.filter((r) => r.kind === "raw").sort(byProf);

    const units = scholarAll.reduce((n, r) => n + r.need, 0);
    const haveU = scholarAll.reduce((n, r) => n + Math.min(r.have, r.need), 0);
    return {
      codex,
      index: ci + 1,
      scholar: scholarAll,
      supplies,
      raw,
      pct: units ? Math.round((haveU / units) * 100) : 100,
      complete: got >= need,
    };
  });
}
