import { useEffect, useMemo, useState } from "react";
import { type GameData, type ItemKey, loadGameData } from "./data";
import { type Build, type Target, emptyBuild, targetId } from "./model";
import { planBuild } from "./engine";
import {
  buildFromHash,
  decodeBuild,
  encodeBuild,
  listIdFromHash,
  listUrl,
  shareUrl,
  shortIdFromHash,
  shortShareUrl,
  syncHash,
} from "./share";
import { createList, loadBuildRemote, pullInventory, pushChecks, saveBuildRemote } from "./backend";
import { useSharedList } from "./useSharedList";
import { Picker } from "./components/Picker";
import { CheckedByContext, PlanView } from "./components/PlanView";
import { TargetList } from "./components/TargetList";
import { CookingTab } from "./components/CookingTab";
import { StationAdder } from "./components/StationAdder";
import { BooksTab } from "./components/BooksTab";
import { GearTab } from "./components/GearTab";
import { CalcTab } from "./components/CalcTab";
import { GatherTab } from "./components/GatherTab";
import { MarketTab } from "./components/MarketTab";

type Tab = "planner" | "cooking" | "books" | "gear" | "calc" | "gather" | "market";
type ListMode = "build" | "quick";
// A link someone sent (or a new one pasted in) opens the planner on "My build".
// Your own build also lives in the hash, so compare with the hash we last wrote.
const LASTHASH_LS = "bitforge:lasthash";
function openedNewLink(): boolean {
  if (/[#&]l=/.test(location.hash)) return true;
  if (!/[#&][bs]=/.test(location.hash)) return false;
  try {
    return localStorage.getItem(LASTHASH_LS) !== location.hash;
  } catch {
    return true;
  }
}
const OPENED_LINK = openedNewLink();
const SCRATCH_LS = "bitforge:scratch";

export default function App() {
  const [data, setData] = useState<GameData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // Upgrade Books is the home tab; build, short and shared-checklist links open the planner.
  const [tab, setTab] = useState<Tab>(() => (OPENED_LINK ? "planner" : "books"));
  const [build, setBuild] = useState<Build>(() => buildFromHash() || emptyBuild());
  // The planner has two lists: "My build" (saved in the link, shareable) and a
  // "Quick list" scratch pad that's kept on this device only.
  const [scratch, setScratch] = useState<Build>(() => {
    try {
      const r = localStorage.getItem(SCRATCH_LS);
      if (r) return JSON.parse(r) as Build;
    } catch {
      /* ignore */
    }
    return emptyBuild();
  });
  const [mode, setModeState] = useState<ListMode>(() => {
    if (OPENED_LINK) return "build";
    try {
      return localStorage.getItem("bitforge:listmode") === "quick" ? "quick" : "build";
    } catch {
      return "build";
    }
  });
  function setMode(m: ListMode) {
    setModeState(m);
    try {
      localStorage.setItem("bitforge:listmode", m);
    } catch {
      /* ignore */
    }
  }
  useEffect(() => {
    try {
      localStorage.setItem(SCRATCH_LS, JSON.stringify(scratch));
    } catch {
      /* ignore */
    }
  }, [scratch]);
  // chosen recipe index per item key (when multiple recipes exist)
  const [chosen, setChosen] = useState<Record<ItemKey, number>>({});
  // pulled claim storage (canonical keys -> qty), and whether to subtract it.
  // Both persist to localStorage so a Pull survives a refresh.
  const [storage, setStorageState] = useState<Record<ItemKey, number> | null>(() => {
    try {
      const r = localStorage.getItem("bitforge:storage");
      return r ? JSON.parse(r) : null;
    } catch {
      return null;
    }
  });
  const [useStorage, setUseStorageState] = useState<boolean>(() => {
    try {
      return localStorage.getItem("bitforge:usestorage") !== "0";
    } catch {
      return true;
    }
  });
  function setStorage(s: Record<ItemKey, number> | null) {
    setStorageState(s);
    try {
      if (s) localStorage.setItem("bitforge:storage", JSON.stringify(s));
      else localStorage.removeItem("bitforge:storage");
    } catch {
      /* storage may be unavailable */
    }
  }
  function setUseStorage(b: boolean) {
    setUseStorageState(b);
    try {
      localStorage.setItem("bitforge:usestorage", b ? "1" : "0");
    } catch {
      /* ignore */
    }
  }
  // Hardset overrides: a manually-locked "have" per item that takes precedence
  // over storage and survives storage refreshes. Persisted per build.
  const [overrides, setOverrides] = useState<Record<ItemKey, number>>({});

  // Shared checklist mode (#l=<id>): the build is pinned and the "have" amounts
  // are shared with everyone who has the link.
  const [listId, setListId] = useState<string | null>(() => listIdFromHash());
  const shared = useSharedList(listId);
  const quick = mode === "quick" && !listId;
  const active = quick ? scratch : build;
  const setActive = quick ? setScratch : setBuild;
  useEffect(() => {
    if (listId && shared.build) setBuild(shared.build);
  }, [listId, shared.build]);
  const sharedOverrides = useMemo(() => {
    const o: Record<ItemKey, number> = {};
    for (const [k, c] of Object.entries(shared.checks)) o[k] = c.n;
    return o;
  }, [shared.checks]);

  // Re-pull storage using the saved claim id, keeping overrides intact.
  async function refreshStorage() {
    if (!data) return;
    let id = "";
    try {
      id = localStorage.getItem("bitforge:claim") || "";
    } catch {
      /* ignore */
    }
    if (!/^\d{5,25}$/.test(id)) return;
    const res = await pullInventory(data, id);
    if (res) setStorage(res.totals);
  }

  useEffect(() => {
    loadGameData().then(setData).catch((e) => setErr(String(e)));
  }, []);

  // If opened via a short link (#s=<id>) and no inline build, fetch the saved one.
  useEffect(() => {
    const sid = shortIdFromHash();
    if (sid && !buildFromHash()) {
      loadBuildRemote(sid).then((b) => {
        if (b) setBuild(b);
      });
    }
  }, []);

  // Keep the URL hash in sync so a refresh / copy always reflects the build.
  useEffect(() => {
    if (listId) return; // shared lists keep their #l= link
    if (build.targets.length || build.name) syncHash(build);
    try {
      localStorage.setItem(LASTHASH_LS, location.hash);
    } catch {
      /* ignore */
    }
  }, [build, listId]);

  // Turn the current build into a shared checklist, seeded with your checks.
  async function startList(): Promise<string | null> {
    const res = await createList(build);
    if ("error" in res) {
      alert(res.error);
      return null;
    }
    const seed = Object.entries(overrides).map(([key, n]) => ({ key, n }));
    if (seed.length) await pushChecks(res.id, seed, shared.who.trim());
    history.replaceState(null, "", `${location.pathname}#l=${res.id}`);
    setListId(res.id);
    return listUrl(res.id);
  }
  // Leave the shared list and keep editing a private copy of its build.
  function leaveList() {
    // Save the shared amounts as this build's local overrides; the per-build
    // loader reads them back once we leave list mode.
    try {
      localStorage.setItem("bitforge:override:" + mainSig, JSON.stringify(sharedOverrides));
    } catch {
      /* ignore */
    }
    setOverrides({ ...sharedOverrides });
    setListId(null);
    syncHash(build);
  }

  const plan = useMemo(
    () => (data ? planBuild(data, active, chosen) : null),
    [data, active, chosen]
  );
  const mainSig = useBuildSig(build);
  const scratchSig = "scratch:" + useBuildSig(scratch);
  const buildSig = quick ? scratchSig : mainSig;

  // Load/persist hardset overrides per build.
  useEffect(() => {
    if (listId) return;
    try {
      const raw = localStorage.getItem("bitforge:override:" + buildSig);
      setOverrides(raw ? JSON.parse(raw) : {});
    } catch {
      setOverrides({});
    }
  }, [buildSig, listId]);
  function setOverride(key: ItemKey, n: number | null) {
    setOverrides((o) => {
      const next = { ...o };
      if (n === null || Number.isNaN(n)) delete next[key];
      else next[key] = Math.max(0, n);
      try {
        localStorage.setItem("bitforge:override:" + buildSig, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  }

  function addTarget(t: Target) {
    setActive((b) => {
      const id = targetId(t);
      const existing = b.targets.find((x) => targetId(x) === id);
      if (existing) {
        return {
          ...b,
          targets: b.targets.map((x) =>
            targetId(x) === id ? { ...x, q: x.q + t.q } : x
          ),
        };
      }
      return { ...b, targets: [...b.targets, t] };
    });
  }
  // Add several targets, skipping any already on the list (used for a tier's stations).
  function addMissing(ts: Target[]) {
    setActive((b) => {
      const have = new Set(b.targets.map(targetId));
      return { ...b, targets: [...b.targets, ...ts.filter((t) => !have.has(targetId(t)))] };
    });
  }
  function setQty(id: string, q: number) {
    setActive((b) => ({
      ...b,
      targets: b.targets.map((x) => (targetId(x) === id ? { ...x, q: Math.max(0, q) } : x)),
    }));
  }
  function removeTarget(id: string) {
    setActive((b) => ({ ...b, targets: b.targets.filter((x) => targetId(x) !== id) }));
  }
  function clearBuild() {
    if (quick) {
      if (scratch.targets.length && !confirm("Clear the quick list?")) return;
      setScratch(emptyBuild());
      return;
    }
    if (build.targets.length && !confirm("Clear the whole build?")) return;
    setBuild(emptyBuild());
    history.replaceState(null, "", location.pathname);
  }

  if (err) {
    return (
      <div className="app">
        <Header tab={tab} setTab={setTab} />
        <div className="panel error">
          <p>Couldn't load game data.</p>
          <pre>{err}</pre>
        </div>
      </div>
    );
  }
  if (!data || !plan) {
    return (
      <div className="app">
        <Header tab={tab} setTab={setTab} />
        <div className="loading">Loading BitCraft game data…</div>
      </div>
    );
  }

  return (
    <div className="app">
      <Header tab={tab} setTab={setTab} data={data} />

      {tab === "planner" ? (
        <main className="layout">
          <section className="col-left">
            {listId ? (
              <SharedListPanel
                data={data}
                listId={listId}
                build={build}
                shared={shared}
                onLeave={leaveList}
              />
            ) : (
            <div className="panel">
              <div className="panel-head">
                <div className="seg" role="tablist" aria-label="Which list">
                  <button role="tab" aria-selected={!quick} className={!quick ? "on" : ""} onClick={() => setMode("build")}>
                    My build{build.targets.length ? ` · ${build.targets.length}` : ""}
                  </button>
                  <button role="tab" aria-selected={quick} className={quick ? "on" : ""} onClick={() => setMode("quick")}>
                    Quick list{scratch.targets.length ? ` · ${scratch.targets.length}` : ""}
                  </button>
                </div>
                <div className="spacer" />
                {!quick && <ShareBar build={build} />}
              </div>
              {quick ? (
                <p className="hint">
                  A scratch pad for something you're making right now. It stays on this device and
                  isn't part of your build or its links.
                </p>
              ) : (
                <input
                  className="build-name"
                  placeholder="Name this build (optional)…"
                  value={build.name}
                  onChange={(e) => setBuild((b) => ({ ...b, name: e.target.value }))}
                />
              )}
              <Picker data={data} onAdd={addTarget} />
              <StationAdder data={data} onAdd={addMissing} />
              <TargetList
                data={data}
                targets={active.targets}
                onQty={setQty}
                onRemove={removeTarget}
              />
              {active.targets.length > 0 && (
                <>
                  {!quick && <ShareListButton onShareList={startList} />}
                  <button className="btn ghost small clear" onClick={clearBuild}>
                    {quick ? "Clear quick list" : "Clear build"}
                  </button>
                </>
              )}
              {!quick && <ImportExport build={build} onImport={setBuild} />}
            </div>
            )}

            <StoragePanel
              data={data}
              storage={storage}
              setStorage={setStorage}
              useStorage={useStorage}
              setUseStorage={setUseStorage}
            />
          </section>

          <section className="col-right">
            {listId && shared.status !== "ready" ? (
              <ListStatusPanel status={shared.status} onLeave={leaveList} />
            ) : active.targets.length === 0 ? (
              <EmptyState />
            ) : (
              <CheckedByContext.Provider value={listId ? shared.checks : null}>
                <PlanView
                  data={data}
                  plan={plan}
                  chosen={chosen}
                  onChoose={(key, idx) => setChosen((c) => ({ ...c, [key]: idx }))}
                  buildSig={buildSig}
                  storage={useStorage ? storage : null}
                  overrides={listId ? sharedOverrides : overrides}
                  onOverride={listId ? shared.setCheck : setOverride}
                  onRefresh={refreshStorage}
                />
              </CheckedByContext.Provider>
            )}
          </section>
        </main>
      ) : tab === "cooking" ? (
        <CookingTab data={data} />
      ) : tab === "books" ? (
        <BooksTab data={data} storage={useStorage ? storage : null} onRefresh={refreshStorage} />
      ) : tab === "gear" ? (
        <GearTab data={data} storage={useStorage ? storage : null} onRefresh={refreshStorage} />
      ) : tab === "calc" ? (
        <CalcTab data={data} />
      ) : tab === "gather" ? (
        <GatherTab data={data} />
      ) : (
        <MarketTab data={data} />
      )}

      <Footer data={data} />
    </div>
  );
}

function Header({
  tab,
  setTab,
  data,
}: {
  tab: Tab;
  setTab: (t: Tab) => void;
  data?: GameData;
}) {
  return (
    <header className="topbar">
      <div className="brand">
        <span className="logo">▲</span>
        <div>
          <h1>BitForge</h1>
          <span className="tagline">BitCraft build &amp; crafting planner</span>
        </div>
      </div>
      <nav className="tabs">
        <button className={tab === "books" ? "tab active" : "tab"} onClick={() => setTab("books")}>
          Upgrade Books
        </button>
        <button className={tab === "planner" ? "tab active" : "tab"} onClick={() => setTab("planner")}>
          Planner
        </button>
        <button className={tab === "cooking" ? "tab active" : "tab"} onClick={() => setTab("cooking")}>
          Cooking
        </button>
        <button className={tab === "gear" ? "tab active" : "tab"} onClick={() => setTab("gear")}>
          Gear Tracker
        </button>
        <button className={tab === "calc" ? "tab active" : "tab"} onClick={() => setTab("calc")}>
          Approx Calc
        </button>
        <button className={tab === "gather" ? "tab active" : "tab"} onClick={() => setTab("gather")}>
          Gathering
        </button>
        <button className={tab === "market" ? "tab active" : "tab"} onClick={() => setTab("market")}>
          Market
        </button>
      </nav>
      {data && <span className="data-ver">data {data.sourceCommit}</span>}
    </header>
  );
}

async function toClipboard(url: string) {
  try {
    await navigator.clipboard.writeText(url);
  } catch {
    prompt("Copy your link:", url);
  }
}

function ShareBar({ build }: { build: Build }) {
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const [shortMsg, setShortMsg] = useState<string | null>(null);
  const disabled = build.targets.length === 0;

  async function copyFull() {
    await toClipboard(shareUrl(build));
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  // Save server-side and copy a short link. Falls back to the full link if the
  // backend isn't available (offline build, or before KV is configured).
  async function saveShort() {
    setSaving(true);
    setShortMsg(null);
    const id = await saveBuildRemote(build);
    setSaving(false);
    if (id) {
      await toClipboard(shortShareUrl(id));
      setShortMsg("Short link copied ✓");
    } else {
      await toClipboard(shareUrl(build));
      setShortMsg("Saved offline — copied full link");
    }
    setTimeout(() => setShortMsg(null), 2200);
  }

  return (
    <div className="sharebar">
      <button className="btn ghost small" disabled={disabled} onClick={copyFull} title="A self-contained link that carries the whole build">
        {copied ? "Copied ✓" : "Copy link"}
      </button>
      <button className="btn primary small" disabled={disabled || saving} onClick={saveShort} title="Save the build and get a short, shareable link">
        {saving ? "Saving…" : shortMsg || "Save & share"}
      </button>
    </div>
  );
}

function ShareListButton({ onShareList }: { onShareList: () => Promise<string | null> }) {
  const [busy, setBusy] = useState(false);
  async function go() {
    setBusy(true);
    const url = await onShareList();
    setBusy(false);
    if (url) await toClipboard(url);
  }
  return (
    <div className="share-list">
      <button className="btn small list-btn" disabled={busy} onClick={go}>
        {busy ? "Creating…" : "✓ Make a shared checklist"}
      </button>
      <span className="hint">One link your whole crew can tick off together.</span>
    </div>
  );
}

function ImportExport({ build, onImport }: { build: Build; onImport: (b: Build) => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  return (
    <div className="impexp">
      <button className="btn ghost small" onClick={() => setOpen((o) => !o)}>
        Import / export code
      </button>
      {open && (
        <div className="impexp-body">
          <textarea
            value={text || encodeBuild(build)}
            onChange={(e) => setText(e.target.value)}
            spellCheck={false}
            rows={3}
          />
          <div className="row">
            <button
              className="btn small"
              onClick={() => {
                const b = decodeBuild(text.trim());
                if (b) {
                  onImport(b);
                  setText("");
                } else alert("That doesn't look like a valid BitForge code.");
              }}
            >
              Load code
            </button>
            <span className="hint">Paste a code here, or copy the one shown to share.</span>
          </div>
        </div>
      )}
    </div>
  );
}

const CLAIM_LS = "bitforge:claim";

function StoragePanel({
  data,
  storage,
  setStorage,
  useStorage,
  setUseStorage,
}: {
  data: GameData;
  storage: Record<ItemKey, number> | null;
  setStorage: (s: Record<ItemKey, number> | null) => void;
  useStorage: boolean;
  setUseStorage: (b: boolean) => void;
}) {
  const [claim, setClaim] = useState<string>(() => {
    try {
      return localStorage.getItem(CLAIM_LS) || "";
    } catch {
      return "";
    }
  });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function pull() {
    const id = claim.trim();
    if (!/^\d{5,25}$/.test(id)) {
      setMsg("Enter your numeric claim ID.");
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      localStorage.setItem(CLAIM_LS, id);
    } catch {
      /* ignore */
    }
    const res = await pullInventory(data, id);
    setBusy(false);
    if (!res) {
      setMsg("Couldn't reach storage for that claim. Check the ID.");
      return;
    }
    setStorage(res.totals);
    setUseStorage(true);
    setMsg(`Pulled ${res.distinct.toLocaleString()} item types from storage.`);
  }

  return (
    <div className="panel storage">
      <div className="panel-head">
        <h2>My storage</h2>
        {storage && (
          <label className="store-toggle">
            <input
              type="checkbox"
              checked={useStorage}
              onChange={(e) => setUseStorage(e.target.checked)}
            />
            subtract from needs
          </label>
        )}
      </div>
      <p className="hint">
        Pull your settlement's on-hand items from{" "}
        <a href="https://bitjita.com" target="_blank" rel="noreferrer">
          Bitjita
        </a>{" "}
        so the plan shows only what you still need.
      </p>
      <div className="store-row">
        <input
          className="search"
          placeholder="Claim ID (number from your bitjita.com/claims/… URL)"
          value={claim}
          onChange={(e) => {
            setClaim(e.target.value);
            try {
              localStorage.setItem(CLAIM_LS, e.target.value.trim());
            } catch {
              /* ignore */
            }
          }}
          inputMode="numeric"
        />
        <button className="btn primary small" disabled={busy} onClick={pull}>
          {busy ? "Pulling…" : storage ? "Refresh" : "Pull"}
        </button>
      </div>
      {msg && <div className="store-msg">{msg}</div>}
      {storage && (
        <button
          className="btn ghost small"
          onClick={() => {
            setStorage(null);
            setMsg(null);
          }}
        >
          Clear storage
        </button>
      )}
    </div>
  );
}

function SharedListPanel({
  data,
  listId,
  build,
  shared,
  onLeave,
}: {
  data: GameData;
  listId: string;
  build: Build;
  shared: ReturnType<typeof useSharedList>;
  onLeave: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const people = useMemo(
    () => new Set(Object.values(shared.checks).map((c) => c.by).filter(Boolean)).size,
    [shared.checks]
  );
  const checked = Object.keys(shared.checks).length;

  async function copy() {
    await toClipboard(listUrl(listId));
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <div className="panel shared-list">
      <div className="panel-head">
        <h2>Shared checklist</h2>
        <span className={shared.saving ? "live-dot saving" : "live-dot"} title={shared.saving ? "Saving…" : "Live: syncs every few seconds"} />
        <div className="spacer" />
        <button className="btn primary small" onClick={copy}>
          {copied ? "Copied ✓" : "Copy link"}
        </button>
      </div>
      <p className="hint">
        Anyone with this link can tick items off or set how many they have. Everyone sees the same
        progress.
      </p>
      {build.name && <div className="list-name">{build.name}</div>}
      <TargetList data={data} targets={build.targets} readOnly />
      <label className="who-row">
        <span>Your name</span>
        <input
          className="search"
          placeholder="So others can see who ticked what"
          maxLength={24}
          value={shared.who}
          onChange={(e) => shared.setWho(e.target.value)}
        />
      </label>
      <div className="list-stats hint">
        {checked} {checked === 1 ? "item" : "items"} marked
        {people > 0 && ` · ${people} ${people === 1 ? "person" : "people"}`}
      </div>
      <button className="btn ghost small clear" onClick={onLeave} title="Stop syncing and edit your own copy of this build">
        Leave &amp; edit a private copy
      </button>
    </div>
  );
}

function ListStatusPanel({ status, onLeave }: { status: string; onLeave: () => void }) {
  return (
    <div className="panel empty">
      {status === "loading" ? (
        <p>Loading the shared checklist…</p>
      ) : status === "missing" ? (
        <>
          <h2>Checklist not found</h2>
          <p>This shared checklist doesn't exist. Double-check the link with whoever sent it.</p>
          <button className="btn small" onClick={onLeave}>Start a new build</button>
        </>
      ) : (
        <>
          <h2>Can't reach the server</h2>
          <p>The shared checklist couldn't be loaded. It will retry automatically.</p>
        </>
      )}
    </div>
  );
}

function EmptyState() {
  return (
    <div className="panel empty">
      <h2>Plan a build, get a shopping list sorted by profession</h2>
      <p>
        Add the buildings and items you want on the left. BitForge expands every
        recipe down to raw materials, totals everything up, and <b>divides the
        whole list by the profession</b> that makes or gathers it — so each crafter
        knows exactly what to produce. Then share it with a link.
      </p>
      <ul className="tips">
        <li>Search a building (e.g. “Loom”, “Carpentry Station”) or any item.</li>
        <li>Upgrading? <b>Add a tier's stations</b> drops in one of each station for that tier.</li>
        <li>Just crafting something quick? Switch to the <b>Quick list</b>; it won't touch your build.</li>
        <li>Set quantities; the totals update live.</li>
        <li>Check off materials as you gather — progress is saved on this device.</li>
        <li>Hit <b>Copy link</b> to send the whole plan to a friend.</li>
        <li>Make a <b>Shared checklist</b> so your crew can tick items off together.</li>
      </ul>
    </div>
  );
}

function Footer({ data }: { data: GameData }) {
  return (
    <footer className="footer">
      <span>
        Game data from the community{" "}
        <a href="https://github.com/BitCraftToolBox/BitCraft_GameData" target="_blank" rel="noreferrer">
          BitCraft_GameData
        </a>{" "}
        project · snapshot {new Date(data.generatedAt).toLocaleDateString()}
      </span>
      <span>Not affiliated with Clockwork Labs. Builds live in your link; shared checklists are saved on the server.</span>
    </footer>
  );
}

// A stable signature for the current build's target set, used to scope progress.
function useBuildSig(build: Build): string {
  return useMemo(
    () =>
      build.targets
        .map((t) => `${targetId(t)}:${t.q}`)
        .sort()
        .join("|"),
    [build.targets]
  );
}
