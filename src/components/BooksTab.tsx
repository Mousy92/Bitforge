import { useEffect, useMemo, useState } from "react";
import { type GameData, type ItemKey, itemName, recipesFor } from "../data";
import {
  type BookLine,
  type BookPart,
  type BookSection,
  type Chapter,
  partKind,
  planBooks,
  settlementCodexes,
} from "../books";

const LS = "bitforge:books:v2";

interface Saved {
  target: number;
  start: number;
  /** codex key -> line ids ("part/item") ticked off in that book */
  done: Record<ItemKey, string[]>;
  chosen: Record<ItemKey, number>;
  /** how many codexes each target tier needs (tier -> count) */
  counts: Record<number, number>;
}

function load(): Saved {
  try {
    const r = localStorage.getItem(LS);
    if (r) return { target: 1, start: 1, done: {}, chosen: {}, counts: {}, ...JSON.parse(r) };
  } catch {
    /* ignore */
  }
  return { target: 1, start: 1, done: {}, chosen: {}, counts: {} };
}

const isLinked = (l: BookLine) => l.fromPart !== undefined || l.fromBook !== undefined || l.fromSection !== undefined;

function stepLabel(sec: BookSection, partTitle: string, step: number, lines: BookLine[]): string {
  if (lines.every(isLinked)) return sec.kind === "plain" ? "From earlier parts" : "Ready from above";
  if (step === sec.steps) {
    if (partTitle === "Bind the codex") return "Bind it";
    if (sec.kind === "refine") return "Refine it";
    if (sec.kind === "write") return "Write the research";
    return `Make the ${sec.title || partTitle}`;
  }
  if (lines.every((l) => !l.craftable)) return "Gather";
  const firstCraft = Math.min(...sec.lines.filter((l) => l.craftable && !isLinked(l)).map((l) => l.step));
  return step === firstCraft ? "Craft" : "Then craft";
}

function groupBySteps(lines: BookLine[]): [number, BookLine[]][] {
  const m = new Map<number, BookLine[]>();
  for (const l of lines) {
    if (!m.has(l.step)) m.set(l.step, []);
    m.get(l.step)!.push(l);
  }
  return [...m.entries()];
}

