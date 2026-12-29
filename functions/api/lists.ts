// POST /api/lists — create a shared checklist from a build code; returns { id }.
import { db, json, shortId } from "../../server/lists";

export async function onRequestPost(context: any): Promise<Response> {
  const d = await db(context.env);
  if (!d) return json({ error: "shared lists not configured" }, 503);

  const code = (await context.request.text()).trim();
  if (!code || code.length > 12000) return json({ error: "invalid size" }, 400);
  // lz-string compressToEncodedURIComponent alphabet: letters, digits, + - $
  if (!/^[A-Za-z0-9+\-$]+$/.test(code)) return json({ error: "invalid code" }, 400);

  const now = Date.now();
  for (let i = 0; i < 5; i++) {
    const id = shortId();
    const r = await d
      .prepare("INSERT OR IGNORE INTO lists (id, code, created, touched) VALUES (?, ?, ?, ?)")
      .bind(id, code, now, now)
      .run();
    if (r.meta && r.meta.changes) return json({ id });
  }
  return json({ error: "could not allocate id" }, 500);
}
