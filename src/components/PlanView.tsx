import { createContext, useContext, useEffect, useMemo, useState } from "react";
import {
  type GameData,
  type ItemKey,
  canonKey,
  itemName,
  professionFor,
  recipesFor,
} from "../data";
import type { Plan, PlanLine } from "../engine";

type View = "profession" | "raw" | "flat" | "tree" | "step";
type Progress = Record<ItemKey, number>;

const PROG_PREFIX = "bitforge:prog:";

/** Keys whose total requirement is met — struck through in rows and sub-lists. */
const DoneContext = createContext<Set<ItemKey>>(new Set());
/** On a shared checklist: who last set each item's amount (null = not shared). */
export const CheckedByContext = createContext<Record<ItemKey, { by: string | null; at: number }> | null>(null);
/** How much of each item you have on hand, shown in the sub-lists. */
const HaveContext = createContext<Map<ItemKey, number>>(new Map());

// Processing-depth labels: 0 = gathered, 1 = made from raw, etc.
function depthLabel(d: number): string {
  return (
    ["Raw / gathered", "Single-processed", "Double-processed", "Triple-processed"][d] ??
    `${d}× processed`
  );
}
function depthBadge(d: number): string {
  return d === 0 ? "raw" : `×${d}`;
}
function groupByDepth(lines: PlanLine[]): Map<number, PlanLine[]> {
  const m = new Map<number, PlanLine[]>();
  for (const l of lines) {
    if (!m.has(l.depth)) m.set(l.depth, []);
    m.get(l.depth)!.push(l);
  }
  return m;
}

