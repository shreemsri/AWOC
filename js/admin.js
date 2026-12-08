// /admin: review queue, publish, Unstop import, blocked links, disputes and the decision log.
// The database enforces every rule (roles, reasons, nobody reviews their own work); this page only presents it.
import { sb, configured, $, $$, esc, ist, short, say, call, header, allRows } from './app.js';

// the scoring formula, as in supabase/functions/_shared/rules.ts (the database recomputes it on every decision)
const CAT = { typo: ['Typo / minor docs', 2], docs: ['Substantial docs', 5], tests: ['Tests / CI', 6], bugfix: ['Bug fix', 10], feature: ['Feature', 15], major: ['Perf / security / refactor', 18], deps: ['Lockfiles only', 0] };
const DIFF = { easy: ['Easy ×1.0', 10], normal: ['Normal ×1.2', 12], hard: ['Hard ×1.5', 15] };
const bonus = l => l == null || l < 10 ? 0 : l < 50 ? 2 : l <= 200 ? 4 : 6;
const TIER = { 1: ['Under 1,000★ ×1.0', 100], 2: ['1,000–10,000★ ×1.1', 110], 3: ['Over 10,000★ ×1.2', 120] };
const scoreB = (cat, lines, diff, org) => cat === 'deps' ? 0 : Math.round((CAT[cat][1] + bonus(lines)) * DIFF[diff][1] * TIER[org][1] / 1000);
const OUTCOME = { approve: 'Approved', approve_hand_applied: 'Approved (hand-applied)', reject: 'Rejected', bad_faith: 'Bad faith', reopen: 'Reopened' };
const FLAG = { no_linked_issue: 'No linked issue', issue_not_labelled: 'Issue not labelled', tiny_diff: 'Tiny diff', many_prs_one_repo_day: 'Many PRs to one repo in a day', spam_label: 'Labelled spam or invalid by maintainers',
  similar_diff: 'Diff looks like another participant’s', applied_by_maintainer: 'Applied by maintainer', repo_is_a_fork: 'Repo is a fork', issue_claimed_by_someone_else: 'Issue was claimed by someone else', self_merged: 'Merged by the author themselves', reopened: 'Reopened after a dispute',
  possibly_reverted: 'A commit may have reverted it', reverted: 'Reverted' };
let me, staff = {}, lead = false;

const name = id => id ? (staff[id]?.name || 'a mentor') : 'Automatic';

