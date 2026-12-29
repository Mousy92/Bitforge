// Live state for a shared checklist (#l=<id>): the pinned build plus everyone's
// "have" amounts. Local edits show instantly and are batched to the server;
// the list re-syncs every few seconds and whenever the tab regains focus.

import { useCallback, useEffect, useRef, useState } from "react";
import type { ItemKey } from "./data";
import type { Build } from "./model";
import { type SharedCheck, loadList, pushChecks } from "./backend";

const WHO_LS = "bitforge:who";
const POLL_MS = 8000;
const FLUSH_MS = 700;

export type ListStatus = "loading" | "ready" | "missing" | "offline";

export function useSharedList(listId: string | null) {
  const [status, setStatus] = useState<ListStatus>("loading");
  const [build, setBuild] = useState<Build | null>(null);
  const [checks, setChecks] = useState<Record<ItemKey, SharedCheck>>({});
  const [saving, setSaving] = useState(false);
  const [who, setWhoState] = useState<string>(() => {
    try {
      return localStorage.getItem(WHO_LS) || "";
    } catch {
      return "";
    }
  });
  const whoRef = useRef(who);
  whoRef.current = who;

  // Edits not yet confirmed by the server: key -> amount (null = cleared).
  const pending = useRef(new Map<ItemKey, number | null>());
  const timer = useRef<number | null>(null);

  function setWho(v: string) {
    setWhoState(v);
    try {
      localStorage.setItem(WHO_LS, v.trim());
    } catch {
      /* ignore */
    }
  }

  const refresh = useCallback(async () => {
    if (!listId) return;
    const res = await loadList(listId);
    if (res === "offline") {
      setStatus((s) => (s === "ready" ? s : "offline"));
      return;
    }
    if (res === null) {
      setStatus("missing");
      return;
    }
    // Keep our own unsent edits on top of what the server says.
    const merged = { ...res.checks };
    for (const [k, n] of pending.current) {
      if (n === null) delete merged[k];
      else merged[k] = { n, by: whoRef.current || null, at: Date.now() };
    }
    setBuild((b) => b ?? res.build);
    setChecks(merged);
    setStatus("ready");
  }, [listId]);

  const flush = useCallback(async () => {
    timer.current = null;
    if (!listId || !pending.current.size) return;
    const batch = new Map(pending.current);
    setSaving(true);
    const ok = await pushChecks(
      listId,
      [...batch].map(([key, n]) => ({ key, n })),
      whoRef.current.trim()
    );
    setSaving(false);
    if (ok) {
      // Drop only the entries that haven't been changed again since we sent them.
      for (const [k, n] of batch) if (pending.current.get(k) === n) pending.current.delete(k);
    } else {
      // Try again shortly; the edits stay visible meanwhile.
      timer.current = window.setTimeout(flush, 4000);
    }
  }, [listId]);

  const setCheck = useCallback(
    (key: ItemKey, n: number | null) => {
      const v = n === null || Number.isNaN(n) ? null : Math.max(0, Math.floor(n));
      pending.current.set(key, v);
      setChecks((c) => {
        const next = { ...c };
        if (v === null) delete next[key];
        else next[key] = { n: v, by: whoRef.current.trim() || null, at: Date.now() };
        return next;
      });
      if (timer.current) clearTimeout(timer.current);
      timer.current = window.setTimeout(flush, FLUSH_MS);
    },
    [flush]
  );

  // (Re)load when the list changes, then poll while the tab is visible.
  useEffect(() => {
    if (!listId) return;
    setStatus("loading");
    setBuild(null);
    setChecks({});
    pending.current.clear();
    refresh();
    const iv = window.setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, POLL_MS);
    const onFocus = () => refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(iv);
      window.removeEventListener("focus", onFocus);
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
      }
    };
  }, [listId, refresh]);

  // Send anything unsent if the page is being closed.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden" && pending.current.size) flush();
    };
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, [flush]);

  return { status, build, checks, setCheck, refresh, saving, who, setWho };
}