const SECTION_TAG: Record<BookSection["kind"], string> = {
  plain: "",
  branch: "Supplies",
  refine: "Refine",
  write: "Research",
};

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
  const count = Math.max(1, saved.counts[target] || 1);
  const [countText, setCountText] = useState(String(count));
  useEffect(() => setCountText(String(count)), [count, target]);
  function setCount(t: string) {
    setCountText(t);
    const n = Math.floor(Number(t.replace(/[^\d]/g, "")));
    if (n >= 1) setSaved((s) => ({ ...s, counts: { ...s.counts, [target]: Math.min(n, 100000) } }));
  }

  const chapters = useMemo(
    () => planBooks(data, codexes, start, target, storage || {}, saved.done, saved.chosen, count),
    [data, codexes, start, target, storage, saved.done, saved.chosen, count]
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
            Town upgrades need <b>Settlement Research</b> codexes from the tier <i>below</i> (you
            don't get the new tier's resources until after the upgrade), and each codex is made from
            the one before it. Pick the town tier you're going to and work through the books in order.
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
            <div className="hint">
              Town T{target + 1} takes T{target} books. Each codex uses one from the tier below, so
              you'll need {count.toLocaleString()} of every book tier from your start up.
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
                    title={c.tier > 1 ? `You already have ${itemName(data, codexes[c.tier - 2]?.key ?? "")}` : c.name}
                    onClick={() => setSaved((s) => ({ ...s, start: c.tier }))}
                  >
                    T{c.tier}
                  </button>
                ))}
            </div>
            <div className="hint">
              {start > 1
                ? `Assumes you already have ${count.toLocaleString()} × ${itemName(data, codexes.find((c) => c.tier === start - 1)?.key ?? "")}.`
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
                  <span className="toc-name">
                    {c.qty.toLocaleString()} × {c.codex.name}
                  </span>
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
          <span className="profname">
            {ch.qty.toLocaleString()} × {ch.codex.name}
          </span>
          {ch.fromStock > 0 && (
            <span className="m-store" title="Already in your pulled storage">
              📦 {ch.fromStock.toLocaleString()}
            </span>
          )}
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
  const nextLine = isNext ? part.lines.find((l) => !l.done && !isLinked(l)) ?? part.lines.find((l) => !l.done) : undefined;
  if (hideDone && part.complete) return null;
  const single = part.sections.length === 1 && !part.sections[0].title;
  const lineProps = { data, chosen, onChoose, onToggle };

  return (
    <div className={`book-part${part.complete ? " done" : ""}${isNext ? " next" : ""}`}>
      <button className="part-head" onClick={() => setOpen(!isOpen)}>
        <span className="part-num">{part.complete ? "✓" : part.index}</span>
        <span className="part-kind">{part.title === "Bind the codex" ? "Codex" : partKind(data, part.key)}</span>
        <span className="part-title">
          {part.title === "Bind the codex"
            ? `Bind ${part.qty.toLocaleString()} ${part.qty === 1 ? "codex" : "codexes"}`
            : `${part.qty.toLocaleString()} × ${part.title}`}
        </span>
        {isNext && <span className="step-now">working on this</span>}
        <span className="part-count">
          {part.doneCount}/{part.lines.length}
        </span>
        <span className="chev">{isOpen ? "▾" : "▸"}</span>
      </button>
      {isOpen && (
        <div className="book-steps">
          {single
            ? groupBySteps(part.sections[0].lines).map(([step, lines]) => {
                const shown = hideDone ? lines.filter((l) => !l.done) : lines;
                const stepDone = lines.every((l) => l.done);
                const now = !!nextLine && lines.includes(nextLine);
                if (!shown.length) return null;
                return (
                  <div key={step} className={`book-step${stepDone ? " done" : ""}${now ? " now" : ""}`}>
                    <div className="step-head">
                      <span className="step-num">{stepDone ? "✓" : step}</span>
                      <span className="step-label">{stepLabel(part.sections[0], part.title, step, lines)}</span>
                      {now && <span className="step-now">do this now</span>}
                    </div>
                    <ul className="step-lines">
                      {shown.map((l) => (
                        <StepLine key={l.id} l={l} {...lineProps} />
                      ))}
                    </ul>
                  </div>
                );
              })
            : part.sections.map((sec, si) => {
                if (hideDone && sec.complete) return null;
                const now = !!nextLine && sec.lines.includes(nextLine);
                return (
                  <div key={sec.key + si} className={`book-step section${sec.complete ? " done" : ""}${now ? " now" : ""}`}>
                    <div className="step-head">
                      <span className="step-num">{sec.complete ? "✓" : si + 1}</span>
                      <span className="sec-tag">{SECTION_TAG[sec.kind]}</span>
                      <span className="step-label">{sec.title}</span>
                      {now && <span className="step-now">do this now</span>}
                      <span className="part-count">
                        {sec.doneCount}/{sec.lines.length}
                      </span>
                    </div>
                    {groupBySteps(sec.lines).map(([step, lines]) => {
                      const shown = hideDone ? lines.filter((l) => !l.done) : lines;
                      if (!shown.length) return null;
                      return (
                        <div key={step} className={`sub-step${lines.every((l) => l.done) ? " done" : ""}`}>
                          <div className="sub-label">{stepLabel(sec, part.title, step, lines)}</div>
                          <ul className="step-lines">
                            {shown.map((l) => (
                              <StepLine key={l.id} l={l} {...lineProps} />
                            ))}
                          </ul>
                        </div>
                      );
                    })}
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
  // Lines made elsewhere (an earlier part, section or book) tick themselves.
  const linked = l.fromPart !== undefined || l.fromSection !== undefined || (l.fromBook !== undefined && l.fromBook > 0);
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
            : l.fromSection !== undefined
              ? `Ticks itself when "${l.fromSection}" is done`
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
        {l.fromSection !== undefined && <span className="m-from">from {l.fromSection}</span>}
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