/* ---------- review queue ---------- */
const opts = (map, sel) => Object.entries(map).map(([k, [t]]) => `<option value="${k}" ${k === String(sel) ? 'selected' : ''}>${t}</option>`).join('');
function card(c) {
  const flags = [...c.flags];
  return `<article class="card-r ${flags.length ? 'flagged' : ''}" data-id="${c.id}" data-user="${c.user_id}">
    <div class="row">${c.track === 'A' ? '<span class="chip">Sponsor track</span>' : ''}${c.source === 'sweep' ? '<span class="chip">Found automatically</span>' : ''}${flags.map(f => `<span class="chip warn">${esc(FLAG[f] || f)}</span>`).join('')}</div>
    <h3 style="margin-top:8px"><a href="${esc(c.url)}" target="_blank" rel="noopener">${esc(c.title || short(c.url))}</a></h3>
    <div class="facts-r">
      <span>${esc(c.repo)}</span><span>by <a href="https://github.com/${esc(c.participants?.github_login)}" target="_blank" rel="noopener">@${esc(c.participants?.github_login)}</a></span>
      ${c.track === 'B' ? `<span>${esc(c.orgs?.name || c.org_slug)} · ${(c.stars ?? 0).toLocaleString('en-IN')} ★ · ${c.org_level ? TIER[c.org_level][0].split(' ').pop() : '?'}</span>` : `<span>Issue: ${c.issue_url ? `<a href="${esc(c.issue_url)}" target="_blank" rel="noopener">${esc(c.issue_label || 'no label')}</a>` : 'none linked'}</span>`}
      <span>${c.lines_changed ?? '?'} lines changed (${c.meaningful_lines ?? '?'} counted) · ${c.files_changed ?? '?'} files</span>
      <span>Automatic score: ${c.track === 'A' ? (c.suggested_level === 2 ? 'Hard' : 'Easy') : `${esc(CAT[c.category]?.[0] || '?')} · ${esc(DIFF[c.difficulty]?.[0] || '?')}`} · ${c.suggested_points} pts</span>
      ${c.labels?.length ? `<span>Labels: ${esc(c.labels.join(', '))}</span>` : ''}
      ${c.issue_url ? `<span>Linked issue: <a href="${esc(c.issue_url)}" target="_blank" rel="noopener">${esc(short(c.issue_url))}</a></span>` : ''}
      <span>Opened ${ist(c.opened_at)} · ${c.hand_applied ? 'closed' : 'merged'} ${ist(c.merged_at)}</span>
      ${c.proof_url ? `<span>Proof: <a href="${esc(c.proof_url)}" target="_blank" rel="noopener">${esc(short(c.proof_url))}</a></span>` : ''}
      ${c.revert_seen && flags.includes('possibly_reverted') ? `<span>Possible revert: <a href="${esc(c.revert_seen)}" target="_blank" rel="noopener">${esc(short(c.revert_seen))}</a> (check it landed on the main branch)</span>` : ''}
    </div>
    <button class="btn btn-ghost btn-sm js-others" type="button">Their other contributions</button><ul class="contribs small js-others-list"></ul>
    ${c.user_id === me?.user_id ? '<p class="note warn">This is your own contribution, so another mentor will review it.</p>' : `<form class="decide">
      <select class="input" name="o" aria-label="Outcome">
        <option value="approve">Approve</option>${c.proof_url ? '<option value="approve_hand_applied">Approve as hand-applied</option>' : ''}
        <option value="reject">Reject · 0</option><option value="bad_faith">Bad faith · −5</option></select>
      ${c.track === 'B' ? `<select class="input" name="cat" aria-label="Type">${opts(CAT, c.category)}</select>
      <select class="input" name="diff" aria-label="Difficulty">${opts(DIFF, c.difficulty)}</select>
      <select class="input" name="tier" aria-label="Repo stars" title="Change only for a mirror: use the main repo's stars">${opts(TIER, c.org_level)}</select>
      <span class="small js-pts">${c.category && c.difficulty && c.org_level ? scoreB(c.category, c.meaningful_lines, c.difficulty, c.org_level) + ' points if approved' : ''}</span>` : ''}
      <textarea class="input" name="note" placeholder="Reason the participant can see (required to reject or mark bad faith)"></textarea>
      <div class="row"><button class="btn btn-sm" type="submit">Save decision</button><span class="small js-out"></span></div>
    </form>`}</article>`;
}
async function loadQueue() {
  const { data, error } = await allRows(() => sb.from('contributions')
    .select('*, participants(github_login,name), orgs(name), decisions(mentor_id,outcome,created_at)')
    .in('stage', ['awaiting_review', 'awaiting_second']).order('created_at').order('id'));
  if (error) return say($('#gate'), esc(error.message), 'err');
  let list = data;
  const assigned = me.assigned || [];
  if ($('#mineOnly').checked && assigned.length) list = list.filter(c => assigned.includes(c.org_slug) || assigned.includes(c.repo));
  list.sort((a, b) => (b.flags.length > 0 || b.stage === 'awaiting_second') - (a.flags.length > 0 || a.stage === 'awaiting_second'));
  $('#qCount').textContent = `(${data.length})`;
  $('#queue').innerHTML = list.length ? list.map(card).join('') : '<p class="small">The queue is empty.</p>';

  $$('#queue .js-others').forEach(b => b.addEventListener('click', async () => {
    const art = b.closest('article');
    const { data: o } = await sb.from('contributions').select('url,title,track,stage,points').eq('user_id', art.dataset.user).neq('id', art.dataset.id).order('created_at');
    art.querySelector('.js-others-list').innerHTML = o?.length ? o.map(x => `<li><a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.title || short(x.url))}</a> · ${esc(x.stage)}${x.points != null ? ' · ' + x.points + ' pts' : ''}</li>`).join('') : '<li>No other contributions.</li>';
  }));
  // the points shown update as a reviewer corrects the type, difficulty or repo stars
  $$('#queue form').forEach(f => f.addEventListener('change', () => {
    const c = data.find(x => x.id === Number(f.closest('article').dataset.id)), p = f.querySelector('.js-pts');
    if (p && f.cat) p.textContent = scoreB(f.cat.value, c.meaningful_lines, f.diff.value, Number(f.tier.value)) + ' points if approved';
  }));
  $$('#queue form').forEach(f => f.addEventListener('submit', async e => {
    e.preventDefault();
    const art = f.closest('article'), out = f.querySelector('.js-out');
    const { data: c, error } = await sb.rpc('decide', { cid: Number(art.dataset.id), o: f.o.value, cat: f.cat?.value || null, diff: f.diff?.value || null, note: f.note.value || null, tier: f.tier ? Number(f.tier.value) : null });
    if (error) { out.textContent = error.message; out.style.color = '#ff9b9b'; return; }
    out.style.color = ''; out.textContent = `Saved: ${c.stage.replace('_', ' ')}, ${c.points} points.`;
    setTimeout(loadQueue, 900);
  }));
}

