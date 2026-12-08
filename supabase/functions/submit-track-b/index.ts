// The participant pastes a merged PR/MR link to a GSoC org and sees the checks and the score within seconds.
// Most PRs are found automatically by the sweep; this covers hand-applied changes and anything not yet picked up.
import { admin, caller, handler, HttpError, json } from "../_shared/util.ts";
import { WINDOW } from "../_shared/rules.ts";
import { examineTrackB } from "../_shared/trackb.ts";

const SUBMITS_PER_HOUR = 30;

Deno.serve(handler(async (req) => {
  const db = admin();
  const user = await caller(req, db);
  const body = await req.json().catch(() => ({}));

  if (Date.now() > WINDOW.mergeBy) throw new HttpError(400, "Submissions closed with the merge deadline on 3 Mar 2027.");
  const { data: p } = await db.from("participants").select("*").eq("user_id", user.id).maybeSingle();
  if (!p) throw new HttpError(400, "Open your dashboard once so your account is set up, then submit again.");
  // each check spends shared GitHub budget, so one person can't drain it for everyone
  const { data: recent, error: rateErr } = await db.rpc("note_submit", { uid: user.id });
  if (rateErr) throw new Error(rateErr.message);
  if ((recent ?? 0) > SUBMITS_PER_HOUR) throw new HttpError(429, `That's more than ${SUBMITS_PER_HOUR} checks in an hour. Please wait a little and try again.`);

  const res = await examineTrackB(db, p, String(body.url ?? ""), {
    handApplied: !!body.hand_applied, proof: String(body.proof_url ?? ""), source: "submitted" });
  if (res.ok) await db.rpc("refresh_flags");
  return json(res);
}));
