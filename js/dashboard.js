// /dashboard: account links, contribution submission, contributions with their score and stage, reminders and disputes.
import { sb, configured, $, $$, esc, ist, short, say, call, header, T, C } from './app.js';

const STEPS = ['Found', 'Scored', 'Counting', 'Decided', 'Published'];
const STAGE_TEXT = { awaiting_review: 'Being checked', awaiting_second: 'With a reviewer', approved: 'Approved', rejected: 'Rejected', bad_faith: 'Marked bad faith' };
const CATEGORY = { typo: 'Typo / minor docs', docs: 'Substantial docs', tests: 'Tests / CI', bugfix: 'Bug fix', feature: 'Feature', major: 'Perf / security / refactor', deps: 'Lockfiles only' };
const FLAGGED = { self_merged: 'you merged it yourself', applied_by_maintainer: 'applied by hand', repo_is_a_fork: 'the repo is a fork', spam_label: 'labelled spam or invalid',
  many_prs_one_repo_day: 'many PRs to one repo in a day', similar_diff: 'matches another participant’s change', possibly_reverted: 'a commit may have reverted it', reopened: 'it was reopened after a dispute' };
let me = null;

function renderAccount(res) {
  const p = me = res.participant;
  $('#hello').innerHTML = `Signed in as <b>@${esc(p.github_login)}</b>.`;
  $('#acGithub').innerHTML = `<a href="https://github.com/${esc(p.github_login)}" target="_blank" rel="noopener">@${esc(p.github_login)}</a>`;

  if (p.unstop_id) {
    $('#acUnstop').innerHTML = `<span class="mono">${esc(p.unstop_id)}</span>`;
    $('#acUnstopChip').innerHTML = '<span class="chip ok">Verified</span>';
    $('#unstopForm').classList.add('hide');
  } else if (p.unstop_claimed && !res.conflictPending) {
    $('#acUnstop').innerHTML = `<span class="mono">${esc(p.unstop_claimed)}</span> · confirmed at the organisers’ next Unstop import`;
    $('#acUnstopChip').innerHTML = '<span class="chip warn">Unverified</span>';
    $('#unstopForm').classList.add('hide');
  } else {
    $('#acUnstop').textContent = res.conflictPending ? 'Sent to the organisers to check' : 'Waiting for your Unstop registration to appear';
    $('#acUnstopChip').innerHTML = `<span class="chip warn">${res.conflictPending ? 'With organisers' : 'Not linked'}</span>`;
    $('#unstopForm').classList.toggle('hide', !!res.conflictPending);
  }
  say($('#topMsg'), res.message ? esc(res.message) : '', 'warn');

  $('#acGitlab').innerHTML = p.gitlab_id ? `<span class="chip ok">@${esc(p.gitlab_login || p.gitlab_id)}</span>` : '<button class="btn btn-ghost btn-sm" id="linkGitlab" type="button">Link GitLab</button>';
  $('#linkGitlab')?.addEventListener('click', () => sb.auth.linkIdentity({ provider: 'gitlab', options: { redirectTo: location.href } }));

  const join = C.discordUrl && C.discordUrl !== '#' ? ` <a href="${esc(C.discordUrl)}" target="_blank" rel="noopener">Join the server</a>.` : '';
  if (!p.discord_id) {
    $('#acDiscord').innerHTML = '<button class="btn btn-ghost btn-sm" id="linkDiscord" type="button">Link Discord</button>';
    $('#linkDiscord').addEventListener('click', () => sb.auth.linkIdentity({ provider: 'discord', options: { redirectTo: location.href } }));
  } else if (p.discord_synced) {
    $('#acDiscord').innerHTML = '<span class="chip ok">Roles given</span>';
  } else {
    $('#acDiscord').innerHTML = '<button class="btn btn-ghost btn-sm" id="syncDiscord" type="button">Sync roles</button>';
    $('#acDiscordNote').innerHTML = esc(res.discordNote || 'Linked. Press Sync roles after joining the server.') + join;
    $('#syncDiscord').addEventListener('click', async () => renderAccount(await call('link-account')));
  }

  const canScore = !!(p.unstop_id || p.unstop_claimed);
  $('#submitBtn').disabled = !canScore || Date.now() > T('mergeBy');
  if (!canScore) say($('#submitMsg'), 'Add your Unstop registration ID above first: only registered participants score.', 'warn');
  else if (Date.now() > T('mergeBy')) say($('#submitMsg'), 'Submissions closed with the merge deadline on 3 Mar 2027.', 'warn');
  else say($('#submitMsg'), '');
}