/* ---------- everything scored, for reviewers to see ---------- */
async function loadScored() {
  const { data, error } = await sb.from('contributions')
    .select('url,title,category,meaningful_lines,difficulty,stars,stage,points,suggested_points,participants(github_login)')
    .not('stage', 'in', '(awaiting_review,awaiting_second)').order('decided_at', { ascending: false }).limit(200);
  if (error) return;
  $('#scored').innerHTML = data.length ? data.map(c => `<tr><td><a href="${esc(c.url)}" target="_blank" rel="noopener">${esc(c.title || short(c.url))}</a></td>
      <td>@${esc(c.participants?.github_login)}</td><td>${esc(CAT[c.category]?.[0] || '—')}</td><td class="num">${c.meaningful_lines ?? '—'}</td>
      <td>${esc(DIFF[c.difficulty]?.[0] || '—')}</td><td class="num">${(c.stars ?? 0).toLocaleString('en-IN')}</td><td>${esc(c.stage)}</td><td class="num">${c.points ?? ''}</td></tr>`).join('')
    : '<tr><td colspan="8" class="small">Nothing scored yet.</td></tr>';
}

/* ---------- publish ---------- */
async function loadPublish() {
  const [{ count }, { data: pub }] = await Promise.all([
    sb.from('contributions').select('id', { count: 'exact', head: true }).is('published_at', null).in('stage', ['approved', 'rejected', 'bad_faith']),
    sb.from('publishes').select('published_at,rows').order('published_at', { ascending: false }).limit(1),
  ]);
  $('#pubState').textContent = `${count ?? 0} decided contributions are waiting to be published.` + (pub?.length ? ` Last published ${ist(pub[0].published_at)}.` : ' Nothing published yet.');
  $('#pubBtn').disabled = !lead;
  if (!lead) say($('#pubOut'), 'Only a mentor lead or organiser can publish.', 'warn');
}
$('#pubBtn').addEventListener('click', async () => {
  if (!confirm('Publish the leaderboard for everyone and post it to Discord?')) return;
  $('#pubBtn').disabled = true;
  try { const r = await call('publish'); say($('#pubOut'), `Published: ${r.rows} leaderboard rows. Discord post: ${r.posted ? 'sent' : 'not sent (the #leaderboard webhook isn’t set up)'}.`, 'ok'); }
  catch (e) { say($('#pubOut'), esc(e.message), 'err'); }
  $('#pubBtn').disabled = false; loadPublish();
});

