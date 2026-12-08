// /leaderboard: the published GSoC leaderboard (and a sponsor track's, once one exists). Public read; published Mon and Thu at 20:00 IST.
import { sb, configured, $, $$, esc, ist, header, allRows } from './app.js';

await header();
const rows = $('#rows'), when = $('#when');
let data = { A: [], B: [] };

function show(t) {
  $$('.tabs button').forEach(b => b.setAttribute('aria-selected', b.dataset.t === t));
  const list = data[t];
  rows.innerHTML = list.length ? list.map(r => `<tr>
      <td><span class="rank">${r.rank}</span></td>
      <td><a href="https://github.com/${esc(r.login)}" target="_blank" rel="noopener">${r.avatar_url ? `<img src="${esc(r.avatar_url)}&s=56" alt="" loading="lazy">` : ''}${esc(r.name || r.login)}</a> <span class="small">@${esc(r.login)}</span>${r.verified === false ? ' <span class="chip warn unverified" title="Unstop registration not confirmed yet">Unverified</span>' : ''}</td>
      <td class="num">${r.approved}</td><td class="num"><b>${r.points}</b></td></tr>`).join('')
    : `<tr><td colspan="4" class="small">${configured ? 'No approved contributions published yet. The first standings come out on Monday 1 Feb at 8 PM IST.' : 'The leaderboard goes live during the coding period, 1–28 Feb 2027.'}</td></tr>`;
  history.replaceState(null, '', t === 'A' ? '#sponsor' : location.pathname);
}
$$('.tabs button').forEach(b => b.addEventListener('click', () => show(b.dataset.t)));

if (configured) {
  const [{ data: lb, error }, { data: pub }] = await Promise.all([
    allRows(() => sb.from('leaderboard').select('*').order('track').order('rank').order('user_id')),
    sb.from('publishes').select('published_at').order('published_at', { ascending: false }).limit(1),
  ]);
  if (error) when.textContent = 'Couldn’t load the leaderboard: ' + error.message;
  else {
    for (const r of lb) data[r.track].push(r);
    $('#tabs').classList.toggle('hide', !data.A.length);   // a second tab only once a sponsor track has standings
    when.textContent = pub?.length ? `Last updated ${ist(pub[0].published_at)}.` : '';
  }
}
show(location.hash === '#sponsor' && data.A.length ? 'A' : 'B');
