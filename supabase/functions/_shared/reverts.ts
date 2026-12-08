// Revert checks, using GitHub's REST timeline of each merged pull request.
// (GraphQL was tried first: on 8 Dec 2026 it returned none of the cross-references the REST timeline shows for
// the same PRs, and it names a fork as the home of revert commits, so it can't be relied on here.)
// Checked against real reverts: cli/cli#14202 (reverted by PR #14203) and cli/cli#14437 (by PR #14462, commit 189706b).
//   1. A merged pull request in the same repo, titled "Revert ...", that points back to this PR (GitHub's Revert
//      button writes "Reverts owner/repo#123"): reverted, the contribution scores 0.
//   2. Otherwise, a commit referencing this PR after it merged whose message says "This reverts commit <merge sha>":
//      if GitHub's compare shows it on the PR's base branch, reverted; if not (it may never land), a mentor decides.
// Cost: 1 request for most PRs (2 if the timeline has over 100 events); a few more only when commits reference it.
import type { RestPage } from "./github.ts";

export type RevertItem = { id: number; url: string; title: string | null; merged_at: string | null };
export type RevertResult = { kind: "reverted" | "maybe"; by: string } | null;
export type Rest = (path: string) => Promise<RestPage>;

const PR = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)$/i;
export const parsePr = (url: string) => {
  const m = url.match(PR);
  return m ? { owner: m[1], repo: m[2], number: Number(m[3]) } : null;
};
const isRevertTitle = (t: string) => /^revert\b/i.test(t.trim()) && !/^revert\s+"revert\b/i.test(t.trim());
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const MAX_COMMITS = 5;   // revert-looking commits looked at per PR, newest first

export function lastPage(link: string | null): number | null {
  const m = link?.match(/[?&]page=(\d+)[^>]*>;\s*rel="last"/);
  return m ? Number(m[1]) : null;
}

// does this merged PR (a cross-reference on the timeline) revert ours?
export function revertsUs(item: RevertItem, issue: any, sha = ""): boolean {
  const p = parsePr(item.url);
  if (!p || !issue?.pull_request?.merged_at) return false;
  const repo = `${p.owner}/${p.repo}`.toLowerCase();
  if (String(issue.repository?.full_name ?? "").toLowerCase() !== repo || !isRevertTitle(String(issue.title ?? ""))) return false;
  const body = String(issue.body ?? "");
  // GitHub's Revert button writes "Reverts owner/repo#N": if it names other PRs only, it isn't about this one
  const named = [...body.matchAll(/\breverts\s+([\w.-]+\/[\w.-]+)?#(\d+)/gi)];
  if (named.length && !named.some((m) => Number(m[2]) === p.number && (!m[1] || m[1].toLowerCase() === repo))) return false;
  const text = `${issue.title ?? ""}\n${body}`;
  const ref = new RegExp(`(^|[^\\w/])(${escapeRe(repo)})?#${p.number}(?!\\d)|/${escapeRe(repo)}/pull/${p.number}(?!\\d)`, "i");
  const title = (item.title ?? "").trim().toLowerCase();
  return ref.test(text) || (sha.length >= 7 && text.toLowerCase().includes(sha.slice(0, 7).toLowerCase()))
    || (title.length >= 8 && String(issue.title).toLowerCase().includes(title));
}

export async function checkRevert(item: RevertItem, rest: Rest): Promise<{ result: RevertResult; calls: number; remaining: number | null }> {
  const p = parsePr(item.url);
  let calls = 0, remaining: number | null = null;
  const get = async (path: string) => { calls++; const r = await rest(path); if (r?.remaining != null) remaining = r.remaining; return r; };
  if (!p) return { result: null, calls, remaining };
  const base = `/repos/${p.owner}/${p.repo}`;

  const first = await get(`${base}/issues/${p.number}/timeline?per_page=100`);
  if (!first) return { result: null, calls, remaining };   // repo or PR gone: keep what we have
  let events: any[] = Array.isArray(first.data) ? first.data : [];
  const last = lastPage(first.link);
  if (last && last > 1) {   // reverts come late: read the newest page too
    const tail = await get(`${base}/issues/${p.number}/timeline?per_page=100&page=${last}`);
    if (Array.isArray(tail?.data)) events = events.concat(tail.data);
  }

  const xrefs = events.filter((e) => e?.event === "cross-referenced").map((e) => e.source?.issue).filter(Boolean);
  const pr1 = xrefs.find((i) => revertsUs(item, i));
  if (pr1) return { result: { kind: "reverted", by: pr1.html_url }, calls, remaining };

  const after = item.merged_at ? Date.parse(item.merged_at) : 0;
  const seen = new Set<string>();
  const commits = events.filter((e) => e?.event === "referenced" && e.commit_id && Date.parse(e.created_at ?? "") >= after)
    .reverse().filter((e) => !seen.has(e.commit_id) && seen.add(e.commit_id)).slice(0, MAX_COMMITS);
  if (!commits.length) return { result: null, calls, remaining };

  const pr = await get(`${base}/pulls/${p.number}`);
  const sha = String(pr?.data?.merge_commit_sha ?? "").toLowerCase();
  const branch = String(pr?.data?.base?.ref ?? "");
  if (sha.length !== 40 || !branch) return { result: null, calls, remaining };
  const pr2 = xrefs.find((i) => revertsUs(item, i, sha));   // a revert PR that only names the merge commit
  if (pr2) return { result: { kind: "reverted", by: pr2.html_url }, calls, remaining };

  let maybe: RevertResult = null;
  for (const e of commits) {
    const c = await get(`${base}/commits/${e.commit_id}`);   // looked up in this repo, not the fork that pushed it
    const msg = String(c?.data?.commit?.message ?? "");
    if (!c || !isRevertTitle(msg) || !msg.toLowerCase().includes(`this reverts commit ${sha}`)) continue;
    const url = String(c.data.html_url ?? `https://github.com${base}/commit/${e.commit_id}`);
    const cmp = await get(`${base}/compare/${encodeURIComponent(branch)}...${e.commit_id}`);
    if (cmp && ["behind", "identical"].includes(cmp.data?.status)) return { result: { kind: "reverted", by: url }, calls, remaining };
    maybe ??= { kind: "maybe", by: url };
  }
  return { result: maybe, calls, remaining };
}