function checksHtml(checks) {
  return checks.map(c => `<li><i class="${c.ok === true ? 'y' : c.ok === false ? 'n' : 'i'}">${c.ok === true ? '✓' : c.ok === false ? '✗' : 'i'}</i>
    <span><b>${esc(c.label)}</b><br><span class="small">${esc(c.detail)}</span></span></li>`).join('');
}

async function loadContributions() {
  const { data, error } = await sb.from('contributions')
    .select('id,track,url,title,repo,stage,points,suggested_points,hand_applied,source,published_at,created_at,merged_at,category,difficulty,meaningful_lines,stars,org_level,flags,decisions(outcome,note,created_at,mentor_id)')
    .order('created_at', { ascending: false });
  if (error) return say($('#topMsg'), esc(error.message), 'err');
  const list = $('#contribs');
  // only the first 3 approved typo/minor-docs contributions (by merge time) count on the leaderboard
  const capped = new Set(data.filter(c => c.stage === 'approved' && c.category === 'typo')
    .sort((a, b) => (a.merged_at || '').localeCompare(b.merged_at || '') || a.id - b.id).slice(3).map(c => c.id));
  if (!data.length) { list.innerHTML = '<li class="small">Nothing yet. Merged PRs to eligible GSoC orgs appear here on their own within about an hour, already scored: from GitHub, and from gitlab.com once you link GitLab.</li>'; }
  else list.innerHTML = data.map(c => {
    const decided = ['approved', 'rejected', 'bad_faith'].includes(c.stage);
    const at = c.published_at ? 4 : decided ? 3 : 2;
    const how = c.category ? `${esc(CATEGORY[c.category] || c.category)} · ${c.meaningful_lines ?? '?'} lines · ${c.difficulty === 'easy' ? 'easy issue ×1.0' : c.difficulty === 'hard' ? 'hard issue ×1.5' : 'issue ×1.2'} · ${(c.stars ?? 0).toLocaleString('en-IN')} ★${c.org_level ? ' ×' + ['1.0', '1.1', '1.2'][c.org_level - 1] : ''}` : '';
    const waits = !decided && c.flags?.length ? `<span class="small">A reviewer will check it: ${esc(c.flags.map(f => FLAGGED[f] || f).join(', '))}.</span>` : '';
    const steps = STEPS.map((s, i) => `<span class="${i < at ? 'done' : i === at ? 'now' : ''}">${s}</span>`).join('');
    const last = (c.decisions || []).sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
    const pts = decided ? `<b>${c.points > 0 ? '+' : ''}${c.points}</b> points${capped.has(c.id) ? ' (doesn’t count: only your first 3 typo fixes do)' : ''}` : `<b>${c.suggested_points ?? '–'}</b> points once it counts`;
    const why = last && ['reject', 'bad_faith'].includes(last.outcome) && last.note ? `<span class="small">${last.mentor_id ? 'Mentor’s reason' : 'Reason'}: ${esc(last.note)}</span>` : '';
    return `<li><span class="row">${c.track === 'A' ? '<span class="chip">Sponsor track</span>' : ''}<a href="${esc(c.url)}" target="_blank" rel="noopener">${esc(c.title || short(c.url))}</a>
      ${c.hand_applied ? '<span class="chip">Applied by maintainer</span>' : ''}${c.source === 'sweep' ? '<span class="chip">Found automatically</span>' : ''}</span>
      <span class="small">${esc(c.repo)} · ${esc(STAGE_TEXT[c.stage])} · ${pts}</span>${how ? `<span class="small">${how}</span>` : ''}
      <span class="stages" aria-label="Stage">${steps}</span>${waits}${why}</li>`;
  }).join('');
  $('#dContrib').innerHTML = '<option value="">Not about one contribution</option>' + data.map(c => `<option value="${c.id}">${esc(short(c.url))}</option>`).join('');
}

