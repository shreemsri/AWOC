// The rulebook in code. Keep in step with points_b() in the database (latest in migration 20261208000600_star_tiers.sql).

// IST dates. A contribution counts if it is opened 1–28 Feb and merged by 3 Mar (3-day grace period).
export const EVENT = {
  opens: Date.parse("2027-02-01T00:00:00+05:30"),
  openBy: Date.parse("2027-02-28T23:59:59+05:30"),     // the PR must be opened by now
  mergeBy: Date.parse("2027-03-03T23:59:59+05:30"),    // and merged by now; hand submissions and disputes close too
  final: Date.parse("2027-03-04T00:00:00+05:30"),      // results day (closing ceremony): only verified participants ranked
};

// Dry run: with the server setting DRY_RUN_FROM (an ISO time before 1 Feb, e.g. 2027-01-16T00:00:00+05:30), PRs opened and
// merged from then until 31 Jan count, so detection, scoring, review and publishing can all be tested in January.
// It can never touch the real event: it only applies before 1 Feb, and switches itself off at 1 Feb 00:00 IST
// (the first sweep after that deletes the dry-run contributions; see clear_dry_run() in the database).
const dryFrom = () => {
  const v = Date.parse(Deno.env.get("DRY_RUN_FROM") ?? "");
  return Number.isFinite(v) && v < EVENT.opens ? v : null;
};
export const dryRun = () => Date.now() < EVENT.opens && dryFrom() !== null;

// the window in force right now: the event's, or the dry run's before 1 Feb
export const WINDOW = {
  get opens() { return dryRun() ? dryFrom()! : EVENT.opens; },
  get openBy() { return dryRun() ? EVENT.opens - 1000 : EVENT.openBy; },
  get mergeBy() { return dryRun() ? EVENT.opens - 1000 : EVENT.mergeBy; },
  final: EVENT.final,
};
export const RESULTS_DAY_END = Date.parse("2027-03-04T23:59:59+05:30");
const at = (iso?: string | null) => (iso ? Date.parse(iso) : NaN);
export const openedOk = (iso?: string | null) => at(iso) >= WINDOW.opens && at(iso) <= WINDOW.openBy;
export const mergedOk = (iso?: string | null) => at(iso) >= WINDOW.opens && at(iso) <= WINDOW.mergeBy;

// ---------- Track A (dormant until a sponsor track is announced): from the issue label ----------
export const LABEL_LEVEL: Record<string, number> = { easy: 1, hard: 2 };
export const pointsA = (level: number) => (level === 2 ? 8 : 4);
export const TINY_DIFF = 5;

// ---------- GSoC contributions: score = (category base + size bonus) × difficulty × stars, rounded ----------
export const CATEGORIES = {
  typo: { base: 2, label: "Typo / minor docs" },
  docs: { base: 5, label: "Substantial docs" },
  tests: { base: 6, label: "Tests / CI" },
  bugfix: { base: 10, label: "Bug fix" },
  feature: { base: 15, label: "Feature" },
  major: { base: 18, label: "Performance / security / refactor" },
  deps: { base: 0, label: "Lockfiles or generated files only" },
} as const;
export type Category = keyof typeof CATEGORIES;
export const DIFFICULTY = { easy: { x10: 10, label: "×1.0" }, normal: { x10: 12, label: "×1.2" }, hard: { x10: 15, label: "×1.5" } } as const;
export type Difficulty = keyof typeof DIFFICULTY;
export const STARS_X100 = [100, 110, 120];   // under 1,000 / 1,000–10,000 / over 10,000 stars (×1.2 is the cap)
export const STARS_LABEL = ["×1.0", "×1.1", "×1.2"];
export const TYPO_CAP = 3;                   // only a participant's first 3 typo/minor-docs contributions count

export const orgLevel = (stars: number) => (stars > 10000 ? 3 : stars >= 1000 ? 2 : 1);
export const sizeBonus = (lines: number | null) => (lines == null || lines < 10 ? 0 : lines < 50 ? 2 : lines <= 200 ? 4 : 6);

// whole-number arithmetic so the browser, this code and the database round exactly the same way
export function pointsB(category: Category, lines: number | null, difficulty: Difficulty, org: number): number {
  if (category === "deps") return 0;
  const n = (CATEGORIES[category].base + sizeBonus(lines)) * DIFFICULTY[difficulty].x10 * STARS_X100[org - 1];
  return Math.round(n / 1000);
}

