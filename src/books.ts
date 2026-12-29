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
  /** made in an earlier section of this part (its title) */
  fromSection?: string;
  /** the previous tier's codex: the book number it comes from, or 0 = you hold it */
  fromBook?: number;
  recipeCount: number;
}

/** A self-contained chunk of a part, e.g. "Basic Leather Treatment" or "Refine". */
export interface BookSection {
  key: ItemKey; // what this section produces
  title: string; // "" for a part with a single, untitled section
  kind: "plain" | "branch" | "refine" | "write";
  lines: BookLine[];
  steps: number;
  doneCount: number;
  complete: boolean;
}

export interface BookPart {
  index: number; // 1-based within the book
  key: ItemKey; // the milestone item this part produces
  title: string;
  qty: number;
  sections: BookSection[];
  /** every line of every section */
  lines: BookLine[];
  steps: number;
  doneCount: number;
  complete: boolean;
}

export interface Chapter {
  codex: Codex;
  index: number; // 1-based book number
  /** how many of this codex the plan calls for */
  qty: number;
  /** of those, how many you already have (pulled storage) */
  fromStock: number;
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
  chosen: Record<ItemKey, number>,
  /** how many of the target codex you need (each one uses one of the tier below) */
  count = 1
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

  // How many of each codex are needed, top tier down: each one made uses the
  // tier below's, so the target count runs all the way down the chain (less
  // any you already have, or a book you've ticked as finished).
  const codexNeed = new Map<ItemKey, number>();
  const codexStock = new Map<ItemKey, number>();
  const codexLive = new Map<ItemKey, number>();
  {
    let need = Math.max(1, Math.floor(count));
    for (let i = chain.length - 1; i >= 0; i--) {
      const c = chain[i];
      const stock = Math.min(Math.max(0, left.get(c.key) || 0), need);
      left.set(c.key, (left.get(c.key) || 0) - stock);
      const ticked = new Set(done[c.key] || []).has(`${c.key}/${c.key}`);
      const live = ticked ? 0 : need - stock;
      codexNeed.set(c.key, need);
      codexStock.set(c.key, stock);
      codexLive.set(c.key, live);
      const r = recipeOf(c.key);
      const prevQ = r ? matsOf(c.key).find(([k]) => codexKeys.has(k))?.[1] ?? 0 : 0;
      need = prevQ * Math.ceil(need / (r?.out || 1));
      if (need <= 0) break;
    }
  }

