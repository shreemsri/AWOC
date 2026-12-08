// Automatic Track B detection: one GraphQL request looks up the February pull requests of up to
// DETECT_BATCH participants at once (GitHub charges about 1 point per request; 5,000 points an hour).
// Only PRs that pass the quick filters below go on to the full checks in trackb.ts.
import { inWindow } from "./rules.ts";

export const DETECT_BATCH = 25;
// contributionsCollection counts a PR in the window it was opened, which is what the rules need
const FROM = "2027-01-31T18:30:00Z", TO = "2027-02-28T18:29:59Z";

export type DetectParticipant = { user_id: string; github_id: number; github_login: string };

export function detectQuery(people: DetectParticipant[]) {
  const users = people.map((p, i) => `u${i}: user(login: ${JSON.stringify(p.github_login)}) { databaseId
    contributionsCollection(from: "${FROM}", to: "${TO}") { pullRequestContributions(first: 100) {
      pageInfo { hasNextPage }
      nodes { pullRequest { url createdAt mergedAt merged baseRepository { nameWithOwner owner { login } } } } } } }`);
  return `query { rateLimit { cost remaining } ${users.join("\n")} }`;
}

export type Candidate = { user_id: string; url: string; repo: string };

// pick merged, in-window PRs to eligible GitHub orgs that aren't Track A repos, the author's own repos, or already recorded.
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
      if (!pr?.merged || !inWindow(pr.createdAt) || !inWindow(pr.mergedAt)) continue;
      const repo = String(pr.baseRepository?.nameWithOwner ?? "").toLowerCase();
      const owner = String(pr.baseRepository?.owner?.login ?? "").toLowerCase();
      if (!eligibleOwners.has(owner) || trackedRepos.has(repo) || owner === p.github_login.toLowerCase()) continue;
      if (knownUrls.has(pr.url)) continue;
      candidates.push({ user_id: p.user_id, url: pr.url, repo });
    }
  });
  return { candidates, renamed, overflow };
}
