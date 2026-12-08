// The sweep. pg_cron calls it every 10 minutes (migration 20261208000100_schedule.sql). Each run:
//  1. frees /assign claims that passed 48 hours without a PR (sponsor tracks only)   (every run)
//  2. finds participants' merged PRs to GSoC orgs automatically and scores them    (every run, 1 Feb until six hours
//     25 participants per GitHub request, up to 16 requests a run                     after the 3 Mar merge deadline)
//  3. refreshes warning flags and approves clean contributions 24 hours after merging (every run; on results day,
//     sponsor-track PRs the webhook missed are caught once an hour                    without the 24 hours)
//  4. publishes the leaderboard and posts it to Discord                               (Mon and Thu from 20:00 IST,
//     counting decisions made by 12:00 IST that day; on 4 Mar, everything             1 Feb – 4 Mar)
//  5. checks merged GitHub contributions for reverts, oldest-checked first           (every run, with the time left,
//     up to 40 GitHub requests a run, usually one per contribution, until results day ends)
// Every run stops starting new work after BUDGET_MS, well inside Supabase's 150-second limit.
import { admin, handler, HttpError, json } from "../_shared/util.ts";
import { gh, ghApp, ghGraphql, ghRest } from "../_shared/github.ts";
import { gl } from "../_shared/gitlab.ts";
import { dryRun, EVENT, mergedOk, openedOk, RESULTS_DAY_END, WINDOW } from "../_shared/rules.ts";
import { recordTrackA } from "../_shared/tracka.ts";
import { DETECT_BATCH, fetchDetect, pickCandidates } from "../_shared/detect.ts";
import { examineTrackB } from "../_shared/trackb.ts";
import { publishAndAnnounce } from "../_shared/publishing.ts";
import { checkRevert } from "../_shared/reverts.ts";

const BUDGET_MS = 100_000;
const MAX_BATCHES = 16;
const REVERT_CALLS = 40;       // GitHub REST requests the revert check may use per run (~240 an hour of 5,000)
const REVERT_MIN_LEFT = 1000;  // leave the rest of the hour's REST budget to participants' checks
// six hours past the merge deadline: a full pass over every participant can take more than an hour once there are
// thousands, and last-minute merges must still be found (hand submissions close at the deadline)
const DETECT_UNTIL = EVENT.mergeBy + 6 * 3600e3;
const istNow = () => new Date(Date.now() + 5.5 * 3600e3);       // fields read with getUTC* give IST
const istDay = (t: number) => new Date(t + 5.5 * 3600e3).toISOString().slice(0, 10);

