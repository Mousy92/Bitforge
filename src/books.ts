// Upgrade books: the Settlement Research codexes that upgrade a town. Each tier's
// codex consumes the previous tier's, plus five research books and a stack of
// Study Journals, so they have to be made in order. This turns a target tier
// into "chapters" (one per codex, lowest first), each an ordered to-do list from
// gathering up to binding the codex, netted against what you already have.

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

export interface BookLine {
  /** unique within a chapter: part key + item key */
  id: string;
  key: ItemKey;
  name: string;
  tier: number;
  profession: string;
  craftable: boolean;
  craftAt?: string;
  /** total this part calls for */
  qty: number;
  /** covered by what you already have (pulled storage) */
  fromStock: number;
  /** still to gather or make */
  todo: number;
  /** crafts needed when one craft makes several */
  crafts?: number;
  /** step within the part: 1 = gather, then each processing layer */
  step: number;
  done: boolean;
  /** made in an earlier part of this book (its number), so not ticked here */
  fromPart?: number;
  /** the previous tier's codex: the book number it comes from, or 0 = you hold it */
  fromBook?: number;
  recipeCount: number;
}

export interface BookPart {
  index: number; // 1-based within the book
  key: ItemKey; // the milestone item this part produces
  title: string;
  qty: number;
  lines: BookLine[];
  steps: number;
  doneCount: number;
  complete: boolean;
}

export interface Chapter {
  codex: Codex;
  index: number; // 1-based book number
  parts: BookPart[];
  lineCount: number;
  doneCount: number;
  complete: boolean;
}

/**
 * Plan the books from `startTier` up to `targetTier`, lowest first.
 * Each book is split into parts: the Study Journals, each research book, then
 * binding the codex. A part stops at the other parts' items, which it lists as
 * "from Part N", so every part is a short self-contained to-do list.
 * `have` (pulled storage) is used up by the earliest book and part first.
 * `done` holds the line ids you've ticked per book; a ticked line's
 * ingredients are no longer needed.
 */