/* ---------- Unstop import ---------- */
async function loadImport() {
  const { count, error } = await sb.from('unstop_registrations').select('unstop_id', { count: 'exact', head: true });
  $('#regCount').textContent = error ? '' : `${count ?? 0} registrations imported so far.`;
  $('#csvBtn').disabled = !lead;
  if (!lead) say($('#csvOut'), 'Only a mentor lead or organiser can import.', 'warn');
}
// CSV parsing happens here in the browser, so the server function stays fast and gets only clean rows
export function parseCsv(text) {
  const rows = []; let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some(c => c.trim())) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell); if (row.some(c => c.trim())) rows.push(row);
  return rows;
}
export const guessColumn = (header, ...patterns) => { for (const re of patterns) { const i = header.findIndex(h => re.test(h.trim())); if (i >= 0) return i; } return -1; };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
let csv = null;
function csvRows() {
  const [iId, iEmail, iGithub, iName, iCollege] = ['#colId', '#colEmail', '#colGithub', '#colName', '#colCollege'].map(s => Number($(s).value));
  const good = [], bad = [];
  for (const r of csv.slice(1)) {
    const row = { unstop_id: (r[iId] ?? '').trim(), email: (r[iEmail] ?? '').trim().toLowerCase(), github: iGithub >= 0 ? (r[iGithub] ?? '').trim() || null : null,
      name: iName >= 0 ? (r[iName] ?? '').trim() || null : null, college: iCollege >= 0 ? (r[iCollege] ?? '').trim() || null : null,
      raw: Object.fromEntries(csv[0].map((h, k) => [h, r[k] ?? ''])) };
    (row.unstop_id && EMAIL.test(row.email) ? good : bad).push(row);
  }
  return { good, bad };
}
function preview() {
  const { good, bad } = csvRows();
  $('#csvSummary').textContent = `${good.length} rows ready to import` + (bad.length ? `, ${bad.length} skipped because the ID or email is missing or invalid.` : '.') + ' First 5 shown:';
  $('#csvRows').innerHTML = good.slice(0, 5).map(r => `<tr><td class="mono">${esc(r.unstop_id)}</td><td>${esc(r.email)}</td><td>${esc(r.github || '')}</td><td>${esc(r.name || '')}</td><td>${esc(r.college || '')}</td></tr>`).join('');
  if ($('#colGithub').value === '-1') say($('#csvOut'), 'No GitHub username column chosen: participants will be matched by email or typed ID only.', 'warn'); else say($('#csvOut'), '');
  $('#csvBtn').disabled = !lead || !good.length;
}
$('#csvRead').addEventListener('click', async () => {
  const file = $('#csvFile').files[0];
  if (!file) return say($('#csvOut'), 'Choose the CSV exported from Unstop first.', 'warn');
  csv = parseCsv((await file.text()).replace(/^\uFEFF/, ''));
  if (csv.length < 2) { $('#csvPreview').classList.add('hide'); return say($('#csvOut'), 'That file has no rows.', 'err'); }
  const h = csv[0];
  const guesses = {
    '#colId': guessColumn(h, /^(unstop|registration|reg\.?|participant|candidate|user)\s*(id|no\.?|number)$/i, /registration.*id/i, /^id$/i),
    '#colEmail': guessColumn(h, /^e-?mail/i, /e-?mail/i),
    '#colGithub': guessColumn(h, /github/i, /git\s*hub|gh\s*user/i),
    '#colName': guessColumn(h, /^(full\s*)?name$/i, /name/i),
    '#colCollege': guessColumn(h, /college|institute|university|organi[sz]ation/i),
  };
  for (const [sel, g] of Object.entries(guesses)) {
    $(sel).innerHTML = (['#colName', '#colCollege', '#colGithub'].includes(sel) ? `<option value="-1" ${g < 0 ? 'selected' : ''}>(none)</option>` : '') + h.map((x, i) => `<option value="${i}" ${i === g ? 'selected' : ''}>${esc(x)}</option>`).join('');
    $(sel).onchange = preview;
  }
  $('#csvPreview').classList.remove('hide'); preview();
});
$('#csvBtn').addEventListener('click', async () => {
  const { good } = csvRows();
  $('#csvBtn').disabled = true;
  try {
    // in batches, so a large export never hits the server's request size limit
    const t = { imported: 0, skipped: 0, newlyLinked: 0 };
    for (let i = 0; i < good.length; i += 1000) {
      say($('#csvOut'), `Importing rows ${i + 1}–${Math.min(i + 1000, good.length)} of ${good.length}…`);
      const r = await call('unstop-import', { rows: good.slice(i, i + 1000) });
      t.imported += r.imported; t.skipped += r.skipped; t.newlyLinked += r.newlyLinked;
    }
    const r = t;
    say($('#csvOut'), `Imported ${r.imported} registrations${r.skipped ? ` (${r.skipped} skipped)` : ''}; ${r.newlyLinked} participants verified.`, 'ok');
    $('#csvPreview').classList.add('hide'); loadImport(); loadLinks();
  } catch (e) { say($('#csvOut'), esc(e.message), 'err'); $('#csvBtn').disabled = false; }
});

