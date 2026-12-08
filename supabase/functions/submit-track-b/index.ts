// Track B: the participant pastes a merged PR/MR link and sees the checks within seconds.
// Most PRs are found automatically by the sweep; this covers hand-applied changes and anything not yet picked up.
import { admin, caller, handler, HttpError, json } from "../_shared/util.ts";
import { WINDOW } from "../_shared/rules.ts";
import { examineTrackB } from "../_shared/trackb.ts";

Deno.serve(handler(async (req) => {
  const db = admin();
  const user = await caller(req, db);
  const body = await req.json().catch(() => ({}));

  if (Date.now() >= WINDOW.freeze) throw new HttpError(400, "Submissions closed when the leaderboard froze on 1 Mar 2027.");
  const { data: p } = await db.from("participants").select("*").eq("user_id", user.id).maybeSingle();
  if (!p) throw new HttpError(400, "Open your dashboard once so your account is set up, then submit again.");

  const res = await examineTrackB(db, p, String(body.url ?? ""), {
    handApplied: !!body.hand_applied, proof: String(body.proof_url ?? ""), source: "submitted" });
  if (res.ok) await db.rpc("refresh_flags");
  return json(res);
}));
