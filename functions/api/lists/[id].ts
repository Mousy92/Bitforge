// GET /api/lists/:id — the list's build code plus everyone's checks.
import { ID_RE, db, json } from "../../../server/lists";

export async function onRequestGet(context: any): Promise<Response> {
  const d = await db(context.env);
  if (!d) return json({ error: "shared lists not configured" }, 503);
  const id = String(context.params.id || "");
  if (!ID_RE.test(id)) return json({ error: "not found" }, 404);

  const list = await d.prepare("SELECT code FROM lists WHERE id = ?").bind(id).first();
  if (!list) return json({ error: "not found" }, 404);
  const { results } = await d
    .prepare("SELECT item, n, who, at FROM checks WHERE list_id = ?")
    .bind(id)
    .all();
  const checks: Record<string, { n: number; by: string | null; at: number }> = {};
  for (const r of results || []) checks[r.item] = { n: r.n, by: r.who, at: r.at };
  return json({ code: list.code, checks, now: Date.now() });
}
