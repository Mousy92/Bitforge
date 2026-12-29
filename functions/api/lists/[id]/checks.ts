// POST /api/lists/:id/checks — set or clear "have" amounts on a shared list.
// Body: { by?: string, changes: [{ key: string, n: number | null }] }
// n = null clears the item (back to automatic); a number hardsets what you have.
import { ID_RE, ITEM_RE, MAX_ITEMS, cleanName, db, json } from "../../../../server/lists";

export async function onRequestPost(context: any): Promise<Response> {
  const d = await db(context.env);
  if (!d) return json({ error: "shared lists not configured" }, 503);
  const id = String(context.params.id || "");
  if (!ID_RE.test(id)) return json({ error: "not found" }, 404);

  let body: any;
  try {
    body = await context.request.json();
  } catch {
    return json({ error: "invalid body" }, 400);
  }
  const changes = Array.isArray(body?.changes) ? body.changes : [];
  if (!changes.length || changes.length > 200) return json({ error: "invalid changes" }, 400);
  const who = cleanName(body?.by);

  const list = await d.prepare("SELECT 1 FROM lists WHERE id = ?").bind(id).first();
  if (!list) return json({ error: "not found" }, 404);
  const count = await d.prepare("SELECT COUNT(*) AS c FROM checks WHERE list_id = ?").bind(id).first();
  if (count && count.c > MAX_ITEMS) return json({ error: "list is full" }, 400);

  const now = Date.now();
  const stmts: any[] = [];
  for (const c of changes) {
    const key = String(c?.key ?? "");
    if (!ITEM_RE.test(key)) return json({ error: "invalid key" }, 400);
    if (c.n === null || c.n === undefined) {
      stmts.push(d.prepare("DELETE FROM checks WHERE list_id = ? AND item = ?").bind(id, key));
    } else {
      const n = Math.floor(Number(c.n));
      if (!Number.isFinite(n) || n < 0 || n > 1e9) return json({ error: "invalid amount" }, 400);
      stmts.push(
        d
          .prepare(
            `INSERT INTO checks (list_id, item, n, who, at) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT (list_id, item) DO UPDATE SET n = excluded.n, who = excluded.who, at = excluded.at`
          )
          .bind(id, key, n, who, now)
      );
    }
  }
  stmts.push(d.prepare("UPDATE lists SET touched = ? WHERE id = ?").bind(now, id));
  await d.batch(stmts);
  return json({ ok: true, now });
}
