// /ask: the public help bot on the website. No sign-in needed.
// Picks the matching sections of the live website (kb.ts), then asks Google's Gemini (free tier) to answer from them.
// Limits per visitor and per day protect the free quota (ask_allow in 20261223000000_ask_bot.sql).
// Settings: GEMINI_API_KEY (required), GEMINI_MODEL, ASK_DAILY_LIMIT, ASK_PER_DAY, ASK_PER_MINUTE.
import { admin, sha256, SITE } from "../_shared/util.ts";
import { loadIndex } from "./kb.ts";
import { BadInput, geminiRequest, instructions, LIMITS, parseTurns, readAnswer, searchText } from "./bot.ts";

const ORIGINS = () => [SITE(), "http://localhost:8000", "http://localhost:8123"];

function headers(origin: string | null) {
  return {
    "Access-Control-Allow-Origin": origin && ORIGINS().includes(origin) ? origin : SITE(),
    "Access-Control-Allow-Headers": "content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  };
}

const MSG = {
  off: "The help bot isn't switched on yet. The rulebook has every rule: https://awoc-site.vercel.app/rules",
  minute: "You're asking quickly. Wait a minute and try again.",
  day: "You've reached today's question limit. Please try again tomorrow, or read the rulebook.",
  busy: "The help bot has reached its free daily limit. Please try again later, or read the rulebook.",
  blocked: "I can't help with that one. I can answer questions about AWoC, ACM, GSoC, LFX and open source.",
  failed: "Something went wrong on my side. Please try again in a moment, or read the rulebook.",
};

export async function answer(req: Request, deps = { fetch, admin, env: (k: string) => Deno.env.get(k), today: new Date() }): Promise<Response> {
  const origin = req.headers.get("Origin");
  const h = headers(origin);
  const out = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: h });
  if (req.method === "OPTIONS") return new Response("ok", { headers: h });
  if (req.method !== "POST") return out({ error: "Use POST." }, 405);
  if (origin && !ORIGINS().includes(origin)) return out({ error: "Not allowed from this website." }, 403);

  const num = (k: string, d: number) => { const n = Number(deps.env(k)); return Number.isFinite(n) && n > 0 ? Math.floor(n) : d; };
  const key = deps.env("GEMINI_API_KEY");
  if (!key) return out({ error: MSG.off, code: "off" }, 503);

  const raw = await req.text();
  if (raw.length > LIMITS.bodyBytes) return out({ error: "That message is too long." }, 413);
  let turns;
  try { turns = parseTurns(JSON.parse(raw)); }
  catch (e) { return out({ error: e instanceof BadInput ? e.message : "That message couldn't be read." }, 400); }

  // limits: per visitor (hashed IP, never stored in the clear) and for the whole site
  const ip = req.headers.get("cf-connecting-ip") ?? (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() ?? "";
  const who = await sha256(`${deps.env("ASK_SALT") ?? deps.env("SUPABASE_URL") ?? ""}|${ip || "unknown"}`);
  const { data: verdict, error: limErr } = await deps.admin().rpc("ask_allow", {
    p_who: who, p_per_min: num("ASK_PER_MINUTE", 5), p_per_day: num("ASK_PER_DAY", 40), p_global_day: num("ASK_DAILY_LIMIT", 500),
  });
  if (limErr) { console.error("ask_allow", limErr); return out({ error: MSG.failed }, 500); }
  if (verdict === "minute") return out({ error: MSG.minute, code: "minute" }, 429);
  if (verdict === "day") return out({ error: MSG.day, code: "day" }, 429);
  if (verdict === "global") return out({ error: MSG.busy, code: "busy" }, 429);

  const site = SITE();
  let index;
  try { index = await loadIndex(site, deps.fetch); }
  catch (e) { console.error("help bot: couldn't read the site", e); return out({ error: MSG.failed }, 503); }
  const sources = index.pick(searchText(turns));
  const today = deps.today.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "long", year: "numeric" });

  const model = (deps.env("GEMINI_MODEL") || "gemini-3.5-flash-lite").replace(/[^a-z0-9.\-]/gi, "");
  let res: Response;
  try {
    res = await deps.fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify(geminiRequest(turns, instructions(sources, site, today))),
      signal: AbortSignal.timeout(40_000),
    });
  } catch (e) { console.error("gemini fetch", e); return out({ error: MSG.failed }, 502); }
  if (res.status === 429) return out({ error: MSG.busy, code: "busy" }, 429);
  if (!res.ok) { console.error("gemini", res.status, (await res.text()).slice(0, 500)); return out({ error: MSG.failed }, 502); }

  const a = readAnswer(await res.json().catch(() => null));
  if (!a.ok) return out({ answer: a.reason === "blocked" ? MSG.blocked : MSG.failed });
  return out({ answer: a.text });
}

if (import.meta.main) Deno.serve((req) => answer(req).catch((e) => {
  console.error(e);
  return new Response(JSON.stringify({ error: MSG.failed }), { status: 500, headers: headers(req.headers.get("Origin")) });
}));
