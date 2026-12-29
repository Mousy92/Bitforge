import { useEffect, useMemo, useState } from "react";
import { type GameData, type ItemKey, itemName, recipesFor } from "../data";
import { type BookLine, type BookPart, type Chapter, partKind, planBooks, settlementCodexes } from "../books";

const LS = "bitforge:books:v2";

interface Saved {
  target: number;
  start: number;
  /** codex key -> line ids ("part/item") ticked off in that book */
  done: Record<ItemKey, string[]>;
  chosen: Record<ItemKey, number>;
}

function load(): Saved {
  try {
    const r = localStorage.getItem(LS);
    if (r) return { target: 1, start: 1, done: {}, chosen: {}, ...JSON.parse(r) };
  } catch {
    /* ignore */
  }
  return { target: 1, start: 1, done: {}, chosen: {} };
}

function stepLabel(part: BookPart, step: number, lines: BookLine[]): string {
  if (lines.every((l) => l.fromPart !== undefined || l.fromBook !== undefined)) return "From earlier parts";
  if (step === part.steps) return part.title === "Bind the codex" ? "Bind it" : `Make the ${part.title}`;
  if (lines.every((l) => !l.craftable)) return "Gather";
  return "Craft";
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
  const [hideDone, setHideDone] = useState(false);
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

  const chapters = useMemo(
    () => planBooks(data, codexes, start, target, storage || {}, saved.done, saved.chosen),
    [data, codexes, start, target, storage, saved.done, saved.chosen]
  );
  const current = chapters.find((c) => !c.complete);

  function toggle(ch: Chapter, id: string, on: boolean) {
    setSaved((s) => {
      const list = new Set(s.done[ch.codex.key] || []);
      on ? list.add(id) : list.delete(id);
      return { ...s, done: { ...s.done, [ch.codex.key]: [...list] } };
    });
  }
  function resetBook(ch: Chapter) {
    if (!confirm(`Untick everything in ${ch.codex.name}?`)) return;
    setSaved((s) => {
      const done = { ...s.done };
      delete done[ch.codex.key];
      return { ...s, done };
    });
  }
  async function refresh() {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  }

  const totalLines = chapters.reduce((n, c) => n + c.lineCount, 0);
  const totalDone = chapters.reduce((n, c) => n + c.doneCount, 0);
  const pct = totalLines ? Math.round((totalDone / totalLines) * 100) : 0;

  return (
    <main className="layout books">
      <section className="col-left">
        <div className="panel">
          <div className="panel-head">
            <h2>Upgrade books</h2>
          </div>
          <p className="hint">
            Town upgrades need a <b>Settlement Research</b> codex, and each tier's codex is made from
            the one before it. Pick where you're upgrading to and work through the books in order.
          </p>

          <div className="books-field">
            <span>Upgrade to</span>
            <div className="tier-row">
              {codexes.map((c) => (
                <button
                  key={c.key}
                  className={c.tier === target ? "tchip on" : "tchip"}
                  title={c.name}
                  onClick={() => setSaved((s) => ({ ...s, target: c.tier, start: Math.min(s.start, c.tier) }))}
                >
                  T{c.tier}
                </button>
              ))}
            </div>
            <div className="books-codex">{codexes.find((c) => c.tier === target)?.name}</div>
          </div>

          <div className="books-field">
            <span>Start from</span>
            <div className="tier-row">
              {codexes
                .filter((c) => c.tier <= target)
                .map((c) => (
                  <button
                    key={c.key}
                    className={c.tier === start ? "tchip on" : "tchip"}
                    title={c.tier > 1 ? `You already have ${itemName(data, codexes[c.tier - 2]?.key ?? "")}` : c.name}
                    onClick={() => setSaved((s) => ({ ...s, start: c.tier }))}
                  >
                    T{c.tier}
                  </button>
                ))}
            </div>
            <div className="hint">
              {start > 1
                ? `Assumes you already have the T${start - 1} codex.`
                : "Makes every codex from the first one up."}
            </div>
          </div>

          <div className="books-summary">
            <div className="books-pct">{pct}%</div>
            <div>
              <div>
                {chapters.filter((c) => c.complete).length} of {chapters.length}{" "}
                {chapters.length === 1 ? "book" : "books"} done
              </div>
              <div className="hint">
                {totalDone} of {totalLines} steps ticked
              </div>
            </div>
          </div>
          <div className="profbar books-bar">
            <span className="profbar-fill" style={{ width: `${pct}%` }} />
          </div>

          <ol className="books-toc">
            {chapters.map((c) => (
              <li key={c.codex.key} className={c.complete ? "done" : c === current ? "current" : ""}>
                <a href={`#book-${c.index}`} onClick={(e) => { e.preventDefault(); document.getElementById(`book-${c.index}`)?.scrollIntoView({ behavior: "smooth", block: "start" }); }}>
                  <span className="toc-num">{c.complete ? "✓" : c.index}</span>
                  <span className="toc-name">{c.codex.name}</span>
                  <span className="toc-pct">
                    {c.doneCount}/{c.lineCount}
                  </span>
                </a>
              </li>
            ))}
          </ol>

          <div className="books-opts">
            <label className="hidedone-toggle">
              <input type="checkbox" checked={hideDone} onChange={(e) => setHideDone(e.target.checked)} />
              Hide ticked steps
            </label>
            {storage && (
              <button className="btn ghost small" disabled={refreshing} onClick={refresh} title="Re-pull your claim storage">
                {refreshing ? "Refreshing…" : "↻ Refresh storage"}
              </button>
            )}
          </div>
          {!storage && (
            <p className="hint">
              Tip: pull your claim storage on the Build Planner tab and anything you already have is
              taken off these lists.
            </p>
          )}
        </div>
      </section>

      <section className="col-right">
        {chapters.map((c) => (
          <BookCard
            key={c.codex.key}
            data={data}
            ch={c}
            isCurrent={c === current}
            hideDone={hideDone}
            chosen={saved.chosen}
            onChoose={(k, i) => setSaved((s) => ({ ...s, chosen: { ...s.chosen, [k]: i } }))}
            onToggle={(k, on) => toggle(c, k, on)}
            onReset={() => resetBook(c)}
          />
        ))}
      </section>
    </main>
  );
}

