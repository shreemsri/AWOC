# AWoC 2027 tracking system: setup

The tracking system from the plan: GitHub sign-in, Unstop linking, Track A webhook and `/assign` bot, Track B checks, the sweep, mentor review and the leaderboard. All the code is in this repo. The site works without it: until the placeholders below are filled in, `/login` says sign-in opens on 25 Jan and `/leaderboard` says it goes live in February.

**Owner:** Discord/tooling owner. **Deadline:** working end to end for the dry run, 16–24 Jan 2027.

## What's where

| Part | Files |
| --- | --- |
| Pages | `login.html`, `dashboard.html`, `leaderboard.html`, `admin.html`, `rules.html`, `orgs.html` with `js/*.js` and `css/app.css` |
| Database: tables, security rules, scoring, review actions | `supabase/migrations/` (apply all with `supabase db push`) |
| Eligible GSoC orgs (253, from Google's official lists) | `supabase/seed/orgs.sql`, `data/orgs.json`, rebuilt by `scripts/build_orgs.py` |
| Server functions | `supabase/functions/`: `link-account`, `submit-track-b`, `github-webhook`, `daily-sweep`, `unstop-import`, `publish` |
| GitHub App definition | `github-app/manifest.json` |

## Setup, in order

1. **Supabase project.** Create one (the free tier is enough). Install the CLI, then from this folder:
   ```
   supabase link --project-ref <project-ref>
   supabase db push
   psql "<connection string>" -f supabase/seed/orgs.sql
   ```
   Put the project URL and anon key in `js/config.js` (`supabaseUrl`, `supabaseAnonKey`). The anon key is meant to be public.

2. **GitHub sign-in.** Turn **off** the Email provider (Authentication → Sign In / Providers → Email): the site signs in with GitHub only. On GitHub, create an OAuth App with the callback `https://<project-ref>.supabase.co/auth/v1/callback`. In Supabase: Authentication → Providers → GitHub, paste its client ID and secret. Under Authentication → URL Configuration, set the site URL to `https://awoc-site.vercel.app` and add `https://awoc-site.vercel.app/dashboard` to the redirect URLs.

3. **GitLab and Discord linking.** Create a gitlab.com application (scope `read_user`) and a Discord application (OAuth2), both with the same Supabase callback, and enable both providers. Turn on **Allow manual linking** (Authentication → Settings) so participants can add them to their GitHub account.

4. **GitHub App** for Track A and `/assign`. An owner of acm-abes opens `https://awoc-site.vercel.app/app-setup`, presses the button and then **Create**, sends the one-time code it shows to the tooling owner, and installs the App on the Track A repos. The tooling owner turns the code into the App's keys within the hour (`POST /app-manifests/<code>/conversions`) and stores `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` and `GITHUB_WEBHOOK_SECRET` with `supabase secrets set`. Only installations by accounts in `GITHUB_ALLOWED_OWNERS` (default `acm-abes`) add tracked repos. They're added to the tracked list automatically. Install it on sponsor repos when a sponsor signs, then mark those as sponsor repos:
   `update tracked_repos set kind = 'sponsor', sponsor = '<name>' where full_name = 'owner/repo';`

5. **Server settings and functions.**
   ```
   cp supabase/functions/.env.example supabase/functions/.env   # fill it in; never commit it
   supabase secrets set --env-file supabase/functions/.env
   supabase functions deploy
   ```

6. **The sweep (done).** `supabase db push` schedules it every 10 minutes (migration `20261208000100_schedule.sql`); it reads its secret from Vault (`awoc_cron_secret`, the same value as `CRON_SECRET`). Each run frees expired `/assign` claims and finds participants' merged Track B PRs automatically (25 participants per GitHub request, 1 point each, measured; about 2,400 an hour). If GitHub times out on a batch, it is split and retried down to one person; anyone who still times out alone is skipped until the next pass, so one heavy account never blocks the rest. Once an hour it catches missed Track A merges, refreshes flags and approves clean contributions; at 23:00 IST it publishes the leaderboard. Every run stops after 100 seconds, inside Supabase's limit.

7. **Staff roles.** Invite each mentor or organiser by GitHub username, before or after they sign in; they get the role on their next sign-in at `/login#admin`:
   `insert into staff_invites (login, role, name) values ('github-username', 'mentor', 'Name');`
   (lower-case username; role `mentor`, `lead` or `organiser`). For someone who has already signed in, `supabase/seed/staff.sql` sets the role straight away.
   Invites are matched on the GitHub account Supabase receives from GitHub at sign-in, never on profile fields a user can edit.

8. **Issues.** Label every Track A issue `easy` or `hard`. The bot ignores `/assign` on unlabelled issues.

9. **Dry run (16–24 Jan).** Use club members on throwaway repos, and test every path: sign-in, Unstop matching, `/assign`, a Track B submission, a hand-applied change, a mentor decision, an L3 second approval, a publish, a dispute and a reopen.

## Automation and stability (all free)

| What | How |
| --- | --- |
| Track B detection | Every participant's merged February PRs to eligible orgs are found within about an hour and run through the same checks as a manual submission. Manual submission remains for hand-applied changes. |
| Approval | Clean contributions (merged, no warning flags, not L3, not hand-applied, not in the random 10% spot-check) are approved at their suggested level 24 hours after merging and logged as “Automatic”. Everything else waits for a mentor. |
| Publishing | Every night at 23:00 IST from 1 Feb to 7 Mar, with a Discord post. The Publish button still works. |
| Unstop | Participants can type their ID and appear as unverified. Import the Unstop CSV on `/admin` about once a week and once before results; the page previews the rows and lets you pick columns. After 7 Mar only verified participants are ranked. |
| Health | `/admin` shows when the job last ran, GitHub budget, queue size and the last error. |
| Alerts, backups, no pausing | `.github/workflows/backup.yml` runs daily: a health check (GitHub emails you if it fails), which also keeps the free project awake, and an encrypted 14-day backup once the `SUPABASE_DB_URL` and `BACKUP_PASSPHRASE` repository secrets are added. |
| Webhook | Answers GitHub at once and works in the background; the hourly Track A catch-up covers anything missed. |
| Reverts | Until 7 Mar, every merged GitHub contribution is re-checked for reverts, oldest-checked first, using GitHub's REST timeline (GraphQL leaves out the cross-references). Usually 1 request each; at most 40 a run (about 240 an hour), and it pauses if fewer than 1,000 requests are left that hour. A merged revert PR in the same repo, or a revert commit that GitHub shows on the PR's base branch, sets it to 0 with the link as the reason; a revert commit that may not have landed sends it back to a mentor. A mentor's later decision on the same revert sticks. gitlab.com merge requests aren't checked. |
| Own work | Staff can't decide, reopen or settle disputes and Unstop links about their own contributions or accounts (enforced in the database). |
| Abuse limits | 30 Track B checks per person per hour (each spends shared GitHub budget), at most 5 open disputes per person, dispute evidence up to 2,000 characters. |
| Restoring a backup | Backups hold data only. Create a project, `supabase link` and `supabase db push`, then `gpg --decrypt <file> \| gunzip \| psql -v ON_ERROR_STOP=1 --single-transaction "<connection string>"`. |

## Placeholders still to fill

| Placeholder | Where | Why it's empty | Who |
| --- | --- | --- | --- |
| `supabaseUrl`, `supabaseAnonKey` | `js/config.js` | No Supabase project exists yet | Tooling owner |
| GitHub, GitLab and Discord OAuth apps | Supabase dashboard | Need the club's accounts and the project's callback URL | Tooling owner |
| GitHub App ID, private key, webhook secret; webhook URL | `supabase/functions/.env`, `github-app/manifest.json` | The App must be registered under the club's GitHub organisation | Tooling owner |
| `GITHUB_TOKEN`, `GITLAB_TOKEN`, `CRON_SECRET` | `supabase/functions/.env` | Tokens belong to a club account, not a person | Tooling owner |
| Discord bot token, server ID, role IDs, #leaderboard webhook | `supabase/functions/.env` | The Discord server and its roles aren't set up yet | Tooling owner |
| Mentors and organisers | `supabase/seed/staff.sql` | Mentor recruitment is still under way | Mentor coordinator |
| 35 orgs marked "Being confirmed" | `data/orgs-overrides.json`, then `python3 scripts/build_orgs.py` | Their code isn't on github.com or gitlab.com (GNOME, KDE, Python, Debian, …), so the GitHub or GitLab owners that count must be chosen by hand. Final list before 1 Feb. | Mentor coordinator |
| `GITHUB_TOKEN` (until the GitHub App exists) | `supabase/functions/.env` | Track B checks and detection need an authenticated GitHub token; the App's token replaces it later | Tooling owner |
| Backup secrets `SUPABASE_DB_URL`, `BACKUP_PASSPHRASE` | GitHub repo → Settings → Secrets → Actions | Need the database password and a passphrase only you hold | Tooling owner |
| `registerUrl`, `discordUrl`, `sponsorEmail`, social links | `js/config.js` | Unstop listing and Discord invite go live on 12 Dec | Event lead |

## Decisions in this build worth knowing

- **Unstop is imported by hand.** Unstop has no API, so "import the CSV each day" is an upload on `/admin` (lead or organiser). Each upload links waiting participants straight away.
- **GitLab means gitlab.com.** Sign-in linking works with one GitLab server, so self-hosted GitLab orgs (GNOME, VideoLAN) are among the 35 to confirm. The coordinator can map them to GitHub mirrors or leave them out.
- **Submissions close at the freeze** (1 Mar 00:00 IST). Mentors keep reviewing and handling disputes until 7 Mar.
- **Points go through the rules, then a mentor where needed.** Clean contributions are approved automatically at the suggested level; flagged, L3, hand-applied and sampled ones go to a mentor. Track A PRs with no linked, labelled issue arrive with 0 suggested points and a flag, so a mentor confirms the 0.
- **Reopen** (lead or organiser, from a dispute) sends a decided contribution back to the queue, and the decision log records it.
