// Publish the leaderboard and post the top 10 to #leaderboard on Discord.
// Used by the Publish button (byUser = the lead, everything decided so far) and by the Monday/Thursday run
// (byUser = null, decisions made up to noon that day). A sponsor track's leaderboard is posted only once it has rows.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { postToLeaderboardChannel } from "./discord.ts";
import { SITE } from "./util.ts";

export async function publishAndAnnounce(db: SupabaseClient, byUser: string | null, upto: string | null = null) {
  const { data: rows, error } = await db.rpc("publish_leaderboard", { by_user: byUser, upto });
  if (error) throw error;
  const lines: string[] = ["**AWoC 2027 leaderboard updated**"];
  for (const [t, title] of [["B", "GSoC orgs"], ["A", "Sponsor track"]]) {
    const { data } = await db.from("leaderboard").select("rank,login,points,verified").eq("track", t).order("rank").limit(10);
    if (t === "A" && !data?.length) continue;
    lines.push("", `__${title}__`, ...(data?.length
      ? data.map((r) => `${r.rank}. ${r.login} — ${r.points}${r.verified ? "" : " (Unstop unverified)"}`)
      : ["No approved contributions yet."]));
  }
  lines.push("", `Full standings: ${SITE()}/leaderboard`);
  const posted = await postToLeaderboardChannel(lines.join("\n"));
  return { rows: rows as number, posted };
}
