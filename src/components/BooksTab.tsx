import { useEffect, useMemo, useState } from "react";
import { type GameData, type ItemKey, itemName, recipesFor } from "../data";
import { type Book, type Row, planBooks, settlementCodexes } from "../books";

const LS = "bitforge:books:v3";

interface Saved {
  target: number; // codex (book) tier; the town tier is one above
  start: number;
  /** how many codexes each target tier needs (tier -> count) */
  counts: Record<number, number>;
  /** amounts you've typed in (item -> qty); these win over pulled storage */
  have: Record<ItemKey, number>;
  chosen: Record<ItemKey, number>;
}

function load(): Saved {
  const base: Saved = { target: 1, start: 1, counts: {}, have: {}, chosen: {} };
  try {
    const r = localStorage.getItem(LS);
    if (r) return { ...base, ...JSON.parse(r) };
    // Keep the tier and counts picked in the earlier version of this tab.
    const old = localStorage.getItem("bitforge:books:v2");
    if (old) {
      const o = JSON.parse(old);
      return { ...base, target: o.target ?? 1, start: o.start ?? 1, counts: o.counts ?? {}, chosen: o.chosen ?? {} };
    }
  } catch {
    /* ignore */
  }
  return base;
}

export function BooksTab({
  data,
  storage,
  onRefresh,
}: {
  data: GameData;
  storage?: Record<ItemKey, number> | null;
  onRefresh: () => void;
}) {
  const codexes = useMemo(() => settlementCodexes(data), [data]);
  const [saved, setSaved] = useState<Saved>(load);
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => {
    try {
      localStorage.setItem(LS, JSON.stringify(saved));
    } catch {
      /* ignore */
    }
  }, [saved]);

  const target = Math.min(saved.target, codexes[codexes.length - 1]?.tier ?? 1);
  const start = Math.min(saved.start, target);
  const count = Math.max(1, saved.counts[target] || 1);
  const [countText, setCountText] = useState(String(count));
  useEffect(() => setCountText(String(count)), [count, target]);
  function setCount(t: string) {
    setCountText(t);
    const n = Math.floor(Number(t.replace(/[^\d]/g, "")));
    if (n >= 1) setSaved((s) => ({ ...s, counts: { ...s.counts, [target]: Math.min(n, 100000) } }));
  }

  // What you have: pulled storage, with anything you typed in taking priority.
  const have = useMemo(() => ({ ...(storage || {}), ...saved.have }), [storage, saved.have]);
  const books = useMemo(
    () => planBooks(data, codexes, start, target, count, have, saved.chosen),
    [data, codexes, start, target, count, have, saved.chosen]
  );
  const current = books.find((b) => !b.complete);

  function setHave(key: ItemKey, n: number | null) {
    setSaved((s) => {
      const next = { ...s.have };
      if (n === null || Number.isNaN(n)) delete next[key];
      else next[key] = Math.max(0, Math.floor(n));
      return { ...s, have: next };
    });
  }
  function clearHave() {
    if (!confirm("Clear every amount you've typed in on this tab?")) return;
    setSaved((s) => ({ ...s, have: {} }));
  }
  async function refresh() {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  }

  const rowProps = {
    data,
    manual: saved.have,
    storage: storage || null,
    onHave: setHave,
    chosen: saved.chosen,
    onChoose: (k: ItemKey, i: number) => setSaved((s) => ({ ...s, chosen: { ...s.chosen, [k]: i } })),
  };

  return (
    <main className="layout books">
      <section className="col-left">
        <div className="panel">
          <div className="panel-head">
            <h2>Upgrade books</h2>
          </div>
          <p className="hint">
            Town upgrades need <b>Settlement Research</b> codexes from the tier <i>below</i> (you
            don't get the new tier's resources until after the upgrade), and each codex is made from
            one of the tier before it.
          </p>

          <div className="books-field">
            <span>Upgrade town to</span>
            <div className="tier-row">
              {codexes.map((c) => (
                <button
                  key={c.key}
                  className={c.tier === target ? "tchip on" : "tchip"}
                  title={`Town tier ${c.tier + 1} uses ${c.name} (T${c.tier} books)`}
                  onClick={() => setSaved((s) => ({ ...s, target: c.tier, start: Math.min(s.start, c.tier) }))}
                >
                  T{c.tier + 1}
                </button>
              ))}
            </div>
            <div className="books-count">
              <label>
                <span>How many</span>
                <input
                  className="search"
                  type="text"
                  inputMode="numeric"
                  value={countText}
                  onChange={(e) => setCount(e.target.value)}
                  onBlur={() => setCountText(String(count))}
                />
              </label>
              <span className="books-codex">
                × {codexes.find((c) => c.tier === target)?.name} <span className="muted">(T{target} books)</span>
              </span>
            </div>
          </div>

          <div className="books-field">
            <span>Start from book tier</span>
            <div className="tier-row">
              {codexes
                .filter((c) => c.tier <= target)
                .map((c) => (
                  <button
                    key={c.key}
                    className={c.tier === start ? "tchip on" : "tchip"}
                    title={c.name}
                    onClick={() => setSaved((s) => ({ ...s, start: c.tier }))}
                  >
                    T{c.tier}
                  </button>
                ))}
            </div>
            <div className="hint">
              {start > 1
                ? `Assumes you already have the ${itemName(data, codexes.find((c) => c.tier === start - 1)?.key ?? "")} codexes.`
                : "Makes every codex from the first one up."}
            </div>
          </div>

          <ol className="books-toc">
            {books.map((b) => (
              <li key={b.codex.key} className={b.complete ? "done" : b === current ? "current" : ""}>
                <a
                  href={`#book-${b.index}`}
                  onClick={(e) => {
                    e.preventDefault();
                    document.getElementById(`book-${b.index}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
                  }}
                >
                  <span className="toc-num">{b.complete ? "✓" : b.index}</span>
                  <span className="toc-name">{b.codex.name}</span>
                  <span className="toc-pct">{b.pct}%</span>
                </a>
              </li>
            ))}
          </ol>

          <div className="books-opts">
            <label className="hidedone-toggle">
              <input type="checkbox" checked={onlyMissing} onChange={(e) => setOnlyMissing(e.target.checked)} />
              Only show what's missing
            </label>
            {storage && (
              <button className="btn ghost small" disabled={refreshing} onClick={refresh} title="Re-pull your claim storage">
                {refreshing ? "Refreshing…" : "↻ Refresh storage"}
              </button>
            )}
            {Object.keys(saved.have).length > 0 && (
              <button className="btn ghost small" onClick={clearHave}>
                Clear typed amounts
              </button>
            )}
          </div>
          <p className="hint">
            Type how many you have in any row (or tick it when you've got them all). Everything that
            goes into it drops automatically.
            {!storage && " You can also pull your claim storage on the Build Planner tab."}
          </p>
        </div>
      </section>

      <section className="col-right">
        {books.map((b) => (
          <BookCard key={b.codex.key} book={b} isCurrent={b === current} onlyMissing={onlyMissing} rowProps={rowProps} />
        ))}
      </section>
    </main>
  );
}

type RowProps = {
  data: GameData;
  manual: Record<ItemKey, number>;
  storage: Record<ItemKey, number> | null;
  onHave: (key: ItemKey, n: number | null) => void;
  chosen: Record<ItemKey, number>;
  onChoose: (key: ItemKey, idx: number) => void;
};

function BookCard({
  book,
  isCurrent,
  onlyMissing,
  rowProps,
}: {
  book: Book;
  isCurrent: boolean;
  onlyMissing: boolean;
  rowProps: RowProps;
}) {
  const [open, setOpen] = useState<boolean | null>(null);
  const isOpen = open ?? !book.complete;
  const [rawOpen, setRawOpen] = useState(true);
  const codexRow = book.scholar.find((r) => r.key === book.codex.key);
  const rawMissing = book.raw.filter((r) => r.missing > 0).length;
  const supMissing = book.supplies.filter((r) => r.missing > 0).length;

  return (
    <div id={`book-${book.index}`} className={`panel book${book.complete ? " complete" : ""}${isCurrent ? " current" : ""}`}>
      <div className="book-head">
        <button className="profhead-main" onClick={() => setOpen(!isOpen)}>
          <span className="chev">{isOpen ? "▾" : "▸"}</span>
          <span className="book-num">Book {book.index}</span>
          <span className="profname">
            {(codexRow?.need ?? 0).toLocaleString()} × {book.codex.name}
          </span>
          {isCurrent && <span className="book-badge">Up next</span>}
          {book.complete && <span className="book-badge done">Done</span>}
          <span className="profbar">
            <span className="profbar-fill" style={{ width: `${book.pct}%` }} />
          </span>
          <span className="profpct">{book.pct}%</span>
        </button>
      </div>
      {isOpen && (
        <div className="book-body">
          <Table title="Scholar items" rows={book.scholar} onlyMissing={onlyMissing} showInputs rowProps={rowProps} />
          {book.supplies.length > 0 && (
            <Table
              title="Refining supplies"
              note={supMissing ? `${supMissing} still short` : "all covered"}
              rows={book.supplies}
              onlyMissing={onlyMissing}
              rowProps={rowProps}
            />
          )}
          {book.raw.length > 0 && (
            <Table
              title="Raw materials"
              note={rawMissing ? `${rawMissing} of ${book.raw.length} still short` : "all covered"}
              rows={book.raw}
              onlyMissing={onlyMissing}
              rowProps={rowProps}
              collapsible
              open={rawOpen}
              onToggle={() => setRawOpen(!rawOpen)}
              showProf
            />
          )}
        </div>
      )}
    </div>
  );
}

function Table({
  title,
  note,
  rows,
  onlyMissing,
  showInputs,
  showProf,
  collapsible,
  open = true,
  onToggle,
  rowProps,
}: {
  title: string;
  note?: string;
  rows: Row[];
  onlyMissing: boolean;
  showInputs?: boolean;
  showProf?: boolean;
  collapsible?: boolean;
  open?: boolean;
  onToggle?: () => void;
  rowProps: RowProps;
}) {
  const shown = onlyMissing ? rows.filter((r) => r.missing > 0) : rows;
  return (
    <div className="btable">
      <div className={collapsible ? "btable-title clickable" : "btable-title"} onClick={collapsible ? onToggle : undefined}>
        {collapsible && <span className="chev">{open ? "▾" : "▸"}</span>}
        <span>{title}</span>
        {note && <span className="btable-note">{note}</span>}
      </div>
      {open && (
        <>
          <div className="brow bhead">
            <span />
            <span>Item</span>
            <span className="num">Need</span>
            <span className="num">Have</span>
            <span className="num">Still need</span>
          </div>
          {shown.map((r) => (
            <BookRow key={r.key} r={r} showInputs={showInputs} showProf={showProf} {...rowProps} />
          ))}
          {!shown.length && <div className="btable-empty">Nothing missing here ✓</div>}
        </>
      )}
    </div>
  );
}

function BookRow({
  r,
  showInputs,
  showProf,
  data,
  manual,
  storage,
  onHave,
  chosen,
  onChoose,
}: { r: Row; showInputs?: boolean; showProf?: boolean } & RowProps) {
  const linked = r.fromBook !== undefined && r.fromBook > 0;
  const typed = manual[r.key];
  const stored = storage?.[r.key];
  const done = r.missing <= 0;
  // Recipe choice only where it changes the scholar plan (e.g. journals: 1 vs 5 per craft).
  const recs = r.kind === "scholar" && r.recipeCount > 1 ? recipesFor(data, r.key) : [];

  return (
    <div className={`brow${done ? " done" : ""}`}>
      <input
        type="checkbox"
        checked={done}
        disabled={linked}
        title={linked ? `Comes from Book ${r.fromBook}` : done ? "Untick to clear what you typed" : "Got them all"}
        onChange={(e) => onHave(r.key, e.target.checked ? (typed ?? stored ?? 0) + r.missing : null)}
      />
      <span className="bk-name">
        {r.label && r.kind === "scholar" && <span className={`b-label l-${r.label.split(" ")[0].toLowerCase()}`}>{r.label}</span>}
        <span className="b-item">{r.name}</span>
        {showProf && <span className="m-prof">{r.profession}</span>}
        {linked && <span className="m-from">from Book {r.fromBook}</span>}
        {r.fromBook === 0 && <span className="m-from">you should already have these</span>}
        {recs.length > 1 && (
          <select
            className="m-recipe"
            value={chosen[r.key] ?? 0}
            onChange={(e) => onChoose(r.key, Number(e.target.value))}
            title="Choose recipe"
          >
            {recs.map((rec, i) => (
              <option key={i} value={i}>
                {rec.mats.map(([k, id, q]) => `${q} ${itemName(data, `${k}${id}`)}`).join(" + ")}
                {(rec.out || 1) > 1 ? ` → makes ${rec.out}` : ""}
              </option>
            ))}
          </select>
        )}
        {r.kind === "supply" && r.usedBy.length > 1 && (
          <span className="b-inputs">
            {r.usedBy.map((u) => `${u.qty.toLocaleString()} for ${u.name}`).join(" · ")}
          </span>
        )}
        {showInputs && r.inputs.length > 0 && (
          <span className="b-inputs">
            takes {r.inputs.map((i) => `${i.qty.toLocaleString()} ${i.name}`).join(" · ")}
          </span>
        )}
      </span>
      <span className="num b-need">{r.need.toLocaleString()}</span>
      <span className="num">
        {linked ? (
          <span className="b-have-ro">{r.have.toLocaleString()}</span>
        ) : (
          <input
            className="b-have"
            type="text"
            inputMode="numeric"
            value={typed ?? ""}
            placeholder={stored ? `📦${stored.toLocaleString()}` : "0"}
            title={stored ? `${stored.toLocaleString()} in your pulled storage. Type a number to override.` : "How many you have"}
            onChange={(e) => {
              const t = e.target.value.trim();
              onHave(r.key, t === "" ? null : Number(t.replace(/[^\d]/g, "")) || 0);
            }}
          />
        )}
      </span>
      <span className={`num b-missing${done ? " ok" : ""}`}>{done ? "✓" : r.missing.toLocaleString()}</span>
    </div>
  );
}