function BookCard({
  data,
  ch,
  isCurrent,
  hideDone,
  chosen,
  onChoose,
  onToggle,
  onReset,
}: {
  data: GameData;
  ch: Chapter;
  isCurrent: boolean;
  hideDone: boolean;
  chosen: Record<ItemKey, number>;
  onChoose: (key: ItemKey, idx: number) => void;
  onToggle: (id: string, on: boolean) => void;
  onReset: () => void;
}) {
  const [open, setOpen] = useState<boolean | null>(null);
  const isOpen = open ?? !ch.complete;
  const pct = ch.lineCount ? Math.round((ch.doneCount / ch.lineCount) * 100) : 0;
  const nextPart = isCurrent ? ch.parts.find((p) => !p.complete) : undefined;

  return (
    <div id={`book-${ch.index}`} className={`panel book${ch.complete ? " complete" : ""}${isCurrent ? " current" : ""}`}>
      <div className="book-head">
        <button className="profhead-main" onClick={() => setOpen(!isOpen)}>
          <span className="chev">{isOpen ? "▾" : "▸"}</span>
          <span className="book-num">Book {ch.index}</span>
          <span className="profname">{ch.codex.name}</span>
          {isCurrent && <span className="book-badge">Up next</span>}
          {ch.complete && <span className="book-badge done">Done</span>}
          <span className="profbar">
            <span className="profbar-fill" style={{ width: `${pct}%` }} />
          </span>
          <span className="profpct">{pct}%</span>
        </button>
        {ch.doneCount > 0 && (
          <button className="prof-refresh" title="Untick everything in this book" onClick={onReset}>
            ⟲
          </button>
        )}
      </div>
      {isOpen && (
        <div className="book-parts">
          {ch.parts.map((p) => (
            <PartBlock
              key={p.key}
              data={data}
              part={p}
              isNext={p === nextPart}
              hideDone={hideDone}
              chosen={chosen}
              onChoose={onChoose}
              onToggle={onToggle}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function PartBlock({
  data,
  part,
  isNext,
  hideDone,
  chosen,
  onChoose,
  onToggle,
}: {
  data: GameData;
  part: BookPart;
  isNext: boolean;
  hideDone: boolean;
  chosen: Record<ItemKey, number>;
  onChoose: (key: ItemKey, idx: number) => void;
  onToggle: (id: string, on: boolean) => void;
}) {
  const [open, setOpen] = useState<boolean | null>(null);
  const isOpen = open ?? (isNext || !part.complete);
  const byStep = new Map<number, BookLine[]>();
  for (const l of part.lines) {
    if (!byStep.has(l.step)) byStep.set(l.step, []);
    byStep.get(l.step)!.push(l);
  }
  const nextStep = isNext ? part.lines.find((l) => !l.done)?.step : undefined;
  if (hideDone && part.complete) return null;

  return (
    <div className={`book-part${part.complete ? " done" : ""}${isNext ? " next" : ""}`}>
      <button className="part-head" onClick={() => setOpen(!isOpen)}>
        <span className="part-num">{part.complete ? "✓" : part.index}</span>
        <span className="part-kind">{part.title === "Bind the codex" ? "Codex" : partKind(data, part.key)}</span>
        <span className="part-title">
          {part.title === "Bind the codex" ? part.title : `${part.qty.toLocaleString()} × ${part.title}`}
        </span>
        {isNext && <span className="step-now">working on this</span>}
        <span className="part-count">
          {part.doneCount}/{part.lines.length}
        </span>
        <span className="chev">{isOpen ? "▾" : "▸"}</span>
      </button>
      {isOpen && (
        <div className="book-steps">
          {[...byStep.entries()].map(([step, lines]) => {
            const shown = hideDone ? lines.filter((l) => !l.done) : lines;
            const stepDone = lines.every((l) => l.done);
            if (!shown.length) return null;
            return (
              <div key={step} className={`book-step${stepDone ? " done" : ""}${step === nextStep ? " now" : ""}`}>
                <div className="step-head">
                  <span className="step-num">{stepDone ? "✓" : step}</span>
                  <span className="step-label">{stepLabel(part, step, lines)}</span>
                  {step === nextStep && <span className="step-now">do this now</span>}
                </div>
                <ul className="step-lines">
                  {shown.map((l) => (
                    <StepLine key={l.id} data={data} l={l} chosen={chosen} onChoose={onChoose} onToggle={onToggle} />
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function StepLine({
  data,
  l,
  chosen,
  onChoose,
  onToggle,
}: {
  data: GameData;
  l: BookLine;
  chosen: Record<ItemKey, number>;
  onChoose: (key: ItemKey, idx: number) => void;
  onToggle: (id: string, on: boolean) => void;
}) {
  // Lines made elsewhere (an earlier part or book) tick themselves.
  const linked = l.fromPart !== undefined || (l.fromBook !== undefined && l.fromBook > 0);
  const recs = l.recipeCount > 1 ? recipesFor(data, l.key) : [];
  return (
    <li className={l.done ? "sline done" : "sline"}>
      <input
        type="checkbox"
        checked={l.done}
        disabled={linked}
        title={
          l.fromPart !== undefined
            ? `Ticks itself when Part ${l.fromPart} is done`
            : l.fromBook
              ? `Ticks itself when Book ${l.fromBook} is done`
              : "Tick when you've got all of these"
        }
        onChange={(e) => onToggle(l.id, e.target.checked)}
      />
      <span className="s-qty">{(l.done ? l.qty : l.todo).toLocaleString()}</span>
      <span className="s-name">
        {l.name}
        {l.tier > 0 && <span className="m-tier">T{l.tier}</span>}
        {!linked && <span className="m-prof">{l.profession}</span>}
        {l.fromPart !== undefined && <span className="m-from">from Part {l.fromPart}</span>}
        {l.fromBook !== undefined && l.fromBook > 0 && <span className="m-from">from Book {l.fromBook}</span>}
        {l.fromBook === 0 && <span className="m-from">you should already have this</span>}
        {l.craftAt && !l.done && <span className="m-at">@ {l.craftAt}</span>}
        {l.crafts && !l.done && <span className="m-at">{l.crafts}× craft</span>}
        {recs.length > 1 && (
          <select
            className="m-recipe"
            value={chosen[l.key] ?? 0}
            onChange={(e) => onChoose(l.key, Number(e.target.value))}
            title="Choose recipe"
          >
            {recs.map((r, i) => (
              <option key={i} value={i}>
                {r.mats.map(([k, id, q]) => `${q} ${itemName(data, `${k}${id}`)}`).join(" + ")}
                {(r.out || 1) > 1 ? ` → makes ${r.out}` : ""}
              </option>
            ))}
          </select>
        )}
      </span>
      {l.fromStock > 0 && (
        <span className="m-store" title="Covered by your pulled storage">
          📦 {l.fromStock.toLocaleString()}
        </span>
      )}
    </li>
  );
}