export function PlanView({
  data,
  plan,
  chosen,
  onChoose,
  buildSig,
  storage,
  overrides,
  onOverride,
  onRefresh,
  roots,
  treeDefault,
}: {
  data: GameData;
  plan: Plan;
  chosen: Record<ItemKey, number>;
  onChoose: (key: ItemKey, idx: number) => void;
  buildSig: string;
  storage?: Record<ItemKey, number> | null;
  overrides: Record<ItemKey, number>;
  onOverride: (key: ItemKey, n: number | null) => void;
  onRefresh: () => void;
  /** Top-level items (recipe-tree roots). When set, a "Recipe tree" view is offered. */
  roots?: { key: ItemKey; qty: number }[];
  treeDefault?: boolean;
}) {
  const [view, setView] = useState<View>(treeDefault && roots && roots.length ? "tree" : "profession");
  const [progress, setProgress] = useState<Progress>({});
  const [filter, setFilter] = useState("");
  const [tierFilter, setTierFilter] = useState<number | null>(null);
  const [sort, setSort] = useState<"amount" | "tier" | "name" | "raw">(() => {
    try {
      return (localStorage.getItem("bitforge:matsort") as "amount" | "tier" | "name" | "raw") || "amount";
    } catch {
      return "amount";
    }
  });
  function pickSort(s: "amount" | "tier" | "name" | "raw") {
    setSort(s);
    try {
      localStorage.setItem("bitforge:matsort", s);
    } catch {
      /* ignore */
    }
  }
  const planTiers = useMemo(
    () => [...new Set(plan.lines.map((l) => l.tier))].filter((t) => t > 0).sort((a, b) => a - b),
    [plan.lines]
  );
  const [hideDone, setHideDone] = useState<boolean>(() => {
    try {
      return localStorage.getItem("bitforge:hidedone") === "1";
    } catch {
      return false;
    }
  });
  function toggleHideDone(v: boolean) {
    setHideDone(v);
    try {
      localStorage.setItem("bitforge:hidedone", v ? "1" : "0");
    } catch {
      /* ignore */
    }
  }
  // Collapse state per profession section (by index). Collapsed = in the set.
  const [collapsed, setCollapsed] = useState<Set<number>>(new Set());
  function toggleSection(i: number) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      next.has(i) ? next.delete(i) : next.add(i);
      return next;
    });
  }
  function scrollToProf(i: number) {
    document.getElementById("profsec-" + i)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  // Jump: open only this section, collapse the rest, then scroll to it.
  function soloSection(i: number, count: number) {
    const next = new Set<number>();
    for (let j = 0; j < count; j++) if (j !== i) next.add(j);
    setCollapsed(next);
    setTimeout(() => scrollToProf(i), 40);
  }

  // Floating "back to top" that also names the section you're currently in.
  const [scrolled, setScrolled] = useState(false);
  const [curProf, setCurProf] = useState("");
  useEffect(() => {
    function onScroll() {
      setScrolled(window.scrollY > 260);
      let cur = "";
      for (let i = 0; i < plan.byProfession.length; i++) {
        const el = document.getElementById("profsec-" + i);
        if (el && el.getBoundingClientRect().top <= 140) cur = plan.byProfession[i].profession;
      }
      setCurProf(cur);
    }
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => window.removeEventListener("scroll", onScroll);
  }, [plan.byProfession, view]);

  // Load/save progress scoped to this build.
  useEffect(() => {
    try {
      const raw = localStorage.getItem(PROG_PREFIX + buildSig);
      setProgress(raw ? JSON.parse(raw) : {});
    } catch {
      setProgress({});
    }
  }, [buildSig]);
  function setHave(key: ItemKey, have: number) {
    setProgress((p) => {
      const next = { ...p, [key]: Math.max(0, have) };
      try {
        localStorage.setItem(PROG_PREFIX + buildSig, JSON.stringify(next));
      } catch {
        /* storage may be unavailable; progress just won't persist */
      }
      return next;
    });
  }

  const totalDistinct = plan.lines.length;
  const rawCount = plan.raw.length;
  const professions = plan.byProfession.length;

  // Overall progress across the whole build. Uses the same per-line "have"
  // logic as the sections: a hardset override wins, else tracked + pulled storage.
  const storedAt = (key: ItemKey) => (storage ? storage[key] || 0 : 0);
  const baseHave = (l: PlanLine) =>
    overrides[l.key] !== undefined ? overrides[l.key] : (progress[l.key] || 0) + storedAt(l.key);

  // "Count completed toward components": a completed craftable (e.g. 200 of 400
  // Study Journals) credits the materials it contains down the tree, so each
  // component's progress reflects what's already locked in finished items.
  const [netMode, setNetMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem("bitforge:netmode") !== "0";
    } catch {
      return true;
    }
  });
  function toggleNet(v: boolean) {
    setNetMode(v);
    try {
      localStorage.setItem("bitforge:netmode", v ? "1" : "0");
    } catch {
      /* ignore */
    }
  }
  const { credit, creditSources } = useMemo(() => {
    const c = new Map<ItemKey, number>();
    // For each credited item, which completed/owned parent put the units there.
    const src = new Map<ItemKey, Map<string, number>>();
    if (!netMode) return { credit: c, creditSources: src };
    function distribute(key: ItemKey, amount: number, depth: number, path: Set<ItemKey>, root: string) {
      if (amount <= 0 || depth > 60) return;
      const rk = canonKey(data, key);
      if (path.has(rk)) return;
      const recs = recipesFor(data, rk);
      if (!recs.length) return;
      const r = recs[Math.min(chosen[rk] ?? 0, recs.length - 1)];
      const next = new Set(path);
      next.add(rk);
      for (const [k, id, q] of r.mats) {
        const add = (amount * q) / (r.out || 1);
        const ck = canonKey(data, `${k}${id}`);
        c.set(ck, (c.get(ck) || 0) + add);
        const sm = src.get(ck) || new Map<string, number>();
        sm.set(root, (sm.get(root) || 0) + add);
        src.set(ck, sm);
        distribute(`${k}${id}`, add, depth + 1, next, root);
      }
    }
    for (const l of plan.lines) {
      const base = baseHave(l);
      if (base > 0 && recipesFor(data, l.key).length) distribute(l.key, Math.min(base, l.qty), 0, new Set(), l.name);
    }
    for (const [k, v] of c) c.set(k, Math.round(v));
    for (const sm of src.values()) for (const [k, v] of sm) sm.set(k, Math.round(v));
    return { credit: c, creditSources: src };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [netMode, plan.lines, progress, overrides, storage, data, chosen]);
  const creditOf = (key: ItemKey) => credit.get(canonKey(data, key)) || 0;
  const effHaveTop = (l: PlanLine) => baseHave(l) + creditOf(l.key);

  const doneLines = plan.lines.filter((l) => effHaveTop(l) >= l.qty).length;
  const itemPct = plan.lines.length ? Math.round((doneLines / plan.lines.length) * 100) : 0;
  // Keys whose total requirement is met — struck through everywhere (rows + sub-lists).
  const doneKeys = useMemo(() => {
    const s = new Set<ItemKey>();
    for (const l of plan.lines) if (effHaveTop(l) >= l.qty) s.add(canonKey(data, l.key));
    return s;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan.lines, progress, overrides, storage, data, credit]);
  // How much of each item you have (storage + tracked + override), so sub-lists
  // can show on-hand amounts too.
  const haveMap = useMemo(() => {
    const m = new Map<ItemKey, number>();
    for (const l of plan.lines) {
      const h = effHaveTop(l);
      if (h > 0) m.set(canonKey(data, l.key), h);
    }
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan.lines, progress, overrides, storage, data, credit]);
  const totalUnits = plan.lines.reduce((s, l) => s + l.qty, 0);
  const haveUnits = plan.lines.reduce((s, l) => s + Math.min(effHaveTop(l), l.qty), 0);
  const unitPct = totalUnits ? Math.round((haveUnits / totalUnits) * 100) : 0;

  function copyText() {
    const txt = planToText(data, plan);
    navigator.clipboard?.writeText(txt).catch(() => prompt("Copy plan:", txt));
  }

  return (
    <DoneContext.Provider value={doneKeys}>
    <HaveContext.Provider value={haveMap}>
    <div className="plan">
      <div className="panel-head">
        <h2>Materials needed</h2>
        <div className="spacer" />
        <button className="btn ghost small" onClick={copyText}>
          Copy as text
        </button>
      </div>

      <div className="overall">
        <div className="overall-top">
          <span className="overall-pct">{itemPct}%</span>
          <span className="overall-label">
            <b>{doneLines.toLocaleString()}</b> of <b>{plan.lines.length.toLocaleString()}</b> materials complete
          </span>
          <span className="spacer" />
          <span className="overall-units" title="Share of total material units you have (counts partials)">
            {unitPct}% of units ({haveUnits.toLocaleString()}/{totalUnits.toLocaleString()})
          </span>
        </div>
        <span className="overall-bar">
          <span className="overall-bar-fill" style={{ width: `${itemPct}%` }} />
          <span className="overall-bar-units" style={{ width: `${unitPct}%` }} />
        </span>
      </div>

      <div className="stats">
        <Stat n={plan.builds.reduce((s, b) => s + b.qty, 0)} label="to build" />
        <Stat n={totalDistinct} label="materials" />
        <Stat n={professions} label="professions" />
        <Stat n={rawCount} label="raw/gathered" />
      </div>

      {plan.builds.length > 0 && (
        <div className="builds-summary">
          {plan.builds.map((b) => (
            <span key={b.id} className="build-chip">
              {b.qty}× {b.name}
              <em>
                {b.profession} {b.level > 1 ? `L${b.level}` : ""}
              </em>
            </span>
          ))}
        </div>
      )}

      <div className="viewtabs">
        {roots && roots.length > 0 && (
          <button className={view === "tree" ? "on" : ""} onClick={() => setView("tree")}>
            Recipe tree
          </button>
        )}
        <button className={view === "profession" ? "on" : ""} onClick={() => setView("profession")}>
          By profession
        </button>
        <button className={view === "raw" ? "on" : ""} onClick={() => setView("raw")}>
          Raw materials ({rawCount})
        </button>
        <button className={view === "step" ? "on" : ""} onClick={() => setView("step")}>
          By step
        </button>
        <button className={view === "flat" ? "on" : ""} onClick={() => setView("flat")}>
          Everything
        </button>
      </div>

      <div className="mat-filter">
        <input
          className="search"
          placeholder="Filter materials… (e.g. plank, ink, ingot)"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        {filter && (
          <button className="mat-filter-x" onClick={() => setFilter("")} title="Clear filter">
            ×
          </button>
        )}
        {filter.trim() && (
          <span className="mat-filter-count">
            {plan.lines.filter((l) => l.name.toLowerCase().includes(filter.trim().toLowerCase())).length}{" "}
            match
          </span>
        )}
        <label
          className="hidedone-toggle"
          title="Count completed craftables toward their components (e.g. 200 finished journals credit the parchment/ink they contain)"
        >
          <input type="checkbox" checked={netMode} onChange={(e) => toggleNet(e.target.checked)} />
          Count completed
        </label>
        <label className="hidedone-toggle" title="Hide materials you've already finished">
          <input type="checkbox" checked={hideDone} onChange={(e) => toggleHideDone(e.target.checked)} />
          Hide completed
        </label>
        <label className="mat-sort" title="Sort materials within each section">
          <span className="muted small">Sort</span>
          <select value={sort} onChange={(e) => pickSort(e.target.value as typeof sort)}>
            <option value="amount">Amount</option>
            <option value="tier">Tier</option>
            <option value="name">Name</option>
            <option value="raw">Raw first</option>
          </select>
        </label>
      </div>

      {planTiers.length > 1 && (
        <div className="tier-row mat-tier">
          <span>Tier</span>
          <button className={tierFilter === null ? "tchip on" : "tchip"} onClick={() => setTierFilter(null)}>
            Any
          </button>
          {planTiers.map((t) => (
            <button
              key={t}
              className={tierFilter === t ? "tchip on" : "tchip"}
              onClick={() => setTierFilter(tierFilter === t ? null : t)}
            >
              {t}
            </button>
          ))}
        </div>
      )}

      {view === "profession" && plan.byProfession.length > 1 && (
        <div className="prof-jump">
          <span className="prof-jump-label">Jump to:</span>
          {plan.byProfession.map((g, i) => {
            const done = g.lines.filter((l) => effHaveTop(l) >= l.qty).length;
            const haveU = g.lines.reduce((s, l) => s + Math.min(effHaveTop(l), l.qty), 0);
            const totalU = g.lines.reduce((s, l) => s + l.qty, 0);
            const pct = totalU ? Math.round((haveU / totalU) * 100) : 0;
            if (hideDone && done >= g.lines.length) return null;
            return (
              <button
                key={g.profession}
                className="prof-jump-chip"
                onClick={() => soloSection(i, plan.byProfession.length)}
                title={`Show only ${g.profession}`}
              >
                <span dangerouslySetInnerHTML={{ __html: g.profession }} />
                <em className={pct === 100 ? "done" : ""}>{pct}%</em>
              </button>
            );
          })}
          {collapsed.size > 0 && (
            <button className="prof-jump-all" onClick={() => setCollapsed(new Set())} title="Expand every section">
              Expand all
            </button>
          )}
        </div>
      )}

      {plan.warnings.length > 0 && (
        <div className="warnings">
          {plan.warnings.map((w, i) => (
            <div key={i}>⚠ {w}</div>
          ))}
        </div>
      )}

      {view === "profession" &&
        plan.byProfession.map((g, i) => (
          <ProfessionBlock
            key={g.profession}
            anchor={"profsec-" + i}
            data={data}
            title={g.profession}
            lines={g.lines}
            progress={progress}
            onHave={setHave}
            chosen={chosen}
            onChoose={onChoose}
            storage={storage}
            overrides={overrides}
            onOverride={onOverride}
            onRefresh={onRefresh}
            filter={filter}
            hideDone={hideDone}
            credit={credit}
            creditSources={creditSources}
            tier={tierFilter}
            sort={sort}
            open={!collapsed.has(i)}
            onToggleOpen={() => toggleSection(i)}
          />
        ))}

      {view === "raw" && (
        <ProfessionBlock
          data={data}
          title="Raw &amp; gathered materials"
          lines={plan.raw}
          progress={progress}
          onHave={setHave}
          chosen={chosen}
          onChoose={onChoose}
          flatProf
          storage={storage}
          overrides={overrides}
          onOverride={onOverride}
          onRefresh={onRefresh}
          filter={filter}
          hideDone={hideDone}
          credit={credit}
          creditSources={creditSources}
          tier={tierFilter}
          sort={sort}
        />
      )}

      {view === "flat" && (
        <ProfessionBlock
          data={data}
          title="All materials"
          lines={plan.lines}
          progress={progress}
          onHave={setHave}
          chosen={chosen}
          onChoose={onChoose}
          flatProf
          storage={storage}
          overrides={overrides}
          onOverride={onOverride}
          onRefresh={onRefresh}
          filter={filter}
          hideDone={hideDone}
          credit={credit}
          creditSources={creditSources}
          tier={tierFilter}
          sort={sort}
        />
      )}

      {view === "step" &&
        [...groupByDepth(plan.lines).entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([d, ls]) => (
            <ProfessionBlock
              key={"step" + d}
              data={data}
              title={depthLabel(d)}
              lines={ls}
              progress={progress}
              onHave={setHave}
              chosen={chosen}
              onChoose={onChoose}
              flatProf
              storage={storage}
              overrides={overrides}
              onOverride={onOverride}
              onRefresh={onRefresh}
              filter={filter}
              hideDone={hideDone}
              credit={credit}
              creditSources={creditSources}
              tier={tierFilter}
              sort={sort}
            />
          ))}

      {view === "tree" && roots && (
        <ul className="prereq treeroot-list">
          {roots.map((r, i) => (
            <TreeRoot key={i + ":" + r.key} data={data} rootKey={r.key} qty={r.qty} chosen={chosen} />
          ))}
        </ul>
      )}

      {scrolled && (
        <button
          className="backtotop"
          onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
          title="Back to top"
        >
          {curProf && <span className="btt-prof" dangerouslySetInnerHTML={{ __html: curProf }} />}
          <span className="btt-arrow">↑ Top</span>
        </button>
      )}
    </div>
    </HaveContext.Provider>
    </DoneContext.Provider>
  );
}

