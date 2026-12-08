// "Publish leaderboard" on /admin: a mentor lead or organiser publishes now, without waiting for the nightly run.
import { admin, caller, handler, HttpError, json, staffRole } from "../_shared/util.ts";
import { publishAndAnnounce } from "../_shared/publishing.ts";

Deno.serve(handler(async (req) => {
  const db = admin();
  const user = await caller(req, db);
  const role = await staffRole(db, user.id);
  if (role !== "lead" && role !== "organiser") throw new HttpError(403, "Only a mentor lead or organiser can publish.");
  return json(await publishAndAnnounce(db, user.id));
}));