  const chapters: Chapter[] = [];
  chain.forEach((codex, ci) => {
    const doneSet = new Set(done[codex.key] || []);
    const out = recipeOf(codex.key)?.out || 1;
    const need = codexNeed.get(codex.key) ?? 0;
    const liveCodex = codexLive.get(codex.key) ?? 0;
    const stockCodex = codexStock.get(codex.key) ?? 0;
    const liveCrafts = Math.ceil(liveCodex / out);
    const allCrafts = Math.ceil(need / out);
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
    const msDemand = new Map<ItemKey, number>(
      direct.filter(([k]) => msSet.has(k)).map(([k, q]) => [k, q * liveCrafts])
    );
    const msTicked = (k: ItemKey) => doneSet.has(`${k}/${k}`) || doneSet.has(`${k}/write/${k}`);
    const msFull = new Map<ItemKey, number>(
      direct.filter(([k]) => msSet.has(k)).map(([k, q]) => [k, q * allCrafts])
    );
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

    /**
     * Expand `root` (needing `total`) down to raw materials, netting stock and
     * ticks. Other milestones and anything in `links` are listed as made
     * elsewhere and not expanded. Line ids are `${idPrefix}/${item}`.
     */
    function expand(
      idPrefix: string,
      root: ItemKey,
      total: number,
      links: Map<ItemKey, string> = new Map(),
      coveredTotal = 0
    ): BookLine[] {
      const stop = new Set([...stopAt, ...links.keys()]);
      const depth = depthsFrom(root, stop);
      // live = still to do; cov = already covered by a tick or stock further up,
      // kept so the full supply list stays visible (ticked) instead of vanishing.
      const demand = new Map<ItemKey, number>([[root, total]]);
      const cov = new Map<ItemKey, number>([[root, coveredTotal]]);
      const order = [...depth.keys()].sort((a, b) => depth.get(b)! - depth.get(a)!);
      const lines: BookLine[] = [];
      for (const k of order) {
        const live = demand.get(k) || 0;
        const covered = cov.get(k) || 0;
        const qty = live + covered;
        if (qty <= 0) continue;
        const step = (depth.get(k) || 0) + 1;
        if (k !== root && links.has(k)) {
          lines.push(
            makeLine(idPrefix, k, qty, step, {
              fromSection: links.get(k),
              todo: live,
              done: live === 0,
              craftAt: undefined,
              recipeCount: 0,
            })
          );
          continue;
        }
        if (k !== root && msSet.has(k)) {
          // Made in an earlier part of this book.
          const src = parts.find((p) => p.key === k);
          lines.push(
            makeLine(idPrefix, k, qty, step, {
              fromPart: partNo.get(k),
              todo: src?.complete || live === 0 ? 0 : qty,
              done: !!src?.complete || live === 0,
              craftAt: undefined,
              recipeCount: 0,
            })
          );
          continue;
        }
        const ticked = doneSet.has(`${idPrefix}/${k}`);
        const stock = Math.min(Math.max(0, left.get(k) || 0), live);
        left.set(k, (left.get(k) || 0) - stock);
        const todo = ticked ? 0 : live - stock;
        const r = recipeOf(k);
        let crafts: number | undefined;
        if (r) {
          const out = r.out || 1;
          const liveBatches = Math.ceil(todo / out);
          const covBatches = Math.max(0, Math.ceil(qty / out) - liveBatches);
          if (out > 1 && liveBatches > 0) crafts = liveBatches;
          for (const [m, q] of matsOf(k)) {
            if (liveBatches) demand.set(m, (demand.get(m) || 0) + q * liveBatches);
            if (covBatches) cov.set(m, (cov.get(m) || 0) + q * covBatches);
          }
        }
        lines.push(makeLine(idPrefix, k, qty, step, { fromStock: stock, todo, crafts, done: todo === 0 }));
      }
      return lines;
    }
    // One part per milestone, expanded down to raw materials.
    for (const ms of ordered) {
      const live = msDemand.get(ms) || 0;
      // Still listed (ticked) when later ticks mean it's no longer needed.
      const covered = Math.max(0, (msFull.get(ms) || 0) - live);
      if (live + covered <= 0) continue;
      const title = itemNameOf(ms);

      // Research books: additive -> base material -> refine -> write the research.
      const refined = /Research$/.test(data.items[ms]?.tag ?? "")
        ? matsOf(ms).find(([m]) => !msSet.has(m) && !codexKeys.has(m) && recipeOf(m))?.[0]
        : undefined;
      if (!refined) {
        const lines = expand(ms, ms, live, undefined, covered);
        parts.push(makePart(parts.length + 1, ms, title, live + covered, [finishSection(ms, "", "plain", lines)]));
        continue;
      }

      const refineTitle = `Refine: ${itemNameOf(refined)}`;
      const writeTitle = `Write the ${title}`;
      const write = expand(`${ms}/write`, ms, live, new Map([[refined, refineTitle]]), covered);
      const refLine = write.find((l) => l.key === refined);
      // Smaller-quantity ingredient (the treatment / solvent / polish) first.
      const branches = matsOf(refined)
        .filter(([m]) => !msSet.has(m) && !codexKeys.has(m))
        .sort((a, b) => a[1] - b[1] || itemNameOf(a[0]).localeCompare(itemNameOf(b[0])))
        .map(([m]) => m);
      const refine = expand(
        `${ms}/refine`,
        refined,
        refLine?.todo ?? 0,
        new Map(branches.map((b) => [b, itemNameOf(b)])),
        (refLine?.qty ?? 0) - (refLine?.todo ?? 0)
      );
      const sections: BookSection[] = [];
      for (const b of branches) {
        const line = refine.find((l) => l.key === b);
        if (!line) continue;
        const lines = expand(`${ms}/${b}`, b, line.todo, undefined, line.qty - line.todo);
        sections.push(finishSection(b, itemNameOf(b), "branch", lines));
      }
      // Linked lines tick themselves once the section that makes them is done.
      for (const l of refine) {
        if (l.fromSection === undefined) continue;
        if (sections.find((x) => x.key === l.key)?.complete) l.done = true;
        if (l.done) l.todo = 0;
      }
      const refineSec = finishSection(refined, refineTitle, "refine", refine);
      sections.push(refineSec);
      for (const l of write) {
        if (l.fromSection === undefined) continue;
        if (refineSec.complete) l.done = true;
        if (l.done) l.todo = 0;
      }
      sections.push(finishSection(ms, writeTitle, "write", write));
      parts.push(makePart(parts.length + 1, ms, title, live + covered, sections));
    }

    // Final part: bind the codex from the parts above (and the previous codex).
    {
      const lines: BookLine[] = [];
      for (const [k, q] of direct) {
        const qty = q * allCrafts;
        const liveQ = q * liveCrafts;
        if (msSet.has(k)) {
          const src = parts.find((p) => p.key === k);
          const ok = !!src?.complete || liveQ === 0;
          lines.push(makeLine(codex.key, k, qty, 1, { fromPart: partNo.get(k), todo: ok ? 0 : liveQ, done: ok, craftAt: undefined, recipeCount: 0 }));
        } else if (k === prevCodex) {
          const prevIdx = chain.findIndex((c) => c.key === k);
          if (prevIdx >= 0) {
            const ok = !!chapters[prevIdx]?.complete || liveQ === 0;
            lines.push(makeLine(codex.key, k, qty, 1, { fromBook: prevIdx + 1, todo: ok ? 0 : liveQ, done: ok, craftAt: undefined, recipeCount: 0 }));
          } else {
            // Below your start tier: you should already have these.
            const stock = Math.min(Math.max(0, left.get(k) || 0), liveQ);
            left.set(k, (left.get(k) || 0) - stock);
            const ok = doneSet.has(`${codex.key}/${k}`) || stock >= liveQ;
            lines.push(makeLine(codex.key, k, qty, 1, { fromBook: 0, fromStock: stock, todo: ok ? 0 : liveQ - stock, done: ok, craftAt: undefined, recipeCount: 0 }));
          }
        }
      }
      const r = recipeOf(codex.key);
      lines.push(
        makeLine(codex.key, codex.key, need, 2, {
          fromStock: stockCodex,
          todo: liveCodex,
          done: liveCodex === 0,
          crafts: (r?.out || 1) > 1 && liveCrafts > 0 ? liveCrafts : undefined,
        })
      );
      parts.push(makePart(parts.length + 1, codex.key, "Bind the codex", need, [finishSection(codex.key, "", "plain", lines)]));
    }

    const lineCount = parts.reduce((n, p) => n + p.lines.length, 0);
    const doneCount = parts.reduce((n, p) => n + p.doneCount, 0);
    const codexLine = parts[parts.length - 1].lines.find((l) => l.key === codex.key);
    chapters.push({
      codex,
      index: ci + 1,
      qty: need,
      fromStock: stockCodex,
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

function finishSection(key: ItemKey, title: string, kind: BookSection["kind"], lines: BookLine[]): BookSection {
  // Things made in an earlier part, section or book come first, as their own group.
  for (const l of lines)
    if (l.fromPart !== undefined || l.fromBook !== undefined || l.fromSection !== undefined) l.step = 0;
  // Re-number steps so they run 1..n with no gaps.
  const used = [...new Set(lines.map((l) => l.step))].sort((a, b) => a - b);
  const remap = new Map(used.map((s, i) => [s, i + 1]));
  for (const l of lines) l.step = remap.get(l.step)!;
  lines.sort(
    (a, b) =>
      a.step - b.step || a.profession.localeCompare(b.profession) || b.qty - a.qty || a.name.localeCompare(b.name)
  );
  const doneCount = lines.filter((l) => l.done).length;
  const top = lines.find((l) => l.key === key && l.fromPart === undefined && l.fromSection === undefined);
  return {
    key,
    title,
    kind,
    lines,
    steps: used.length,
    doneCount,
    complete: top ? top.done : lines.length > 0 && doneCount === lines.length,
  };
}

function makePart(index: number, key: ItemKey, title: string, qty: number, sections: BookSection[]): BookPart {
  const lines = sections.flatMap((x) => x.lines);
  const doneCount = lines.filter((l) => l.done).length;
  return {
    index,
    key,
    title,
    qty,
    sections,
    lines,
    steps: Math.max(0, ...sections.map((x) => x.steps)),
    doneCount,
    complete: sections[sections.length - 1]?.complete ?? false,
  };
}