async function loadNotices() {
  const { data } = await sb.from('notices').select('*').eq('dismissed', false).order('created_at', { ascending: false });
  $('#noticesBox').classList.toggle('hide', !data?.length);
  $('#notices').innerHTML = (data || []).map(n => `<li data-id="${n.id}"><span>${esc(n.message)} <a href="${esc(n.url)}" target="_blank" rel="noopener">${esc(short(n.url))}</a></span>
    <span class="row"><button class="btn btn-sm js-use" data-url="${esc(n.url)}" type="button">Submit it</button><button class="btn btn-ghost btn-sm js-dismiss" type="button">Dismiss</button></span></li>`).join('');
  $$('.js-use').forEach(b => b.addEventListener('click', () => { $('#prUrl').value = b.dataset.url; $('#prUrl').focus(); $('#prUrl').scrollIntoView({ block: 'center' }); }));
  $$('.js-dismiss').forEach(b => b.addEventListener('click', async () => {
    const li = b.closest('li'); await sb.from('notices').update({ dismissed: true }).eq('id', li.dataset.id); li.remove();
  }));
}

async function loadDisputes() {
  const open = Date.now() <= T('disputesClose');
  $('#disputeForm').classList.toggle('hide', !open);
  if (!open) say($('#dOut'), 'The dispute window closed on 3 Mar 2027.', 'warn');
  const { data } = await sb.from('disputes').select('*').order('created_at', { ascending: false });
  $('#disputes').innerHTML = (data || []).map(d => `<li><span class="row"><span class="chip ${d.status === 'open' ? 'warn' : d.status === 'upheld' ? 'ok' : 'err'}">${esc(d.status)}</span><span class="small">${ist(d.created_at)}</span></span>
    <span>${esc(d.message)}</span>${d.resolution ? `<span class="small">Organisers: ${esc(d.resolution)}</span>` : ''}</li>`).join('');
}

async function main() {
  const session = await header();
  if (!configured || !session) { location.replace('/login'); return; }
  try { renderAccount(await call('link-account', session.provider_token ? { provider_token: session.provider_token } : {})); }
  catch (e) { say($('#topMsg'), esc(e.message), 'err'); $('#hello').textContent = 'We couldn’t load your account.'; return; }

  $('#unstopForm').addEventListener('submit', async e => {
    e.preventDefault();
    try { renderAccount(await call('link-account', { unstop_id: $('#unstopId').value.trim() })); }
    catch (err) { say($('#topMsg'), esc(err.message), 'err'); }
  });

  $('#handApplied').addEventListener('change', e => { $('#proofField').classList.toggle('hide', !e.target.checked); $('#proofUrl').required = e.target.checked; });
  $('#submitForm').addEventListener('submit', async e => {
    e.preventDefault();
    const b = $('#submitBtn'); b.disabled = true; $('#checks').innerHTML = ''; say($('#submitMsg'), 'Checking…');
    try {
      const r = await call('submit-track-b', { url: $('#prUrl').value, hand_applied: $('#handApplied').checked, proof_url: $('#proofUrl').value });
      $('#checks').innerHTML = checksHtml(r.checks);
      if (r.ok) { say($('#submitMsg'), 'Submitted and scored. It counts 24 hours after merging if nothing needs a reviewer.', 'ok'); $('#submitForm').reset(); $('#proofField').classList.add('hide'); loadContributions(); loadNotices(); }
      else say($('#submitMsg'), 'Not submitted: fix the items marked ✗.', 'err');
    } catch (err) { say($('#submitMsg'), esc(err.message), 'err'); }
    b.disabled = !(me.unstop_id || me.unstop_claimed) || Date.now() > T('mergeBy');
  });

  $('#disputeForm').addEventListener('submit', async e => {
    e.preventDefault();
    const { error } = await sb.from('disputes').insert({ contribution_id: $('#dContrib').value ? Number($('#dContrib').value) : null,
      message: $('#dText').value.trim(), evidence: $('#dEvidence').value.trim() || null });
    if (error) return say($('#dOut'), esc(error.message), 'err');
    say($('#dOut'), 'Sent. Reviewers will check it against the decision log.', 'ok'); e.target.reset(); loadDisputes();
  });

  loadContributions(); loadNotices(); loadDisputes();
}
main();