// ---------- reading a PR: which lines count, its category and its difficulty ----------
const LOCKFILE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|poetry\.lock|pdm\.lock|uv\.lock|Pipfile\.lock|Cargo\.lock|go\.sum|composer\.lock|Gemfile\.lock|mix\.lock|pubspec\.lock|flake\.lock|packages\.lock\.json|gradle\.lockfile)$/i;
const GENERATED = /(^|\/)(vendor|node_modules|dist|third_party|__snapshots__|generated)\/|\.min\.(js|css)$|\.(snap|map)$|\.pb\.go$|_pb2(_grpc)?\.py$/i;
const BINARY = /\.(png|jpe?g|gif|ico|svg|webp|bmp|tiff?|pdf|zip|gz|tgz|bz2|xz|7z|tar|jar|war|whl|woff2?|ttf|otf|eot|mp[34]|wav|ogg|webm|mov|bin|exe|dll|so|dylib|a|o|class|pyc)$/i;
export const isExcluded = (path: string) => LOCKFILE.test(path) || GENERATED.test(path) || BINARY.test(path);
const DOCS = /(^|\/)(docs?|documentation)\/|\.(md|mdx|rst|txt|adoc)$|(^|\/)(license|readme|changelog|authors|contributing|code_of_conduct)[^/]*$/i;
const TESTS = /(^|\/)(tests?|__tests__|spec|testing)\/|(_test|\.test|\.spec|_spec)\.[^/]+$|(^|\/)test_[^/]+\.py$|(^|\/)\.github\/workflows\/|(^|\/)\.gitlab-ci\.yml$|(^|\/)\.circleci\//i;

export type FileChange = { path: string; lines: number };   // lines = additions + deletions

export function meaningfulLines(files: FileChange[]) {
  return files.filter((f) => !isExcluded(f.path)).reduce((n, f) => n + f.lines, 0);
}

const has = (labels: string[], re: RegExp) => labels.some((l) => re.test(l));
const TYPO = /\b(typos?|spelling|misspell(ed|ing|ings)?|grammar|grammatical|wording|whitespace|punctuation)\b/;
const MAJOR = /\b(performance|perf|security|refactor(ing)?)\b/;
const FEATURE = /\b(feature|enhancement)\b|kind\/feature|type:\s*feature/;
const BUG = /\bbug\b|\bfix\b|kind\/bug|type:\s*bug/;

// files: every changed file we could list; complete = false when the PR has more files than we listed
export function categorise(files: FileChange[], lines: number, labels: string[], title: string, complete = true): Category {
  const counted = files.filter((f) => !isExcluded(f.path));
  if (complete && files.length && !counted.length) return "deps";
  if (complete && counted.length && counted.every((f) => DOCS.test(f.path))) return lines < 10 ? "typo" : "docs";
  if (complete && counted.length && counted.every((f) => TESTS.test(f.path))) return "tests";
  const ls = labels.map((l) => l.toLowerCase());
  const t = title.trim().toLowerCase();
  // a small change described as a typo, spelling or wording fix is a typo fix wherever it is (comments, strings, messages)
  if (complete && lines < 10 && TYPO.test(t)) return "typo";
  if (has(ls, MAJOR)) return "major";
  if (has(ls, FEATURE) || /^feat(\(|:|!|\b)/.test(t)) return "feature";
  if (has(ls, BUG) || /^fix(\(|:|!|\b|es\b|ed\b)/.test(t)) return "bugfix";
  return "bugfix";
}

const HARD = /\b(hard|complex|difficult|advanced)\b|priority[\s/:_-]*(high|critical|p0|p1)\b|high[\s-]priority|difficulty[\s/:_-]*(hard|high)/;
const EASY = /good[\s-]?first[\s-]?issue|beginner|\beasy\b|first[\s-]timers?|starter|difficulty[\s/:_-]*(easy|low)/;
// from the labels of the issues the PR closes; no linked issue or no matching label = normal (×1.2)
export function difficultyOf(issueLabels: string[]): Difficulty {
  const ls = issueLabels.map((l) => l.toLowerCase());
  if (has(ls, HARD)) return "hard";
  if (has(ls, EASY)) return "easy";
  return "normal";
}

export const SPAM = /\b(spam|invalid)\b|hacktoberfest-spam/;
export const spamLabelled = (labels: string[]) => has(labels.map((l) => l.toLowerCase()), SPAM);

// "(10 + 4) ×1.2 ×1.1 = 18"
export function explain(category: Category, lines: number | null, difficulty: Difficulty, org: number) {
  if (category === "deps") return "0 (only lockfiles or generated files changed)";
  return `(${CATEGORIES[category].base} + ${sizeBonus(lines)}) ${DIFFICULTY[difficulty].label} ${STARS_LABEL[org - 1]} = ${pointsB(category, lines, difficulty, org)}`;
}
