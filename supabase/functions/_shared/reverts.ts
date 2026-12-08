// Revert checks: one GraphQL request looks at the recent timeline of up to REVERT_BATCH merged pull requests.
// GitHub records a revert in two ways, both checked against real reverts (cli/cli#14202, #14437):
//   - the Revert button opens a pull request whose body says "Reverts owner/repo#123"; once merged, that is
//     a clear revert, and the contribution scores 0;
//   - a revert commit says "This reverts commit <merge sha>"; it may sit on a branch that never landed,
//     so a mentor decides.
// About 1 point per request: no nested lists.
import { HttpError } from "./util.ts";
import type { Gql } from "./detect.ts";

export const REVERT_BATCH = 25;
export type RevertItem = { id: number; url: string; title: string | null };
export type RevertResult = { kind: "reverted" | "maybe"; by: string } | null;

const PR = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)$/i;
export const parsePr = (url: string) => {
  const m = url.match(PR);
  return m ? { owner: m[1], repo: m[2], number: Number(m[3]) } : null;
};

export function revertQuery(items: RevertItem[]) {
  const parts = items.map((it, i) => {
    const p = parsePr(it.url)!;
    return `r${i}: repository(owner: ${JSON.stringify(p.owner)}, name: ${JSON.stringify(p.repo)}) {
      pullRequest(number: ${p.number}) { mergeCommit { oid }
        timelineItems(itemTypes: [CROSS_REFERENCED_EVENT, REFERENCED_EVENT], last: 50) { nodes { __typename
          ... on CrossReferencedEvent { source { __typename ... on PullRequest { url title body merged repository { nameWithOwner } } } }
          ... on ReferencedEvent { commitRepository { nameWithOwner } commit { oid url message } } } } } }`;
  });
  return `query { rateLimit { cost remaining } ${parts.join("\n")} }`;
}

const isRevertTitle = (t: string) => /^revert\b/i.test(t.trim()) && !/^revert\s+"revert\b/i.test(t.trim());

// pr = the pullRequest object from revertQuery for this item
export function classifyRevert(item: RevertItem, pr: any): RevertResult {
  const p = parsePr(item.url);
  if (!p || !pr) return null;
  const repo = `${p.owner}/${p.repo}`.toLowerCase();
  const sha = String(pr.mergeCommit?.oid ?? "").toLowerCase();
  const ref = new RegExp(`(^|[^\\w/])(${escapeRe(repo)})?#${p.number}(?!\\d)|/${escapeRe(repo)}/pull/${p.number}(?!\\d)`, "i");
  const title = (item.title ?? "").trim().toLowerCase();
  let maybe: RevertResult = null;
  for (const n of pr.timelineItems?.nodes ?? []) {
    if (n?.__typename === "CrossReferencedEvent" && n.source?.__typename === "PullRequest") {
      const s = n.source;
      if (!s.merged || String(s.repository?.nameWithOwner ?? "").toLowerCase() !== repo || !isRevertTitle(String(s.title ?? ""))) continue;
      const text = `${s.title ?? ""}\n${s.body ?? ""}`;
      // GitHub's Revert button writes "Reverts owner/repo#N": if it names other PRs only, it isn't about this one
      const named = [...String(s.body ?? "").matchAll(/\breverts\s+([\w.-]+\/[\w.-]+)?#(\d+)/gi)];
      if (named.length && !named.some((m) => Number(m[2]) === p.number && (!m[1] || m[1].toLowerCase() === repo))) continue;
      const pointsHere = ref.test(text) || (sha.length >= 7 && text.toLowerCase().includes(sha.slice(0, 7)))
        || (title.length >= 8 && String(s.title).toLowerCase().includes(title));
      if (pointsHere) return { kind: "reverted", by: s.url };
    }
    if (n?.__typename === "ReferencedEvent" && n.commit && sha.length === 40) {
      if (String(n.commitRepository?.nameWithOwner ?? "").toLowerCase() !== repo) continue;
      const msg = String(n.commit.message ?? "");
      if (isRevertTitle(msg) && msg.toLowerCase().includes(`this reverts commit ${sha}`)) maybe ??= { kind: "maybe", by: n.commit.url };
    }
  }
  return maybe;
}

function escapeRe(s: string) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

// Looks a batch up, splitting it when GitHub runs out of time, like detection. Items that still fail alone are
// returned as skipped; the caller marks them checked anyway, so they move to the back of the queue.
export async function fetchReverts(items: RevertItem[], gql: Gql, timeLeft: () => number) {
  const results = new Map<number, RevertResult>();
  const skipped: RevertItem[] = [];
  let remaining: number | null = null, requests = 0;
  const run = async (group: RevertItem[]): Promise<void> => {
    if (!group.length) return;
    if (timeLeft() < 15_000) { skipped.push(...group); return; }
    let res;
    try { requests++; res = await gql(revertQuery(group)); } catch (e) {
      if (!(e instanceof HttpError && e.status === 504)) throw e;
      if (group.length === 1) { skipped.push(group[0]); return; }
      const h = Math.ceil(group.length / 2);
      await run(group.slice(0, h)); await run(group.slice(h));
      return;
    }
    remaining = res.remaining ?? res.data?.rateLimit?.remaining ?? remaining;
    group.forEach((it, i) => results.set(it.id, classifyRevert(it, res.data?.[`r${i}`]?.pullRequest)));
  };
  await run(items.filter((it) => parsePr(it.url)));
  return { results, skipped, remaining, requests };
}
