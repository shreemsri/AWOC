// Knowledge for the AWoC help bot: the live website, split into sections, searched per question (BM25).
// The site is the single source of truth: the bot reads the same rulebook, FAQ, timeline and org list students see,
// so it never has to be updated by hand when the rules or dates change.

export type Chunk = {
  id: string;
  title: string;
  url: string;
  text: string;     // what the model reads
  search: string;   // what the question is matched against
  kind: "page" | "org" | "general";
};

// ---------- HTML to text ----------
const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", ndash: "–", mdash: "—", times: "×", hellip: "…", middot: "·", rarr: "→" };
export function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENT[e.toLowerCase()] ?? m;
  });
}

export function htmlToText(html: string): string {
  return decode(
    html
      .replace(/<(script|style|svg|template|noscript)\b[\s\S]*?<\/\1>/gi, " ")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(br|\/p|\/li|\/tr|\/h[1-6]|\/summary|\/details|\/div|\/dt|\/dd)\b[^>]*>/gi, "\n")
      .replace(/<li\b[^>]*>/gi, "\n- ")
      .replace(/<t[dh]\b[^>]*>/gi, " | ")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t\f\v\r]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

const between = (s: string, start: RegExp, end: RegExp) => {
  const a = s.search(start);
  if (a < 0) return "";
  const rest = s.slice(a);
  const b = rest.search(end);
  return b < 0 ? rest : rest.slice(0, b);
};

// ---------- the rulebook: one chunk per numbered section ----------
export function rulesChunks(html: string, site: string): Chunk[] {
  const main = between(html, /<main\b/i, /<\/main>/i);
  const out: Chunk[] = [];
  const intro = main.split(/<h2\b/i)[0];
  const introText = htmlToText(intro.replace(/<nav\b[\s\S]*?<\/nav>/gi, " ").replace(/<ol class="toc"[\s\S]*?<\/ol>/gi, " "));
  if (introText) out.push(mk("rules-intro", "Rulebook", `${site}/rules`, introText, "page"));
  const re = /<h2\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/h2>([\s\S]*?)(?=<h2\b|$)/gi;
  for (const m of main.matchAll(re)) {
    const title = htmlToText(m[2]);
    const body = htmlToText(m[3]);
    if (body) out.push(mk(`rules-${m[1]}`, `Rulebook § ${title}`, `${site}/rules#${m[1]}`, body, "page"));
  }
  return out;
}

// ---------- the home page: one chunk per section, and one per FAQ question ----------
export function homeChunks(html: string, site: string): Chunk[] {
  const out: Chunk[] = [];
  const re = /<section\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/section>/gi;
  for (const m of html.matchAll(re)) {
    const id = m[1];
    let body = m[2];
    if (id === "faq") {
      for (const [i, d] of [...body.matchAll(/<details\b[^>]*>([\s\S]*?)<\/details>/gi)].entries()) {
        const q = htmlToText(between(d[1], /<summary\b/i, /<\/summary>/i));
        const a = htmlToText(d[1].replace(/<summary\b[\s\S]*?<\/summary>/i, " "));
        if (q && a) out.push(mk(`faq-${i + 1}`, `FAQ: ${q}`, `${site}/#faq`, `Q: ${q}\nA: ${a}`, "page"));
      }
      continue;
    }
    body = body.replace(/<details\b[\s\S]*?<\/details>/gi, " ");
    const h = between(body, /<h[12]\b/i, /<\/h[12]>/i);
    const title = htmlToText(h) || id;
    const text = htmlToText(body);
    if (text.length > 20) out.push(mk(`home-${id}`, `Home page: ${title}`, `${site}/#${id}`, text, "page"));
  }
  return out;
}

// ---------- the timeline, from js/config.js (the home page draws it with JavaScript) ----------
export function timelineChunk(configJs: string, site: string): Chunk | null {
  const block = between(configJs, /phases\s*:\s*\[/, /\]\s*,?\s*\n/);
  const rows: string[] = [];
  for (const m of block.matchAll(/\{([^{}]*)\}/g)) {
    const get = (k: string) => (m[1].match(new RegExp(`\\b${k}\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`)) ?? [])[1] ?? "";
    const name = get("name"), when = get("when"), what = get("what");
    if (name && when) rows.push(`- ${when}: ${name}. ${what}`.trim());
  }
  if (!rows.length) return null;
  return mk("timeline", "Timeline (tentative dates)", `${site}/#timeline`,
    `Timeline. All dates are tentative and may change; final dates are announced on the website and Discord.\n${rows.join("\n")}`, "page");
}