export function planBooks(
  data: GameData,
  codexes: Codex[],
  startTier: number,
  targetTier: number,
  have: Record<ItemKey, number>,
  done: Record<ItemKey, string[]>,
  chosen: Record<ItemKey, number>
): Chapter[] {
  const chain = codexes.filter((c) => c.tier >= startTier && c.tier <= targetTier);
  const codexKeys = new Set(codexes.map((c) => c.key));
  const left = new Map<ItemKey, number>(Object.entries(have).map(([k, n]) => [resolveKey(data, k), n]));

  const recipeOf = (k: ItemKey) => {
    const recs = recipesFor(data, k);
    if (!recs.length) return undefined;
    return recs[Math.min(chosen[k] ?? 0, recs.length - 1)];
  };
  const matsOf = (k: ItemKey): [ItemKey, number][] =>
    (recipeOf(k)?.mats || []).map(([kind, id, q]) => [resolveKey(data, `${kind}${id}`), q]);

  /** Depth from raw within a part: milestone items and codexes count as given. */
  function depthsFrom(root: ItemKey, stopAt: Set<ItemKey>): Map<ItemKey, number> {
    const memo = new Map<ItemKey, number>();
    const visit = (k: ItemKey, path: Set<ItemKey>): number => {
      if (k !== root && stopAt.has(k)) {
        memo.set(k, 0);
        return 0;
      }
      const c = memo.get(k);
      if (c !== undefined) return c;
      const mats = matsOf(k);
      if (!mats.length || path.has(k)) {
        memo.set(k, 0);
        return 0;
      }
      const next = new Set(path).add(k);
      let max = -1;
      for (const [m] of mats) max = Math.max(max, visit(m, next));
      memo.set(k, max + 1);
      return max + 1;
    };
    visit(root, new Set());
    return memo;
  }

  const chapters: Chapter[] = [];
  chain.forEach((codex, ci) => {
    const doneSet = new Set(done[codex.key] || []);
    const direct = matsOf(codex.key);
    const prevCodex = direct.find(([k]) => codexKeys.has(k))?.[0];

    // Milestones, in the order you work through them: Ink, Pages (parchment),
    // Study Journals (made from those two), then the research books.
    const milestones = direct.map(([k]) => k).filter((k) => !codexKeys.has(k));
    for (const k of [...milestones]) {
      if (data.items[k]?.tag !== "Journal") continue;
      for (const [m] of matsOf(k)) if (recipeOf(m) && !milestones.includes(m)) milestones.push(m);
    }
    const msSet = new Set(milestones);
    const stopAt = new Set([...msSet, ...codexKeys]);
    function itemNameOf(k: ItemKey) {
      return data.items[k]?.n ?? k;
    }
    const ordered = [...milestones].sort(
      (a, b) => partRank(data, a) - partRank(data, b) || itemNameOf(a).localeCompare(itemNameOf(b))
    );

    // Total demand per milestone: the codex's own need plus what later parts use.
    const msDemand = new Map<ItemKey, number>(direct.filter(([k]) => msSet.has(k)));
    const msTicked = (k: ItemKey) => doneSet.has(`${k}/${k}`);
    const msFull = new Map(msDemand);
    for (const k of [...ordered].reverse()) {
      const need = msDemand.get(k) || 0;
      const full = msFull.get(k) || 0;
      const r = recipeOf(k);
      if (!r) continue;
      for (const [m, q] of matsOf(k)) {
        if (!msSet.has(m)) continue;
        if (full > 0) msFull.set(m, (msFull.get(m) || 0) + q * Math.ceil(full / (r.out || 1)));
        if (need > 0 && !msTicked(k)) msDemand.set(m, (msDemand.get(m) || 0) + q * Math.ceil(need / (r.out || 1)));
      }
    }

    const partNo = new Map(ordered.map((k, i) => [k, i + 1]));
    const parts: BookPart[] = [];

    const makeLine = (
      partKey: ItemKey,
      k: ItemKey,
      qty: number,
      step: number,
      extra: Partial<BookLine>
    ): BookLine => {
      const it = data.items[k];
      const r = recipeOf(k);
      return {
        id: `${partKey}/${k}`,
        key: k,
        name: it?.n ?? k,
        tier: it?.t ?? 0,
        profession: professionFor(data, k, chosen),
        craftable: !!r,
        craftAt: r && r.bt ? buildingTypeName(data, r.bt) || undefined : undefined,
        qty,
        fromStock: 0,
        todo: qty,
        step,
        done: false,
        recipeCount: recipesFor(data, k).length,
        ...extra,
      };
    };

    // One part per milestone, expanded down to raw materials.
    for (const ms of ordered) {
      const total = msDemand.get(ms) || 0;
      if (total <= 0) {
        // Not needed any more: everything that uses it is already ticked.
        const full = msFull.get(ms) || 0;
        if (full > 0) {
          const line = makeLine(ms, ms, full, 1, { todo: 0, done: true });
          parts.push(finishPart(parts.length + 1, ms, itemNameOf(ms), full, [line]));
        }
        continue;
      }
      const depth = depthsFrom(ms, stopAt);
      const demand = new Map<ItemKey, number>([[ms, total]]);
      const order = [...depth.keys()].sort((a, b) => depth.get(b)! - depth.get(a)!);
      const lines: BookLine[] = [];
      for (const k of order) {
        const qty = demand.get(k) || 0;
        if (qty <= 0) continue;
        const step = (depth.get(k) || 0) + 1;
        if (k !== ms && msSet.has(k)) {
          // Made in an earlier part of this book.
          const src = parts.find((p) => p.key === k);
          lines.push(
            makeLine(ms, k, qty, step, {
              fromPart: partNo.get(k),
              todo: src?.complete ? 0 : qty,
              done: !!src?.complete,
              craftAt: undefined,
              recipeCount: 0,
            })
          );
          continue;
        }
        const id = `${ms}/${k}`;
        const ticked = doneSet.has(id);
        const stock = Math.min(Math.max(0, left.get(k) || 0), qty);
        left.set(k, (left.get(k) || 0) - stock);
        const todo = ticked ? 0 : qty - stock;
        const r = recipeOf(k);
        let crafts: number | undefined;
        if (r && todo > 0) {
          const batches = Math.ceil(todo / (r.out || 1));
          if ((r.out || 1) > 1) crafts = batches;
          for (const [m, q] of matsOf(k)) demand.set(m, (demand.get(m) || 0) + q * batches);
        }
        lines.push(makeLine(ms, k, qty, step, { fromStock: stock, todo, crafts, done: todo === 0 }));
      }
      parts.push(finishPart(parts.length + 1, ms, itemNameOf(ms), total, lines));
    }

    // Final part: bind the codex from the parts above (and the previous codex).
    {
      const id = `${codex.key}/${codex.key}`;
      const codexStock = Math.min(Math.max(0, left.get(codex.key) || 0), 1);
      left.set(codex.key, (left.get(codex.key) || 0) - codexStock);
      const lines: BookLine[] = [];
      for (const [k, q] of direct) {
        if (msSet.has(k)) {
          const src = parts.find((p) => p.key === k);
          const ok = !!src?.complete || codexStock > 0;
          lines.push(makeLine(codex.key, k, q, 1, { fromPart: partNo.get(k), todo: ok ? 0 : q, done: ok, craftAt: undefined, recipeCount: 0 }));
        } else if (k === prevCodex) {
          const prevIdx = chain.findIndex((c) => c.key === k);
          if (prevIdx >= 0) {
            const ok = !!chapters[prevIdx]?.complete || codexStock > 0;
            lines.push(makeLine(codex.key, k, q, 1, { fromBook: prevIdx + 1, todo: ok ? 0 : q, done: ok, craftAt: undefined, recipeCount: 0 }));
          } else {
            const pid = `${codex.key}/${k}`;
            const stock = codexStock > 0 ? q : Math.min(Math.max(0, left.get(k) || 0), q);
            if (codexStock === 0) left.set(k, (left.get(k) || 0) - stock);
            const ok = doneSet.has(pid) || stock >= q;
            lines.push(makeLine(codex.key, k, q, 1, { fromBook: 0, fromStock: stock, todo: ok ? 0 : q - stock, done: ok, craftAt: undefined, recipeCount: 0 }));
          }
        }
      }
      const ticked = doneSet.has(id) || codexStock > 0;
      lines.push(makeLine(codex.key, codex.key, 1, 2, { fromStock: codexStock, todo: ticked ? 0 : 1, done: ticked }));
      parts.push(finishPart(parts.length + 1, codex.key, "Bind the codex", 1, lines));
    }

    const lineCount = parts.reduce((n, p) => n + p.lines.length, 0);
    const doneCount = parts.reduce((n, p) => n + p.doneCount, 0);
    const codexLine = parts[parts.length - 1].lines.find((l) => l.key === codex.key);
    chapters.push({
      codex,
      index: ci + 1,
      parts,
      lineCount,
      doneCount,
      complete: !!codexLine?.done,
    });
  });
  return chapters;
}

