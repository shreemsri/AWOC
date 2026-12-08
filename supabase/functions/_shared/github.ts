// GitHub: plain REST reads with a token, and the AWoC GitHub App for Track A.
import { App } from "npm:@octokit/app@15";
import { env, HttpError } from "./util.ts";

// Token for reading public GitHub data: GITHUB_TOKEN if set, otherwise a short-lived token from the AWoC
// GitHub App (so once the App exists no separate token is needed). Without either, requests go unauthenticated.
let appToken: { token: string; expires: number } | null = null;
export async function ghToken(): Promise<string | undefined> {
  const fixed = Deno.env.get("GITHUB_TOKEN");
  if (fixed) return fixed;
  if (!Deno.env.get("GITHUB_APP_ID") || !Deno.env.get("GITHUB_APP_PRIVATE_KEY")) return undefined;
  if (appToken && appToken.expires > Date.now() + 5 * 60e3) return appToken.token;
  const app = ghApp();
  const { data: installs } = await app.octokit.request("GET /app/installations", { per_page: 1 });
  if (!installs.length) return undefined;
  const { data } = await app.octokit.request("POST /app/installations/{installation_id}/access_tokens", { installation_id: installs[0].id });
  appToken = { token: data.token, expires: Date.parse(data.expires_at) };
  return appToken.token;
}

export async function gh(path: string, token?: string) {
  token ??= await ghToken();
  const r = await fetch(`https://api.github.com${path}`, {
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "awoc-tracker",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  if (r.status === 404) return null;
  if (!r.ok) throw new HttpError(502, `GitHub answered ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

// Like gh(), but also returns the Link header (for paging) and GitHub's remaining REST budget. null = 404.
export type RestPage = { data: any; link: string | null; remaining: number | null } | null;
export async function ghRest(path: string): Promise<RestPage> {
  const token = await ghToken();
  const r = await fetch(`https://api.github.com${path}`, {
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "awoc-tracker",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    signal: AbortSignal.timeout(20_000),
  }).catch((e) => { throw new HttpError(504, `GitHub did not answer: ${e instanceof Error ? e.message : e}`); });
  // gone, or (422) a commit that exists only in someone's fork: nothing to read
  if (r.status === 404 || r.status === 410 || r.status === 422) return null;
  if (!r.ok) throw new HttpError(r.status >= 500 ? 504 : 502, `GitHub answered ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const left = Number(r.headers.get("x-ratelimit-remaining") ?? NaN);
  return { data: await r.json(), link: r.headers.get("link"), remaining: Number.isFinite(left) ? left : null };
}

// GraphQL with the same token. Returns data and GitHub's remaining hourly budget.
export async function ghGraphql(query: string): Promise<{ data: any; errors?: any[]; remaining: number | null }> {
  const token = await ghToken();
  if (!token) throw new HttpError(500, "GitHub GraphQL needs GITHUB_TOKEN or the GitHub App");
  // GitHub stops a GraphQL request after about 10 seconds and answers 502; a hung connection is cut at 20.
  // Both come back as 504 so detection can retry with fewer participants; other failures (bad token, rate limit) stay 502.
  const r = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "User-Agent": "awoc-tracker" },
    body: JSON.stringify({ query }),
    signal: AbortSignal.timeout(20_000),
  }).catch((e) => { throw new HttpError(504, `GitHub GraphQL did not answer: ${e instanceof Error ? e.message : e}`); });
  if (!r.ok) throw new HttpError(r.status >= 500 ? 504 : 502, `GitHub GraphQL answered ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const body = await r.json();
  const remaining = Number(r.headers.get("x-ratelimit-remaining") ?? body?.data?.rateLimit?.remaining ?? NaN);
  return { data: body.data, errors: body.errors, remaining: Number.isFinite(remaining) ? remaining : null };
}

let app: App | null = null;
export function ghApp(): App {
  if (!app) {
    app = new App({
      appId: env("GITHUB_APP_ID"),
      privateKey: env("GITHUB_APP_PRIVATE_KEY").replace(/\\n/g, "\n"),
      webhooks: { secret: env("GITHUB_WEBHOOK_SECRET") },
    });
  }
  return app;
}

// issues a PR closes: GitHub's own link first, then "Closes #12" in the body
export async function closingIssues(octokit: any, owner: string, repo: string, number: number, body: string | null) {
  try {
    const q: any = await octokit.graphql(
      `query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){pullRequest(number:$n){
         closingIssuesReferences(first:5){nodes{number url repository{nameWithOwner} labels(first:20){nodes{name}}}}}}}`,
      { o: owner, r: repo, n: number },
    );
    const nodes = q.repository.pullRequest.closingIssuesReferences.nodes as any[];
    if (nodes.length) {
      return nodes.map((n) => ({ number: n.number, url: n.url, repo: n.repository.nameWithOwner.toLowerCase(),
        labels: n.labels.nodes.map((l: any) => l.name.toLowerCase()) }));
    }
  } catch (e) { console.error("closingIssuesReferences failed", e); }
  const nums = [...(body ?? "").matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)/gi)].map((m) => Number(m[1]));
  const out = [];
  for (const n of [...new Set(nums)]) {
    const { data } = await octokit.request("GET /repos/{owner}/{repo}/issues/{issue_number}", { owner, repo, issue_number: n });
    if (!data.pull_request) {
      out.push({ number: n, url: data.html_url, repo: `${owner}/${repo}`.toLowerCase(),
        labels: data.labels.map((l: any) => (typeof l === "string" ? l : l.name).toLowerCase()) });
    }
  }
  return out;
}
