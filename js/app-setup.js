// GitHub App setup for an acm-abes owner, using GitHub's App Manifest flow:
// the button sends the App's settings to GitHub, GitHub creates the App and returns here with a one-time code,
// and the tech team turns that code into the App's keys (server side) within the hour.
// Keep this manifest in step with github-app/manifest.json.
(function () {
  const ORG = 'acm-abes';
  const SITE = 'https://awoc-site.vercel.app';
  const manifest = {
    name: 'AWoC 2027 Tracker',
    url: SITE,
    description: 'Tracks ABES Winter of Code 2027 sponsor-track pull requests and runs the /assign bot.',
    hook_attributes: { url: 'https://ydtivlzcqzmwyehunyly.supabase.co/functions/v1/github-webhook', active: true },
    redirect_url: SITE + '/app-setup',
    setup_url: SITE + '/app-setup?installed=1',
    public: false,
    default_permissions: { metadata: 'read', pull_requests: 'read', issues: 'write' },
    default_events: ['issue_comment', 'pull_request', 'issues'],
  };
  const $ = (s) => document.querySelector(s);
  const show = (id) => ['stepCreate', 'stepCode', 'stepDone'].forEach((s) => $('#' + s).classList.toggle('hide', s !== id));
  const q = new URLSearchParams(location.search);

  if (q.get('installed') || q.get('installation_id')) { show('stepDone'); return; }

  const code = q.get('code');
  if (code) {
    show('stepCode');
    $('#code').textContent = code;
    let expected = null;
    try { expected = sessionStorage.getItem('awocAppState'); } catch (e) {}
    if (!expected || expected !== q.get('state')) $('#stateWarn').classList.remove('hide');
    $('#copyBtn').addEventListener('click', () => {
      navigator.clipboard.writeText(code).then(() => { $('#copyBtn').textContent = 'Copied'; }, () => {});
    });
    history.replaceState(null, '', location.pathname);   // keep the code out of the browser history
    return;
  }

  // step 1: random state guards against someone else's code being passed off as ours
  const state = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  try { sessionStorage.setItem('awocAppState', state); } catch (e) {}
  $('#manifest').value = JSON.stringify(manifest);
  $('#createForm').action = `https://github.com/organizations/${ORG}/settings/apps/new?state=${state}`;
})();
