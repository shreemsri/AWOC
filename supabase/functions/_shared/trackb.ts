// GSoC contributions: check a merged PR/MR against the rules, score it and record it. Used by the dashboard submission
// and by the automatic detection in the sweep, so both apply exactly the same checks and the same formula.
// Hard checks refuse it; warning signs (flags) send it to a reviewer; everything else is scored automatically.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { HttpError, sha256 } from "./util.ts";
import { gh, ghGraphql } from "./github.ts";
import { diffLines, gl } from "./gitlab.ts";
import { categorise, CATEGORIES, difficultyOf, DIFFICULTY, explain, type FileChange, meaningfulLines, mergedOk, openedOk,
  orgLevel, pointsB, sizeBonus, spamLabelled, STARS_LABEL, EVENT } from "./rules.ts";

export type Check = { id: string; label: string; ok: boolean | null; detail: string };
export type Participant = { user_id: string; github_id: number; gitlab_id: number | null; unstop_id: string | null; unstop_claimed: string | null };

export const GH_PR = /^https?:\/\/(?:www\.)?github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/i;
export const GL_MR = /^https?:\/\/gitlab\.com\/(.+?)\/-\/merge_requests\/(\d+)/i;

export const cleanUrl = (u: string) => String(u ?? "").trim().replace(/[?#].*$/, "").replace(/\/(files|commits|diffs|changes)$/, "");

export async function examineTrackB(
  db: SupabaseClient, p: Participant, rawUrl: string,
  opts: { handApplied?: boolean; proof?: string; source: "submitted" | "sweep" },
): Promise<{ ok: boolean; checks: Check[]; contribution?: any }> {
  const url = cleanUrl(rawUrl);
  const handApplied = !!opts.handApplied;
  const proof = String(opts.proof ?? "").trim();
  if (!p.unstop_id && !p.unstop_claimed) throw new HttpError(400, "Add your Unstop registration ID first: only registered participants can score.");
  if (handApplied && !/^https?:\/\//.test(proof)) throw new HttpError(400, "Add a link that proves the maintainer applied your change, such as the commit.");

  const gh_ = url.match(GH_PR), gl_ = url.match(GL_MR);
  if (!gh_ && !gl_) throw new HttpError(400, "Paste a GitHub pull request link (github.com/owner/repo/pull/123) or a gitlab.com merge request link.");

  // ---- read the PR/MR ----
  let pr: { url: string; title: string; authorId: number; expectedId: number | null; opened: string; merged: string | null;
    closed: string | null; owner: string; repo: string; stars: number; lines: number | null; files: FileChange[]; complete: boolean;
    labels: string[]; issues: { url: string; labels: string[] }[]; ownRepo: boolean; fork: boolean; selfMerged: boolean };
  if (gh_) {
    const [, o, r, n] = gh_;
    const d = await gh(`/repos/${o}/${r}/pulls/${n}`);
    if (!d) throw new HttpError(404, "We couldn't open that pull request. Is the repository public?");
    // the repo's current name from GitHub (it may have been renamed or moved since the link was made)
    const [bo, br] = String(d.base.repo.full_name).split("/");
    const [files, issues] = await Promise.all([gh(`/repos/${bo}/${br}/pulls/${n}/files?per_page=100`), linkedIssuesGitHub(bo, br, Number(n))]);
    const listed: FileChange[] = (files ?? []).map((f: any) => ({ path: f.filename, lines: (f.additions ?? 0) + (f.deletions ?? 0) }));
    pr = { url: d.html_url, title: d.title, authorId: d.user.id, expectedId: p.github_id, opened: d.created_at, merged: d.merged_at,
      closed: d.closed_at, owner: d.base.repo.owner.login.toLowerCase(), repo: d.base.repo.full_name.toLowerCase(),
      stars: d.base.repo.stargazers_count, lines: d.additions + d.deletions, files: listed, complete: listed.length >= (d.changed_files ?? 0),
      labels: (d.labels ?? []).map((l: any) => String(l.name)), issues,
      ownRepo: d.base.repo.owner.id === p.github_id, fork: !!d.base.repo.fork, selfMerged: !!d.merged_by && d.merged_by.id === d.user.id };
  } else {
    const [, path, iid] = gl_!;
    const proj = encodeURIComponent(path);
    const [d, project] = await Promise.all([gl(`/projects/${proj}/merge_requests/${iid}`), gl(`/projects/${proj}`)]);
    if (!d || !project) throw new HttpError(404, "We couldn't open that merge request. Is the project public?");
    const [diffs, closes] = await Promise.all([
      gl(`/projects/${proj}/merge_requests/${iid}/diffs?per_page=100`).catch(() => null),
      gl(`/projects/${proj}/merge_requests/${iid}/closes_issues`).catch(() => null)]);
    const listed: FileChange[] = (diffs ?? []).map((x: any) => ({ path: x.new_path, lines: diffLines([x]) }));
    pr = { url: d.web_url, title: d.title, authorId: d.author.id, expectedId: p.gitlab_id, opened: d.created_at, merged: d.merged_at,
      closed: d.closed_at, owner: project.namespace.full_path.split("/")[0].toLowerCase(), repo: project.path_with_namespace.toLowerCase(),
      stars: project.star_count ?? 0, lines: listed.length ? listed.reduce((t, f) => t + f.lines, 0) : null, files: listed,
      complete: !!diffs && listed.length < 100, labels: (d.labels ?? []).map(String),
      // only issues in this project count: an issue elsewhere (say, the participant's own repo) proves nothing
      issues: (closes ?? []).filter((i: any) => i.project_id === project.id)
        .map((i: any) => ({ url: String(i.web_url), labels: (i.labels ?? []).map(String) })),
      ownRepo: project.namespace.kind === "user" && project.namespace.path?.toLowerCase() === d.author.username?.toLowerCase(),
      fork: !!project.forked_from_project, selfMerged: !!d.merged_by && d.merged_by.id === d.author.id };
  }

  const { data: dup } = await db.from("contributions").select("user_id").eq("url", pr.url).maybeSingle();
  if (dup) throw new HttpError(409, dup.user_id === p.user_id ? "You've already submitted this one. It's in your list below." : "This contribution was already submitted by another participant.");

  // ---- checks ----
  const checks: Check[] = [];
  const isGitLab = !!gl_;
  checks.push(isGitLab && !p.gitlab_id
    ? { id: "author", label: "Author is you", ok: false, detail: "Link your GitLab account on this page first." }
    : { id: "author", label: "Author is you", ok: pr.authorId === pr.expectedId,
        detail: pr.authorId === pr.expectedId ? "Opened from your linked account." : "It was opened by a different account." });

  const end = pr.merged ?? (handApplied ? pr.closed : null);
  const datesOk = openedOk(pr.opened) && mergedOk(end);
  checks.push({ id: "dates", label: "Opened 1–28 Feb, merged by 3 Mar (IST)", ok: datesOk,
    detail: !end ? "It isn't merged. If the maintainer applied your change by hand, tick “Applied by maintainer” and add proof."
      : datesOk ? "Inside the coding period." : !openedOk(pr.opened) ? "It was opened before 1 Feb or after 28 Feb." : "It was merged after 3 Mar." });

  const { data: tracked } = await db.from("tracked_repos").select("full_name").eq("full_name", pr.repo).maybeSingle();
  const col = isGitLab ? "gitlab_owners" : "github_owners";
  const { data: org } = await db.from("orgs").select("slug,name").contains(col, [pr.owner]).limit(1).maybeSingle();
  checks.push(tracked
    ? { id: "org", label: "Org is eligible", ok: false, detail: "This is a sponsor-track repo: its merged PRs are picked up automatically." }
    : { id: "org", label: "Org is eligible", ok: !!org,
        detail: org ? `${org.name} is on the GSoC 2024–2026 lists.` : `“${pr.owner}” isn't on our GSoC org list. See /orgs.` });

  checks.push({ id: "own", label: "Not your own repo", ok: !pr.ownRepo, detail: pr.ownRepo ? "Contributions to your own repositories don't count." : "Someone else's project." });

  // ---- the score: (category base + size bonus) × difficulty × stars ----
  const fixed = await eventStars(db, isGitLab ? "gitlab" : "github", pr.repo, pr.stars);
  pr.stars = fixed.stars;
  const ol = orgLevel(pr.stars);
  const known = pr.lines != null;
  const unlisted = pr.complete || !known ? 0 : Math.max(0, pr.lines! - pr.files.reduce((t, f) => t + f.lines, 0));
  const lines = known ? meaningfulLines(pr.files) + unlisted : null;
  const issueLabels = pr.issues.flatMap((i) => i.labels);
  const category = categorise(pr.files, lines ?? 0, [...pr.labels, ...issueLabels], pr.title, pr.complete && known);
  const difficulty = difficultyOf(issueLabels);
  const points = pointsB(category, lines, difficulty, ol);
  checks.push({ id: "category", label: "Type", ok: null, detail: `${CATEGORIES[category].label} → ${CATEGORIES[category].base} points` });
  checks.push({ id: "size", label: "Size", ok: null, detail: lines == null ? "Couldn't count the lines → +0"
    : `${lines} meaningful lines (lockfiles and generated files left out) → +${sizeBonus(lines)}` });
  checks.push({ id: "difficulty", label: "Difficulty", ok: null, detail: pr.issues.length
    ? `Linked issue labels: ${issueLabels.length ? issueLabels.join(", ") : "none"} → ${DIFFICULTY[difficulty].label}`
    : `No linked issue → ${DIFFICULTY[difficulty].label}` });
  checks.push({ id: "stars", label: "Repo size", ok: null, detail: `${pr.stars.toLocaleString("en-IN")} ★${fixed.since ? ` (recorded ${fixed.since})` : ""} → ${STARS_LABEL[ol - 1]}` });
  checks.push({ id: "points", label: "Points", ok: null, detail: explain(category, lines, difficulty, ol) });

  if (checks.some((c) => c.ok === false)) return { ok: false, checks };

  const flags: string[] = [];
  if (handApplied && !pr.merged) flags.push("applied_by_maintainer");
  if (pr.fork) flags.push("repo_is_a_fork");
  if (pr.selfMerged) flags.push("self_merged");
  if (spamLabelled(pr.labels)) flags.push("spam_label");
  const { data: c, error } = await db.from("contributions").insert({
    track: "B", user_id: p.user_id, provider: isGitLab ? "gitlab" : "github", author_id: pr.authorId, url: pr.url, repo: pr.repo,
    org_slug: org!.slug, title: pr.title, opened_at: pr.opened, merged_at: end, hand_applied: handApplied && !pr.merged,
    proof_url: handApplied ? proof : null, stars: pr.stars, org_level: ol, lines_changed: pr.lines, files_changed: pr.files.length,
    diff_sig: await sha256(pr.repo + "|" + pr.files.map((f) => f.path).sort().join(",") + "|" + pr.lines),
    category, difficulty, meaningful_lines: lines, labels: [...new Set([...pr.labels, ...issueLabels])].slice(0, 50),
    issue_url: pr.issues[0]?.url ?? null, suggested_points: points, flags, source: opts.source,
  }).select().single();
  if (error) {
    if (error.code === "23505") throw new HttpError(409, "This contribution was already recorded.");
    throw error;
  }
  await db.from("notices").update({ dismissed: true }).eq("user_id", p.user_id).eq("url", pr.url);
  return { ok: true, checks, contribution: c };
}

// the issues a GitHub PR closes, with their labels (GitHub's own link, which "Closes #12" in the body also creates)
async function linkedIssuesGitHub(owner: string, repo: string, number: number): Promise<{ url: string; labels: string[] }[]> {
  const q = `query { repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(repo)}) { pullRequest(number: ${number}) {
    closingIssuesReferences(first: 10) { nodes { url repository { nameWithOwner } labels(first: 30) { nodes { name } } } } } } }`;
  const res = await ghGraphql(q);
  const nodes = res.data?.repository?.pullRequest?.closingIssuesReferences?.nodes ?? [];
  // only issues in the PR's own repo count: "Closes me/my-repo#1" must not let anyone pick their own difficulty label
  const here = `${owner}/${repo}`.toLowerCase();
  return nodes.filter((n: any) => n && String(n.repository?.nameWithOwner ?? "").toLowerCase() === here)
    .map((n: any) => ({ url: String(n.url), labels: (n.labels?.nodes ?? []).map((l: any) => String(l.name)) }));
}


// A repo's star count is recorded the first time one of its PRs is checked during the event (from 1 Feb), and that
// number is used for all its later PRs, so a repo can't move up a tier halfway through. Before 1 Feb (including a dry
// run) the live count is used and nothing is recorded.
export async function eventStars(db: SupabaseClient, provider: "github" | "gitlab", repo: string, live: number) {
  if (Date.now() < EVENT.opens) return { stars: live, since: null as string | null };
  const { error: e1 } = await db.from("repo_stars").upsert({ provider, repo, stars: live }, { onConflict: "provider,repo", ignoreDuplicates: true });
  if (e1) throw new Error(`Couldn't record the repo's stars: ${e1.message}`);
  const { data, error: e2 } = await db.from("repo_stars").select("stars,recorded_at").eq("provider", provider).eq("repo", repo).maybeSingle();
  if (e2 || !data) throw new Error(`Couldn't read the repo's recorded stars: ${e2?.message ?? "missing"}`);
  const since = new Date(data.recorded_at).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
  return { stars: data.stars as number, since };
}
