/* ------------------------------------------------------------------
   AWoC 2027: shared code for the inner pages.
   Talks to Supabase from the browser; the anon key is public by design,
   and row-level security decides what each visitor can read.
   ------------------------------------------------------------------ */
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm';

export const C = window.AWOC;
export const configured = !!(C.supabaseUrl && C.supabaseAnonKey);
export const sb = configured ? createClient(C.supabaseUrl, C.supabaseAnonKey, { auth: { flowType: 'pkce' } }) : null;

export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const T = k => new Date(C.dates[k]).getTime();
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const ist = d => d ? new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + ' IST' : '';
export const short = url => String(url).replace(/^https?:\/\/(www\.)?/, '').replace('/pull/', ' #').replace('/-/merge_requests/', ' !');

// every row of a query: the API returns at most 1,000 rows per request, so read page by page.
// make() must build the same ordered query each time.
export async function allRows(make, size = 1000) {
  const out = [];
  for (let from = 0; ; from += size) {
    const { data, error } = await make().range(from, from + size - 1);
    if (error) return { data: null, error };
    out.push(...data);
    if (data.length < size) return { data: out, error: null };
  }
}

export function say(el, text, kind = '') { el.className = 'note ' + kind; el.innerHTML = text; }

// call a server function and return its JSON, or throw with its message
export async function call(name, body = {}) {
  const { data, error } = await sb.functions.invoke(name, { body });
  if (error) {
    let msg = error.message;
    try { const j = await error.context.json(); msg = j.error || msg; } catch (_) {}
    throw new Error(msg);
  }
  return data;
}

export const loginOpen = () => Date.now() >= T('loginOpens') || new URLSearchParams(location.search).has('early') || localStorage.getItem('awoc-early') === '1';

// header: highlight this page, show Sign in / Sign out
export async function header() {
  $$('.links a').forEach(a => { if (a.getAttribute('href') === location.pathname.replace(/\.html$/, '').replace(/\/$/, '/')) a.setAttribute('aria-current', 'page'); });
  const btn = $('#authBtn');
  const menuBtn = $('#menuBtn'), links = $('.links');
  menuBtn?.addEventListener('click', () => { const o = links.classList.toggle('open'); menuBtn.setAttribute('aria-expanded', o); });
  if (!sb) { btn.textContent = 'Register'; btn.href = C.registerUrl; return null; }
  const { data: { session } } = await sb.auth.getSession();
  if (session) {
    const next = localStorage.getItem('awoc-next');
    if (next) { localStorage.removeItem('awoc-next'); if (next !== location.pathname) { location.replace(next); return new Promise(() => {}); } }
    btn.textContent = 'Sign out'; btn.href = '#';
    btn.addEventListener('click', async e => { e.preventDefault(); localStorage.removeItem('awoc-staff'); await sb.auth.signOut(); location.href = '/'; });
    // staff see an Admin link; the homepage reads the cached role to do the same
    const { data: st, error: stErr } = await sb.from('staff').select('role').eq('user_id', session.user.id).maybeSingle();
    // a stored session the server no longer accepts (revoked, deleted account): sign this browser out, so public pages work
    if (stErr && (stErr.code === 'PGRST301' || stErr.code === 'PGRST303' || /jwt|token/i.test(stErr.message || ''))) {
      localStorage.removeItem('awoc-staff'); await sb.auth.signOut({ scope: 'local' }); location.reload(); return new Promise(() => {});
    }
    if (st) {
      localStorage.setItem('awoc-staff', st.role);
      if (links && !$('a[href="/admin"]', links)) {
        const a = document.createElement('a'); a.href = '/admin'; a.textContent = 'Admin';
        if (location.pathname.startsWith('/admin')) a.setAttribute('aria-current', 'page');
        links.append(a);
      }
    } else localStorage.removeItem('awoc-staff');
  } else { localStorage.removeItem('awoc-staff'); btn.textContent = 'Sign in'; btn.href = '/login'; }
  return session;
}