// ---------- eligible orgs: one chunk per org, matched by name and accounts only ----------
type Org = { slug: string; name: string; years?: number[]; github?: string[]; gitlab?: string[]; needs_review?: boolean };
export function orgChunks(data: { orgs?: Org[] }, site: string): Chunk[] {
  const orgs = data?.orgs ?? [];
  const out: Chunk[] = [
    mk("orgs-summary", "Eligible GSoC organisations", `${site}/orgs`,
      `${orgs.length} organisations are eligible: every organisation on Google's official GSoC lists for 2024, 2025 and 2026, hosted on github.com or gitlab.com. The full searchable list is at ${site}/orgs. Orgs marked "Being confirmed" host their code elsewhere and don't count automatically until their GitHub or GitLab accounts are confirmed.`,
      "page", "eligible organisations orgs list gsoc which orgs count organisation organization being confirmed"),
  ];
  for (const o of orgs) {
    const where = [
      o.github?.length ? `on GitHub under ${o.github.map((g) => "github.com/" + g).join(", ")}` : "",
      o.gitlab?.length ? `on GitLab under ${o.gitlab.map((g) => "gitlab.com/" + g).join(", ")}` : "",
    ].filter(Boolean).join(" and ");
    const status = o.needs_review || !where
      ? `It is marked "Being confirmed": its code is not on github.com or gitlab.com, so contributions don't count automatically until the organisers confirm its accounts. Check ${site}/orgs.`
      : `Contributions count ${where}.`;
    out.push(mk(`org-${o.slug}`, `Org: ${o.name}`, `${site}/orgs`,
      `${o.name} is on the eligible list (GSoC ${(o.years ?? []).join(", ")}). ${status}`,
      "org", [o.name, o.slug.replace(/-/g, " "), ...(o.github ?? []), ...(o.gitlab ?? [])].join(" ")));
  }
  return out;
}

// ---------- general knowledge that isn't on the site ----------
export const GENERAL: Chunk[] = [
  mk("acm", "ACM and the college chapters", "https://www.acm.org",
    "ACM (Association for Computing Machinery) is the world's largest educational and scientific computing society. The college has an ACM student chapter (ACM ABESEC) and an ACM-W chapter (ACM-W ABESEC), which supports women in computing. They organise AWoC, workshops, coding events and mentorship. ACM membership benefits (such as ACM Digital Library access) depend on the membership type: see acm.org or ask the chapter team; don't quote prices.",
    "general", "acm abesec acm-w chapter membership member benefits digital library association computing machinery club society women"),
  mk("gsoc", "Google Summer of Code", "https://summerofcode.withgoogle.com",
    "Google Summer of Code (GSoC) is Google's global program where new contributors work on open-source projects with mentors, for a stipend. Accepted organisations are usually announced around late February and contributor applications usually open around March; confirm the current year's dates and rules at summerofcode.withgoogle.com. AWoC is good preparation because AWoC's orgs are GSoC orgs: contributing in February helps you get to know an org before applying.",
    "general", "gsoc google summer of code proposal application stipend apply selection timeline contributor"),
  mk("lfx", "LFX Mentorship", "https://mentorship.lfx.linuxfoundation.org",
    "LFX Mentorship is the Linux Foundation's mentorship program, with several terms a year, for projects such as CNCF projects, the Linux kernel and other Linux Foundation projects. Many positions pay a stipend. Current terms, projects and stipends are at mentorship.lfx.linuxfoundation.org.",
    "general", "lfx linux foundation mentorship cncf kernel kubernetes term stipend"),
  mk("practice", "How to contribute well", "https://awoc-site.vercel.app/rules#conduct",
    "Good open-source practice: read the project's README, CONTRIBUTING.md and code of conduct; start with good first issues and ask to be assigned before starting; keep PRs small and focused with a clear description of what changed and why; link the issue the PR closes (for example 'Closes #123'); respond to review comments politely and patiently; don't ping maintainers repeatedly or mention AWoC points; release issues you've stopped working on; follow the project's AI policy and understand every line you submit. Typical flow: fork, clone, create a branch, commit, push, open a PR, then update the branch from upstream (rebase or merge) if asked.",
    "general", "how to contribute first pr pull request fork clone branch commit push rebase merge conflict issue good first issue maintainer review description git github beginner start"),
];

function mk(id: string, title: string, url: string, text: string, kind: Chunk["kind"], extraSearch = ""): Chunk {
  // titles count three times: a section called "Scoring" is the best answer to a scoring question, however long it is
  return { id, title, url, text, kind, search: kind === "org" ? extraSearch : `${title} ${title} ${title} ${text} ${extraSearch}` };
}

