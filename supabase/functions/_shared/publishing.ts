// Publish the leaderboard and post the top 10 of each track to #leaderboard on Discord.
// Used by the Publish button (byUser = the lead) and by the nightly run (byUser = null).
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { postToLeaderboardChannel } from "./discord.ts";
import { SITE } from "./util.ts";

export async function publishAndAnnounce(db: SupabaseClient, byUser: string | null) {
  const { data: rows, error } = await db.rpc("publish_leaderboard", { by_user: byUser });
  if (error) throw error;
  const lines: string[] = ["**AWoC 2027 leaderboard updated**"];
  for (const [t, title] of [["A", "Track A · Sponsor & Campus"], ["B", "Track B · GSoC"]]) {
    const { data } = await db.from("leaderboard").select("rank,login,points,verified").eq("track", t).order("rank").limit(10);
    lines.push("", `__${title}__`, ...(data?.length
      ? data.map((r) => `${r.rank}. ${r.login} — ${r.points}${r.verified ? "" : " (Unstop unverified)"}`)
      : ["No approved contributions yet."]));
  }
  lines.push("", `Full standings: ${SITE()}/leaderboard`);
  const posted = await postToLeaderboardChannel(lines.join("\n"));
  return { rows: rows as number, posted };
}
