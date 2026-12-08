// Track B: check a merged PR/MR against the rules and record it. Used by the dashboard submission and by the
// automatic detection in the sweep, so both apply exactly the same checks.
// Hard checks refuse it; everything else goes to review with warning flags.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { HttpError, sha256 } from "./util.ts";
import { gh } from "./github.ts";
import { diffLines, gl } from "./gitlab.ts";
import { inWindow, orgLevel, pointsB, suggestLevel, TINY_DIFF } from "./rules.ts";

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
    closed: string | null; owner: string; repo: string; stars: number; lines: number | null; files: string[]; ownRepo: boolean;
    fork: boolean; selfMerged: boolean };
  if (gh_) {
    const [, o, r, n] = gh_;
    const d = await gh(`/repos/${o}/${r}/pulls/${n}`);
    if (!d) throw new HttpError(404, "We couldn't open that pull request. Is the repository public?");
    const files = await gh(`/repos/${o}/${r}/pulls/${n}/files?per_page=100`) ?? [];
    pr = { url: d.html_url, title: d.title, authorId: d.user.id, expectedId: p.github_id, opened: d.created_at, merged: d.merged_at,
      closed: d.closed_at, owner: d.base.repo.owner.login.toLowerCase(), repo: d.base.repo.full_name.toLowerCase(),
      stars: d.base.repo.stargazers_count, lines: d.additions + d.deletions, files: files.map((f: any) => f.filename),
      ownRepo: d.base.repo.owner.id === p.github_id, fork: !!d.base.repo.fork, selfMerged: !!d.merged_by && d.merged_by.id === d.user.id };
  } else {
    const [, path, iid] = gl_!;
    const proj = encodeURIComponent(path);
    const [d, project] = await Promise.all([gl(`/projects/${proj}/merge_requests/${iid}`), gl(`/projects/${proj}`)]);
    if (!d || !project) throw new HttpError(404, "We couldn't open that merge request. Is the project public?");
    const diffs = await gl(`/projects/${proj}/merge_requests/${iid}/diffs?per_page=100`).catch(() => null) ?? [];
    pr = { url: d.web_url, title: d.title, authorId: d.author.id, expectedId: p.gitlab_id, opened: d.created_at, merged: d.merged_at,
      closed: d.closed_at, owner: project.namespace.full_path.split("/")[0].toLowerCase(), repo: project.path_with_namespace.toLowerCase(),
      stars: project.star_count ?? 0, lines: diffs.length ? diffLines(diffs) : null, files: diffs.map((x: any) => x.new_path),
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
  const datesOk = inWindow(pr.opened) && inWindow(end);
  checks.push({ id: "dates", label: "Opened and merged 1–28 Feb (IST)", ok: datesOk,
    detail: !end ? "It isn't merged. If the maintainer applied your change by hand, tick “Applied by maintainer” and add proof."
      : datesOk ? "Inside the coding period." : "It was opened before 1 Feb or merged after 28 Feb." });

  const { data: tracked } = await db.from("tracked_repos").select("full_name").eq("full_name", pr.repo).maybeSingle();
  const col = isGitLab ? "gitlab_owners" : "github_owners";
  const { data: org } = await db.from("orgs").select("slug,name").contains(col, [pr.owner]).limit(1).maybeSingle();
  checks.push(tracked
    ? { id: "org", label: "Org is eligible", ok: false, detail: "This is a Track A repo: its merged PRs are picked up automatically." }
    : { id: "org", label: "Org is eligible", ok: !!org,
        detail: org ? `${org.name} is on the GSoC 2024–2026 lists.` : `“${pr.owner}” isn't on our GSoC org list. See /orgs.` });

  checks.push({ id: "own", label: "Not your own repo", ok: !pr.ownRepo, detail: pr.ownRepo ? "Contributions to your own repositories don't count." : "Someone else's project." });

  const ol = orgLevel(pr.stars);
  checks.push({ id: "stars", label: "Org size", ok: null, detail: `${pr.stars.toLocaleString("en-IN")} ★ → org L${ol}` });
  const sl = suggestLevel(pr.lines, pr.files);
  checks.push({ id: "size", label: "Size", ok: null,
    detail: `${pr.lines ?? "?"} lines in ${pr.files.length} files → suggests PR L${sl} (${pointsB(ol, sl)} points).` });

  if (checks.some((c) => c.ok === false)) return { ok: false, checks };

  const flags: string[] = [];
  if (handApplied && !pr.merged) flags.push("applied_by_maintainer");
  if ((pr.lines ?? 99) < TINY_DIFF) flags.push("tiny_diff");
  if (pr.fork) flags.push("repo_is_a_fork");
  if (pr.selfMerged) flags.push("self_merged");
  const { data: c, error } = await db.from("contributions").insert({
    track: "B", user_id: p.user_id, provider: isGitLab ? "gitlab" : "github", author_id: pr.authorId, url: pr.url, repo: pr.repo,
    org_slug: org!.slug, title: pr.title, opened_at: pr.opened, merged_at: end, hand_applied: handApplied && !pr.merged,
    proof_url: handApplied ? proof : null, stars: pr.stars, org_level: ol, lines_changed: pr.lines, files_changed: pr.files.length,
    diff_sig: await sha256(pr.repo + "|" + [...pr.files].sort().join(",") + "|" + pr.lines),
    suggested_level: sl, suggested_points: pointsB(ol, sl), flags, source: opts.source,
  }).select().single();
  if (error) {
    if (error.code === "23505") throw new HttpError(409, "This contribution was already recorded.");
    throw error;
  }
  await db.from("notices").update({ dismissed: true }).eq("user_id", p.user_id).eq("url", pr.url);
  return { ok: true, checks, contribution: c };
}
