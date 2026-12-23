/* ------------------------------------------------------------------
   "Ask AWoC" help bot: a button in the corner and a small chat panel.
   Answers come from supabase/functions/ask (Google Gemini, reading the live website).
   Shown only when window.AWOC.askBot is true. Everything the bot says is escaped before it is shown;
   only links to a short list of trusted sites become clickable.
   ------------------------------------------------------------------ */
(function () {
  const C = window.AWOC || {};
  if (!C.askBot || !C.supabaseUrl || window.__awocAsk) return;
  window.__awocAsk = true;

  const URL_ = C.supabaseUrl.replace(/\/$/, '') + '/functions/v1/ask';
  const MAX = 500, KEEP = 8;
  const SAFE = /^(?:[a-z0-9-]+\.)*(awoc-site\.vercel\.app|acm\.org|withgoogle\.com|linuxfoundation\.org|github\.com|gitlab\.com|git-scm\.com|unstop\.com)$/i;
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  // a small, safe subset of markdown: paragraphs, "- " lists, **bold**, and links to trusted sites
  const safeUrl = u => { try { const x = new URL(u.replace(/&amp;/g, '&')); return /^https?:$/.test(x.protocol) && SAFE.test(x.hostname); } catch (_) { return false; } };
  const link = (href, label) => `<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  function render(text) {
    const inline = s => {
      const parts = [];   // [label](url) links are swapped out first so the bare-URL pass doesn't touch them
      let h = esc(String(s).replace(/\u0000/g, '')).replace(/\[([^\]\n]{1,120})\]\((https?:\/\/[^\s<>"()]+)\)/g, (m, label, url) =>
        safeUrl(url) ? (parts.push(link(url, label)), `\u0000${parts.length - 1}\u0000`) : `${label} (${url})`);
      h = h.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
        .replace(/https?:\/\/[^\s<>"')\]\u0000]+/g, u => {
          const clean = u.replace(/[.,;:!?]+$/, ''), tail = u.slice(clean.length);
          return safeUrl(clean) ? link(clean, clean) + tail : u;
        });
      return h.replace(/\u0000(\d+)\u0000/g, (m, i) => parts[+i]);
    };
    const out = []; let list = null;
    for (const line of String(text).split(/\n/)) {
      const t = line.trim();
      const li = t.match(/^[-*•]\s+(.*)$/);
      if (li) { if (!list) { list = []; } list.push(`<li>${inline(li[1])}</li>`); continue; }
      if (list) { out.push(`<ul>${list.join('')}</ul>`); list = null; }
      if (t) out.push(`<p>${inline(t)}</p>`);
    }
    if (list) out.push(`<ul>${list.join('')}</ul>`);
    return out.join('');
  }

  const css = document.createElement('link');
  css.rel = 'stylesheet'; css.href = '/css/ask.css';
  document.head.appendChild(css);

  const btn = document.createElement('button');
  btn.className = 'ask-btn'; btn.type = 'button';
  btn.setAttribute('aria-haspopup', 'dialog'); btn.setAttribute('aria-expanded', 'false');
  btn.innerHTML = '<i aria-hidden="true"></i>Ask AWoC';

  const panel = document.createElement('section');
  panel.className = 'ask-panel'; panel.hidden = true;
  panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', 'Ask AWoC help bot');
  panel.innerHTML = `
    <div class="ask-head"><div><b>Ask AWoC</b><span>AI help bot · answers from the rulebook</span></div>
      <button class="ask-x" type="button" aria-label="Close">×</button></div>
    <div class="ask-log" aria-live="polite"></div>
    <p class="ask-note">AI answers can be wrong: the <a href="/rules" style="color:inherit">rulebook</a> is final. Questions go to Google's Gemini, which may use them to improve its AI, so don't share personal details.</p>
    <form class="ask-form"><label class="sr-only" for="askQ" style="position:absolute;left:-9999px">Your question</label>
      <textarea id="askQ" rows="1" maxlength="${MAX}" placeholder="Ask about AWoC, GSoC, LFX…" required></textarea>
      <button type="submit">Send</button></form>`;
  document.body.append(btn, panel);

  const log = panel.querySelector('.ask-log'), form = panel.querySelector('form'), q = panel.querySelector('textarea'), send = form.querySelector('button');
  let turns = [];
  try { turns = JSON.parse(sessionStorage.getItem('awoc-ask') || '[]').filter(t => t && (t.role === 'user' || t.role === 'assistant') && typeof t.text === 'string').slice(-KEEP); } catch (_) {}

  function add(role, text, cls = '') {
    const d = document.createElement('div');
    d.className = `ask-msg ${role === 'user' ? 'me' : 'bot'} ${cls}`.trim();
    if (role === 'user') d.textContent = text; else d.innerHTML = render(text);
    log.appendChild(d); log.scrollTop = log.scrollHeight;
    return d;
  }
  add('assistant', "Hi! I can answer questions about ACM Winter of Code: who can take part, what counts, scoring, dates and disputes. I can also help with GSoC, LFX and getting started in open source.");
  for (const t of turns) add(t.role, t.text);

  function open(v) {
    panel.hidden = !v; btn.hidden = v; btn.setAttribute('aria-expanded', String(v));
    if (v) q.focus(); else btn.focus();
  }
  btn.addEventListener('click', () => open(true));
  panel.querySelector('.ask-x').addEventListener('click', () => open(false));
  panel.addEventListener('keydown', e => { if (e.key === 'Escape') open(false); });
  q.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); } });
  q.addEventListener('input', () => { q.style.height = 'auto'; q.style.height = Math.min(q.scrollHeight, 120) + 'px'; });

  form.addEventListener('submit', async e => {
    e.preventDefault();
    const text = q.value.trim().slice(0, MAX);
    if (!text || send.disabled) return;
    q.value = ''; q.style.height = '';
    add('user', text);
    turns.push({ role: 'user', text }); turns = turns.slice(-KEEP);
    send.disabled = true;
    const wait = add('assistant', 'Thinking…', 'wait');
    let reply, failed = false;
    try {
      const r = await fetch(URL_, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: turns }) });
      const j = await r.json().catch(() => ({}));
      if (r.ok && typeof j.answer === 'string') reply = j.answer;
      else { reply = j.error || 'Something went wrong. Please try again in a moment.'; failed = true; }
    } catch (_) { reply = 'Couldn’t reach the help bot. Check your connection and try again.'; failed = true; }
    wait.remove();
    add('assistant', reply, failed ? 'err' : '');
    if (failed) turns.pop(); else turns.push({ role: 'assistant', text: reply });
    turns = turns.slice(-KEEP);
    try { sessionStorage.setItem('awoc-ask', JSON.stringify(turns)); } catch (_) {}
    send.disabled = false; q.focus();
  });
})();
