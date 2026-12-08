// Organisers upload Unstop's participant export from /admin (Unstop has no API). The browser reads the CSV,
// shows a preview, and sends only the needed columns here; this function validates and saves them, then
// verifies everyone waiting: GitHub username first, then email, then a typed Unstop ID.
import { admin, caller, handler, HttpError, json, normGithub, staffRole } from "../_shared/util.ts";

const MAX_ROWS = 20000;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

Deno.serve(handler(async (req) => {
  const db = admin();
  const user = await caller(req, db);
  const role = await staffRole(db, user.id);
  if (role !== "lead" && role !== "organiser") throw new HttpError(403, "Only a mentor lead or organiser can import registrations.");
  const { rows } = await req.json().catch(() => ({}));
  if (!Array.isArray(rows) || !rows.length) throw new HttpError(400, "No rows were sent.");
  if (rows.length > MAX_ROWS) throw new HttpError(400, `Too many rows (${rows.length}); the limit is ${MAX_ROWS}.`);

  const seen = new Map<string, any>();
  let skipped = 0;
  const at = new Date().toISOString();
  for (const r of rows) {
    const id = String(r?.unstop_id ?? "").trim().slice(0, 64), email = String(r?.email ?? "").trim().toLowerCase().slice(0, 320);
    if (!id || !EMAIL.test(email)) { skipped++; continue; }
    seen.set(id, { unstop_id: id, email, github: normGithub(r.github), name: r.name ? String(r.name).slice(0, 200) : null,
      college: r.college ? String(r.college).slice(0, 300) : null, raw: r.raw && typeof r.raw === "object" ? r.raw : {}, imported_at: at });
  }
  const list = [...seen.values()];
  for (let i = 0; i < list.length; i += 500) {
    const { error } = await db.from("unstop_registrations").upsert(list.slice(i, i + 500));
    if (error) throw error;
  }
  const { data: linked } = await db.rpc("rematch_unstop");
  return json({ imported: list.length, skipped, newlyLinked: linked ?? 0 });
}));
