// Shared checklists: a saved build plus per-item "have" amounts that everyone
// with the link can see and change. Backed by Cloudflare D1 (binding LISTS),
// which is strongly consistent, so two people ticking at once never clobber
// each other: each item is its own row.

export function json(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

/** Unambiguous short id (no look-alike chars). */
export function shortId(n = 8): string {
  const alphabet = "23456789abcdefghijkmnpqrstuvwxyzACDEFGHJKLMNPQRSTUVWXYZ";
  const bytes = crypto.getRandomValues(new Uint8Array(n));
  let s = "";
  for (const b of bytes) s += alphabet[b % alphabet.length];
  return s;
}

export const ID_RE = /^[A-Za-z0-9]{4,32}$/;
export const ITEM_RE = /^[A-Za-z0-9_:-]{1,64}$/;
export const MAX_ITEMS = 5000;

let ready = false;
/** Create the tables on first use, so the database needs no manual migration. */
export async function db(env: any): Promise<any | null> {
  const d = env && env.LISTS;
  if (!d) return null;
  if (!ready) {
    await d.batch([
      d.prepare(
        `CREATE TABLE IF NOT EXISTS lists (
           id TEXT PRIMARY KEY,
           code TEXT NOT NULL,
           created INTEGER NOT NULL,
           touched INTEGER NOT NULL
         )`
      ),
      d.prepare(
        `CREATE TABLE IF NOT EXISTS checks (
           list_id TEXT NOT NULL,
           item TEXT NOT NULL,
           n INTEGER NOT NULL,
           who TEXT,
           at INTEGER NOT NULL,
           PRIMARY KEY (list_id, item)
         )`
      ),
    ]);
    ready = true;
  }
  return d;
}

export function cleanName(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(/[\u0000-\u001f]/g, "").trim().slice(0, 24);
  return s || null;
}