Deno.serve(handler(async (req) => {
  if (req.headers.get("x-cron-secret") !== Deno.env.get("CRON_SECRET") || !Deno.env.get("CRON_SECRET")) throw new HttpError(401, "Not allowed");
  const started = Date.now();
  const timeLeft = () => BUDGET_MS - (Date.now() - started);
  const db = admin();
  const hasApp = !!Deno.env.get("GITHUB_APP_ID") && !!Deno.env.get("GITHUB_APP_PRIVATE_KEY");
  const out: Record<string, unknown> = { released: 0, trackA: 0, detected: 0, checked: 0, autoApproved: 0 };
  const errors: string[] = [];
  const attempt = async (what: string, fn: () => Promise<void>) => {
    try { await fn(); } catch (e) { console.error(what, e); errors.push(`${what}: ${e instanceof Error ? e.message : e}`); }
  };
  const { data: state } = await db.from("sweep_state").select("*").eq("id", 1).single();
  const now = Date.now();
  const hourly = new Date().getUTCMinutes() < 10;
  if (dryRun()) out.dryRun = true;

  // 0. from 1 Feb: remove anything left from a January dry run (contributions opened before 1 Feb can't be real ones)
  if (now >= EVENT.opens) {
    await attempt("clearDryRun", async () => {
      const { data, error } = await db.rpc("clear_dry_run");
      if (error) throw error;
      if (data) out.dryRunCleared = data;
    });
  }

  // 1. free expired claims
  await attempt("claims", async () => {
    const { data: expired } = await db.from("issue_claims").select("*").is("released_at", null).is("pr_url", null).lt("expires_at", new Date().toISOString());
    for (const c of expired ?? []) {
      const { data: repo } = await db.from("tracked_repos").select("installation_id").eq("full_name", c.repo).maybeSingle();
      if (repo && hasApp) {
        const octokit = await ghApp().getInstallationOctokit(repo.installation_id);
        const [owner, name] = c.repo.split("/");
        await octokit.request("DELETE /repos/{owner}/{repo}/issues/{issue_number}/assignees", { owner, repo: name, issue_number: c.issue_number, assignees: [c.github_login] }).catch(() => {});
        await octokit.request("POST /repos/{owner}/{repo}/issues/{issue_number}/comments", { owner, repo: name, issue_number: c.issue_number,
          body: `No pull request from @${c.github_login} within 48 hours, so this issue is free again. Comment \`/assign\` to claim it.` }).catch(() => {});
      }
      await db.from("issue_claims").update({ released_at: new Date().toISOString() }).eq("id", c.id);
      (out.released as number)++;
    }
  });

  // 2. automatic detection of PRs to GSoC orgs, until an hour past the merge deadline
  let cursor: string | null = state?.cursor_user ?? null;
  let remaining: number | null = state?.gh_remaining ?? null;
  if (now >= WINDOW.opens && now < DETECT_UNTIL) {
    await attempt("detect", async () => {
      const [{ data: orgRows }, { data: repos }] = await Promise.all([
        db.from("orgs").select("github_owners,gitlab_owners"), db.from("tracked_repos").select("full_name")]);
      const ghOwners = new Set((orgRows ?? []).flatMap((o) => o.github_owners));
      const glOwners = new Set((orgRows ?? []).flatMap((o) => o.gitlab_owners));
      const tracked = new Set((repos ?? []).map((r) => r.full_name));
      for (let b = 0; b < MAX_BATCHES && timeLeft() > 20_000; b++) {
        if (remaining !== null && remaining < 500) { errors.push("detect: paused, GitHub budget below 500 for this hour"); break; }
        let q = db.from("participants").select("user_id,github_id,github_login,gitlab_id,unstop_id,unstop_claimed")
          .or("unstop_id.not.is.null,unstop_claimed.not.is.null").order("user_id").limit(DETECT_BATCH);
        if (cursor) q = q.gt("user_id", cursor);
        const { data: people } = await q;
        if (!people?.length) { cursor = null; await db.from("sweep_state").update({ last_detect: new Date().toISOString() }).eq("id", 1); break; }

        const res = await fetchDetect(people, ghGraphql, timeLeft);
        remaining = res.remaining ?? remaining;
        if (res.skipped.length) {
          out.skipped = ((out.skipped as number) ?? 0) + res.skipped.length;
          console.warn("GitHub timed out on these even alone; retried next pass:", res.skipped.map((p) => p.github_login));
        }
        const { data: known } = await db.from("contributions").select("url").in("user_id", people.map((p) => p.user_id));
        const { candidates, renamed, overflow } = pickCandidates(res.data, res.people, ghOwners, tracked, new Set((known ?? []).map((k) => k.url)));
        const byId = new Map(people.map((p) => [p.user_id, p]));
        for (const c of candidates) {
          if (timeLeft() < 10_000) break;
          const r = await examineTrackB(db, byId.get(c.user_id)!, c.url, { source: "sweep" }).catch((e) => {
            if (!(e instanceof HttpError && e.status < 500)) console.error("detect", c.url, e);
            return null;
          });
          if (r?.ok) (out.detected as number)++;
        }
        // usernames change: refresh from the numeric id so the next lookup finds them
        for (const p of renamed) {
          const u = await gh(`/user/${p.github_id}`).catch(() => null);
          if (u?.login && u.login !== p.github_login) await db.from("participants").update({ github_login: u.login }).eq("user_id", p.user_id);
        }
        if (overflow.length) console.warn("over 100 PRs in February, the rest must be submitted by hand:", overflow.map((p) => p.github_login));
        // GitLab: only participants who linked GitLab. gitlab.com answers this without a token (500 requests a minute);
        // GITLAB_TOKEN, if set, is used for a higher limit
        {
          for (const p of people.filter((x) => x.gitlab_id)) {
            const mrs = await gl(`/merge_requests?scope=all&state=merged&author_id=${p.gitlab_id}&created_after=${new Date(WINDOW.opens).toISOString()}&created_before=${new Date(WINDOW.openBy).toISOString()}&per_page=100`).catch(() => null);
            for (const mr of mrs ?? []) {
              const path = mr.web_url.replace("https://gitlab.com/", "").split("/-/")[0].toLowerCase();
              if (!openedOk(mr.created_at) || !mergedOk(mr.merged_at) || !glOwners.has(path.split("/")[0]) || (known ?? []).some((k) => k.url === mr.web_url)) continue;
              const r = await examineTrackB(db, p, mr.web_url, { source: "sweep" }).catch(() => null);
              if (r?.ok) (out.detected as number)++;
            }
          }
        }
        out.checked = (out.checked as number) + people.length;
        cursor = people.at(-1)!.user_id;
        if (people.length < DETECT_BATCH) { cursor = null; await db.from("sweep_state").update({ last_detect: new Date().toISOString() }).eq("id", 1); break; }
      }
    });
  }

  // 3. sponsor-track PRs the webhook missed (hourly), then flags and automatic approval (every run)
  if (now >= WINDOW.opens && now <= RESULTS_DAY_END) {
    if (hourly && hasApp && now < DETECT_UNTIL) {
      await attempt("trackA", async () => {
        const app = ghApp();
        const { data: repos } = await db.from("tracked_repos").select("*").eq("active", true);
        for (const r of repos ?? []) {
          if (timeLeft() < 15_000) break;
          const octokit = await app.getInstallationOctokit(r.installation_id);
          const [owner, name] = r.full_name.split("/");
          for (let page = 1; page <= 5; page++) {
            const { data: prs } = await octokit.request("GET /repos/{owner}/{repo}/pulls", { owner, repo: name, state: "closed", sort: "updated", direction: "desc", per_page: 100, page });
            for (const pr of prs as any[]) {
              if (pr.merged_at && openedOk(pr.created_at) && mergedOk(pr.merged_at)) {
                const { data: full } = await octokit.request("GET /repos/{owner}/{repo}/pulls/{pull_number}", { owner, repo: name, pull_number: pr.number });
                if ((await recordTrackA(db, octokit, full, "sweep")) === "recorded") (out.trackA as number)++;
              }
            }
            if ((prs as any[]).length < 100 || Date.parse((prs as any[]).at(-1).updated_at) < WINDOW.opens) break;
          }
        }
      });
    }
    await attempt("autoApprove", async () => {
      const { data, error } = await db.rpc("auto_approve");
      if (error) throw error;
      out.autoApproved = data;
    });
  }

  // 4. publish on session days, Monday and Thursday, from 20:00 IST; decisions made after 12:00 IST wait for the next one
  const ist = istNow();
  const due = Date.parse(`${istDay(now)}T20:00:00+05:30`);   // a by-hand publish earlier that day doesn't replace this one
  if (now >= WINDOW.opens && now <= RESULTS_DAY_END && [1, 4].includes(ist.getUTCDay()) && now >= due
      && (!state?.last_publish || Date.parse(state.last_publish) < due)) {
    // results day (4 Mar): the final publish counts every decision, including those made after noon
    const upto = now >= WINDOW.final ? null : new Date(`${istDay(now)}T12:00:00+05:30`).toISOString();
    await attempt("publish", async () => { out.published = await publishAndAnnounce(db, null, upto); });
  }

  // 5. reverts: a merged revert PR (or a revert commit on the base branch) scores the contribution 0;
  //    a revert commit that may not have landed sends it to a reviewer
  if (now >= WINDOW.opens && now <= RESULTS_DAY_END) {
    await attempt("reverts", async () => {
      const { data: items, error } = await db.from("contributions").select("id,url,title,merged_at")
        .eq("provider", "github").eq("hand_applied", false).in("stage", ["awaiting_review", "awaiting_second", "approved"])
        .order("revert_checked_at", { ascending: true, nullsFirst: true }).order("id").limit(REVERT_CALLS);
      if (error) throw new Error(error.message);
      let calls = 0, left: number | null = null;
      for (const it of items ?? []) {
        if (calls >= REVERT_CALLS || timeLeft() < 20_000 || (left !== null && left < REVERT_MIN_LEFT)) break;
        let r;
        try { r = await checkRevert(it, ghRest); } catch (e) {
          if (!(e instanceof HttpError && e.status === 504)) throw e;   // bad token or rate limit: stop and report
          r = null;                                                     // GitHub too slow for this one: back of the queue
        }
        if (r) {
          calls += r.calls; left = r.remaining ?? left;
          if (r.result) {
            const fn = r.result.kind === "reverted" ? "mark_reverted" : "flag_possible_revert";
            const { data: acted, error: e } = await db.rpc(fn, { cid: it.id, by_url: r.result.by });
            if (e) throw new Error(e.message);
            const key = r.result.kind === "reverted" ? "reverted" : "possiblyReverted";
            if (acted) out[key] = ((out[key] as number) ?? 0) + 1;
          }
        } else calls++;
        const { error: e2 } = await db.from("contributions").update({ revert_checked_at: new Date().toISOString() }).eq("id", it.id);
        if (e2) throw new Error(e2.message);
      }
      out.revertChecks = calls;
    });
  }

  await db.from("sweep_state").update({
    cursor_user: cursor, last_run: new Date().toISOString(), gh_remaining: remaining,
    ...(errors.length ? { last_error: errors.join(" | ").slice(0, 1000), last_error_at: new Date().toISOString() } : {}),
  }).eq("id", 1);
  return json({ ...out, errors, ms: Date.now() - started });
}));