/* ---------- blocked links ---------- */
async function loadLinks() {
  const { data } = await sb.from('link_conflicts')
    .select('*, claimant:participants!link_conflicts_user_id_fkey(github_login,email), holder:participants!link_conflicts_held_by_fkey(github_login,email)')
    .is('resolved_at', null).order('created_at');
  $('#conflicts').innerHTML = data?.length ? data.map(k => `<div class="card-r" data-id="${k.id}">
      <p><b>@${esc(k.claimant?.github_login)}</b> (${esc(k.claimant?.email)}) wants Unstop <span class="mono">${esc(k.unstop_id)}</span>${k.holder ? `, already linked to <b>@${esc(k.holder.github_login)}</b>` : ', which nobody holds'}.</p>
      <p class="small">${esc(k.reason)} · ${ist(k.created_at)}</p>
      <div class="row"><button class="btn btn-sm js-give" type="button" ${lead ? '' : 'disabled'}>Give it to @${esc(k.claimant?.github_login)}</button>
      <button class="btn btn-ghost btn-sm js-dismiss" type="button" ${lead ? '' : 'disabled'}>Dismiss</button><span class="small js-out"></span></div></div>`).join('')
    : '<p class="small">None.</p>';
  $$('#conflicts .js-give, #conflicts .js-dismiss').forEach(b => b.addEventListener('click', async () => {
    const box = b.closest('.card-r');
    const { error } = await sb.rpc('resolve_conflict', { conflict_id: Number(box.dataset.id), give: b.classList.contains('js-give') });
    if (error) box.querySelector('.js-out').textContent = error.message; else loadLinks();
  }));
  const { data: w } = await allRows(() => sb.from('participants').select('github_login,email,unstop_claimed,created_at').is('unstop_id', null).order('created_at').order('user_id'));
  $('#waiting').innerHTML = w?.length ? w.map(p => `<tr><td>@${esc(p.github_login)}</td><td>${esc(p.email)}</td><td class="mono">${esc(p.unstop_claimed || '—')}</td><td class="small">${ist(p.created_at)}</td></tr>`).join('') : '<tr><td colspan="4" class="small">Everyone is verified.</td></tr>';
}

/* ---------- disputes ---------- */
async function loadDisputes() {
  const { data } = await allRows(() => sb.from('disputes').select('*, participants(github_login), contributions(id,url,title,stage)').order('created_at', { ascending: false }).order('id'));
  $('#disputeList').innerHTML = data?.length ? data.map(d => `<div class="card-r" data-id="${d.id}" data-cid="${d.contributions?.id ?? ''}">
      <div class="row"><span class="chip ${d.status === 'open' ? 'warn' : ''}">${esc(d.status)}</span><b>@${esc(d.participants?.github_login)}</b><span class="small">${ist(d.created_at)}</span></div>
      ${d.contributions ? `<p class="small">About <a href="${esc(d.contributions.url)}" target="_blank" rel="noopener">${esc(d.contributions.title || short(d.contributions.url))}</a> (${esc(d.contributions.stage)})</p>` : ''}
      <p>${esc(d.message)}</p>${d.evidence ? `<p class="small">Evidence: ${esc(d.evidence)}</p>` : ''}
      ${d.status === 'open' ? `<textarea class="input" placeholder="Decision the participant will see"></textarea>
        <div class="row" style="margin-top:10px"><button class="btn btn-sm js-res" data-s="upheld" type="button">Uphold</button><button class="btn btn-ghost btn-sm js-res" data-s="declined" type="button">Decline</button>
        ${d.contributions && ['approved', 'rejected', 'bad_faith'].includes(d.contributions.stage) ? `<button class="btn btn-ghost btn-sm js-reopen" type="button" ${lead ? '' : 'disabled'}>Reopen the contribution for review</button>` : ''}<span class="small js-out"></span></div>`
        : `<p class="small">Decision: ${esc(d.resolution || '')}</p>`}</div>`).join('') : '<p class="small">No disputes.</p>';
  $$('#disputeList .js-res').forEach(b => b.addEventListener('click', async () => {
    const box = b.closest('.card-r'), text = box.querySelector('textarea').value.trim();
    if (!text) return box.querySelector('.js-out').textContent = 'Write the decision first.';
    const { error } = await sb.from('disputes').update({ status: b.dataset.s, resolution: text, resolved_by: me.user_id, resolved_at: new Date().toISOString() }).eq('id', box.dataset.id);
    if (error) box.querySelector('.js-out').textContent = error.message; else loadDisputes();
  }));
  $$('#disputeList .js-reopen').forEach(b => b.addEventListener('click', async () => {
    const box = b.closest('.card-r'), text = box.querySelector('textarea').value.trim();
    const { error } = await sb.rpc('reopen', { cid: Number(box.dataset.cid), note: text || 'Reopened after a dispute' });
    box.querySelector('.js-out').textContent = error ? error.message : 'Back in the review queue.';
    if (!error) { loadQueue(); loadLog(); }
  }));
}