function Stat({ n, label }: { n: number; label: string }) {
  return (
    <div className="stat">
      <span className="stat-n">{n.toLocaleString()}</span>
      <span className="stat-l">{label}</span>
    </div>
  );
}

function ProfessionBlock({
  data,
  title,
  lines,
  progress,
  onHave,
  chosen,
  onChoose,
  flatProf,
  storage,
  overrides,
  onOverride,
  onRefresh,
  filter,
  hideDone,
  anchor,
  open,
  onToggleOpen,
  credit,
  creditSources,
  tier,
  sort,
}: {
  data: GameData;
  title: string;
  lines: PlanLine[];
  progress: Progress;
  onHave: (key: ItemKey, n: number) => void;
  chosen: Record<ItemKey, number>;
  onChoose: (key: ItemKey, idx: number) => void;
  flatProf?: boolean;
  storage?: Record<ItemKey, number> | null;
  overrides: Record<ItemKey, number>;
  onOverride: (key: ItemKey, n: number | null) => void;
  onRefresh: () => void;
  filter?: string;
  hideDone?: boolean;
  anchor?: string;
  open?: boolean;
  onToggleOpen?: () => void;
  credit?: Map<ItemKey, number>;
  creditSources?: Map<ItemKey, Map<string, number>>;
  tier?: number | null;
  sort?: "amount" | "tier" | "name" | "raw";
}) {
  const [openLocal, setOpenLocal] = useState(true);
  const controlled = open !== undefined;
  const openState = controlled ? open : openLocal;
  const toggleOpen = () => (controlled ? onToggleOpen?.() : setOpenLocal((o) => !o));
  // Per-section hide-completed: null = follow the global toggle, else override it.
  const [localHide, setLocalHide] = useState<boolean | null>(null);
  const effHide = localHide === null ? !!hideDone : localHide;
  const [refreshing, setRefreshing] = useState(false);
  const stored = (key: ItemKey) => (storage ? storage[key] || 0 : 0);
  const hasOverride = (key: ItemKey) => overrides[key] !== undefined;
  const creditOf = (key: ItemKey) => credit?.get(canonKey(data, key)) || 0;
  // A hardset override wins; otherwise manual progress + pulled storage; plus any
  // credit from completed craftables above it.
  const effHave = (l: PlanLine) =>
    (hasOverride(l.key) ? overrides[l.key] : (progress[l.key] || 0) + stored(l.key)) + creditOf(l.key);
  const term = (filter || "").trim().toLowerCase();
  let shown = term ? lines.filter((l) => l.name.toLowerCase().includes(term)) : lines;
  if (tier != null) shown = shown.filter((l) => l.tier === tier);
  if (effHide) shown = shown.filter((l) => effHave(l) < l.qty);
  // Hide a section with nothing to show (no matches, or all done when hiding completed).
  if ((term || effHide || tier != null) && shown.length === 0) return null;
  if (sort && sort !== "amount") {
    shown = [...shown].sort((a, b) => {
      if (sort === "name") return a.name.localeCompare(b.name);
      if (sort === "tier") return a.tier - b.tier || b.qty - a.qty;
      // "raw": gathered (depth 0) first, then by amount
      return a.depth - b.depth || b.qty - a.qty;
    });
  }
  const isOpen = term || tier != null ? true : openState;
  // Unit-weighted progress, so partial amounts (storage/tracked) show up — not
  // just fully-finished lines.
  const haveU = lines.reduce((s, l) => s + Math.min(effHave(l), l.qty), 0);
  const totalU = lines.reduce((s, l) => s + l.qty, 0);
  const pct = totalU ? Math.round((haveU / totalU) * 100) : 0;

  async function refresh() {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <div className="profblock" id={anchor}>
      <div className="profhead">
        <button className="profhead-main" onClick={toggleOpen}>
          <span className="chev">{isOpen ? "▾" : "▸"}</span>
          <span className="profname" dangerouslySetInnerHTML={{ __html: title }} />
          <span className="profmeta">
            {term || tier != null
              ? `${shown.length} of ${lines.length}`
              : effHide
                ? `${shown.length} left of ${lines.length}`
                : `${lines.length} ${lines.length === 1 ? "item" : "items"}`}
          </span>
          <span className="profbar">
            <span className="profbar-fill" style={{ width: `${pct}%` }} />
          </span>
          <span className="profpct">{pct}%</span>
        </button>
        <button
          className={effHide ? "prof-hide on" : "prof-hide"}
          title={effHide ? "Showing only unfinished — click to show completed" : "Hide completed in this section"}
          onClick={() => setLocalHide(!effHide)}
        >
          {effHide ? "🙈" : "👁"}
        </button>
        <button
          className="prof-refresh"
          title="Refresh quantities from storage (keeps your hardset overrides)"
          disabled={refreshing}
          onClick={refresh}
        >
          {refreshing ? "…" : "↻"}
        </button>
      </div>
      {isOpen && (
        <ul className="matlist">
          {shown.map((l) => (
            <MatRow
              key={l.key}
              data={data}
              l={l}
              eff={effHave(l)}
              inStore={stored(l.key)}
              have={progress[l.key] || 0}
              ov={overrides[l.key]}
              chosen={chosen}
              onChoose={onChoose}
              onOverride={onOverride}
              onHave={onHave}
              flatProf={flatProf}
              creditSrc={creditSources?.get(canonKey(data, l.key))}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function MatRow({
  data,
  l,
  eff,
  inStore,
  have,
  ov,
  chosen,
  onChoose,
  onOverride,
  onHave,
  flatProf,
  creditSrc,
}: {
  data: GameData;
  l: PlanLine;
  eff: number;
  inStore: number;
  have: number;
  ov: number | undefined;
  chosen: Record<ItemKey, number>;
  onChoose: (key: ItemKey, idx: number) => void;
  onOverride: (key: ItemKey, n: number | null) => void;
  onHave: (key: ItemKey, n: number) => void;
  flatProf?: boolean;
  creditSrc?: Map<string, number>;
}) {
  const [showReq, setShowReq] = useState(false);
  const checkedBy = useContext(CheckedByContext)?.[l.key];
  const complete = eff >= l.qty;
  const remaining = Math.max(0, l.qty - eff);
  const recs = recipesFor(data, l.key);
  // Amount credited from completed craftables that contain this item ("Count
  // completed"). It's part of `eff` but not shown as storage/tracked, so without
  // surfacing it the row looks like need - storage != remaining.
  const credited = Math.max(0, eff - (ov !== undefined ? ov : inStore + have));
  const creditTip =
    credited > 0
      ? "Credited from completed/owned items that contain this (Count completed). Counts toward 'have'." +
        (creditSrc && creditSrc.size
          ? "\n" +
            [...creditSrc.entries()]
              .filter(([, v]) => v > 0)
              .sort((a, b) => b[1] - a[1])
              .map(([name, v]) => `${v.toLocaleString()} from ${name}`)
              .join("\n")
          : "")
      : undefined;

  return (
    <li className={complete ? "mat done" : "mat"}>
      <div className="mat-main">
        <input
          type="checkbox"
          checked={complete}
          onChange={(e) => onOverride(l.key, e.target.checked ? l.qty : null)}
          title="Hardset complete"
        />
        <input
          className="m-override"
          type="text"
          inputMode="numeric"
          value={ov === undefined ? "" : ov}
          placeholder="set"
          title="Hardset the amount you have (overrides storage, kept on refresh). Clear to go back to auto."
          onChange={(e) => {
            const t = e.target.value.trim();
            onOverride(l.key, t === "" ? null : Number(t.replace(/[^\d]/g, "")) || 0);
          }}
        />
        <span className="m-qty" title={eff > 0 ? `${remaining.toLocaleString()} still needed` : undefined}>
          {eff > 0 && !complete ? remaining.toLocaleString() : l.qty.toLocaleString()}
        </span>
        <span className="m-name">
          {l.craftable ? (
            <button
              className="m-expand"
              onClick={() => setShowReq((s) => !s)}
              title="Show prerequisite materials"
            >
              <span className="m-expand-chev">{showReq ? "▾" : "▸"}</span>
              {l.name}
            </button>
          ) : (
            l.name
          )}
          {l.tier > 0 && <span className="m-tier">T{l.tier}</span>}
          <span
            className={`m-depth d${Math.min(l.depth, 4)}`}
            title={depthLabel(l.depth)}
          >
            {depthBadge(l.depth)}
          </span>
          {flatProf && <span className="m-prof">{l.profession}</span>}
          {l.craftable && l.craftAt && (
            <span className="m-at" title="Crafting station">
              @ {l.craftAt}
            </span>
          )}
          {recs.length > 1 && (
            <select
              className="m-recipe"
              value={chosen[l.key] ?? 0}
              onChange={(e) => onChoose(l.key, Number(e.target.value))}
              title="Choose recipe"
            >
              {recs.map((r, i) => (
                <option key={i} value={i}>
                  via {r.mats.map(([k, id]) => itemName(data, `${k}${id}`)).join(" + ").slice(0, 40)}
                </option>
              ))}
            </select>
          )}
        </span>
        <span className="m-have">
          {checkedBy?.by && (
            <span className="m-by" title={`Set by ${checkedBy.by} · ${new Date(checkedBy.at).toLocaleString()}`}>
              {checkedBy.by}
            </span>
          )}
          {inStore > 0 && (
            <span className="m-store" title="In your pulled storage">
              📦 {inStore.toLocaleString()}
            </span>
          )}
          {credited > 0 && (
            <span className="m-credit" title={creditTip}>
              ✓{credited.toLocaleString()}
            </span>
          )}
          <input
            className="m-have-input"
            type="text"
            inputMode="numeric"
            value={have || ""}
            placeholder="0"
            title="Track what you've gathered (used when no hardset override)"
            onChange={(e) => onHave(l.key, Number(e.target.value.replace(/[^\d]/g, "")) || 0)}
          />
          <span className="m-have-sep">/ {l.qty.toLocaleString()}</span>
        </span>
      </div>
      {showReq && l.craftable && (
        <Prereqs data={data} keyId={l.key} qty={l.qty} chosen={chosen} depth={0} path={new Set()} />
      )}
    </li>
  );
}

/** The direct ingredients needed to craft `qty` of `keyId`, each expandable further. */
/** A top-level recipe-tree root: the item itself, with its direct ingredients shown. */
function TreeRoot({
  data,
  rootKey,
  qty,
  chosen,
}: {
  data: GameData;
  rootKey: ItemKey;
  qty: number;
  chosen: Record<ItemKey, number>;
}) {
  const done = useContext(DoneContext);
  const rk = canonKey(data, rootKey);
  const it = data.items[rk];
  const prof = professionFor(data, rk, chosen);
  const craftable = recipesFor(data, rk).length > 0;
  return (
    <li className={done.has(rk) ? "prereq-node tree-root done" : "prereq-node tree-root"}>
      <div className="prereq-row">
        <span className="prereq-toggle dim">◆</span>
        <span className="prereq-qty">{qty.toLocaleString()}</span>
        <span className="prereq-name">
          <b>{it?.n ?? rk}</b>
          {it && it.t > 0 && <span className="m-tier">T{it.t}</span>}
          <span className="prereq-prof">{prof}</span>
        </span>
      </div>
      {craftable && <Prereqs data={data} keyId={rk} qty={qty} chosen={chosen} depth={0} path={new Set()} />}
    </li>
  );
}

function Prereqs({
  data,
  keyId,
  qty,
  chosen,
  depth,
  path,
}: {
  data: GameData;
  keyId: ItemKey;
  qty: number;
  chosen: Record<ItemKey, number>;
  depth: number;
  path: Set<ItemKey>;
}) {
  const rk = canonKey(data, keyId);
  const recs = recipesFor(data, rk);
  if (!recs.length) return null;
  const idx = Math.min(chosen[rk] ?? 0, recs.length - 1);
  const r = recs[idx];
  const batches = Math.ceil(qty / (r.out || 1));
  const nextPath = new Set(path);
  nextPath.add(rk);
  return (
    <ul className="prereq">
      {r.mats.map(([k, id, q]) => (
        <PrereqNode
          key={`${k}${id}`}
          data={data}
          keyId={`${k}${id}`}
          qty={q * batches}
          chosen={chosen}
          depth={depth + 1}
          path={nextPath}
        />
      ))}
    </ul>
  );
}

function PrereqNode({
  data,
  keyId,
  qty,
  chosen,
  depth,
  path,
}: {
  data: GameData;
  keyId: ItemKey;
  qty: number;
  chosen: Record<ItemKey, number>;
  depth: number;
  path: Set<ItemKey>;
}) {
  const [open, setOpen] = useState(false);
  const done = useContext(DoneContext);
  const have = useContext(HaveContext);
  const rk = canonKey(data, keyId);
  const it = data.items[rk];
  const recs = recipesFor(data, rk);
  // A node is a dead end for the tree if it's raw, already on the path (cycle), or too deep.
  const expandable = recs.length > 0 && !path.has(rk) && depth < 40;
  const prof = professionFor(data, rk, chosen);
  const isDone = done.has(rk);
  const h = have.get(rk) || 0;
  return (
    <li className={isDone ? "prereq-node done" : "prereq-node"}>
      <div className="prereq-row">
        {expandable ? (
          <button className="prereq-toggle" onClick={() => setOpen((o) => !o)} title="Show its ingredients">
            {open ? "▾" : "▸"}
          </button>
        ) : (
          <span className="prereq-toggle dim">{recs.length ? "↻" : "•"}</span>
        )}
        <span className="prereq-qty">{qty.toLocaleString()}</span>
        <span className="prereq-name">
          {it?.n ?? rk}
          {it && it.t > 0 && <span className="m-tier">T{it.t}</span>}
          <span className="prereq-prof">{prof}</span>
          {h > 0 && (
            <span
              className={`prereq-have${isDone ? " enough" : ""}`}
              title={isDone ? "On hand — total requirement met" : "On hand (storage + tracked); still short of the total needed across the plan"}
            >
              have {h.toLocaleString()}
            </span>
          )}
        </span>
      </div>
      {open && expandable && (
        <Prereqs data={data} keyId={rk} qty={qty} chosen={chosen} depth={depth} path={path} />
      )}
    </li>
  );
}

function planToText(data: GameData, plan: Plan): string {
  const lines: string[] = [];
  lines.push("BitForge build plan");
  if (plan.builds.length) {
    lines.push("");
    lines.push("Build:");
    for (const b of plan.builds) lines.push(`  ${b.qty}x ${b.name}`);
  }
  for (const g of plan.byProfession) {
    lines.push("");
    lines.push(`== ${g.profession} ==`);
    for (const l of g.lines) {
      lines.push(`  ${l.qty.toLocaleString()}x ${l.name}${l.tier > 0 ? ` (T${l.tier})` : ""}`);
    }
  }
  void data;
  return lines.join("\n");
}
