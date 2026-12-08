// Automatic Track B detection: one GraphQL request looks up the February pull requests of up to
// DETECT_BATCH participants at once (GitHub charges about 1 point per request; 5,000 points an hour).
// Only PRs that pass the quick filters below go on to the full checks in trackb.ts.
import { mergedOk, openedOk, WINDOW } from "./rules.ts";
import { HttpError } from "./util.ts";

export const DETECT_BATCH = 25;
// contributionsCollection counts a PR in the window it was opened, which is what the rules need (a dry run's window before 1 Feb)

export type DetectParticipant = { user_id: string; github_id: number; github_login: string };

export function detectQuery(people: DetectParticipant[]) {
  const FROM = new Date(WINDOW.opens).toISOString(), TO = new Date(WINDOW.openBy).toISOString();
  const users = people.map((p, i) => `u${i}: user(login: ${JSON.stringify(p.github_login)}) { databaseId
    contributionsCollection(from: "${FROM}", to: "${TO}") { pullRequestContributions(first: 100) {
      pageInfo { hasNextPage }
      nodes { pullRequest { url createdAt mergedAt merged baseRepository { nameWithOwner owner { login } } } } } } }`);
  return `query { rateLimit { cost remaining } ${users.join("\n")} }`;
}

export type Candidate = { user_id: string; url: string; repo: string };

// pick PRs opened 1–28 Feb and merged by 3 Mar, to eligible GitHub orgs, that aren't sponsor-track repos, the author's own repos, or already recorded.
// Also reports participants whose login no longer matches their GitHub id (renamed), so their login can be refreshed.
export function pickCandidates(
  data: any, people: DetectParticipant[], eligibleOwners: Set<string>, trackedRepos: Set<string>, knownUrls: Set<string>,
): { candidates: Candidate[]; renamed: DetectParticipant[]; overflow: DetectParticipant[] } {
  const candidates: Candidate[] = [], renamed: DetectParticipant[] = [], overflow: DetectParticipant[] = [];
  people.forEach((p, i) => {
    const u = data?.[`u${i}`];
    if (!u || Number(u.databaseId) !== Number(p.github_id)) { renamed.push(p); return; }
    const conn = u.contributionsCollection?.pullRequestContributions;
    if (conn?.pageInfo?.hasNextPage) overflow.push(p);
    for (const n of conn?.nodes ?? []) {
      const pr = n?.pullRequest;
      if (!pr?.merged || !openedOk(pr.createdAt) || !mergedOk(pr.mergedAt)) continue;
      const repo = String(pr.baseRepository?.nameWithOwner ?? "").toLowerCase();
      const owner = String(pr.baseRepository?.owner?.login ?? "").toLowerCase();
      if (!eligibleOwners.has(owner) || trackedRepos.has(repo) || owner === p.github_login.toLowerCase()) continue;
      if (knownUrls.has(pr.url)) continue;
      candidates.push({ user_id: p.user_id, url: pr.url, repo });
    }
  });
  return { candidates, renamed, overflow };
}

export type Gql = (query: string) => Promise<{ data: any; errors?: any[]; remaining: number | null }>;

// Looks a batch up, splitting it whenever GitHub runs out of time (a whole-request timeout, or a participant
// coming back empty with an error other than "not found"), down to one participant. Someone who still fails
// alone is skipped for this pass and retried on the next, so one heavy account never blocks everyone after it.
// Returns the participants looked up, their data keyed u0.. in that order (null = login not found), and the skipped.
export async function fetchDetect(people: DetectParticipant[], gql: Gql, timeLeft: () => number) {
  const found = new Map<string, any>();
  const skipped: DetectParticipant[] = [];
  let remaining: number | null = null, requests = 0;
  const halves = (g: DetectParticipant[]) => [g.slice(0, Math.ceil(g.length / 2)), g.slice(Math.ceil(g.length / 2))];
  const run = async (group: DetectParticipant[]): Promise<void> => {
    if (timeLeft() < 15_000) { skipped.push(...group); return; }
    let res;
    try { requests++; res = await gql(detectQuery(group)); } catch (e) {
      if (!(e instanceof HttpError && e.status === 504)) throw e;     // bad token, rate limit: stop and report
      if (group.length === 1) { skipped.push(group[0]); return; }
      for (const h of halves(group)) await run(h);
      return;
    }
    remaining = res.remaining ?? res.data?.rateLimit?.remaining ?? remaining;
    const retry: DetectParticipant[] = [];
    group.forEach((p, i) => {
      const u = res.data?.[`u${i}`];
      const errs = (res.errors ?? []).filter((e: any) => e?.path?.[0] === `u${i}`);
      if (u) found.set(p.user_id, u);
      else if (res.data && errs.length && errs.every((e: any) => e?.type === "NOT_FOUND")) found.set(p.user_id, null);
      else retry.push(p);
    });
    if (!retry.length) return;
    if (group.length === 1) { skipped.push(group[0]); return; }
    if (retry.length < group.length) await run(retry);
    else for (const h of halves(group)) await run(h);
  };
  await run(people);
  const looked = people.filter((p) => found.has(p.user_id));
  const data: Record<string, any> = {};
  looked.forEach((p, i) => { data[`u${i}`] = found.get(p.user_id); });
  return { people: looked, data, skipped, remaining, requests };
}