/* ---------- decision log ---------- */
async function loadLog() {
  const { data } = await sb.from('decisions').select('*, contributions(url,title,track)').order('created_at', { ascending: false }).limit(200);
  $('#log').innerHTML = data?.length ? data.map(d => `<tr><td class="small">${ist(d.created_at)}</td><td>${esc(name(d.mentor_id))}</td>
      <td><a href="${esc(d.contributions?.url)}" target="_blank" rel="noopener">${esc(short(d.contributions?.url || ''))}</a></td>
      <td>${esc(OUTCOME[d.outcome] || d.outcome)}${d.level ? ' · L' + d.level : ''}</td><td class="num">${d.points ?? ''}</td><td class="small">${esc(d.note || '')}</td></tr>`).join('')
    : '<tr><td colspan="6" class="small">No decisions yet.</td></tr>';
}

/* ---------- system health ---------- */
const ago = t => { if (!t) return 'never'; const m = Math.round((Date.now() - Date.parse(t)) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
async function loadHealth() {
  const { data: h, error } = await sb.rpc('health');
  if (error || !h) { $('#healthGrid').innerHTML = `<p class="small">${esc(error?.message || 'No data')}</p>`; return; }
  const sweepOk = h.last_sweep && Date.now() - Date.parse(h.last_sweep) < 30 * 60e3;
  const errRecent = h.last_error_at && Date.now() - Date.parse(h.last_error_at) < 24 * 3600e3;
  const item = (label, value, state) => `<div class="hitem ${state}"><span class="small">${label}</span><b>${value}</b></div>`;
  $('#healthGrid').innerHTML = [
    item('Background job', sweepOk ? `Running · ${ago(h.last_sweep)}` : `Not running · last ${ago(h.last_sweep)}`, sweepOk ? 'ok' : 'bad'),
    item('Everyone checked for new PRs', ago(h.last_detect), ''),
    item('Last GitHub event', ago(h.last_webhook), ''),
    item('Leaderboard published', ago(h.last_publish), ''),
    item('GitHub budget left this hour', h.github_remaining ?? '—', h.github_remaining != null && h.github_remaining < 500 ? 'bad' : ''),
    item('Waiting for review', h.queue, ''),
    item('Signed-in participants', h.participants, ''),
    item('Last problem', errRecent ? `${ago(h.last_error_at)}: ${esc(h.last_error)}` : 'None in the last 24 h', errRecent ? 'bad' : 'ok'),
  ].join('');
  $('#healthWhen').textContent = 'Updated ' + new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
}

/* ---------- start ---------- */
async function main() {
  const session = await header();
  if (!configured || !session) { location.replace('/login'); return; }
  const { data: mine } = await sb.from('staff').select('*').eq('user_id', session.user.id).maybeSingle();
  if (!mine) { $('#who').textContent = 'This page is for mentors and organisers.'; say($('#gate'), 'Roles are set by the organisers in the database. If you’re a mentor, ask the mentor coordinator to add you.', 'warn'); return; }
  me = mine; lead = me.role !== 'mentor';
  const { data: all } = await sb.from('staff').select('user_id,name,role');
  for (const s of all || []) staff[s.user_id] = s;
  $('#who').textContent = `Signed in as ${me.name || 'staff'} · ${me.role === 'mentor' ? 'Mentor' : me.role === 'lead' ? 'Mentor lead' : 'Organiser'}.`;
  $('#tools').classList.remove('hide');
  $('#mineOnly').checked = (me.assigned || []).length > 0;
  $('#mineOnly').addEventListener('change', loadQueue);
  $$('.tabs button').forEach(b => b.addEventListener('click', () => {
    $$('.tabs button').forEach(x => x.setAttribute('aria-selected', x === b));
    $$('[data-panel]').forEach(p => p.classList.toggle('hide', p.dataset.panel !== b.dataset.p));
  }));
  loadHealth(); setInterval(loadHealth, 60e3);
  loadQueue(); loadScored(); loadPublish(); loadImport(); loadLinks(); loadDisputes(); loadLog();
}
main();