// ---------- search ----------
const STOP = new Set("a an and are as at be but by can do does for from get got has have how i if in into is it its me my of on or our so than that the their them then there these they this to was we what when where which who why will with you your yours am im i'm ka ki ke hai hain kya kaise".split(" "));
// words students use for the same thing
const SAME: Record<string, string> = { chatgpt: "ai", gpt: "ai", copilot: "ai", llm: "ai", gemini: "ai", claude: "ai", genai: "ai", organization: "organisation", org: "organisation", prs: "pr", mr: "pr", mrs: "pr" };
// a light stemmer: "merged", "merges", "merge" → "merg"; "issues", "issue" → "issu"; "reverted" → "revert"
function stem(t: string): string {
  if (t.length > 4 && t.endsWith("ies")) return t.slice(0, -3) + "y";
  for (const suf of ["ing", "ed", "es", "s"]) {
    if (t.endsWith(suf) && !t.endsWith("ss") && t.length - suf.length >= 3) { t = t.slice(0, -suf.length); break; }
  }
  return t.length > 3 && t.endsWith("e") ? t.slice(0, -1) : t;
}
export function tokens(s: string): string[] {
  return (s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").match(/[a-z0-9]+/g) ?? [])
    .filter((t) => t.length > 1 && !STOP.has(t))
    .map((t) => { const same = SAME[t] ?? SAME[stem(t)]; return stem(same ?? t); });
}

export class Index {
  private docs: { c: Chunk; tf: Map<string, number>; len: number }[];
  private df = new Map<string, number>();
  private avg: number;
  private pageWords = new Set<string>(); // every word used outside the org list
  constructor(public chunks: Chunk[]) {
    this.docs = chunks.map((c) => {
      const t = tokens(c.search);
      const tf = new Map<string, number>();
      for (const w of t) tf.set(w, (tf.get(w) ?? 0) + 1);
      for (const w of tf.keys()) { this.df.set(w, (this.df.get(w) ?? 0) + 1); if (c.kind !== "org") this.pageWords.add(w); }
      return { c, tf, len: t.length };
    });
    this.avg = this.docs.reduce((a, d) => a + d.len, 0) / Math.max(1, this.docs.length);
  }
  score(query: string): { c: Chunk; s: number; hit: string[] }[] {
    const q = [...new Set(tokens(query))];
    const N = this.docs.length, k1 = 1.2, b = 0.5;
    return this.docs.map((d) => {
      let s = 0;
      const hit: string[] = [];
      for (const w of q) {
        const f = d.tf.get(w);
        if (!f) continue;
        hit.push(w);
        const idf = Math.log(1 + (N - this.df.get(w)! + 0.5) / (this.df.get(w)! + 0.5));
        s += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * d.len / this.avg));
      }
      return { c: d.c, s, hit };
    }).filter((r) => r.s > 0).sort((a, b) => b.s - a.s);
  }
  // the sections to show the model for this question
  pick(query: string, { pages = 6, orgs = 3, orgMin = 3 } = {}): Chunk[] {
    const ranked = this.score(query);
    const top = ranked.filter((r) => r.c.kind !== "org").slice(0, pages).map((r) => r.c);
    // an org only when the question names something that is specific to it ("KDE", "52north"), not a common word ("fix" in "Open Climate Fix")
    const orgHits = ranked.filter((r) => r.c.kind === "org" && r.s >= orgMin && r.hit.some((w) => !this.pageWords.has(w))).slice(0, orgs).map((r) => r.c);
    if (!top.length) {
      // nothing matched (e.g. a question in Hindi): give the core rules
      for (const id of ["rules-who", "rules-dates", "rules-counts", "rules-scoring", "home-about", "practice"]) {
        const c = this.chunks.find((x) => x.id === id);
        if (c) top.push(c);
      }
    }
    return [...top, ...orgHits];
  }
}

// ---------- loading, with a short cache ----------
let cache: { at: number; index: Index } | null = null;
const TTL = 15 * 60 * 1000;

export async function loadIndex(site: string, fetchFn: typeof fetch = fetch, now = Date.now()): Promise<Index> {
  if (cache && now - cache.at < TTL) return cache.index;
  try {
    const get = async (path: string) => {
      const r = await fetchFn(`${site}${path}`, { headers: { "User-Agent": "awoc-help-bot" }, signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
      return r;
    };
    const [rules, home, config, orgs] = await Promise.all([
      get("/rules").then((r) => r.text()),
      get("/").then((r) => r.text()),
      get("/js/config.js").then((r) => r.text()),
      get("/data/orgs.json").then((r) => r.json()),
    ]);
    const chunks = [...rulesChunks(rules, site), ...homeChunks(home, site), ...orgChunks(orgs, site), ...GENERAL];
    const tl = timelineChunk(config, site);
    if (tl) chunks.push(tl);
    if (chunks.filter((c) => c.id.startsWith("rules-")).length < 5) throw new Error("the rulebook didn't parse");
    cache = { at: now, index: new Index(chunks) };
  } catch (e) {
    if (!cache) throw e;           // nothing to fall back on
    console.error("help bot: keeping the previous copy of the site", e);
    cache = { at: now - TTL + 60_000, index: cache.index }; // retry in a minute
  }
  return cache.index;
}

export const resetCache = () => { cache = null; };
