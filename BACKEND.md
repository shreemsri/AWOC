# AWoC 2027 tracking system: setup

The tracking system: GitHub sign-in, Unstop linking, automatic detection and scoring of contributions to GSoC orgs, the sweep, review of flagged contributions and the leaderboard. A sponsor track (the dormant Track A machinery: webhook and `/assign` bot) can be switched on if a sponsor joins. All the code is in this repo. The site works without it: until the placeholders below are filled in, `/login` says sign-in opens on 25 Jan and `/leaderboard` says it goes live in February.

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

4. **GitHub App** (only needed for a sponsor track and `/assign`; otherwise optional, it just replaces `GITHUB_TOKEN`). An owner of acm-abes opens `https://awoc-site.vercel.app/app-setup`, presses the button and then **Create**, sends the one-time code it shows to the tooling owner, and installs the App on the Track A repos. The tooling owner turns the code into the App's keys within the hour (`POST /app-manifests/<code>/conversions`) and stores `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` and `GITHUB_WEBHOOK_SECRET` with `supabase secrets set`. Only installations by accounts in `GITHUB_ALLOWED_OWNERS` (default `acm-abes`) add tracked repos. They're added to the tracked list automatically. Install it on sponsor repos when a sponsor signs, then mark those as sponsor repos:
   `update tracked_repos set kind = 'sponsor', sponsor = '<name>' where full_name = 'owner/repo';`

5. **Server settings and functions.**
   ```
   cp supabase/functions/.env.example supabase/functions/.env   # fill it in; never commit it
   supabase secrets set --env-file supabase/functions/.env
   supabase functions deploy
   ```

6. **The sweep (done).** `supabase db push` schedules it every 10 minutes (migration `20261208000100_schedule.sql`); it reads its secret from Vault (`awoc_cron_secret`, the same value as `CRON_SECRET`). Each run frees expired `/assign` claims and finds and scores participants' merged PRs to GSoC orgs automatically (25 participants per GitHub request, 1 point each, measured; about 2,400 an hour). If GitHub times out on a batch, it is split and retried down to one person; anyone who still times out alone is skipped until the next pass, so one heavy account never blocks the rest. Every run refreshes flags and approves clean contributions; once an hour it catches missed sponsor-track merges; on Mondays and Thursdays from 20:00 IST it publishes the leaderboard (decisions up to 12:00 IST that day); and it checks for reverts with the time left. Every run stops after 100 seconds, inside Supabase's limit.

7. **Staff roles.** Invite each mentor or organiser by GitHub username, before or after they sign in; they get the role on their next sign-in at `/login#admin`:
   `insert into staff_invites (login, role, name) values ('github-username', 'mentor', 'Name');`
   (lower-case username; role `mentor`, `lead` or `organiser`). For someone who has already signed in, `supabase/seed/staff.sql` sets the role straight away.
   Invites are matched on the GitHub account Supabase receives from GitHub at sign-in, never on profile fields a user can edit.

8. **Sponsor track issues (only if one is announced).** Label every sponsor-track issue `easy` or `hard`. The bot ignores `/assign` on unlabelled issues.

9. **Dry run (16–24 Jan).** The real rules only accept PRs opened in February to GSoC orgs, so the dry run has its own switch:
   ```
   supabase secrets set DRY_RUN_FROM=2027-01-16T00:00:00+05:30
   ```
   and, so the club's test repos count as an eligible org, run once in the SQL editor:
   ```
   insert into orgs (slug, name, years, github_owners) values ('awoc-dry-run', 'AWoC dry run', '{2027}', '{acm-abes}');
   ```
   Testers sign in at `/login?early`, link Unstop (add test rows to an Unstop CSV import), and open and merge PRs on throwaway acm-abes repos. Test every path: Unstop matching (GitHub username, then email, then a typed ID), automatic detection and score, a flagged contribution and its review (with a corrected type, difficulty or tier), a hand-applied change, the Monday 18 Jan and Thursday 21 Jan 20:00 publishes, a dispute and a reopen.
   The public leaderboard and #leaderboard show the dry-run standings during the dry run.
   **Nothing to undo:** the dry run switches itself off at 1 Feb 00:00 IST, and the first sweep after that deletes every contribution opened before 1 Feb (with its decisions, disputes and the leaderboard) and the test org. Participants and their Unstop links stay. You can remove the setting afterwards with `supabase secrets unset DRY_RUN_FROM`.

