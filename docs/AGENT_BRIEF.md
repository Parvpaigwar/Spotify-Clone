# Agent brief: rules for every Claude agent working on Marrow (read fully)

Lives in the repo (`docs/AGENT_BRIEF.md`) so it survives scratchpad clean-ups. Leads: point every agent here.
Scratchpad paths below are examples: use your session's scratchpad directory.

Repo: /Users/apple/Desktop/temp/temp/temp/temp/Spotify-Clone (Marrow Music: Angular 20 + Ionic + Capacitor 7 Android app,
Django backend). READ its `Claude.md` first (project rules, architecture, OTA vs APK, test conventions).

## Setup (your own worktree; NEVER edit the shared checkout itself, other sessions work there)
```
M=/Users/apple/Desktop/temp/temp/temp/temp/Spotify-Clone
W=/private/tmp/claude-501/s/850288960202/scratchpad/wt-<your-branch>
cd $M && git fetch -q origin && git worktree add -b <your-branch> $W origin/main     # (skip if it already exists)
ln -s $M/frontend/node_modules $W/frontend/node_modules; ln -s $M/.env $W/.env; ln -s $M/backend/.env $W/backend/.env
cp $M/backend/db.sqlite3 /private/tmp/claude-501/s/850288960202/scratchpad/db-<your-branch>.sqlite3   # DB COPY, never the real one
```
- Django: `cd $W/backend && SQLITE_PATH=<db copy> $M/backend/venv/bin/python manage.py runserver <API_PORT>`
- Angular: `cd $W/frontend && MARROW_API_URL=http://localhost:<API_PORT>/api/v1 node scripts/env.mjs && npx ng serve --port <APP_PORT> --live-reload false --hmr false`
  (regenerate env.generated.ts before serve/build; restore the default with plain `node scripts/env.mjs` at the end)
- Use ONLY your assigned ports. App mode = localStorage `marrowModeLS='app'`. NEVER play songs in Web mode (paid API quota).
- Tests: `frontend/test/*.mjs` (headless Chrome via `test/cdp.mjs`, `node --experimental-websocket`). Write a test for
  your feature, desktop 1440 + `MOBILE=1` (390 px). Kill every Chrome / server you start before you finish.
- Python only via `$M/backend/venv/bin/python`. No global installs. No new npm packages unless your brief allows it.

## Rules
- COMMIT your work on YOUR branch (the lead has the user's go for branch commits). `git config user.email` must print
  parvpaigwar@gmail.com (fix with repo-local `git config user.email parvpaigwar@gmail.com` if not; never --global, never
  --author). End messages with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Do NOT push, merge, tag or deploy.
- OTA: everything under `frontend/src` ships to phones over the air. `frontend/android`, new Capacitor plugins,
  permissions, `capacitor.config.ts` need a NEW APK: keep native parts minimal, and the JS must degrade gracefully when
  the native part is missing (old APK 1.1.1 / 1.2.0 + new OTA bundle must work: `Capacitor.isPluginAvailable(...)`).
- UI text: plain English, no "YouTube"/streaming-service names, no research wording. Marrow look. Phone first + desktop.
- `npx ng build --configuration production` must pass. No Android SDK here: Java can't be compiled (CI does) — write carefully.
- Update `Claude.md` (remove your PENDING WORK item if you had one; add a short section about what you built).
- Final report (short): branch + commit ids, what changed, test results, what needs a new APK, anything untested.