/** Work order of a book's parts: ink, pages, journals, then research. */
function partRank(data: GameData, k: ItemKey): number {
  const tag = data.items[k]?.tag ?? "";
  if (tag === "Ink") return 0;
  if (tag === "Parchment") return 1;
  if (tag === "Journal") return 2;
  return 3;
}

/** Short heading for a part, e.g. "Ink", "Pages", "Research". */
export function partKind(data: GameData, k: ItemKey): string {
  const tag = data.items[k]?.tag ?? "";
  if (tag === "Ink") return "Ink";
  if (tag === "Parchment") return "Pages";
  if (tag === "Journal") return "Study Journals";
  if (/Research$/.test(tag)) return "Research";
  return "Codex";
}

function finishPart(index: number, key: ItemKey, title: string, qty: number, lines: BookLine[]): BookPart {
  // Things made in an earlier part or book come first, as their own group.
  for (const l of lines) if (l.fromPart !== undefined || l.fromBook !== undefined) l.step = 0;
  // Re-number steps so they run 1..n with no gaps (gather is always step 1).
  const used = [...new Set(lines.map((l) => l.step))].sort((a, b) => a - b);
  const remap = new Map(used.map((s, i) => [s, i + 1]));
  for (const l of lines) l.step = remap.get(l.step)!;
  lines.sort(
    (a, b) =>
      a.step - b.step || a.profession.localeCompare(b.profession) || b.qty - a.qty || a.name.localeCompare(b.name)
  );
  const doneCount = lines.filter((l) => l.done).length;
  const top = lines.find((l) => l.key === key && l.fromPart === undefined);
  return {
    index,
    key,
    title,
    qty,
    lines,
    steps: used.length,
    doneCount,
    complete: top ? top.done : lines.length > 0 && doneCount === lines.length,
  };
}