10. **Help bot (optional, free).** The "Ask AWoC" button on the public pages answers students' questions from the live rulebook, FAQ, timeline and org list, using Google's Gemini API on its free tier. It stays hidden until you switch it on:
   1. Sign in to Google AI Studio (aistudio.google.com) with a club Google account, create an API key, and check that project's free limits on its rate-limit page.
   2. Store the key on Supabase from your own terminal (never paste it into a chat or a file in the repo):
      ```
      supabase secrets set GEMINI_API_KEY=<the key>
      ```
      Optional settings: `GEMINI_MODEL` (default `gemini-3.5-flash-lite`), `ASK_DAILY_LIMIT` (questions for the whole site per 24 hours, default 500; keep it under the project's free daily limit), `ASK_PER_DAY` (per visitor, default 40) and `ASK_PER_MINUTE` (per visitor, default 5).
   3. In `js/config.js` set `askBot: true` and redeploy the site.

   Things to know: on the free tier Google may use the questions and answers to improve its AI, and people may review them, so the bot tells students not to share personal details. Google's terms require users to be 18 or over and don't allow apps likely to be used by under-18s, so decide whether that fits your participants before switching it on; a paid Gemini key or another provider removes those limits. The bot only answers from the website's own text, can't see accounts or scores, and refuses off-topic and cheating requests. To switch it off, set `askBot: false` and redeploy, or `supabase secrets unset GEMINI_API_KEY`.

## Automation and stability (all free)

| What | How |
| --- | --- |
| Detection and scoring | Every participant's merged PRs to eligible GSoC orgs (opened 1–28 Feb, merged by 3 Mar) are found within about an hour and scored automatically: (type + size) × difficulty × repo stars. Type comes from the files changed, the PR's and linked issue's labels and the title; size counts lines without lockfiles, generated, vendored, minified or binary files; difficulty comes from the labels of the issues the PR closes (one GraphQL request); stars are the repo's (under 1,000 ×1.0, 1,000–10,000 ×1.1, over 10,000 ×1.2), recorded in `repo_stars` the first time the repo is checked from 1 Feb and kept for the event; a reviewer can set the tier by hand for a mirror. `rules.ts` and `points_b()` in the database compute the same numbers (checked over all 567 combinations). Manual submission remains for hand-applied changes. |
| Approval | Clean contributions (merged, no warning flags, not hand-applied) count automatically 24 hours after merging (from 4 Mar, straight away) and are logged as “Automatic”. Lockfile-only changes are rejected automatically at 0. Flagged and hand-applied ones wait for one reviewer, who can correct the type or difficulty. No random spot-checks and no two-mentor rule. Only a participant's first 3 approved typo/minor-docs contributions count on the leaderboard. Every score is visible to reviewers on `/admin` (Scored tab). |
| Publishing | On session days, every Monday and Thursday from 20:00 IST, 1 Feb – 4 Mar, counting decisions made by 12:00 IST that day, with a Discord post. The Publish button publishes everything decided so far, at any time (use it before the 4 Mar ceremony). |
| Unstop | Matched by the GitHub username on the Unstop form first (only when exactly one registration has it), then by verified email, then by an Unstop ID the participant types (shown as unverified until an import confirms it). Import the Unstop CSV on `/admin` about once a week and once before results; pick the GitHub username column in the preview. From 4 Mar only verified participants are ranked. |
| Health | `/admin` shows when the job last ran, GitHub budget, queue size and the last error. |
| Alerts, backups, no pausing | `.github/workflows/backup.yml` runs daily: a health check (GitHub emails you if it fails), which also keeps the free project awake, and an encrypted 14-day backup once the `SUPABASE_DB_URL` and `BACKUP_PASSPHRASE` repository secrets are added. |
| Webhook | Sponsor track only. Answers GitHub at once and works in the background; the hourly catch-up covers anything missed. |
| Reverts | Until the end of results day (4 Mar), every merged GitHub contribution is re-checked for reverts, oldest-checked first, using GitHub's REST timeline (GraphQL leaves out the cross-references). Usually 1 request each; at most 40 a run (about 240 an hour), and it pauses if fewer than 1,000 requests are left that hour. A merged revert PR in the same repo, or a revert commit that GitHub shows on the PR's base branch, sets it to 0 with the link as the reason; a revert commit that may not have landed sends it back to a mentor. A mentor's later decision on the same revert sticks. gitlab.com merge requests aren't checked. |
| Own work | Staff can't decide, reopen or settle disputes and Unstop links about their own contributions or accounts (enforced in the database). |
| Abuse limits | 30 submission checks per person per hour (each spends shared GitHub budget), at most 5 open disputes per person, dispute evidence up to 2,000 characters. |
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
| `GITHUB_TOKEN` (until the GitHub App exists) | `supabase/functions/.env` | Checks, detection and scoring need an authenticated GitHub token; the App's token replaces it later | Tooling owner |
| Backup secrets `SUPABASE_DB_URL`, `BACKUP_PASSPHRASE` | GitHub repo → Settings → Secrets → Actions | Need the database password and a passphrase only you hold | Tooling owner |
| `registerUrl`, `discordUrl`, `sponsorEmail`, social links | `js/config.js` | Unstop listing and Discord invite go live on 12 Dec | Event lead |
| `GEMINI_API_KEY`, then `askBot: true` | Supabase secrets, `js/config.js` | The help bot needs a Gemini API key from a club Google account (step 10) | Tooling owner |

## Decisions in this build worth knowing

- **Unstop is imported by hand.** Unstop has no API, so "import the CSV each day" is an upload on `/admin` (lead or organiser). Each upload links waiting participants straight away.
- **GitLab means gitlab.com.** Sign-in linking works with one GitLab server, so self-hosted GitLab orgs (GNOME, VideoLAN) are among the 35 to confirm. The coordinator can map them to GitHub mirrors or leave them out.
- **Dates.** PRs must be opened 1–28 Feb and merged by 3 Mar 23:59 IST (3-day grace period). Hand submissions and disputes close at the same time. Results are final at the closing ceremony on 4 Mar; reviewers clear flagged contributions before then.
- **Points are automatic; reviewers handle what's flagged.** Warning flags: self-merged, applied by hand, repo is a fork, labelled spam or invalid by maintainers, many PRs to one repo in a day, a diff matching another participant's, a possible revert. A flagged contribution waits at 0 until a reviewer decides.
- **Reopen** (lead or organiser, from a dispute) sends a decided contribution back to the queue, and the decision log records it.
