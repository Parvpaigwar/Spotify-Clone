# Git / GitHub account rules (MANDATORY)

This repo must ALWAYS use the **Parvpaigwar** GitHub account (`parvpaigwar@gmail.com`).

- Commit identity for this repo is set in the **repo-local** git config only:
  - `user.name = Parvpaigwar`
  - `user.email = parvpaigwar@gmail.com`
- Before any commit/push, verify with `git config user.email` → must print `parvpaigwar@gmail.com`. If not, fix it with `git config user.email "parvpaigwar@gmail.com"` (local, no `--global`).
- Push/pull only over SSH: `git@github.com:Parvpaigwar/Spotify-Clone.git` (authenticates via `~/.ssh/id_ed25519_abc`, the Parvpaigwar key). `ssh -T git@github.com` should greet "Hi Parvpaigwar!".
- NEVER use the `epparvpaigwar` account (`parv@engineerphilosophy.com`) for this repo — not for commits, author/committer, pushes, or PRs.
- NEVER modify the global git config (`git config --global ...`), `~/.gitconfig`, `~/.ssh/config`, SSH keys, or GitHub Desktop settings. The epparvpaigwar setup used by GitHub Desktop must stay untouched.
- Do not pass `--author` or set `GIT_AUTHOR_*` / `GIT_COMMITTER_*` env vars to any other identity.

---
**Agents:** every agent a session starts must first read `docs/AGENT_BRIEF.md` (worktree setup, ports, DB copy,
commit rules, OTA vs APK, test + report format). Leads: link it in each agent prompt; keep it up to date.

# PENDING WORK
Nothing open. The 2026-12-14 list (start-of-song stutter, downloads as phone files, "On this phone", resume from
earbuds / notification, OTA switch) shipped in **v1.3.0 (2026-12-15, HARD update)** together with the phone tab bar,
push notifications, Data saver and the server-side hard-update floor (`MIN_APP_VERSION`); see their sections below.

# PURPOSE: this whole project is a RESEARCH project (read first)
Marrow exists **for research**: to study and compare how a music player can get its catalog, audio and lyrics,
specifically the architecture of **SimpMusic** (open-source YouTube Music client; design notes in
`../SimpMusic_Research_Design.md`, source in `../SimpMusic`) against the official-API approach. It is not a
commercial product and is not published to app stores. Keep that framing in code comments, docs and UI decisions:
measure things (PERF lines → `ResearchTrace`, research panel, CSV export), keep the pipelines side by side,
and document findings (what YouTube blocks, from where, and why) in this file and `backend/README.md`.
User decisions (2026-11-28): no "YouTube" wording anywhere in the UI (labels say "Full song", "Video", etc.;
code comments/identifiers may name it). The website keeps the old official-API pipeline; the app uses SimpMusic's.
Name decision (2026-12-03): the product is **"Marrow Music"** in brand places only (launcher name: strings.xml / capacitor
`appName` / icon shortcut label; tab title + meta; top-bar logo text; notification / lock-screen app line); normal
sentences, toasts, share texts and popups keep the short "Marrow". Identifiers, package id, URLs, storage keys unchanged.

## Architecture and flow (two modes, `frontend/src/app/core/mode.ts`)
One Angular + Ionic codebase (`frontend/`) runs as the website and as the Capacitor app. `MODE` is decided once at
startup: native app → `app`, browser → `web`. **For local development** a Mode switch with exactly two tabs,
**Web | App** (on the Profile page; shown only on a dev build / localhost dev server, never on
the live site), overrides it: localStorage `marrowModeLS` = `web` | `app`; switching reloads the page.
User decision 2026-11-28: only these two tabs. (A third "Server" tab existed for a few hours and was removed; an old
saved `server` value falls back to the platform default.)

| | Web (website) | App (Android/iOS/desktop app) = SimpMusic pipeline |
|---|---|---|
| Song list / search / home | iTunes Search from the browser (`core/itunes.ts`), genre rows only | YouTube Music InnerTube (`core/device/`) |
| Full song | YouTube Data API search (`core/youtube.service.ts`, key `VITE_YOUTUBE_API_KEY`) → IFrame player in the Now Playing panel (`#ytPlayer`; shown in the page, never hidden by us; keeps playing + autoplays in a background tab since 2026-12-02) → 30 s preview fallback | `/youtubei/v1/player` (VISIONOS client + visitorData) → googlevideo URL straight into `<audio>` |
| Albums / artists / playlists pages, radio, Up next, type-ahead, artist/album links, playlist import | no (hidden) | yes |
| Screen off | only our own files | yes |
| Lyrics | Django chain (SimpMusic → LRCLIB → BetterLyrics), `youtube=0` | same + YouTube Music lyrics on the device |
| Accounts, likes, playlists, stats, history | Django | Django |

Who runs App mode's YouTube Music calls (`YtMusicApi.useDevice()` in `core/ytmusic.ts`, decided on the first call):
- **Native app**: always the device (CapacitorHttp, the listener's own IP). This is the real target.
- **Browser, local development**: the device engine too, through the Angular dev server's `/__yt` proxy, **if the
  proxy exists** (probe: `/__yt/music/sw.js_data` answers `)]}'`). A dev server started before
  `proxy.conf.mjs` existed (or `ng build` output without it) has no proxy → the same SimpMusic pipeline runs on the
  **local Django server** instead (`backend/providers/youtube`, yt-dlp, `/api/v1/stream` proxy; console says so).
  That is why App mode always shows songs locally, with or without restarting `npm start`.
- The hosted Django (Fly) has `YOUTUBE_PIPELINE=false`, so that fallback is local-only by design.
- Browser path timeout is 30 s (Chrome allows 6 connections per host; all `/__yt` calls + the audio stream share
  the dev server's), the phone's is 15 s.

UI text rule: no streaming-service names on screen. Catalog text and error messages are scrubbed in one place
(`scrubNames` / `ApiError` in `core/ytmusic.ts`): "YouTube Music • 50 songs" → "50 songs", "YouTube did not
answer" → "The music service did not answer".

Why the split (research findings, verified 2026-11-28):
- YouTube bot-checks/blocks InnerTube + googlevideo requests from cloud/datacenter IPs, so a hosted server (Fly.io)
  must never fetch YouTube. On a home computer it works (the local fallback above).
- Browsers can't call InnerTube (CORS); the native app can (`CapacitorHttp`), from the listener's own IP.
- googlevideo URLs are bound to the IP **and address family** that resolved them (IPv6-made URL over IPv4 = 403).
- Player clients: VISIONOS (+ visitorData) gives direct URLs that work for every Range; without visitorData most
  videos say LOGIN_REQUIRED; ANDROID_VR URLs 403 after the first bytes; IOS and ANDROID give no direct URLs;
  IOS_PRODUCER (AAC only) works like VISIONOS (verified 2026-11-29, full-range 206 at start / middle / end). These
  change over time: the client "recipe" lives in `core/device/clients.ts` (DEFAULT_RECIPE) and is overridden at
  runtime by `marrow-recipe.json` from GitHub (see "Surviving YouTube changes" below).
- App stores reject this kind of app (SimpMusic ships as an APK on GitHub/F-Droid); for research, sideload the APK.
- Local development of app mode in a browser: the Angular dev server proxies `/__yt/music`, `/__yt/www`,
  `/__yt/gv/<host>` to YouTube (`frontend/proxy.conf.*`, IPv4 for both the player call and the audio) so CORS
  doesn't block it; the native app calls YouTube directly.

Hosting plan: website = Netlify (web mode; until the switch, Netlify still deploys the old vanilla root app, which
is the same web pipeline). Backend = Django on Fly.io (`backend/Dockerfile`, `backend/fly.toml`, 1 machine, SQLite
on a volume, `YOUTUBE_PIPELINE=false`, `ALLOW_GUEST=false`; steps in `backend/README.md`). App = Capacitor build
pointing `MARROW_API_URL` at the Fly URL; no frontend hosting needed for it.

**Deployed 2026-11-29:** Fly app `marrow-bones-api` (`marrow-api` was taken) → https://marrow-bones-api.fly.dev/api/v1,
region `sin` (Singapore; Fly no longer offers Mumbai `bom`), 1 machine shared-cpu-1x 512 MB, SQLite on the encrypted
1 GB volume `marrow_data` (daily snapshots, 5 kept), `SECRET_KEY` as a Fly secret, health check passing. Fly account:
the user's personal org (another app, real-time-fraud-detect-console, lives there too; separate machines). The Fly CLI
is project-local: `backend/fly.sh` → `backend/.tools/fly/bin/flyctl` with config in `backend/.tools/fly-config`
(git-ignored; nothing installed system-wide, no ~/.fly). Redeploy: `cd backend && ./fly.sh deploy --ha=false`.
Postgres: supported via `DATABASE_URL` (+ uncomment `psycopg[binary]` in requirements.txt); not used yet (SQLite is
enough for research; Fly Managed Postgres starts at $38/month).

**Website on Fly (2026-11-29):** the Angular app (Web mode) runs at https://marrow.fly.dev/listen (Fly app `marrow`; first deployed as `marrow-web`,
`frontend/deploy-web/`: Caddy serving the production build, SPA fallback, auto-stop when idle; local MP3s left out
because media comes from Cloudinary). Deploy: `cd frontend && ./scripts/deploy-web.sh` (builds with
`MARROW_API_URL=https://marrow-bones-api.fly.dev/api/v1`, uses `backend/fly.sh`). The old vanilla site stays on
Netlify (https://parvspotify.netlify.app), untouched. The YouTube Data API key must allow the new domain (referrers). Its quota is 10,000 units/day = ~100 new full
songs/day (search = 100 units); when exhausted (429) web mode plays 30 s previews until midnight Pacific. Don't run
web-mode tests against the real key; ask Google for more quota for real use.

**LANDING PAGE RULE (user decision 2026-12-02, MANDATORY for every session):** whenever a new feature / USP / visible
UI change ships, the landing page (`frontend/landing/`) MUST be updated in the same batch: a fresh screenshot (and a
short screen recording when it moves) of the real, CURRENT app for that feature, phone AND desktop where both exist,
placed in its own properly aligned section with a plain-English heading + 1–2 lines. Old screenshots showing changed
or removed UI must be re-shot or deleted (e.g. the removed Bone Beats game). Style: clean, professional, easy to
understand, Marrow's dark-purple look with little bone slang; fully mobile friendly (check 360–430 px and 1440 px,
no horizontal scroll). Capture from a throwaway account in App mode (never play in Web mode: API quota), 1440×900 @
DSF 1.25 for desktop (→ 1800×1125 webp), 393×852 @ DSF 2 for phones, `cwebp -q 82`; videos muted, looping, lazy,
WebM + MP4 + poster. Never show research / YouTube wording, dev-only UI (Web | App switch, health box) or real users' data.
Owner of `frontend/landing/*` coordinates with the other sessions before touching it.
**v3 (live 2026-12-03):** every picture re-shot from the v1.1.0 app (demo accounts `marrow_demo` / `bone_buddy` on a DB
copy; capture scripts + that DB in `../marrow-landing-wip/`, step list in its NOTES.md). Sections: hero, facts strip,
Lyrics (phone video), "A home that's only yours" (desktop video), Bubbles (phone video of the finger magnify), Jam
(desktop + phone), Android app (swipe video + 6-screen phone rail), "There's a lot in here" tabs (song page,
visualizer + Dig through time videos, search, playlists, Blend, Browse), 12 feature cards, Download (version / size
from the GitHub release), FAQ. Files: `d-*` desktop stills, `p-*` phone stills, `v-*` videos (+ `-poster.jpg`). No
starter playlists, Bone Beats or research wording anywhere. `respond /landing/*.md 404` in the Caddyfile hides the
notes. Test: `LANDING=<url> node --experimental-websocket test/landing-apk.mjs`.
v2 (2026-12-02): clean redesign (hero + facts strip + feature rows with screenshots + feature grid + Download with
APK version / size / SHA-256 and 3 install steps + FAQ); the old v1 description below is history.

**Landing page (2026-11-29):** https://marrow.fly.dev/ = `frontend/landing/` (static index.html + landing.css +
landing.js, no framework; Unbounded + Inter; CSS/canvas 3D skull vinyl, parallax pins, bone dust; real screenshots in
device frames; 2 demo videos recorded from the app with CDP screencast + ffmpeg; features grid; "Two ways to listen";
"Three playlists rise from the grave" (the starter playlists, which the app no longer creates since 2026-12-02: the
landing session must drop / reword that section); `DESIGN.md`, `CREDITS.md`). User decision: NO research
wording anywhere on the landing page (no research section, tile, links or meta text; the hero badge was removed too). The web player moved to **/listen** (Caddy in `frontend/deploy-web`:
exactly `/` without `?verify` → landing, `/download/marrow.apk` → the APK if deployed with
`MARROW_APK=/path ./scripts/deploy-web.sh`, else 404 → the page shows "Coming soon", everything else → the app).
Email links: `FRONTEND_URL=https://marrow.fly.dev/listen`, images from `EMAIL_ASSET_BASE=https://marrow.fly.dev`.
APK: not built yet (no Android SDK/Java on this Mac; the user will build it in Android Studio). Expected size
~15–18 MB without the local MP3s (they come from Cloudinary).

**No account, no music (user decision):** `shell/auth-screen.component.ts` + `src/auth.css` = full-screen Log in /
Sign up (split skeleton art + form card; stacked on phones). `AccountService.locked` = login required (always in
production builds = website + app; in local dev only when the server refuses guests) and no token. PlaySongService
refuses autoplay while locked; logging out stops playback and shows the screen again.

**Signup = username + email, the code is MANDATORY (2026-12-03, developer request):**
- Sign up asks only for a username + an email (Log in screen and the Profile page's form). `POST auth/signup
  {username, email}` creates the account with an UNUSABLE password and emails the 6-digit code; `password` is still
  accepted (v1.1.0 apps in the field send one until their OTA bundle arrives; then email stays optional). Same username
  + same email of an account that is still unverified, has no password and no Google account = a half-finished signup:
  200 `resumed: true`, logged back in, code sent again (1/minute limit: `codeSent: false`, the earlier code still works).
  Every other clash stays `USERNAME_TAKEN` / `EMAIL_TAKEN`; a signup WITH a password never resumes.
- The gate = `shell/auth-screen.component.ts`, driven by `AccountService.gate` ('email' | 'code' | 'password' | null)
  from the user JSON (`needsVerification` = no `email_verified_at` and no Google account; older servers: `!emailVerified
  && !google`). It is part of `AccountService.locked`, so the app is not rendered and nothing plays behind it; it shows
  on the website AND in the app, also in local dev with guests allowed. Steps: 'email' (an older account without an
  email: add one → `POST auth/email`) → 'code' (6 boxes, Resend with a 60 s countdown — "Send a code" when none was just
  sent —, Change email, **Log out = the only way out, no Skip**; right after a code went out (signup / resend / change
  email, `AccountService.codeSentTo`) the hint "Can't find it? Please check your Spam folder for the Marrow Music code.")
  → 'password' ("Set your password": verified, no usable password, not a Google account; ≥ 6 characters, eye, optional
  confirm; `POST auth/password` without `current`, which the server refuses with 403 `NOT_VERIFIED` before the code)
  → the app with the toast "Welcome to Marrow" (app.ts: the gate closed while still logged in). Existing unverified
  users get the same gate after login / at startup; Google accounts count as verified. While 'email' / 'code' shows,
  `auth/me` is re-read every 15 s and on visibilitychange / focus (`AccountService.recheck`; a 401 logs out), so an
  admin's Verified toggle lets the listener in without a reload. Changing the email on Edit profile unverifies the
  account = the gate again.
- Emails: subject "Your Marrow Music code: 123 456", sender name always "Marrow Music" (`services/emails.sender()`
  replaces the display name of `DEFAULT_FROM_EMAIL`, so the Fly secret's address is kept and its name doesn't matter).
- Old app copies (v1.1.0 web bundle) against this backend: signup still works (they send a password); they still show
  "Skip for now" and can enter unverified (the gate is in the new web code only; the server does not block unverified
  accounts' API calls). Once the OTA bundle arrives they get the gate. The new bundle against the OLD backend: signup
  without a password fails ("username and password are required") until the backend deploy.
- Many older e2e scripts sign up throwaway accounts WITHOUT an email via the API and open the app with that token:
  those accounts are now gated ("Add your email"). Verify them first (`POST admin/users/<id>/verify` with an admin
  token, as `admin.mjs` does now, or `email_verified_at` through `manage.py shell`).
- Tests: backend `ytmusic/tests/test_signup_otp.py` (15); e2e `frontend/test/signup-otp.mjs` (desktop 1440 + phone 390,
  throwaway `e2e_so_*`, ADMIN_USER / ADMIN_PASS of a VERIFIED staff account, admin in a second Chrome so the two
  logins don't share localStorage; screenshots `test/out/signup-otp/`), plus the updated `otp.mjs`, `verify-email.mjs`,
  `admin.mjs`. Fixed on the way: Backspace in the code boxes cleared the digit in the signal but left it on screen
  (`otp-code.component.ts` writes the box itself now).

**Continue with Google (2026-12-02, because verification emails land in spam):** a "Continue with Google" button on
the Log in / Sign up screen (under the form, "or" line) and on the Profile page's sign-up form
(`ui/google-button.component.ts`, `core/google-signin.ts`, `src/google-signin.css`). Website = Google Identity
Services loaded on demand, Google's OFFICIAL button (filled_black pill; GIS only gives ID tokens through its own
button / One Tap), a look-alike placeholder until it loads. Android app = local Capacitor plugin `MarrowGoogle`
(`android/.../marrow/auth/MarrowGooglePlugin.java`, Credential Manager `GetSignInWithGoogleOption`, deps
androidx.credentials 1.5.0 + googleid 1.1.1 in `app/build.gradle`) asking for a token for the WEB client id; no
button on iOS or on old APKs without the plugin. Server `POST auth/google {idToken}` (`services/google_auth.py`,
model `accounts.GoogleAccount` = Google `sub` ↔ user, migration `accounts/0004_google_account`): verifies with PyJWT +
Google's JWKS (aud ∈ `GOOGLE_CLIENT_IDS`, iss, exp, email_verified), finds the user by sub → by email (an UNVERIFIED
account with that email gets its password made unusable + tokens revoked) → else creates one (unique username, no
password, Google picture as avatar); always email-verified, no OTP step (no starter playlists since 2026-12-02). 503
`GOOGLE_DISABLED` without `GOOGLE_CLIENT_IDS`; `/config` has `googleSignIn`. Client id: `MARROW_GOOGLE_CLIENT_ID`
(`scripts/env.mjs` → `environment.googleClientId`; GitHub Actions **variable** of that name for
`android-release.yml` / `web-bundle.yml`; `.env` for `deploy-web.sh`). Google Cloud setup steps (consent screen, Web +
Android clients, release SHA-1 from the CI log, `fly secrets set GOOGLE_CLIENT_IDS=…`): `backend/README.md`
"Continue with Google". Tests: `ytmusic/tests/test_google_auth.py` (15). Not testable here: the real Google popup
(needs the real client id) and the Android plugin (no SDK; CI compiles it).
**Live since 2026-12-03:** Google Cloud project "Marrow music" (Google Auth Platform, External, **In production**,
basic scopes only = no review / no user cap; NO logo, because a logo triggers verification). Web client
`523436133937-fb800ioq…` = `GOOGLE_CLIENT_IDS` in `backend/fly.toml` [env] (public, not a secret) + the GitHub variable
+ `.env`; Android client = package `com.parvpaigwar.marrow` + release SHA-1 `14:86:A4:…:F2:D2` (its id is used nowhere
in code). Branding: home page https://marrow.fly.dev, privacy https://marrow.fly.dev/privacy.html (`public/privacy.html`,
linked from the landing footer; Google needs both), authorised domain `marrow.fly.dev`. Don't add scopes, a logo or
press "Back to testing". Released with APK v1.1.1 (hard update: launcher name "Marrow Music").

**Admins (user decision):** Django `is_staff` → `isAdmin` in the user JSON. Only admins see the Web | App switch on
the live site (`core/mode.ts` `setAdmin`, localStorage `marrowAdminLS`; a change reloads the page; logout drops the
admin's mode override). Admin account: parvpaigwar@gmail.com (username `parv`), app admin (is_staff, not superuser).
An admin's App mode on the live website gets YouTube Music from THEIR computer through the **Marrow bridge**
(`frontend/bridge/marrow-bridge.mjs`, `cd frontend && npm run bridge`; 127.0.0.1:47171, reuses proxy.conf.mjs,
CORS only for Marrow's sites, Private Network Access preflight). Chrome asks once to allow "local network access"
for marrow.fly.dev (without it: `LocalNetworkAccessPermissionDenied`). The device engine probes the dev proxy
('') then the bridge and sets `setProxyBase`; without either, App mode says "start the Marrow bridge" (the hosted
server answers PIPELINE_DISABLED: it never calls YouTube). Test: `frontend/test/live-admin.mjs` (ADMIN_USER /
ADMIN_PASS env; 8/8 desktop + phone).

**Admin panel (v2 2026-12-02, replaces the 2026-11-30 one-page overview):** Profile → More → "Admin" row
(`#adminProfileRow`, only `account.user().isAdmin`; pink badge `#adminReportsBadge` = reports no admin opened yet,
`GET admin/badge`). One view kind `'admin'` whose id says what is shown (`browse/admin-page.component.ts`):
none / `tab:<overview|listeners|activity|songs|reports>` = the five tabs (a tab switch is `views.replace`: no back
step), `user:<id>` · `song:<videoId>` · `report:<id>` · `metric:<key>:<period>` = detail pages (`views.open` → one
NavStack entry each, Back walks them). Components in `browse/admin/` (`admin-api.service.ts` = calls + formatting +
chart maths, `admin-state.service.ts` = filters / last answers kept while details open, one component per tab /
detail, `admin-chart.component.ts` inline-SVG 30-day bars). CSS appended to `src/admin.css` (phone first, container
queries). Overview: period chips (today / 7 d / 30 d / all), 12 clickable KPI tiles (joined, active now ≤ 5 min,
DAU/WAU/MAU, REAL minutes, plays, listeners who played, min per session, verified, playlists, likes, searches, open
reports) → each opens `metric:` = who is behind the number (e.g. minutes per listener); 4 charts (new listeners,
plays, minutes, listeners per day), weekday × hour heatmap, top songs / artists / searches / genres, website vs app,
platforms, devices (login user agents), "How is this counted?" (`#admHow`, texts from the server's `HOW`).
Listeners: search, filters, sort, pages, a **Verified toggle per row and on the listener's page** (2026-12-03,
`browse/admin/admin-verify.component.ts`, `POST admin/users/<id>/verify {verified}`: verifying sets `email_verified_at`;
an account WITHOUT a usable password (and not Google) gets the password `123456` (developer's decision) and the admin
sees "Verified. Password set to 123456."; an own password is never overwritten ("Verified."); un-verifying only
clears the flag; the row / page and the overview KPI "verified emails" (`AdminStateService.applyVerified`, the
server's `verifiedTotal`) update in place) → a listener's page (profile with full email, totals, last played, minutes
chart, hours, top songs / artists, taste, devices, full history with real seconds (Load more), searches, likes,
playlists with songs, opened-from-search, saved, follows, Blends, their reports, their activity). Activity: live feed
(15 s while on screen) with kind chips, Load more. Songs: per period → a song's page (who played it, latest plays,
liked by). Reports: status / type chips → a report (text, screenshots full size, context, reporter → their page,
status buttons, one reply). Same in Web and App mode. Backend: `services/admin_service.py`, endpoints in
`backend/README.md` ("Admin panel"); legacy `GET admin/stats` kept for older app copies.
**"Minutes listened" fix (2026-12-02):** the old number was `SUM(listened_s)`. On the local DB that was 2,003 minutes
but only 748 were real (accounts: 180 → 77): one account playing in several tabs / devices at once (e2e tabs as the
shared guest, a listener on website + phone) logged overlapping listens (3 listens of one song inside 31 s, each
~3 min), the song clock was counted instead of real time, repeat-one added up past the song length, songs without a
known length were never capped. Now `services/listening.py`: per listener, cap each listen at the song length (+3 h
max), interval [startedAt, startedAt + seconds], overlaps counted once; used by the admin panel AND the Stats page.
The sender (`playback/playback-extras.service.ts`) now counts wall-clock seconds while playing, sends one `clientId`
per listen (checkpoint with keepalive when the page is hidden, final on song change / pagehide → the server updates
that one row), counts the paused startup song after the first Play, splits repeat-one loops, and sends
`mediaDurationS`, `endedAt`, `mode`, `platform` (PlaybackEvent fields from migration `0012_reports_and_listen_fields`).
**Drill-down + correct song counts (2026-12-02, developer: "every number clickable", "song plays look wrong"):**
- EVERY tile, chart bar (a day), heatmap cell (weekday × hour), top-list row (song → song page; artist, search, genre,
  website/app, platform, device → the matching page filtered) opens a page. Metric page id
  `metric:<key>:<period>[:<filter>.<encoded value>]` (`admin-page.component.ts` parses it); `services/admin_metrics.py`
  answers ONE shape for all 16 keys (totals tiles that open sibling pages, a chart, full tables), rendered by
  `admin-metric.component.ts` + the sortable `admin-table.component.ts` (tap a header = sort, again = reverse, 50 rows
  + Show more; phone: first column = title, others wrap as "label value"; ≥ 640 px real columns). A listener's page
  tiles open the same pages filtered to `user.<id>`. Period chips / ✕ filter = `views.replace`; everything else
  `views.open` (one back step). Songs tab: sort chips (plays, minutes, listeners, last played, skips, title; again =
  reverse, server-sorted), one row per song GROUP. Song page: tiles, plays chart, tabs Listeners / Play log (what each
  listen counted as) / Ids / Liked by.
- What was wrong: every PlaybackEvent row was a "play" (0-2 s skips, a 2nd tab of the same song, e2e tabs) and one
  song under several ids (`it:` website, app video id, 2 YouTube uploads) was split. Local DB: 816 rows → 317 plays
  (450 short, 49 same-listen overlaps); "Dekha Hazaro Dafaa" 58 → 7; 14 split songs merged (production: 7). Rule in
  `services/listening.py` (play = ≥ min(30 s, half the song) real seconds; overlapping listens of one song by one
  listener = one play), grouping in `services/song_identity.py`. Stats page (`analytics_service.summary`) uses the same
  play rule.
- `python manage.py admin_audit` (`ytmusic/management/commands/admin_audit.py`): independent SQL + Python recount of
  the overview, Songs list, every song page, Listeners list, every listener page and every metric page, compared
  with the API views; several time zones (default Asia/Kolkata, UTC, America/New_York, Pacific/Kiritimati);
  read-only (own `mode=ro` connection + `PRAGMA query_only`; the staff user is an unsaved object). Production:
  `cd backend && ./fly.sh ssh console -C "python manage.py admin_audit --quick"` (full run = every song page too).
  Local copy 2026-12-02: 0 mismatches.
Tests: backend `ytmusic/tests/test_admin.py`, `test_admin_panel.py`, `test_admin_counting.py` (play rule, overlaps,
ids, IST day boundary, the audit itself); `frontend/test/admin.mjs` (ADMIN_USER / ADMIN_PASS / API env; 82/82 desktop +
400px phone: every tile → a page whose rows + number match the API, a bar → that day, filtered pages, table sorting,
Songs list = API sorted by plays; leaves an `e2e_admin_*` user).

**Bug reports / suggestions (2026-12-02):** every logged-in listener: Profile → More → "Report a bug / Suggest
something" (`#reportProfileRow`) and "My reports" (`#myReportsProfileRow`, dot = an answer not read yet). View kind
`'reports'` (`browse/reports/report-page.component.ts`): id `new` = form (Bug / Suggestion / Other, title, text, up to
3 pictures shrunk to ≤ 1600 px JPEG in the browser, website only "Attach this screen" via getDisplayMedia: the form
steps Back, grabs one frame, comes forward again), the automatic context is shown before sending (app version, mode,
platform, screen, window, page, song, language, time zone, browser); none = My reports; `<id>` = one report with
status (Open / In progress / Fixed / Won't fix) and the admin's reply. `reports.service.ts` holds the form. Backend:
`ytmusic.Report` + `ReportImage` (migration 0012), `services/report_service.py`, `api/views/reports.py`; screenshots on
Cloudinary through `common/media_store.py` (folder `marrow/reports/<user id>/`, full-size `f_auto,q_auto` URL) when
the CLOUDINARY_* env is set, else data URLs in the DB. On Fly the developer runs once:
`cd backend && ./fly.sh secrets set CLOUDINARY_CLOUD_NAME=yw5hugio CLOUDINARY_API_KEY=… CLOUDINARY_API_SECRET=…`.
Tests: backend `ytmusic/tests/test_reports.py`; `frontend/test/reports.mjs` (54/54 desktop + phone; `e2e_rep_*` users).

**Backend auto-deploy:** `.github/workflows/deploy-backend.yml`: push to main touching `backend/` → tests (CI gets
DEBUG + a throwaway SECRET_KEY) → `flyctl deploy` → health check. Repo secret `FLY_API_TOKEN` = deploy token scoped to
marrow-bones-api (expires 2027-11). The website (`marrow-web`) is deployed by hand with the script above.

Marrow accounts (Django users, token auth `Authorization: Token <t>`, localStorage `marrowTokenLS`): sign up / log in
on the Settings page (`core/account.service.ts`). Every like, playlist, event, search and import is per user; without
a login the server uses a shared "guest" only when `ALLOW_GUEST` is on (local dev).

Playlist import (SimpMusic-style, `browse/import.service.ts`, sidebar "Import playlists", App mode): a playlist
link (`list=` id → catalog playlist + continuations → saved), or Spotify's account-data export (`Playlist1.json`,
`YourLibrary.json`) → Django parses it (`/import/spotify/parse`, no network) → each song matched on the device /
server (`match`: title + artist, length ±3 s) → `/library/import` saves the playlists in one go.

Resume (2026-11-28, `playback/resume.service.ts`): a refresh shows the **last song played, paused at the second
where it stopped** (not song 1 any more; song 1 only on a first visit). Saved in localStorage `resumeSongLS` every
3 s of playback / on pause / on pagehide, and in the user's server preferences key `resume` ({id, time, at, song})
at most every 20 s, so it follows the account to another device (newest `at` wins). Web mode online songs: the
video player can't load paused, so the bar shows the song and the first Play starts it at the saved second
(PlayerService.toggle is wrapped once). Test: `frontend/test/resume.mjs` (uses a throwaway account, not "guest").
User preferences (`core/preferences.service.ts`, `GET/PATCH /api/v1/me/preferences`, localStorage `marrowPrefsLS`):
keys style, playback, playlistOrders, home, whatsNewSeenAt, nowPlayingSize, resume.

## 2026-11-28 batch: every button works (built by parallel agents)
- Home (`browse/main-view.*`, `online-rows.service.ts`): "Picked for your bones" + online rows FIRST, Marrow's 5 own
  rows AFTER in a random order per load (songs still appear once per page). Chips All / Music / Podcasts (podcasts:
  catalog filters `podcasts`/`episodes` in app mode, iTunes podcast search in web mode; web episode ids `pod:<n>`,
  saved with `data.song`; episodes never autoplay into songs). Quick links open playlist pages.
- Top bar: bell = What's new (new releases of top artists, dot until `whatsNewSeenAt`; first-seen times in
  localStorage `marrowReleasesSeenLS`), Friends (find / follow Marrow users, "Listening now"; needs a login), folder =
  Browse (catalog Moods & genres + charts in app mode; curated tiles in web mode). They're also linked from the Profile page.
- Your style (`now-playing/style-picker.component.ts`, `moods.service.ts`): ride + colour mood or Automatic (default,
  per-song vibe). Set → songs no longer change it; the pill cycles and saves. Preference key `style`.
- Playlist pages (`browse/playlist-page/`, `mixes.service.ts`): `views.open({kind:'mix', id})` for liked, daily-mix,
  discover-weekly, for-you, bollywood-trending, lofi, graveyard-shift, episodes, and `'local-playlist'` for the user's
  own. Drag to reorder (mouse/touch/Alt+↑↓; mixes → preference `playlistOrders`, own playlists → `PUT
  library/playlists/<id>/order`), Play / Shuffle, search inside (Ctrl/Cmd+F; drag off while filtering; a filtered
  click plays the full list from that song), rename / delete inline (no browser dialogs). Mixes cached per day
  (Discover Weekly per week) in `marrowMixesLS`.
- Library sidebar (`shell/library.*`, `library-items.service.ts`): chips Playlists / Artists / Albums / Podcasts
  (saved items: Follow on artist pages, Save on album / playlist pages), search, sort (Recents `marrowLibRecentLS` /
  Alphabetical / Creator), + creates, → opens the Your Library grid.
- Sidebar = ONLY the listener's own things (user decision): Liked Songs (pinned), their playlists, saved artists /
  albums / playlists, and Your Episodes once an episode is saved. The made-for-you mixes are on Home's quick links
  only; Import playlists / Listening stats are on the Profile page (the Research panel was removed).
- (Superseded 2026-12-14 by the phone bottom tab bar, see "Phone bottom tab bar".) Phones (≤768px): the Your Library sidebar is a DRAWER: the → button next to the logo slides it in from the left
  (`ui.libraryDrawerOpen`, `.App__nav-bar.is-drawer-open`, `src/mobile.css`); the page beside it is dimmed; a tap
  there, ✕, Escape, or opening anything from it closes it. (A Home · Search · Your Library tab row was tried first
  and removed at the user's request.)
- Playlist covers (`core/skulls.ts`, `browse/cover-picker.component.ts`, `src/covers.css`; backend
  `LocalPlaylist.image`, `common/skulls.py`, `library_service.clean_image`): optional cover = an uploaded picture
  (cropped to 400×400 JPEG in the browser, stored as a data URL ≤ 400 KB) or one of the 25 skull images; none
  chosen → a random skull assigned at creation. Click the cover on your playlist page / "Choose cover" in create forms.
- **New playlist sheet (2026-12-02, user: "the create-playlist UI is falling apart, different colour")**: ONE
  component for every entry point, `browse/create-playlist.component.ts` + `create-playlist.service.ts`
  (`CreatePlaylistService.open({from, songs?})`, rendered once in `app.html`), styles `src/create-playlist.css`.
  Opened by the Library "+" (sidebar / phone drawer; + the Bone Blend link), the Your Library page "New playlist"
  pill, Home's "Make a playlist" tile and "Save to playlist" → "New playlist" (then: "Create and add", toast, stays on
  the song page). Cover tile (shared cover picker) + name (autofocus, Enter = Create, empty = server's "My Playlist
  #n"); Cancel / ✕ / Escape / backdrop / Back close it (NavStack 'dialog'). Phones = bottom sheet lifted above the
  keyboard (`--cp-kb` from visualViewport), desktop = centred dialog; the "Save to playlist" pop-over is a bottom
  sheet on phones too. Colours: the cover picker's purple gradient + the vibe (`--mood-accent`). Was wrong before:
  three different inline forms, a 250px pop-over cut off at the right edge with a squeezed "New playlis" field, the
  drawer's outside-click guard swallowing taps in the cover picker, and `--ytm-accent` always lavender (it is
  resolved on `:root`, where `--mood-accent` is not set; still true for other `.ytm-pill--primary` buttons). No
  description field (the backend has none). Test: `test/create-playlist.mjs` (desktop 32/32, `MOBILE=1` 34/34),
  screenshots `test/out/create-playlist/` (before-* / after-*).
- **Phone bottom sheets: drag to dismiss (2026-12-02, Android 1.1.0-rc1 bug: "Save to playlist" on the song page
  could not be closed; a swipe scrolled the song page behind it; only Android back worked).** Root cause: the grip
  was only a picture (no gesture code), the backdrop had no handler of its own, and touches on the sheet were not
  contained, so the vertical swipe chained to the page's scroller (`#youtubeBox`). Fix = ONE helper
  `ui/sheet-drag.ts` (`attachSheetDrag(zone, {sheet, backdrop, handle, close, enabled})`, attached by an effect on
  a `viewChild`) used by the Save-to-playlist sheet, the New playlist sheet and the phone song page's ⋮ menu (now
  with a grip + backdrop). Document-level touch listeners (non-passive touchmove, outside Angular): the first move
  decides: grip / header → drag; finger down with every scroller under it at its top → drag; a scroller inside
  the sheet that can scroll that way → native scroll (`overscroll-behavior: contain`); anything else and the
  backdrop → preventDefault, so nothing behind ever scrolls (its scroll position is never touched). Drag = transform
  in rAF + backdrop fade; release past 30% of the height or a fling > 0.5 px/ms (event timestamps) → slides out,
  then the component's normal close() (same path as ✕ / Escape / backdrop / Back → the NavStack entry is dropped);
  else springs back. Reduced motion: no slide. Phones: the Save list scrolls under a fixed grip + title. Test:
  `test/sheets.mjs` (real touches via Input.dispatchTouchEvent with their own timestamps, 390px, App mode; 64/64).
  The page-behind bleed itself did not reproduce in desktop headless Chrome (Android-only chaining); the test checks
  the guarantee instead (the page's scrollTop never changes).
- Profile pictures (2026-11-29): `accounts.User.avatar` (migration 0003), `POST auth/avatar {avatar|null}` validated
  by the same `clean_image` (guest → 403 LOGIN_REQUIRED); `avatar` in every user JSON. Frontend: `ui/avatar.component.ts`
  (`span.App__figure[app-avatar]`: picture or the initial; top bar `.App__user`, which opens the Profile page),
  `browse/profile-picture.component.ts` (Settings → Your Marrow account: "Change picture" opens the cover picker in
  `mode="avatar"`: round preview, Remove), `AccountService.avatar/setAvatar`. Logged out / guest → localStorage
  `marrowAvatarLS` only ("Log in to keep it on every device"). CSS at the end of `src/covers.css`. Test: `test/avatar.mjs`.
- **Pictures on Cloudinary (2026-12-02, developer: "the DB must not fill up"):** uploaded avatars + playlist covers
  are no longer base64 in SQLite. The browser still sends a data URL; the server validates it (`clean_image`),
  uploads it (`common/media_store.py`: signed REST with httpx, `upload_image / delete_image / is_configured`) to
  `marrow/avatars/<user id>` / `marrow/covers/<user id>/<playlist id>` (overwrite + invalidate) and stores only the
  URL (`res.cloudinary.com/yw5hugio/image/upload/f_auto,q_auto,c_fill,w_400,h_400/v…/…`). Replaced by a skull /
  removed / playlist deleted → old upload deleted (only the owner's own ids). Accepted stored values: skull path,
  data URL, or our own `marrow/…` Cloudinary URL (another listener's is copied into your folder; other hosts → 400).
  Without `CLOUDINARY_CLOUD_NAME/API_KEY/API_SECRET` (tests, local dev) → data URLs as before; upload failure → 502
  `IMAGE_STORE_FAILED`. Existing rows: `manage.py move_images_to_cloudinary [--dry-run]` (idempotent, run on Fly
  after the deploy; steps + the `fly secrets import` line in `backend/README.md`). Cloudinary sends
  `Access-Control-Allow-Origin: *` (verified), so the blend cover / story canvases (crossOrigin='anonymous') and
  `cover-color.ts` can read them; `core/image-fallback.ts` retries a failing Cloudinary picture once without its
  transformation, then the skeleton. Tests: `ytmusic/tests/test_media_store.py` (HTTP mocked).
- Now Playing (`now-playing/now-view.service.ts`, `song-details.*`, `queue.component.ts`, `device-picker.component.ts`,
  `playback/playback-mode.service.ts`, `src/now-playing.css`): two sizes (header icons, preference `nowPlayingSize`):
  side panel (Lyrics | Queue switch, ">" chevron hides it; the player bar's button brings it back) and the big
  scrollable SONG PAGE (user's design: cover + "Song" + huge title + meta, Play / + / like / ⋯, lyrics with Show more,
  artist card, Recommended, Popular tracks / releases / albums, sticky compact bar). Clicking the player bar's song
  area opens the song page (again = back). Phones: sheet with Song | Lyrics | Queue panes; web-mode mini video
  bottom-right. Shuffle (reorders the rest of the context queue; Play-next picks untouched) and Repeat off/all/one
  (preference `playback`). Queue: jump / remove / drag. Output device via setSinkId. No "via <provider>" on screen
  (kept as `#lyricsBody[data-provider]` + console). Only one lyrics renderer runs.
- Preferences survive a quick reload: unsent keys are kept in `marrowPrefsUnsyncedLS` and win over the server's
  copy until confirmed; sent with keepalive on pagehide.
- Email verification + starter playlists (`services/email_verification.py`, `services/starter_playlists.py`,
  `common/default_playlists.json`, `core/verify-email.service.ts`): signup with an email (or `POST auth/email`) sends a
  **6-digit code** (2026-11-29, user request; HMAC-only in `ytmusic.EmailCode`, 10 min, 5 wrong tries then dead;
  `POST auth/verify-code`) plus the old link `FRONTEND_URL/?verify=<token>` as a fallback (TimestampSigner, 3 days;
  resend 1/min). Frontend: `shell/otp-code.component.ts` (6 boxes, paste / one-time-code autofill, resend 60 s
  countdown) in the full-screen gate (see "Signup = username + email, the code is MANDATORY" below; the old "Skip for
  now" and `AccountService.otpPending` are gone) and on Edit profile ("Enter code").
  Test: `frontend/test/otp.mjs` (plants a known code's hash through `manage.py shell`; forces the Log in screen via CDP).
  **Starter playlists REMOVED 2026-12-02 (user decision):** verifying (code, link, Google) used to create 3 bone
  playlists once (Graveyard Shift / Bone Lounge / Skeleton Party, `LocalPlaylist.starter_key`); now it creates
  nothing (`services/starter_playlists.py`, `common/default_playlists.json`, `emails/_starters.html` deleted; the
  welcome / code emails and the toast no longer promise them; `starterPlaylists` stays in the API answers, always
  `[]`, for older apps; `User.starter_playlists_at` now only marks "welcome email sent", once ever). Existing ones:
  `manage.py remove_starter_playlists [--dry-run]` (by `starter_key`, plus legacy rows = one of the 3 titles made
  within 10 min of `starter_playlists_at`; per-user report incl. which the listener had changed, deleted anyway;
  idempotent) — run it on Fly after the deploy. Locally the email is printed in the runserver log (console backend); on Fly set
  FRONTEND_URL + EMAIL_HOST / EMAIL_PORT / EMAIL_HOST_USER / EMAIL_HOST_PASSWORD / EMAIL_USE_TLS / DEFAULT_FROM_EMAIL.
- Home quick links = Liked Songs + the user's own playlists (newest first), up to 8 (user decision: no more 8
  built-in mix tiles). No playlists yet → a "Make a playlist" tile (the "verify to get 3 starter playlists" tile is
  gone since 2026-12-02).
- Browse page (`browse/browse-page.component.ts`, `src/browse.css`): bone-vibe cards, each with a cut-out skeleton
  climbing over the card edge; art in `public/theme/browse/` = public-domain / CC0 / CC BY 4.0 prints (Posada
  calaveras, Wellcome Collection etchings, recoloured bone-white on purple; sources + licences in
  `public/theme/browse/CREDITS.md` — keep it updated when adding art; only reuse-licensed images).
- Phone home (≤768px; `browse/m-home/*`, `src/mobile-home.css`): the user-approved "4280" version (commit b3dc1b8):
  → chip + All / Music / Podcasts + mood chips, compact greeting, "YOUR BONES · Speed dial" 3×3 grid (unchanged),
  Bone Lounge strip, 4-row list carousels, medium cards, "Dug up for you" community card, Browse banner, ⋮ on every
  song. The later ribcage / cassette / vinyl-crate / headstone-row redesign was rejected ("that is shit") and removed.
- Home visuals v3 (2026-11-29, phone AND desktop, `browse/home-viz/*`, `src/home-viz.css`): a few sections get their
  own look, the rest stays rows/cards. Which section gets which: `home-viz.service.ts` — 1st song row = cover flow
  (CSS scroll-driven 3D turn, `animation-timeline: view(inline)`, flat fallback), 4th song row = bone chart (top 10
  as equalizer bars by rank), after the 7th online row = graveyard "Back from the grave" (old plays that are in no
  row, ≥ 3, headstones in a CSS night scene; stones are NOT autoplay markers), after the 9th online row = "Dig
  through time" (`time-dial.component.ts`, from a reel the user sent: one canvas, record grooves pre-rendered
  offscreen, a jagged dark eclipse, centre disc year counter 2020 → 1950; drag / ‹ › = ⅓ turn per decade, settles
  on a decade; its songs (search "<decade>s hindi songs", both modes) orbit as glowing mini covers, tap = play,
  "Play this decade"; rAF only while dragging/settling and on screen, DPR ≤ 2), Marrow's 2nd own row = song cloud
  (≤ 24 covers, size = taste + recency + liked). Shared caption ▶ / ⋮; ⋮ menu = `song-menu.component.ts` (both
  homes). Perf rules: transform/opacity only, loops only under `.is-live` (IntersectionObserver), reduced-motion
  off, scroll listeners outside Angular's zone, `content-visibility:auto` on desktop rows only (slower on the phone
  home). Measure: `test/home-perf.mjs` (PROFILE=1 shows what triggers change detection). Found 2026-11-29: the
  document `load`/`error` capture listener of `core/image-fallback.ts` ran inside Angular's zone, so every cover
  that loaded while scrolling ran change detection for the whole app; it is installed outside the zone now (app.ts).
- Home visuals v4 (2026-11-29, user: "merge rows into the visuals"; overrides the v3 placement above):
  `home-viz.service.ts` — the 3 online rows **Lo-fi flips · EDM & Dance · Pop hits** (`GRAVE_ROWS`) are no longer
  drawn as rows (`viz.pageRows`); their songs + old plays fill the graveyard "Back from the grave" (after the 6th
  visible online row): ≤ 24 stones (old plays first, then the rows interleaved), the rest as hidden markers.
  Marrow's **5 own rows** are no longer drawn either: they are one song cloud "Your top bones" (`cloudSongs`) where
  they were (end of the page): top 28 by score (taste + recency + liked + rank in row), the rest hidden markers,
  Play all = every merged song by score. "Dig through time" now follows the 3rd visible online row. Merged songs stay
  autoplay markers (`.App__section-grid-item[data-song-id]`, hidden ones `.hv-marker`), so each song is on the page
  once; old-play stones are still not markers. Graveyard scene = original SVGs in `public/theme/graveyard/`
  (generator `scripts/theme-art/graveyard-svg.mjs`, CREDITS.md) + CSS: moon with halo, bare trees + crows, iron
  fence, fog (drift only under `.is-live`), two ground depths (back row smaller / darker), 6 stone shapes (round,
  arch, slab, broken, cross, obelisk; `clip-path` on `.hv-stone-rock`), cover = sunk medallion, carved serif text.
  The yard scrolls sideways; trees / fog / fence follow slower (parallax: one passive scroll listener outside
  Angular, rAF, transform only). No ⋮ dots on stones: long-press (touch, `VizBase.pressStart`), right-click, or a ⋮
  shown only on hover / focus. Screenshots: `test/cloud-grave-shots.mjs` → `test/out/cloud-grave-v2/`.
- **Bubbles (2026-12-02, user likes the song-cloud bubble design)**: ONE reusable `browse/bubbles/bubble-cloud.component.ts`
  (`div[app-bubble-cloud]`, host `.hv-bubbles`, extends VizBase) draws songs as round covers sized by score
  (`scoreSongs`: taste + recency + liked + rank in its row; or given `weights`), ≤ 24 bubbles (`max`) + "Show all N"
  (`.hv-bubble-more`, expands + grows the sky), the rest hidden `.hv-marker`s. Every song stays an autoplay marker in
  the ORDER IT WAS GIVEN (row order; the layout places by weight). Layout `bubbles/bubble-layout.ts` = the old
  song-cloud golden-angle packing, deterministic, cached by ids + weights + box (no Worker needed). The song cloud
  "Your top bones" (`home-viz/song-cloud.component.ts`) now just ranks + captions and renders a bubble cloud (`fit="box"`,
  max 28, no Show all). Drift keyframes now animate the individual `translate` property (home-viz.css), so the
  magnify's `transform` adds on top.
  - **Finger magnify** (`bubbles/bubble-magnifier.ts`, "dock" effect): Gaussian falloff (max 1.6×, σ = 60 px ≈ 120 px
    reach), neighbours nudged outward (derivative-of-Gaussian push, 26 px), eased in/out (70 ms), title of the focused
    bubble floats above the finger (`.hv-bubble-label`), light haptic tick on focus change (Capacitor `Haptics` only
    if a plugin by that name exists, else `navigator.vibrate(5)`). Pointer events outside Angular, one rAF loop only
    while something moves, transform only, centres from the layout (one sky rect read per gesture). Touch: sky has
    `touch-action: pan-y`; magnify starts on hold 150 ms or a sideways move, then touchmove is cancelled (no page
    scroll); a vertical flick scrolls as usual; a tap plays; a drag's final click is swallowed; a still long-press
    (480 ms) still opens the song menu (and ends the magnify). Mouse: hover magnifies. Reduced motion: only a ring
    (`.is-focus`) + the title.
  - **Home style** (Profile → Settings → "Home style: Classic | Bubbles", `bubbles/home-style-setting.component.ts`,
    `#homeStyleSetting`, `[data-home-style]`): `bubbles/home-style.service.ts`, preference key `homeStyle`
    ('classic' | 'bubbles', backend ALLOWED_KEYS, test `ytmusic/tests/test_home_style.py`) + localStorage
    `marrowHomeStyleLS` (guests / startup). Bubbles = `HomeVizService.format()` returns `'bubbles'` for every music
    row with songs (taste rows, Quick picks, genre / online rows; overrides cover flow + bone chart) → `@case
    ('bubbles')` in main-view (desktop; episodes / albums stay cards under the cloud) and m-home (phone, replaces the
    4-row list carousels). Graveyard, time dial, lounge, community card, Browse banner, podcasts unchanged. Classic =
    the page exactly as before. Switch = live, one View-Transition cross-fade (0.35 s; plain fade-in elsewhere), no
    reload. Styles: `src/bubbles.css`.
  - Test: `frontend/test/bubbles.mjs` (App mode, phone 390 + desktop 1280; `ONLY=phone|desktop`), screenshots
    `test/out/bubbles/`. 2026-12-02: 43/44; the one fail = the 4× CPU frame-time check, measured while the Mac's
    load average was 400–800 (other sessions' builds / browsers): even the untouched page had p95 300 ms frames then.
    Magnify JS per frame p95 9.3 ms at 4× under that load. Found on the way: the drift animation must pause while
    magnifying (`animation-play-state: paused`), and touch moves must never run inside Angular's zone (the old
    VizBase.pressStart move listener did), so the bubble cloud does its own long-press in the magnifier.
    The shared local "guest" keeps `homeStyle` on the server: tests start with
    `marrowPrefsUnsyncedLS = {homeStyle:'classic'}` so another run's choice doesn't leak in.
  - Perf (merged with the startup perf work 2026-12-03): weights are read from the song list only (likes / taste /
    plays `untracked` in `BubbleCloudComponent.ranked` and `SongCloudComponent.ranked`): a heart never re-ranks or
    re-packs any cloud, they keep their look for the visit. Size = a ResizeObserver's report (no clientWidth reads in
    the render); `packBubbles` uses a precomputed spiral table + squared distances. `[staged]="<order>"` = packed in
    the background via `core/idle.ts stage()` (only the song cloud, order 40; bubble-style home rows pack at once since
    the first ones are on the first screen); until then all songs are hidden markers, the sky keeps its height. Orb
    covers ask for 240 px (`imgAt`).
- Now Playing has NO tab row any more (user decisions 2026-11-29). Desktop side panel: always the LYRICS by default;
  the player bar's equalizer bars (`button.App__now-menu-toggle`, always visible, still when paused) open a menu
  Lyrics / Song / Queue (count) / Visualizer → `NowViewService.pick()` (opens the panel if closed; Song = the song
  page); a new song or closing the panel resets to Lyrics. The big song page is unchanged. **Phone sheet = ONE
  scrolling page** like the web song page (user: "you removed everything from the mobile song details"): header
  (cover, title, artists, play / + / like / ⋯) → lyrics card → Recommended → artist (card, popular tracks,
  releases / albums; `song-details.component` loads whenever the sheet is open) → queue; the visualizer is a hero at
  the top toggled by the header button `.App__now-viz-btn`; on phones the bars just open the sheet at the top (no
  menu). CSS at the end of `src/now-playing.css`. Tests: `now-playing.mjs` (MOBILE=1 checks the section order and
  saves sheet-top / -middle / -bottom / -viz shots), `visualizer.mjs`.
- ONE UI for both modes (user rule 2026-11-29): Web and App mode render the same home sections in the same order;
  only the data source differs (`online-rows.service.ts loadOnlineRows`: Quick picks · Dig into these · Bollywood ·
  Punjabi · Arijit · Hip-Hop · New releases · Lo-fi · EDM · Pop; app = catalog Home feed / searches, web = iTunes;
  web album cards `itunes-album:<id>` play the album since the website has no album pages). Podcast rows are the
  same in both (web fills "shows" rows with episodes). `test/mobile-home.mjs` compares the section lists.
- Back button (`.ytm-back`) sits above page heroes (z-index): the playlist hero used to swallow its clicks.
- Covers: `core/image-fallback.ts` (one capture listener for every <img>): a failing cover is retried once at another
  size, then shows the skeleton record (`img.is-cover-fallback`). Image servers sometimes refuse bursts (big playlists).
- Import also takes public Spotify playlist / album / track LINKS (`POST import/spotify/link`, read from Spotify's
  public embed page by the server, `providers/spotify_embed.py`; private playlists → 404 "make it public").
- Tests: `test/home.mjs`, `test/playlists.mjs`, `test/now-playing.mjs`, `test/covers.mjs`, `test/resume.mjs`. Run
  agent-style dev servers with `--live-reload false --hmr false` when several people edit at once.

Backend for the modes (`backend/README.md` has the full contract):
- `GET /api/v1/config` → `{youtubePipeline, allowGuest, features}` (also the Fly health check).
- Settings: `YOUTUBE_PIPELINE` (default on; off on Fly → every YouTube endpoint answers 503 `PIPELINE_DISABLED`),
  `ALLOW_GUEST` (default = DEBUG), `SQLITE_PATH`. In DEBUG any `http://localhost:<port>` passes CORS.
- Auth: `POST auth/signup|login|logout`, `GET auth/me`; the server stores only the token's sha256 (`ytmusic.AuthToken`).
  Users = the project's custom `accounts.User`. Likes = `LikedSong(user, song)`; LocalPlaylist / PlaybackEvent /
  SearchHistory / ProviderAccount have a `user`; `ResearchTrace` and the lyrics cache stay global.
- Public without login (GET): lyrics, SponsorBlock, dislikes (`api/auth.py @public_reads`), so website visitors get
  lyrics from the hosted server. Everything personal needs a login (or guest when allowed).
- App mode records searches with `POST search/history` (the search itself ran on the device).
- Import: `POST import/spotify/parse` (multipart or JSON; 20 MB, 500 playlists / 10,000 items, episodes skipped),
  `POST library/import`.

How to run each mode locally: Django `cd backend && venv/bin/python manage.py runserver`, Angular `cd frontend &&
npm start` (port 4280; **restart it after changing `proxy.conf.mjs`**, the `/__yt` proxy only exists in a dev
server started after it was added), then pick Web or App on the Profile page (tap your picture). Native app: `npm run android` with
`MARROW_API_URL` set to the Fly URL (or the Mac's LAN address for local testing).

Open risks (not verifiable without a phone): on a network with IPv4 + IPv6 the native `/player` call (CapacitorHttp)
and the WebView's `<audio>` might use different address families → googlevideo 403; the app then invalidates the
link and retries once, and the fallback would be a native audio player. CapacitorHttp can't cancel requests.

Tests (set `APP=http://localhost:<port>/`; they pass on a dev server with or without the proxy):
`frontend/test/modes.mjs [web|app]` (each mode end to end in Chrome, incl. "no YouTube text"),
`frontend/test/ytmusic.mjs` (App mode: home, search, radio, album/artist pages, playlists, stats…), `frontend/test/accounts-import.mjs` (sign up,
playlist-link + Spotify import, per-user isolation, log out; leaves an `e2e_*` user), `frontend/test/device.mjs`
(device engine: parser parity with the Python parsers on every fixture + live checks), backend
`venv/bin/python manage.py test` (80; 146 on 2026-11-30). Results 2026-11-28 (both with and without the proxy): modes 15/15, ytmusic 25/25, accounts-import 8/8,
device 30/30, backend 80/80.

## Surviving YouTube changes (2026-11-29; free, nothing on the Fly backend)
User constraints: nothing YouTube-related on the server, nothing paid, no extra Fly traffic. Device + free GitHub only.
- **Remote recipe** `marrow-recipe.json` (repo root, served from `main` by raw.githubusercontent.com: free, CORS `*`,
  ETags; the repo is public). `core/device/remote-recipe.ts` (started by `DeviceMusic`): cached copy at launch, then a
  fetch at launch + every 6 h (native/Node: If-None-Match → 304; browser: `cache: 'no-cache'`, because raw GitHub
  refuses the CORS preflight a custom If-None-Match needs), validated (schema 1; API hosts limited to
  music/www.youtube.com; sane numbers; semver `minAppVersion`), applied with `setRecipe()`, last good copy in
  localStorage `marrowRecipeLS`. Any error → cached copy, else built-in DEFAULT_RECIPE. Fields: `catalog`,
  `playerClients` (ordered), `hl`, `gl`, `visitorUrl`, `visitorTtlS`, `requestTimeoutMs`, `minAppVersion`,
  `killSwitch` + `message` (kill switch = no audio resolved on any phone, with that message). URL: env
  `MARROW_RECIPE_URL` (`off` disables). Keep `DEFAULT_RECIPE` and the repo file in step on releases.
- **Player clients in order** (`core/device/player.ts`): VISIONOS → IOS_PRODUCER. LOGIN_REQUIRED / HTTP error /
  no direct URL → next client; a 403 while playing (PlaySongService → `invalidateAudio` → `reportPlaybackFailure`)
  blames the client that made the URL and the retry uses the next one. "Every client says unavailable" = the video,
  nobody is blamed; OFFLINE blames nobody. `core/device/health.ts`: per-client ok/fail/streak in
  `marrowPlayerHealthLS`; circuit breaker = 3 failures in a row → skipped 30 min (still tried if all others fail);
  a client that failed in the last 30 min goes behind a healthy one.
- **Failure log on the device only**: last 200 events (`marrowDiagLS`: time, kind, client, error code, app version;
  no video ids / URLs / account data). "Playback health" box (`browse/playback-health.component.ts`) on the
  Settings page under the Mode switch, dev builds only (MODE_SWITCH), with "Copy report" / "Check recipe now".
- **App updates = HARD, installed inside the app** (user decision 2026-11-30: "every app must get updates, a proper
  popup and an internal update, no downloading again by hand"). Android only; the website never shows any of it; iOS
  can't sideload (it would only get the browser link). Files: `core/update-check.ts` (check + which popup),
  `core/updater.ts` (JS side of the plugin), `ui/update-popup.component.ts` (popup + install flow), local Capacitor
  plugin `MarrowUpdater` = `android/app/src/main/java/com/parvpaigwar/marrow/updates/` (`MarrowUpdaterPlugin.java`,
  `UpdateFileProvider.java`; registered in MainActivity next to MarrowMedia; manifest: `REQUEST_INSTALL_PACKAGES` +
  provider `${applicationId}.updates` with `res/xml/update_paths.xml`).
  - Sources of truth: the latest GitHub release (`api.github.com/repos/Parvpaigwar/Spotify-Clone/releases/latest`,
    unauthenticated, at most every **6 h**, every 10 min while a newer release has no APK yet; tag = semver `v1.4.0`;
    first `*.apk` asset with its `size` and `digest` "sha256:…"; drafts / pre-releases ignored) and the recipe's
    `minAppVersion` + `message`. App version = `frontend/package.json` "version" → `environment.appVersion` (CI sets
    it from the tag). Checked at launch, on resume / return to the foreground and every 6 h.
  - **Every newer release with an APK is a HARD update**: full-screen "Fresh bones are here" (version, size, release
    notes), no Later; Escape, taps, history and Android's back button can't close it (back minimizes the app; the
    back-button listener exists only while a popup shows). Installed < `minAppVersion` → the same hard screen
    ("Please update to keep digging"). A newer release without its APK (CI still uploading) shows nothing yet.
  - **Optional release**: `[optional]` anywhere in the release notes → the old dismissible card "A new Marrow is
    out" ([Later] = snooze 24 h, Escape / backdrop / back = Later, Cancel while downloading). The mark is hidden.
  - Flow: [Update now] → plugin `download({url, version, sha256, size})` streams the APK to
    `getExternalFilesDir/updates/marrow-<ver>.apk` (via `.part`, follows github.com → objects.githubusercontent.com
    redirects, https only, 20 s connect / 30 s read timeouts, partial file deleted on any failure, an already
    downloaded + matching file is reused) with `progress` events (bar, "7.2 MB of 15.9 MB") → SHA-256 checked against
    GitHub's digest (else the size) → `canInstall()`; Android 8+ without "Install unknown apps" → "Allow Marrow to
    install updates" + [Open settings] (`ACTION_MANAGE_UNKNOWN_APP_SOURCES` for Marrow); back in the app the install
    continues by itself → `install()` opens Android's installer (FileProvider content:// URI, ACTION_VIEW; Android 6:
    file:// URI). Installer cancelled → back in the app the hard popup shows [Install] again. Errors → message +
    [Try again] + "Download in browser instead". The next launch on the new versionName deletes the update files.
  - **Publishing**: push a tag `vX.Y.Z` (minor, patch < 100) → `.github/workflows/android-release.yml` builds, signs
    and publishes; **versionCode = major*10000 + minor*100 + patch** (v1.0.2 → 10002; the first two releases used the
    run number 2 / 3, so any newer code is higher; Android refuses an update with a lower code). Hard by default.
    Optional: annotated tag with the mark in its message, which becomes the release notes:
    `git tag -a v1.0.3 -m "Smoother lyrics [optional]"` (or edit the release notes on GitHub; phones re-read them
    within 6 h, so a hard release can also be turned optional afterwards). Tag notes without the mark = what's new in
    the hard popup. Every release MUST be signed with the same keystore or the install fails.
  - Apps installed before this version (v1.0.0 / v1.0.1) only have the old "open the APK in the browser" popup: the
    first update to the in-app updater must be installed by hand once (download marrow.apk, open it, Install over the
    old app; data stays). From then on updates install from inside the app.
  - Dev preview (dev builds): `window.__marrowUpdatePopup(state, phase?)`, e.g.
    `__marrowUpdatePopup({kind:'required', reason:'release', minVersion:'1.4.0', url:'#', message:null, release:{tag:'v1.4.0', name:'v1.4.0', url:'#x.apk', apkUrl:'#x.apk', pageUrl:'#', notes:'…', size:16691624}}, {k:'downloading', received:7e6, total:16691624})`
    (phases idle / downloading / verifying / permission / ready / installing / error); `window.__marrowUpdaterMock`
    (set before the app starts) replaces the plugin. Test: `node --experimental-websocket test/update-popup.mjs`
    (own dev server `npx ng serve --port 4294 --live-reload false --hmr false`; 35 checks, screenshots in
    `test/out/update/`); logic in `node test/resilience.mjs`. Not testable without a phone + two signed releases: the
    real download / installer / permission screens.
- **YouTube watch** (`.github/workflows/youtube-watch.yml` → `frontend/test/youtube-watch.mjs`, daily 03:17 UTC +
  "Run workflow"; free runner, built-in GITHUB_TOKEN only): (1) live catalog checks through the device engine
  (visitorData, search, suggestions, home, album, artist, playlist, next): parser throws / empty shapes = HARD FAIL
  → job fails (GitHub emails the owner) + one open "YouTube watch: …" issue, updated daily instead of duplicated;
  (2) compares the recipe's clients with yt-dlp master's INNERTUBE_CLIENTS; on drift it writes the new values,
  re-runs the catalog checks with them (player checks informational) and, if they pass, commits
  `marrow-recipe.json` to main as github-actions[bot] ("YouTube watch: update client X A→B (from yt-dlp)"), then
  closes the issue with what changed. Guards: at most one auto-commit per 24 h, never removes / shrinks player
  clients, never downgrades a version that is newer than yt-dlp's, never auto-updates on top of a structural
  break. Validation failed / client gone from yt-dlp → WARN issue with the suggested JSON, job green; (3) player /
  stream bot-blocked from the datacenter = info in the job summary only (WARN only if every player client fails
  with a non-bot error). Local: `cd frontend && node test/youtube-watch.mjs` (report), `--apply --dry-run` (print the
  would-be commit), `--ytdlp-file=<path>` (fake drift), `--fixture=test/fixtures/youtube-watch-broken-layout.json`
  (simulated layout break → exit 1). If main ever gets branch protection, allow github-actions to push or the
  auto-commit fails (then it is a WARN issue).
- Tests: `node test/resilience.mjs` (recipe fetch / validation / cache fallback with a local server, client
  fallback + circuit breaker with a mock transport, update compare + popup states, live full-range per client).

### Runbook: when YouTube breaks playback
1. Usually nothing to do: the daily YouTube watch updates client versions from yt-dlp by itself and phones pick
   the new `marrow-recipe.json` up within 6 h. Check the open "YouTube watch: …" issue / the email.
2. Not fixed automatically (WARN issue, or playback broken on phones): edit `marrow-recipe.json` by hand (client
   versions, user agents, or the order / set of `playerClients`; test candidates from this Mac with
   `node test/resilience.mjs`, which full-range-tests every client in the recipe), run `node test/resilience.mjs`
   (the repo file must validate), push to main. Phones pick it up within 6 h (or at the next launch).
   Emergency: `"killSwitch": true, "message": "…"` stops audio on every phone with that message.
3. If code is needed (structural break = HARD FAIL: YouTube changed its data layout): fix the parsers in
   `frontend/src/app/core/device/`, bump `frontend/package.json` "version", tag a GitHub release `vX.Y.Z` with the
   APK attached; phones get the hard in-app update within 6 h (add `[optional]` to the notes for a dismissible one). To force old apps off, raise `minAppVersion` in
   the recipe. (Possible later, not set up: an AI fix agent such as a Claude GitHub Action could open a fix PR
   automatically on a HARD FAIL issue, but it needs a paid API key, so it was left out by the free-only rule.)

## Personal home: per listener, SimpMusic-style (2026-11-30)
User: "the home algorithm must run per user, not the same for everybody; look at SimpMusic".
- **What SimpMusic does** (`HomeViewModel.kt`, `HomeRepository`, `DatabaseDao.kt`, `Ytmusic.kt`): Home is mostly YouTube
  Music's own `FEmusic_home`, personal to the signed-in cookie or else to the install's **stored visitorData**
  (DataStore, kept for good, so YouTube learns that install's plays through the /player + /next calls), refreshed
  when the account changes; plus mood chips (`params`), charts, new releases. Its own local DB adds per-song
  `totalPlayTime` → "Most played" (`totalPlayTime > 1`), recent songs, liked songs, and a taste reading
  (`TasteInput`: top artists / songs / albums, day parts).
- **What Marrow does now** (one account = one listener; logged out = 'guest'):
  - `core/taste.service.ts`: scores per scope (`tasteLS:u<id>` / `tasteLS:guest`; the old shared `tasteLS` is folded
    once into the first listener seen after the update, then deleted). Logged in: each play/finish/like/skip is
    also sent as a **delta** (`POST me/taste`, waiting ones in `tasteDeltaLS:<scope>`), so devices of one account add
    up instead of overwriting; `GET me/taste` → the account's scores + **seeds** computed by the server from that
    account's PlaybackEvent / LikedSong / SearchHistory (listen again = 2+ plays in 180 days, recent, liked, top
    artists, searches; cached in `marrowSeedsLS:<scope>`). Why an endpoint and not a preferences key: preferences
    are last-write-wins and their local copy (`marrowPrefsLS`) is not per user, deltas add up; and the seeds need
    the server's history anyway. A missing server profile is built once from the account's history.
    `marrowUserIdLS` = last logged-in user id (the scope at startup before auth/me answers). Guest = local only
    (seeds from this browser's history / likes).
  - `browse/online-rows.service.ts`: same sections in both modes. Personal rows (#tasteRow): Picked for your bones
    · **Listen again** (most played, then recent; ≥ 4 songs) · **Because you played <song>** (app: the catalog radio
    of that song via the device's /next; a website iTunes card is matched first; web: more by its artist + genre).
    Quick picks = the catalog Home shelf / top hits interleaved with a radio of a liked / recent song by another
    artist. Genre rows ranked by the listener's genre (and, for "Arijit Singh", artist) scores (`rankGenreRows`,
    `GENRE_ROWS`; + one "More <genre>" row for a favourite genre none covers); the **three lowest go into the
    graveyard** (`OnlineRow.grave`, replaces the fixed title list). Genre rows stamp `genre` on catalog songs that
    have none, so app-mode plays teach genre taste too. Cold start (new listener) = the old fixed home exactly.
  - The whole home is **rebuilt when the listener changes** (log in / out, `TasteService.scope` effect; a
    generation counter drops answers for the previous listener). Mixes cache (`marrowMixesLS`) is per scope too.
  - App mode: `core/device/innertube.ts` keeps **one anonymous visitorData per account on the device**
    (`marrowVisitorLS` {scope: {value, at}}, 30 days, ≤ 12 scopes; `YtMusicApi.setPersonalScope` → `setScope`, catalog
    cache cleared on a switch). Only that opaque id goes to YouTube, never account data. Without a scope (Node tests,
    YouTube watch) the old in-memory id + `visitorTtlS` applies.
  - Fixed on the way: `playback-extras` keepalive event on pagehide now carries the login (the hosted server
    refused it before, so the last song of a session was missing from the account's history).
- Not per account yet (device-wide, owned by other code): play history `playSongDataLS` (graveyard old plays,
  Speed dial), `resumeSongLS`, liked ids `likedsongDataLS`.
- Tests: backend `ytmusic/tests/test_taste.py` (8); `frontend/test/personal-home.mjs` (24 checks, App mode, two
  accounts with different histories → different rows / genre order / graveyard rows, logout → guest, login → other
  account without reload, back again, per-account catalog ids, deltas reach only the logged-in account, visuals
  still filled, each song once). Run on a COPY of the DB: Django `SQLITE_PATH=<copy> runserver 8011`, dev server
  `MARROW_API_URL=http://localhost:8011/api/v1 npx ng serve --port 4292`, then
  `APP=http://localhost:4292/ API=http://localhost:8011/api/v1 node --experimental-websocket test/personal-home.mjs`.

## UI rule: no research things in the app (user decision 2026-11-29)
The project is still documented as research here, but the APP shows none of it: no Research panel, no "research"
wording, no technical settings (server status, lyrics-provider chains, itag / kbps, SponsorBlock, PERF…). Backend
endpoints and traces may stay; the UI doesn't expose them. Settings live inside the Profile page (avatar first,
then Your style, then plain options); no separate gear button. The Marrow skull logo = Home (never reloads).

## UI rule: ONE UI for Web and App mode (user decision 2026-11-29)
Web and App mode must look the same: same pages, sections, layouts and visual formats. Only the FUNCTIONALITY
(data source: iTunes + video API vs on-device YouTube Music) differs. Never hide a section or switch layout on
`isWeb`; fill it from the mode's own source (iTunes has albums / artists / new releases too) or Marrow's own rows.
(Older notes above that say "web mode: hidden / no …" describe the state before this rule; fix them when touched.)

## Back stack (2026-11-30, user: "Back should go back stack-wise")
`core/nav-stack.service.ts` = ONE back stack for pages and overlays, mirrored in the browser history
(`history.pushState`, state `marrowNav: {s: session, d: depth}`), so browser Back / Forward, a phone's swipe back and
Android's back (`@capacitor/app` `backButton` → `history.back()`; at Home with nothing open → `App.minimizeApp()`,
music keeps playing) all walk back through what was opened, top first. Entries: every `ViewService.open` (kind
`view`, undo = previous page, redo = next page for Forward), and overlays bound with `nav.overlay(kind, isOpen,
close)` (an effect; call it in a constructor/field): search results, phone Library drawer, phone Now Playing sheet,
desktop song page (Back = side panel, never closes/pauses the video player), "Save to playlist" pop-over (all in
`app.ts installBackStack`), the player-bar equalizer menu + device picker, the song-page ⋮ menu, home song ⋮ menu,
track-list ⋮ menu, playlist-page ⋮ menu, the cover picker dialog. An overlay closed any other way drops its entry
(top → silent `history.go(-n)`; under something → marked dead, skipped). The top bar ‹ › and the page `.ytm-back`
use the same stack (`views.back()` = back past the top page entry); Home (`views.home()`) unwinds every page entry.
Reload on a deep entry → new session, old entries count as the root → Home, no crash. The URL is not changed (works
under the Caddy `/listen` fallback as is). `.ytm-view[data-view]` = the open page's kind (for tests).
Test: `test/back-stack.mjs` (desktop 27/27, `MOBILE=1` 17/17). Android hardware back is untested (no SDK here).

## Search page (2026-11-30, user: "a proper search bar like SimpMusic")
Replaces the native `<datalist id="searchSuggestions">` dropdown and the results on the home page. Copied from
SimpMusic's `SearchScreen.kt` (history / suggestions / results states). Files: `browse/search-page.component.ts`
(`section[app-search-page].sp-page`, rendered in `app.html` next to the main view), `browse/search.service.ts`
(page state: `isOpen`, `query`, `submitted`, `phase` recent | typing | results, `visible`, `suggestionRows`),
`browse/search-history.service.ts`, `src/search-page.css`, top bar `#searchInput` (entry point).
- Desktop: the page covers the main view (same grid area); the top-bar box is its input (✕ clear inside it).
  Phones ≤768px: full screen above everything except the player bar (z 15, under the Now Playing sheet), own row
  ← + "Type to search" box `#searchPageInput` (✕, mic only where the browser has `SpeechRecognition`, not the app's
  WebView); a tap on the top-bar box opens it and moves the focus (keyboard) to the page box inside the same tap
  (`ApplicationRef.tick()` then focus).
- Empty box = "Recent searches": a sideways row of square covers (artists round) of songs played / artists, albums,
  playlists opened from the page (`.sp-tile`, tap = play / open again, ✕ / long-press / right-click = remove), then
  recent query rows (clock icon, tap = search, ✕ / long-press = forget, ↖ = put it in the box), "Clear all" (asks
  "Tap again to clear", clears both lists). Typing = suggestion rows (matching recent queries with a clock first,
  then the catalog's type-ahead; the website has no type-ahead) + "Top results" (artist / album + 4 songs from the
  search that runs when typing pauses, 450 ms). Enter / a row = the groups in `#searchResults` (Your songs / Songs
  as list rows, Artists / Albums / Playlists as cards). Only submitted queries are recorded (not every keystroke;
  searches started by Browse tiles / mood chips / friends are not recorded).
- Back stack: one `search` overlay entry (`app.ts`, open = `search.isOpen()`); Back / ← / Escape / Home close it and
  empty the box. A page opened from a result covers the page (`visible` = open && the page on screen is the one
  search opened over); Back from that page shows the results again.
- History per user: logged in → server (`GET/POST/DELETE search/history`, `POST search/recent`,
  `DELETE search/recent/<kind>/<id>`; model `ytmusic.SearchRecentItem`, migration 0009; 20 queries + 20 items),
  logged out / guest → localStorage `marrowSearchLS` only; login / logout switches the lists (`account.user()` /
  `changes`). Songs keep a small playable record (`data`, ≤ 4 KB). Both modes record.
- Test: `test/search-page.mjs` (two throwaway `sp_*` accounts; `API=` the Django URL; desktop 27/27, `MOBILE=1` 28/28
  at 390 and `WIDTH=360`); screenshots `test/out/search-page/`. `test/ytmusic.mjs` now reads the suggestions from
  `.sp-suggest .sp-row`.

## Profile + Edit profile, no player bar, home swipe (2026-12-02, developer requests from the phone)
- **No player bar on some pages:** `browse/view.service.ts NO_PLAYER_BAR_VIEWS` (ONE set of view kinds: `profile`
  (+ old `settings`), `edit-profile`, `admin` with any id = every admin drill-down; add kinds there) →
  `ViewService.hidesPlayerBar` → `app.ts barHidden` (not while the search page is shown over it) → `.App.is-bar-hidden`
  (CSS at the end of `src/profile.css`): the bar leaves the grid (absolute) and slides down (transform + opacity,
  0.32 s), `--player-bar-height` = 0 inside `.App` so the main view / mini video use the whole height; it slides back
  when the page is left. Playback never stops. Phones and desktop alike.
- **Profile hero** (logged in): picture, display name (else username) + `@username`, email + Verified badge, ONE
  "Edit profile" button (`#editProfileButton`); an unverified email adds a "Verify your email" row
  (`#verifyProfileRow` → Edit profile); "Log out" at the bottom of the page (`#profileLogout`). Logged out: unchanged
  (Change picture kept in this browser + the Log in / Sign up card `#accountSection`).
- **Edit profile** = view kind `edit-profile` (`browse/edit-profile.component.ts`, a normal page = one Back stack
  entry): Profile picture (cover picker in avatar mode, Change / Remove), Display name (`PATCH auth/profile
  {displayName}`: trimmed, spaces collapsed, ≤ 40 chars, no control / bidi characters, "" = show the username),
  Email (`#accountEmail`: Change email → the 6-digit code boxes `#settingsOtp`, Send a new code, verified state),
  Password (`POST auth/password {current, password}`, ≥ 6 characters; signs out every OTHER device = deletes their
  tokens; Google-only accounts (`hasPassword: false`) get "Set a password" without the current one), Connected
  Google account (when `google` is set), Log out. User JSON gained `displayName`, `hasPassword`, `google {email}|null`.
  Toasts `profileSaved`, `passwordChanged`. Backend tests `ytmusic/tests/test_profile_edit.py`.
- **Swipe for the Library drawer (phones):** `shell/drawer-swipe.ts` (installed by `library.component.ts`, outside
  Angular, touch listeners on document, transform in rAF, `.App__nav-bar.is-swiping`): a right swipe on Home (no page /
  search / Now Playing sheet open) pulls the drawer in following the finger; a left swipe on the open drawer or the
  dimmed page pushes it out; > 35 % (30 % to close) or a flick commits, else it springs back. Never steals: starts only
  within 24 px of the left edge or on something that doesn't scroll sideways (rows, cover flow, graveyard, chips,
  speed dial `.m-dial-pages`, time dial `.hv-time`, canvases, fields, `[data-no-swipe]` are left alone); direction
  locked after 10 px (vertical = normal scrolling). State = `ui.libraryDrawerOpen` (Back stack entry as before).
- Test: `frontend/test/profile-edit.mjs` (phone 390, App mode, throwaway `e2e_pe_*`; PY / SQLITE_PATH like otp.mjs).

## Features hub (2026-12-05, user: "show these somewhere easier to reach, like a grid")
The extras that used to hide in the Profile page's "More" card (Stats, Import, What's new, Bone Blend, Jam, Friends,
Report a bug, My reports, Admin for admins) are one grid of icon tiles: `browse/features/` (`features.ts` = the
tile list, `features-hub.service.ts` = open / close / run, `features-hub.component.ts` = the sheet, mounted in
`app.html`; `features-strip.component.ts` = "Your tools" row), styles `src/features-hub.css`. Same in Web and App mode.
- Sheet: phones (≤768px) = bottom sheet (grip, drag down: `ui/sheet-drag.ts`; 4 columns, 3 under 380px), desktop =
  centred panel (5 columns). Tiles stagger in (transform / opacity, off with reduced motion). ✕ / Escape / backdrop /
  Back close it (NavStack overlay `features`); a tile closes it and runs the same call its old Profile row made, so
  Back from that page = Home. Opening it closes the phone Library drawer and refreshes the My reports / Admin dots.
- Entry points: desktop top bar grid button `#featuresButton` (left of the bell; hidden on phones with the other
  top-bar icons), phone home chips row "Features" chip `#featuresChip` (after the → Library chip), Your Library
  sidebar / phone drawer strip (All + Stats, Import, Bone Blend, Jam, Friends) above the chips, the Your Library page
  (`#libraryTools`: All + every tile), Profile → More → "All features" `#featuresProfileRow`. Profile's More keeps
  only All features, Report a bug (`#reportProfileRow`), My reports (`#myReportsProfileRow`) and Admin
  (`#adminProfileRow`, admins). Tiles carry `data-feature="<id>"`.
- **Add a tile** = one entry in `FEATURE_TILES` (`features.ts`): `{ id, icon: 'fa-solid fa-…', label, sub?, action:
  (inj) => inj.get(SomeService).open(), show?, badge?, busy?, strip? }` (`label` may be a function; `show` / `badge`
  read signals, so they stay live). Order in the array = order on screen. Planned: Equalizer, Sleep timer.
- Test: `test/features-hub.mjs` (USER_TOKEN = verified listener, ADMIN_TOKEN = is_staff, made with manage.py shell on
  a DB copy; 40 checks phone 390 / 360 + desktop 1440; screenshots `test/out/features-hub/`). profile / home /
  ytmusic / accounts-import / share-blend tests now reach Stats / Import / What's new / Friends / Blend via the hub.

## Phone bottom tab bar (2026-12-14, branch f1214-nav, reference = Spotify's Android app)
Phones only (≤768px; desktop unchanged, the bar is `display:none` there). Files: `shell/bottom-nav/`
(`bottom-nav.service.ts` = what each tab does + which one is lit, `bottom-nav.component.ts` = the bar + the Friends /
Create sheets, mounted in `app.html` right after the player bar, `phone-library.component.ts` = the Your Library tab
page), styles `src/bottom-nav.css` (imported last in `angular-shell.css`). Same in Web and App mode.
- Tabs `.m-tab[data-tab]`: **Home** (skull, `views.home()`; also closes search / the Now Playing page) · **Search**
  (`SearchService.openPage(false)`, no keyboard until the box is tapped) · **Your Library** (view `library`; on phones
  ytm-view's `library` case shows `section[app-phone-library]` `#phoneLibrary` and hides the desktop grid) ·
  **Friends** (headphones icon → sheet `#friendsSheet`: Friends page, Jam, Bone Blend) · **+ Create** (sheet
  `#createSheet`: Playlist, Equalizer, Sleep timer, Listening stats, Set vibe, App icon, What's new; the + turns
  into ✕ / "Close"). Sheet rows `[data-action]` reuse `FEATURE_TILES` handlers (`BottomNavService.feature(id)`).
  The tab tapped last stays lit on pages no tab owns; friends / jam / blend pages light Friends.
- Library page: two tiles `#plibDownloads` (DownloadsService.open) and `#plibLocal` "Your songs" (the phone's own
  music: `BottomNavService.openLocalMusic()`; **TODO(local-music)**: the "On this phone" view registers itself with
  `registerLocalMusic(() => views.open({kind: 'local-music'}))` or replaces that body; until then a "coming soon"
  toast), header Search / Import `#plibImport` / New playlist, chips + sort, then Liked Songs + every playlist, blend
  and saved item (`LibraryItemsService`, Downloads left out: it has its tile).
- Layout: `.App` gets `padding-bottom: var(--m-tab-h)` (56px + safe area), the player bar (a bit more compact: 46px
  cover, 40px buttons, 46px play) is the grid's last row right above the fixed bar `.m-tabs-host` (z 16; it owns the
  safe-area inset now). Search page (z 15) keeps the bar with Search lit; the Now Playing page (z 20) covers it (slides
  down, visibility hidden); a Create / Friends sheet (z 70) dims everything incl. the player bar while the bar rises
  above it (`.is-over-sheet` z 71). Toasts, the mini video, the Jam pill (`--m-player-h`) and the search page's
  bottom padding add `--m-tab-h`. Phone top bar = profile picture top-left + search box (logo hidden: Home is a tab).
- Removed on phones: the home → drawer chip and the Features chip (hidden by CSS), the swipe-right Library drawer
  (`drawer-swipe.ts` no longer installed; the drawer component stays for desktop). Report a bug / My reports / Admin
  were already on the Profile page (`#reportProfileRow`, `#myReportsProfileRow`, `#adminProfileRow`).
- Back stack: tabs open pages through ViewService (one `view` entry each); the sheets are NavStack overlays
  `tab-friends` / `tab-create` (Back, Escape, backdrop, drag down close them).
- Test: `test/bottom-nav.mjs` (USER_TOKEN / ADMIN_TOKEN / API on a DB copy; phone 390 + 360 + admin + desktop 1440:
  96 checks; screenshots `test/out/bottom-nav/`). `features-hub.mjs`' phone checks for the home Features chip / drawer
  strip are now expected to fail (those entry points are gone on phones).

## Smooth animations rule
Anything that moves continuously (ride lane, lyrics, visualizers) runs in requestAnimationFrame OUTSIDE Angular
(NgZone.runOutsideAngular), reads the exact time each frame (PlayerService.getPlaybackTime), and animates only
transform / opacity / clip-path. The player's timeupdate / video poll also run outside Angular (their listeners
touch the DOM or signals directly), so they don't trigger app-wide change detection 4×/s.

## Toasts (redesigned 2026-12-02, user: "middle of the screen, ugly box, pops in and vanishes")
`ui/toast.service.ts` (same kinds / random titles / pictures as before) + `src/toast.css` (overrides the old
`body > .toast` rules of the verbatim `styles.css`; imported last-ish in `angular-shell.css`). Compact glass pill:
30px round skeleton head ringed in `--mood-accent`, one-line title + ≤ 2-line text, max 360px, `backdrop-filter:
blur(16px) saturate(1.4)` (more opaque without it), bottom centre above the player bar (`--player-bar-height`); on
the phone Now Playing page (bar hidden) at `safe-area-inset-bottom + 18px`, clear of the seek bar / play button.
Motion (transform / opacity only, reduced motion = fade only): `.is-before` → shown (220 ms) → `.is-leaving`
(180 ms fade + slide down) → removed. A new toast is inserted BEFORE the old one (so `body > .toast` = the newest,
which the e2e tests rely on) and the old one crossfades out. Tap = dismiss, swipe down = dismiss, hover / focus
pauses the 3.6 s timer (12 s with an action). `showToast(kind, name, { onClick, action })` = small text button
inside the pill (episode error → "Log in"). Timers / listeners run outside Angular; the action re-enters the zone.
Test: `test/toast.mjs` (390 phone home + Now Playing page, 1280 desktop; position, ≤ 64 px, enter / exit fade,
replacement, swipe; shots in `test/out/toast/`).

## Startup / scroll performance rules (2026-12-02, "the home lags right after launch")
Phone report (1.1.0-rc1): the home stuttered for the first seconds after opening. Measured in headless Chrome, phone
393×852, CPU 4×, cold cache: `frontend/test/startup-perf.mjs` (see its header; `node test/serve-dist.mjs 4361` serves
the PRODUCTION build with the /__yt proxy). Scenarios: `fresh` (first launch), `returning` (1500 saved songs, 300
plays), `like` (heart click + unlike on the loaded home; SIZE=1440x900 for desktop), `auth` (Log in screen: typing,
tab switches, keyboard). Trust its `cpu*` fields (main-thread THREAD time from a trace) when the Mac is busy; frame
times / long tasks are wall clock. Root causes found and the rules that came out of them:
- **songsLS is cached in memory** (`StorageService`): parsed once, `saveSong` updates an id → index map, ONE write per
  burst (0.4 s timer outside the zone; at once on pagehide / hidden; a songsLS written by someone else meanwhile is merged, not overwritten). Home rows used to parse + stringify the whole key
  (≈1–2 MB after a while) for every one of their ~300 songs = seconds of main thread. Never mutate the returned array;
  use `saveSongs(list)` for batches.
- **Row answers are applied in bursts** (`OnlineRowsService.arrive`): answers that come in together render together
  (≈ 1 change detection per burst), and not in the middle of a scroll gesture (≤ 0.8 s later).
- **No forced synchronous layout during a render**: sizes come from a ResizeObserver's first report (song cloud, cover
  flow, graveyard, visualizer, ride lane), not `clientWidth` / `offsetWidth` in `afterNextRender` / `ngOnChanges`. The
  marquee measures all its elements once per animation frame (reads, then writes). The search page doesn't write
  `scrollTop` on its first run.
- **Below-the-fold visuals are prepared in the background** (`core/idle.ts` `stage(order, fn)`): after the first
  paint, one per idle moment, in page order, never while a finger scrolls (≤ 1.5 s wait). Song cloud layout (+ a
  precomputed spiral table, squared distances, memoized per songs + box), graveyard stones, the time dial's grooves +
  first decade's songs. Until then their songs are hidden autoplay markers and the sections keep their fixed height.
  Data and images are ready before the listener scrolls there; nothing waits for the scroll: `warmImages()` (after
  row bursts and staged jobs) switches the home's remaining `loading="lazy"` covers to eager in idle moments, 4 at a
  time, `fetchpriority=low`, paused while scrolling.
- **Non-urgent work waits** (`afterStartup(fn, delay)`: after the first paint + delay, idle, not mid-scroll, outside
  the zone): update check (5 s), live-update bundle check (8 s), what's new (6 s), the native icon state (2 s). The
  remote recipe fetch runs outside Angular's zone. Waiting loops / timers use `later()` (root zone): a zone timer
  every 50 ms (TasteService.ready) ran app-wide change detection 20×/s at launch.
- **Covers**: list rows / chart caps / cloud orbs / stones ask for small catalog sizes (`coverAt(url, px)` in
  `core/media.ts`), every card `<img>` has `loading="lazy" decoding="async"`.
- **The song cloud / bubble clouds don't follow likes live** (ranked from the song list only, likes / taste read
  untracked; since the bubble merge this lives in `browse/bubbles/bubble-cloud.component.ts` + `bubble-layout.ts`): a
  heart re-ran the whole spiral layout in the click's task (~1 s freeze on desktop).
- **Nothing renders behind the Log in screen**: `.App.is-behind-auth` = `display: none` while `account.locked()`, and
  the home rows start only after unlocking (a guest home was built, then thrown away at login). Typing / the phone
  keyboard used to re-layout the whole home under the form.
- **Speed dial swipes** use a passive listener outside the zone (a template `(scroll)` ran app-wide change detection
  per scroll event). General rule: no `(scroll)` / `(pointermove)` template bindings on things that scroll.
- The Font Awesome stylesheet from the CDN was loaded without blocking (preload → stylesheet): a blocking stylesheet
  also held back the app's module scripts until the CDN answered. (Superseded 2026-12-27: fonts are bundled, see
  "Offline cold start draws the whole UI".)
- `window.__marrowPerf = {cd: 0, cdMs: 0}` set before the app starts makes `app.ts` count change-detection passes.
- Android native side checked: hardware acceleration is on (default), plugin `load()`s are light (MarrowMedia posts its
  setup, MarrowUpdater cleans up on a worker thread, MarrowIcon does a few PackageManager reads); nothing changed there.
Measured 2026-12-02 (production build, CPU 4×; the Mac was badly overloaded, so CPU-time numbers are the reliable ones):
like on the loaded home, desktop: main-thread CPU 2742 → 1434 ms, longest CPU task 969 → 94 ms, layout 562 → 43 ms,
change-detection time 2402 → 131 ms, frames during the window 4 → 56; phone: CPU 1904 → 650 ms, CD 3677 → 381 ms.
Log in screen (type + switch tabs + keyboard): main-thread CPU 10.1 s → 1.7 s, DOM nodes 5062 → 1228, layout 1424 →
530 ms. songsLS 300 saves: 1563 → 4.7 ms (86 KB key), 5595 → 18 ms (434 KB). Song cloud layout, 28 orbs on a phone:
131 → 17 ms. Full home startup A/B (fresh / returning) was not reproducible on the overloaded machine: re-run
`startup-perf.mjs` on a quiet Mac. Tests that wait for the cloud's orbs must allow ~1–2 s (staged, not first render).

## Android lock screen / notification / headset buttons (2026-11-30)
The Android WebView ignores `navigator.mediaSession` and Android may freeze a backgrounded app, so on the phone
there was no lock-screen player, no notification, AirPods buttons did nothing and the next song often never loaded
with the screen off. Fix = Marrow's OWN local Capacitor plugin `MarrowMedia` (no npm package), in
`frontend/android/app/src/main/java/com/parvpaigwar/marrow/media/`: `NowPlaying.java` (one MediaSessionCompat:
lock screen, quick-settings media controls, headset / AirPods / car buttons; MediaStyle notification with
Previous / Play-Pause / Next, channel "Now playing"), `MediaPlaybackService.java` (foreground service type
mediaPlayback while playing or paused; partial wake lock while playing + 60 s after a pause = the gap between songs;
always calls startForeground first so a start can never crash; swiping the app away stops it),
`MarrowMediaPlugin.java` (registered in `MainActivity`; covers downloaded natively with timeouts, scaled to 384 px;
asks POST_NOTIFICATIONS once on Android 13+ at the first play; keeps the WebView renderer important). Manifest:
FOREGROUND_SERVICE, FOREGROUND_SERVICE_MEDIA_PLAYBACK (Android 14), POST_NOTIFICATIONS, WAKE_LOCK + the service;
`androidx.media:media` 1.7.0 (`variables.gradle` androidxMediaVersion). JS: `playback/media-session.service.ts` uses
the plugin when `Capacitor.isPluginAvailable('MarrowMedia')` (Android app only), else the web API exactly as before
(website, iOS). Shown from the first real play (not for the paused startup song), position every 5 s / after seeks,
hidden after 60 min paused (10 min before 2026-12-14), on logout (`account.locked()`) and when the app closes. Buttons → the player bar's
actions (toggle, `nextFromUser`, `backwardButton`, `seekTo`). No service names in the notification (title, artist,
"Marrow"). Why not `@jofr/capacitor-media-session` (Capacitor 6 only) / `@capgo/capacitor-media-session` 7.3.0: no
FOREGROUND_SERVICE_MEDIA_PLAYBACK (startForeground throws on Android 14 with targetSdk 35), the MediaSession is never
released (stale sessions after a stop), a media button after the process died starts its service without
startForeground (crash), cover downloads without timeouts. Untested until a phone build (no SDK on this Mac; CI
`android-release.yml` compiles it): compile itself, lock screen / shade / AirPods, autoplay with the screen off.
Not handled: audio focus (a phone call doesn't pause Marrow).

**Fix 2026-12-02: "Play in the notification / lock screen after a ~1 min pause does nothing" (v1.0.2).** Causes found:
(1) JS: Play on a paused song was a bare `audio.play().catch(() => {})`. If the old stream was dead after the pause
(googlevideo link bound to the IP / address family that made it: phone changed network / IPv6 vs IPv4 after sleep;
link `expire=` passed; the WebView dropped the paused stream and its re-fetch is refused), play() was refused silently,
stalled with nothing watching it (the start watchdog only covers new songs), or errored into the old fallback =
the song from 0:00 / the next song. An error while paused even fired that fallback, which auto-PLAYED a paused song.
(2) JS: the native "action" handler called `player.toggle` directly, skipping the player bar's Play logic (a cancelled
lookup was never restarted; "pause" during a lookup did nothing, so the song started later anyway).
(3) Java: after a pause the playback wake lock goes after 60 s; a Play from a headset / a lock screen going dark
could let the CPU sleep before the WebView fetched and started the song. Fixes: `PlayerService.resumeAudio`
(`[media]` console logs): a link that expires within 60 s is replaced before trying; otherwise play() + a 10 s
resume watchdog (no progress / refused / stream error) → `reloadCurrent({resumeAt})` → `PlaySongService.playSong(id,
{resumeAt})` = same song, fresh link (`YtMusicApi.forgetAudio`: forgets the cached link WITHOUT blaming the player
client), `playAudio(url, {startAt})` seeks there at loadedmetadata; no taste / listening event / radio / lyrics
reload. At most 2 fresh links per press, then the bar / notification go back to paused + error toast. A stream
error while paused stays paused; the next Play continues at the same second. Website songs reload the same address
at the second. The playSong fallback keeps the position too (`player.resumePosition()`). Native actions go through
`NavigationService.pauseButton` (play ignored while playing / loading; pause also cancels a lookup; pause while
paused re-sends "paused"). Java: `NowPlaying.dispatch` → `MediaPlaybackService.wakeForCommand` (45 s partial wake
lock `Marrow:command` for play / next / previous / seek, restarts the service if gone) + logcat `MarrowMedia` lines
(incl. "no web app listening"). Capacitor itself does NOT pause the WebView (KeepRunning) and sets
mediaPlaybackRequiresUserGesture(false), so the autoplay policy is not a cause. Test: `test/media-resume.mjs`
(dev hook `window.__marrowMediaAction(action)` = the plugin's handler; plain resume, expired link, dead play(),
403 link after the buffer is dropped, pause while paused; 15/15). Run the dev server with
`NODE_OPTIONS=--max-http-header-size=131072` if App mode falls back to Django ("no /__yt proxy"): on 2026-12-02
music.youtube.com answered Chrome's requests with headers bigger than Node's 16 KB default (proxy 502
HPE_HEADER_OVERFLOW). Phone-only, unverified: the wake lock, logcat, real network changes during a pause. Possible
next step if streams still stall on Wi-Fi with the screen off: a WifiLock next to the wake lock.

## 2026-11-30 batch: playback fixes, phone polish, how the sessions work together
**Working rules (developer's decision, 2026-11-30): several Claude sessions edit this repo at once (3 terminals + their
agents). Nobody may revert or lose anybody else's work:** `git diff -- <file>` before editing (edits you didn't make
belong to another session: keep them, build on top); never `git checkout -- / restore / reset / stash / clean` or a
whole-file overwrite on the shared checkout; each session owns its files and asks the owner (cross-session message)
before touching theirs; big features go to agent git worktrees (own branch), merged by one session, which checks that
every session's changes survived; commit / push / deploy only with the user's go. Deploy the website from a clean
`git worktree add --detach <pushed commit>` (never from the shared tree: it holds other sessions' unfinished work).
Database migrations from parallel branches: `manage.py makemigrations --merge` at merge time (0010 merged two 0009s).
- **Autoplay / "Play does nothing at 0:00"** (`playback/player.service.ts`): `markLookup()` clears the old `src` while
  the next song's audio link is fetched (Play can't restart the finished song); start watchdog `START_TIMEOUT` 15 s
  after an autoplay with no `playing` → the song's fallback once (fresh link; a timeout does NOT blame the player
  client, an error does), then skip; Play on a stuck song (no src / error / readyState 0 / lookup > 4 s) →
  `reloadCurrent` (PlaySongService.setReloadCurrent) starts it again. Pause while the ring spins cancels the lookup.
  Phone-only root cause: Android froze the app in the background (fixed by the MarrowMedia foreground service).
  Tests: `test/autoplay.mjs [app]` (MOBILE=1), `test/autoplay-stuck.mjs` (hangs the next song's googlevideo requests
  via CDP Fetch, checks watchdog + Play recovery), `test/autoplay-hidden.mjs` (song ends while the page is hidden).
- **Website keeps playing in a background tab** (2026-12-02, developer: "it stops when Marrow isn't the visible tab").
  Root cause: commit 9ab3183 (2026-11-26, vanilla `player.js`; ported 1:1 to `playback/player.service.ts` in 1d2430b)
  made a self-imposed rule "the video embed only plays while visible": on `visibilitychange` → hidden it PAUSED the
  video (resumeLS + "resume" toast), a PLAYING event while hidden was paused again, `playYouTube` / `toggle` /
  `replay` refused while hidden, `PlaySongService.playSong` refused to start a video song while hidden, and
  `NavigationService.forwardButton` / `backwardButton` only took `<audio>` songs while hidden (web online rows are all
  video songs → autoplay stopped). All of that is removed: in Web mode the current song (video or `<audio>`) keeps
  playing in a background tab / behind another window, and autoplay starts the next song there too. Chrome allows it:
  a tab that has had a user gesture (sticky activation; the IFrame API delegates `allow="autoplay"`) may start new
  media while hidden, and audible tabs are not timer-throttled. The video stays where it is in the panel (we never
  hide it, move it off screen or fake visibility). If a browser refuses a new video anyway (still unstarted / cued
  after 15 s), the video watchdog calls `playVideo()` once more, then after 4 s the song's fallback = its 30 s
  preview through `<audio>`. Watchdogs (`PlayerService.watchdog`) measure real time (performance.now): a timer that
  fires > 5 s late (background throttling: 1/s, or 1/min after 5 min hidden + silent; a frozen page thawing) checks
  again after 4 awake seconds before calling it a stall. `UpNextService.pickNext({backgroundOnly})` and
  `LibraryCopyService.playsInBackground` are no longer used by navigation (App mode never filtered: always true).
  The vanilla root app (`player.js`, still on Netlify) keeps the old pause-when-hidden behaviour (notes below).
  Closing the laptop lid (system sleep) still stops it. Test: `test/web-background.mjs` (Chrome WITHOUT the
  autoplay flag + one real gesture; mocks `googleapis.com/youtube/v3/search|videos` with CDP Fetch = no quota; own
  song + video song: another tab in front 25 s → still playing, time advanced; jump to the end while hidden → next
  song starts hidden; 12/12; the old code fails the 3 video checks).
- **Repeat + Previous** (spotify-clone-7e): repeat off (grey) / all (green + dot) / one (green + "1" badge), one =
  replay on end, Next on one drops to all. `playback/session-history.service.ts`: ids in play order + cursor per
  account (`marrowSessionLS:<userId|local>`); Back > 3 s in = restart, else step back without re-recording
  (`playSong(id, {fromHistory})`); Next after Back walks forward first; a new pick drops the forward part.
  Test `test/repeat-previous.mjs`.
- **Speed dial** (`browse/m-home/m-home.component.ts stableRecent`): recent-play tiles keep their slots while the
  page is used; a new song replaces the one that dropped out; a fresh load starts newest-first. Tile gap 6px.
  Test `test/speed-dial.mjs`. **Since 2026-12-02 ONLY SONGS** (developer: no playlists / mixes / albums; those are in
  the Library drawer + desktop quick links): one 3×3 page = latest plays, then liked songs, then the home's own rows,
  then the online rows (local rows before online ones so the grid doesn't reshuffle when the catalog answers).
- **Phone look** (≤768px): top bar floats over the main view, FULLY transparent also while scrolling (end of
  `src/mobile.css`; main view `padding-top: var(--m-bar-h)`); player bar = gradient into the page, bottom 70% solid,
  bigger (cover 56, play 54; `src/now-playing.css`, 7e). Home spacing scale (end of `src/mobile-home.css`): 28px
  between sections, 14px heading → content, 14px between cards / list columns, 60px song rows, airy cover flow.
  Lists on the page gutter: `.ytm-track` rows no side padding, number column 22–24px left-aligned
  (`research.css`, `playlists.css`); song-details / queue lists the same, no empty number column (7e).
- **Phone Now Playing** (7e): full-screen page (still `ui.panelExpanded`, so NavStack 'sheet' covers Back), sticky
  header fully transparent, background from each cover (`core/cover-color.ts` → `--np-color`, reads a 32px variant and
  only while the page is open, because image hosts answer 429 to bursts), lyrics Show more / less, compact no-lyrics
  row (no empty gap).
- **Queue "Now playing" row + header backdrop** (2026-12-02, `now-playing/queue.component.ts`, `now-panel.component.ts`,
  end of `src/now-playing.css`): the row had its own grid (18px · 44px · 1fr) but its first child, the `.boneBars`
  equalizer, is `display:none` while paused → the cover fell into the 18px slot and the text into the 44px one
  ("Comi…" under the cover). Now the row uses the SAME columns as the "Next from" rows (bars always shown in the grip
  slot, frozen when paused; cover + text in `.App__queue-play`), so covers line up (phone + desktop side panel, same
  component); the highlight reaches 10px into the gutter so the accent stripe never touches the bars. Sticky header:
  still transparent at the top; once the cover has scrolled under it, `is-head-solid` (passive scroll listener
  outside Angular, rAF, `watchHeader`) fades in a blurred `--np-color` backdrop (`::before`, opacity only), so headings
  scroll under "Playing from …" instead of colliding. "Show all" / "Up next" never wrap. Test `test/queue-ui.mjs`
  (WIDTH=360/390/412, screenshots `test/out/queue-ui/`).
- **Play / Shuffle single-flight** (2026-12-02, `browse/library-actions.service.ts`): `playAll` ignores the same
  button (label + index, or label + shuffle) while its first song is still loading (`starting` signal, cleared when
  the player plays and nothing loads, on failure with the error toast, or after 20 s). Play / Shuffle on playlist,
  album / artist / catalog playlist, Blend pages, home "Play all" (rows, song cloud, graveyard, Dig through time)
  show a spinner + `aria-busy` and are disabled meanwhile (`.is-busy`, `src/playlists.css`). A tap on ANOTHER song
  of the list still starts at once. (Jam has no Play / Shuffle button.) Checked in `test/queue-ui.mjs`.
- **Covers that fail** (`core/image-fallback.ts`, by spotify-clone-98): one retry per URL (remembered as
  `dataset.coverRetried` = the retry URL), then the skeleton; a cover set again later gets its own retry + fallback;
  only `/theme/…` (the skeleton itself) stops. Test `test/cover-fail.mjs`.
- **Releases today**: v1.0.2 APK (first with MarrowMedia + MarrowUpdater + OTA). Phones on 1.0.0 / 1.0.1 update by
  hand once (old popup opens the APK in the browser, checked once a day); after that: OTA web bundles on the next
  launches, new APKs via the hard in-app popup (checked at launch / resume / every 6 h).

## Alternate app icons (2026-12-02, like Telegram / Snapchat)
Profile → Settings → **App icon** row → grid of 6 icons (default Purple bones, Pink skull, Shades, Boombox, Vinyl,
Walkman; the one in use ticked). Same UI in both modes: in the **Android app** it changes the launcher icon, on the
**website** (and iOS until it has a native project) the browser tab icon (`<link rel=icon>` + apple-touch-icon,
localStorage `marrowAppIconLS`, applied at startup). The choice also goes to preference key `appIcon` (backend
ALLOWED_KEYS), so a new browser starts with it; the launcher icon itself is per device and never follows the account.
Files: `core/app-icons.ts` (`AppIconService`, `APP_ICONS`, plugin proxy; instantiated in `app.ts`),
`browse/app-icon-picker.component.ts` (`div[app-app-icon-picker]` inside `#profileSettings`), local Capacitor plugin
`MarrowIcon` = `android/.../marrow/icons/MarrowIconPlugin.java` (registered in MainActivity): `listIcons()`,
`getIcon()` → {name, pending}, `setIcon({name, now?})`.
- **How (Android)**: one `<activity-alias>` per icon in AndroidManifest.xml, each with the LAUNCHER filter and its own
  `icon` / `roundIcon`; exactly one enabled. The real activity is now `.MarrowActivity` (an empty subclass of
  MainActivity, so plugin registration stays in MainActivity.java) and the DEFAULT alias is named `.MainActivity`:
  phones updating from 1.0.x (no aliases) keep their launcher entry and home-screen icon. Switch = enable the new
  alias first, then disable the others (Android 13+: one atomic `setComponentEnabledSettings`), DONT_KILL_APP.
  Component states survive app updates (in-app updater) and reset on uninstall/reinstall.
- **Why the switch waits**: disabling the alias the running task was opened from makes Android close that task
  (DONT_KILL_APP keeps the process, not the task) = the music would stop. So `setIcon` stores the choice
  (SharedPreferences `marrow_icon`/`pending`) and applies it when the activity stops (Marrow in the background) and
  MarrowMedia shows no player (`MarrowMediaPlugin.isPlayerShown()`; paused songs keep it ~10 min), re-checked every
  30 s in the background and on finish. `now: true` applies at once (the app may close; not used by the UI).
  Startup health check: no alias enabled → the default is enabled again (enabling never closes anything).
- The MarrowMedia notification opens `MarrowActivity` explicitly (not `getLaunchIntentForPackage`, which would point
  at whichever alias is enabled). The system installer's "Open" uses the enabled alias: fine.
- Research (2026-12-02): `@capacitor-community/app-icon` 7.0.0 and `@capawesome/capacitor-app-icon` both need
  Capacitor 8 (we are on 7) and both switch at once (Capawesome relaunches), so a local plugin. Known launcher
  behaviour: the new icon can take a few seconds (some OEM launchers ~10 s, a tap meanwhile may say "app not
  installed"); a home-screen icon of the disabled alias is removed by many launchers (the note tells the listener to
  add it again); pinned shortcuts to a disabled alias stop working (Marrow has none). Never delete / rename a released
  alias: a phone that chose it would lose its launcher entry on update; retire it by leaving it disabled.
- **iOS (no project yet)**: add the icons as alternate app icons (Xcode 13+: asset catalog app icon sets + build
  setting "Alternate App Icon Sets", or Info.plist `CFBundleIcons` → `CFBundleAlternateIcons` {name: {CFBundleIconFiles}})
  and implement the same three methods with `UIApplication.shared.setAlternateIconName(name == "default" ? nil :
  name)` (`alternateIconName` for getIcon; iOS shows its own "You have changed the icon" alert, applies at once, no
  pending). Then make `AppIconService.native` true for iOS too.
- **Adding an icon**: art in the theme flow (reusable licence) → add a line to `ICONS` in
  `scripts/app-icons/make-icons.swift`, run `swiftc -O scripts/app-icons/make-icons.swift -o <scratch>/make-icons &&
  <scratch>/make-icons .` (writes the mipmaps as WebP via cwebp if installed, adaptive XML, `values/marrow_icons.xml`,
  `public/icons/app/<id>-192/64.png`) → add the alias in AndroidManifest.xml (enabled="false"), the name in
  `MarrowIconPlugin.ICONS` and `APP_ICONS` in `core/app-icons.ts` (same ids, same order) → credit it in
  `public/icons/app/CREDITS.md`. Native changes need a new APK (not an OTA web bundle).
- **Save, not auto-save (developer, 2026-12-02)**: a tap only SELECTS a tile (tick on the selection, "Current" under the
  icon in use); `#appIconSave` ("Apply icon" / "Add to home screen") is disabled while nothing changed. Closing the
  grid or leaving the page drops the selection and an unsaved picture. Website: Save = the tab icon. **Android: Save on
  a built-in icon** → sheet `app-icon-confirm` (moved to <body>, Back = Cancel): "Marrow will close for a moment to
  change its icon" (+ ", and the music will pause" when playing) [Cancel] [Change icon] → `AppIconService.switchNow`:
  pause, `ResumeService.saveNow()` (resumeSongLS + preference `resume`), localStorage `marrowIconSwitchLS` = id,
  `setIcon({name, now: true})`. Native `switchNowAndRestart`: enable the new alias → `finishAndRemoveTask()` THEN
  start a new task through the new alias (MarrowActivity is singleTask: while the old instance lives, a start would
  reuse it inside the old task, which Android removes once its alias is disabled) → disable the other aliases
  (`apply`). Back in the app: toast `iconSet` "New icon set". Any failure: the switch still happens; reopen Marrow.
  (The old background switch via `pending` still exists for `setIcon` without `now`.)
- **"Your picture" (own picture as the icon, 2026-12-02)**: 7th tile `data-icon="custom"` → the cover picker in
  `mode="icon"` (upload only, no skull grid, cropped to a 512×512 JPEG, preview on a rounded-square launcher mask,
  Remove) → its Save only selects the tile (draft) → Apply uploads: `POST me/app-icon {image: dataURL | null}` (login
  required, guest 403 LOGIN_REQUIRED; validated by `library_service.clean_image`: JPEG/PNG/WebP data URL ≤ 400 KB;
  `preferences_service.set_custom_icon`) → Cloudinary `marrow/app-icons/<user id>` (overwrite; deleted on remove;
  without Cloudinary keys the data URL is kept). Stored in the preferences under the **server-only key
  `appIconCustom`** (PATCH refuses it, so nobody can set an arbitrary URL; not counted in the 64 KB limit; the
  frontend takes it with `PreferencesService.adopt`, and the server's copy decides on load). Removing it while
  `appIcon` = "custom" sets `appIcon` back to "default". Chosen on the website: `appIcon` = "custom", tab icons = the
  picture URL (localStorage `marrowAppIconLS` = custom + `marrowAppIconCustomLS` = URL for startup).
  - **What's possible on Android**: the real launcher icon can ONLY be one compiled into the APK (activity-alias), so
    an uploaded picture can't become it. Instead Save pins a **home-screen shortcut** with the picture:
    `MarrowIcon.pinShortcut({url | data, label: 'Marrow'})` → `icons/CustomIconShortcut.java`: downloads (https only,
    8 s connect / 10 s read, ≤ 3 MB) or decodes the data URL on a thread, samples to ≤ 1024 px, draws a 432×432
    adaptive bitmap (picture in the visible inner 288 px = 72dp; the outer ring is a dimmed copy for launcher
    motion), `IconCompat.createWithAdaptiveBitmap`, intent = MarrowActivity explicitly (ACTION_MAIN, like the
    notification), stable id `marrow-custom`: already pinned → `enableShortcuts` + `updateShortcuts` (no second
    icon), else `requestPinShortcut` (the launcher asks the listener). Resolves {supported, requested, updated}; notes:
    "Your launcher will ask to add Marrow with your picture…" / "…can't add custom icons; pick one of the skull icons
    instead". Removing the picture → `disableShortcut()` (`disableShortcuts`, the icon stays but says "You removed this
    picture in Marrow"). Some launchers badge the shortcut with the app icon. ShortcutManagerCompat comes from
    androidx.core (via appcompat; all used methods exist since core 1.5.0); manifest + legacy
    `com.android.launcher.permission.INSTALL_SHORTCUT` for Android ≤ 7.1 launchers. The launcher icon is unchanged.
  - Tests: backend `ytmusic/tests/test_app_icon.py` (Cloudinary mocked), `frontend/test/app-icon.mjs` (throwaway
    `e2e_icon_*` account per run, appIcon reset first; select ≠ save, Save → favicon, reload, upload → favicon =
    the picture, reload, remove → default; desktop + phone; `API=` + `APP=` + optional `CDP_PORT=`).
  - **Needs a phone**: the restart after `now: true` (new task opens from the new alias, no crash, the paused song is
    back, toast once), launcher redraw time; `requestPinShortcut` dialog + the picture on Pixel / Samsung / MIUI
    launchers, update of an existing pin, disabled pin after Remove; whether a pinned shortcut keeps working after a
    later alias switch (its associated main activity changes; it targets MarrowActivity explicitly).
- Test: `node --experimental-websocket test/app-icon.mjs` (website picker: 16 checks desktop + 16 phone; passed
  2026-12-02). **Needs a phone** (not testable here, CI only compiles): the plugin itself, launcher redraw, the
  update from 1.0.2 keeping the icon, the switch happening in the background (and not while music plays), the
  notification still opening the app after a switch, round/adaptive masks on Pixel / Samsung / Xiaomi launchers,
  `npx cap run android` (native-run starts the first `<activity>` = MarrowActivity: should work).

## Now Playing visualizer (2026-11-29)
`now-playing/visualizer/*`, `core/audio-analysis.service.ts` (+ `audio-analysis-track.ts`, `audio-route.ts`),
`src/visualizer.css`, `test/visualizer.mjs`. A "Visualizer" tab next to Lyrics / Queue, and a full-bleed hero on the
song page: groove rings (pre-rendered), a dark radial spectrum sweep, the cover disc with a countdown, queue songs
orbiting (tap to jump), beat ripples. Sound sources: Marrow's own / Cloudinary / iTunes previews = live AnalyserNode
(the player gets crossOrigin='anonymous' for those CORS hosts; routed only after the visualizer is first opened);
app-mode catalog songs = the same URL fetched separately in 1 MB ranges (googlevideo throttles unranged reads to ~play
speed), decoded + analysed in a Worker (56 bands × 30 fps, onset + beats), cached for 6 songs, never touching the
playing element; web mode (video player) = a seeded synthetic reaction. The service API (`acquire()` → frame(),
beats(), tempo(), release()) can be reused by anything that reacts to the music. Untested on a real phone: the native fetch path and screen-off
playback after routing.

## Bone Beats rhythm game: removed
Removed completely on 2026-12-02 at the user's request (game, Home tiles, Profile row, Now Playing buttons, the
`boneBeats` preference key; old `boneBeats*LS` keys are deleted once at startup by `core/preferences.service.ts`).
`AudioAnalysisService` and the visualizer stay.

## Theme art workflow (any feature that needs images: follow this)
Marrow's art = skeletons / skulls WITH MUSIC (headphones, records, cassettes, instruments, dancing), cut out (no
background) and in the bone duotone (bone-white on deep purple) or the pins' own colours. Full how-to + tools in
`scripts/theme-art/README.md`:
1. Find only reusable images: public domain / CC0 / CC BY(-SA). Wikimedia Commons (`scripts/theme-art/commons-search.sh
   "posada calavera music"` lists only reusable files), The Met open access (`met-search.sh`), Wellcome Collection,
   Rijksmuseum, openclipart. Great fits: José Guadalupe Posada calaveras, danse macabre / Holbein, Wellcome skeleton
   etchings. Never Pinterest/stock scraping or unknown licences (`public/theme/pins/` is the one exception: the user
   had the artists' permission). Download into the scratchpad, not the repo.
2. Remove the background + recolour with macOS Vision: `swiftc -O scripts/theme-art/bone.swift -o <scratch>/bone`, then
   `bone cut in.jpg out.png --mode duo --maxw 360` (`--crop`, `--inst largest`, `--mode ink|keep`, `bone sheet` for
   contact sheets). No installs needed (Swift + Vision ship with macOS).
3. `cwebp -q 82` → ~360 px, < ~80 KB, into `public/theme/<feature>/`.
4. Credit every file in that folder's `CREDITS.md` (source URL, author, licence, changes).
Agents briefed on UI work must be told to use this flow for any new image.

# Project overview

**Marrow** ("music you feel in your bones"; renamed from "Parv's Spotify" → "Nocturne" → "Marrow" on 2026-11-11; logo + favicon = purple skeleton with earphones (user's image, background removed with macOS Vision): skull crop = `public/icons/nocturne-{32,64}.png` (tab) + `nocturne-logo.png` (`.App__logo-mark`); full skeleton = `nocturne-{180,512}.png` (apple-touch / large). Replaced the earlier cassette artwork): Spotify-style music player in **vanilla JS + HTML + CSS**, bundled with **Vite** (`npm run dev` / `npm run build` / `npm run preview`; since 2026-11-11 the dev server runs on **port 5180** (`npm run dev -- --port 5180 --strictPort`) because another local project uses 5173). Live site: https://parvspotify.netlify.app/. No backend: all state lives in browser `localStorage`.

## How it runs
- `index.html` → `<script type="module" src="main.js">`. `main.js` imports the 5 song lists, calls `homeSongsCards(...)` to render cards from `<template id="songTemplate">`, auto-plays song 1 (`playSong(1)` + `firstSongset`), sets up `volume()`, and wires every button.
- Song data: `api/songs.json` … `songs5.json` (~30 songs), each `{id, name, singer, image, song}`. Paths point into `public/images/` and `public/songs/` (served at `/images/...`, `/songs/...`).
- One file per feature in the repo root: `playSong`, `player`, `youtube`, `playQueue`, `media`, `marquee`, `search`, `pauseButton`, `forwardButton`, `backwardButton`, `progressBar`, `volume`, `likeButton`, `likedSongsPlaylist`, `showToast`, `shuffleButton`.
- Shuffle, repeat, playlists, nav/side buttons, "see all" and the user button only show the "Coming Soon" toast (`showToast("comingSoon")`).

## localStorage keys
| Key | Contents | Written by | Read by |
|---|---|---|---|
| `songsLS` | `[{id, songName, songImage, songSinger, songAudio}]` for every local song + any search result that was played | `saveSong` in `saveData.js` | `getSongsFromLS.js` |
| `playSongDataLS` | play history of song IDs, most recent last, no duplicates | `savingPlaySongData.js` | `getPlaysongData.js` |
| `likedsongDataLS` | liked song IDs | `likeButton.js` | `getLikedsongData.js` |
| `audiusMatchLS` / `audiusArtistLS` | iTunes id → verified Audius match or null; artist → verified Audius accounts (7 days, capped) | `audius.js` | `audius.js` |

## Unused / leftover code (don't treat as part of the app)
- `src/`: untouched Vite starter template.
- `fetchData.js`: Node-style MongoDB `require`, can't run in the browser; its import is commented out in `main.js`.
- `package.json` dependencies (mongodb, mongoose, multer, gridfs-stream, multer-gridfs-storage) are not used by the frontend.
- `addSong.js` is never imported.
- `env/`: a committed Windows Python virtualenv (Django 5.1.3) plus a Django project `env/musicLibrary/` (app `fileManager`). Most of the repo's ~7,500 tracked files are in here.
- README describes a `src/api`, `components/`, `styles/` layout and features (playlist create/delete, mute) that don't exist.

## Player behaviour
- **All playback goes through `player.js`** (engines: `<audio id="audioPlayer">` and the YouTube IFrame player in the Now Playing panel `#youtubeBox`). Use `playAudio`, `playYouTube`, `stop`, `toggle`, `seek(fraction)`, `setVolume`, and subscribe with `onTimeUpdate` / `onPlayStateChange` / `onEnded`. Don't touch the `<audio>` element or add audio listeners elsewhere.
- Startup: `playSong(1, { autoplay: false })` shows song 1 ready in the bar; the play/pause icon follows `onPlayStateChange` (set in `main.js`).
- `progressBar()` is called **once** in `main.js`; it subscribes to `onTimeUpdate` and seeks via `seek()`.
- `playQueue.js` holds two queues: "Play next" (`playNext(id)`, newest pick first, survives clicking a card) and the context queue (Liked Songs, `setQueue`). `onEnded` (audio or YouTube) calls `forwardButton()`: Play next → context queue → `pickNext()` (upNext.js), so autoplay continues forever. Clicking a card clears only the context queue. While the page is hidden only `<audio>` songs are taken (see "2026-11-26: background playback fixes").
- Forward = same as `onEnded` (see "Next song" below).
- The current song is the last ID in `playSongDataLS`. `likeButton` uses that, not the audio `src`.
- One `<template id="songTemplate">`; cards are built only by `createSongCard(song)` in `homeSongsCards.js` (sets `data-song-id`, click = clearQueue + saveSong + playSong). No hidden `<audio>` per card (it made the browser preload every song).
- Song IDs: numbers for local songs (unique across all 5 JSON files), strings `itunes:<trackId>` for search results (Audius as a search source was removed 2026-11-12; `main.js` still purges old `audius:` entries from localStorage. Since 2026-11-26 Audius is back only as the hidden "Plays with screen off" source, see below; it never creates `audius:` ids). Always compare IDs with `String(a) === String(b)`.
- `main.js` renders cards (which saves songs) **before** `playSong(1)`.
- Imports must match file-name case exactly (Netlify/Linux builds are case-sensitive).
- Backward still uses play history (`history[len-2]`), so pressing it repeatedly toggles between the last two songs. Page hidden: it goes back to the most recent history song that plays through `<audio>` (never a YouTube song).

## Song & cover hosting (Cloudinary, optional)
- `media.js` (`songUrl`, `imageUrl`) decides where files load from. All card/player URLs go through it.
- `VITE_CLOUDINARY_CLOUD_NAME` unset → local `public/songs`, `public/images` (default, current behaviour).
- Set → same paths from Cloudinary: `/songs/X.mp3` → `res.cloudinary.com/<cloud>/video/upload/songs/X.mp3` (audio is the `video` resource type); covers get `f_auto,q_auto,w_400`.
- A full `https://` URL in `api/*.json` is always used as-is (for songs that only exist on Cloudinary).
- `npm run upload:cloudinary` (`scripts/upload-to-cloudinary.mjs`) uploads `public/songs` + `public/images` keeping the same paths; skips files already uploaded. Keys go in `.env` (git-ignored); `.env.example` must stay blank; see `.env.example`. The API secret must never be committed or put in Netlify; only the cloud name goes in Netlify env vars.
- User decision (2026-10-31): keep the mp3s in the repo for now; don't delete them or rewrite history.
- **Superseded 2026-11-29 (user decision): the 31 MP3s were moved OUT of the repo** to the sibling folder
  `../marrow-local-songs/` (checksums verified) and `public/songs/` is git-ignored. History was not rewritten (they
  remain in old commits). Every build plays them from Cloudinary (cloud name `yw5hugio`, set in `.env`, in Netlify's
  env and in the Fly website / app builds); all 31 verified present on Cloudinary. To re-upload or run without
  Cloudinary, copy them back into `public/songs/` (`npm run upload:cloudinary` reads from there). The old Netlify
  site's address is https://marrow-7.netlify.app (parvspotify.netlify.app no longer exists).
- 2026-11-01: all 31 songs + 36 images uploaded to the user's Cloudinary; `.env` has the cloud name, so the dev server loads media from Cloudinary.
- `saveData` overwrites `songsLS` entries on every load, so switching local ↔ Cloudinary takes effect immediately.

## Online home rows (`onlineRows.js`, 2026-11-11)
- Below the 5 local rows, `#onlineRows` gets iTunes rows played from YouTube: Bollywood hits, Punjabi hits, Arijit Singh, Hip-Hop & Rap, Lo-fi flips, EDM & Dance, Pop hits (`ROWS` in onlineRows.js: title, mood, query). 7 iTunes requests on load (limit ~20/min).
- iTunes call/mapping shared with search lives in `onlineSongs.js` (`searchItunes`).
- Each song appears once on the page (deduped against local IDs) so forward/autoplay never loops; songs are saved to `songsLS`. A row whose source fails is removed.
- YouTube quota: each new iTunes song played costs 100 units (default 10,000/day ≈ 100 new songs/day; cached per song).
- "Show all" expands a row to all its cards ("Show less" collapses); hidden on phones (rows scroll sideways).
- The gist of music APIs the user shared (0xdevalias) has no free full-audio sources; Spotify Web API = metadata only, Premium + 5-user limit.

## Skeleton theme touches (2026-11-11, user: "don't change the whole theme, just fragments")
- Art: `public/theme/skeleton.png` (purple skeleton with earphones, transparent). Used as `.App__hero-skeleton` (faint, top-right of home view) and `.App__library-ghost` (very faint, bottom of library).
- More art (2026-11-11, backgrounds removed with macOS Vision; images 8 and 9 the user sent were identical): `public/theme/walkman.png` (B&W skeleton with walkman), `boombox.png` (lime skeleton with boombox), `pinkskull.png` (pink skull with headphones). Used as covers (`.cover--art`): Bollywood Trending = boombox, Lofi songs = walkman, Graveyard Shift = pink skull; page-end footer `.App__bottom` (walkman + boombox, "Dig up more songs" focuses search); pink skull on every toast (`.toast::before`).
- Skeleton pictures from Pinterest (2026-11-12): user asked to use the images from pinterest.com/ideas/skeleton-listening-to-music and said they have the artists' permission. The page had 186 pins, mostly unrelated memes; 22 music-skeleton ones were kept (guitar-hero later removed by the user → 21), backgrounds removed (macOS Vision), saved as `public/theme/pins/*.webp` (360px wide, ~940 KB total). Used for: covers (`.cover--pin`: Liked Songs=red-headphones, Daily Mix=vinyl-hands, Discover Weekly=flower-headphones, For You=orange-headphones, Your Episodes=headphones-rock), round head before every row title (`.App__section-skull`; online rows cycle `SKULLS` in onlineRows.js), "The Bone Lounge" strip of all 22 drifting under the quick links (`boneLounge.js`, `.App__lounge`), Now Playing title, progress knob, search "nothing found" (headache-headphones), plus the bone equalizer `.boneBars` while playing. My earlier drawn SVG skulls were rejected by the user ("not the vibe") and deleted.
- Tagline under the greeting, "Graveyard Shift" playlist (skull icon, was Release Radar), skull logo nods while playing (`body.is-playing`, set in `main.js` from `onPlayStateChange`), themed toast / "no results" texts.

## 2026-11-12 batch: road, lyrics pull, messages, settings, taste, phone
- Ride road: no empty road any more; only the lit driven line (`.App__ride-driven`) behind the vehicle.
- Lyrics auto-scroll uses its own eased scroll in `centre()` (lyrics.js) together with the chain-pull skeleton (`#lyricsPuller`, `.is-pulling`). **Gotcha:** the `.App__lyrics-body` rule (flex:1; min-height:0; overflow-y:auto) must exist or lyrics never scroll (it was once deleted by accident). Every synced line has a small skull bullet; the current line's marker = `--mood-skull` (set in moods.js = the vehicle rider's picture).
- Messages (`showToast.js`): kinds comingSoon / add / repeat / likedsongplaylist / noLikedSongs / noSongPlaying / youtubeFallback / lightMode / error, each with several random titles+lines and skeleton pictures. Search has random "searching"/"empty" lines.
- Settings gear (`#settingsButton` → `#settingsMenu`): "Light mode" switch never turns on: slides, page winces (`body.is-sunburnt`), snaps back, `showToast("lightMode")`. Site is dark-only by design.
- Taste (`taste.js`, localStorage `tasteLS` = `{artists, genres}` scores): play +1, finish +2, like +3, skip in first 20s −1.5. `tasteRow()` → "Picked for your bones" row in `#tasteRow` (above the local rows) from iTunes searches for top 3 artists (results filtered to that artist) + top genre; songs already in the local library are skipped. No IP address (no server sees it) and no YouTube recommendations (not available to apps) — told the user.
- Phone: Now Playing panel has `.is-expanded` = full-screen sheet (cover/video, pills, lyrics); collapsed = small floating video for YouTube songs, nothing for others. Tap the song in the player bar (or the mini panel title) to expand; the ✕ becomes a chevron that collapses without pausing (`closeNowPanel` in player.js). Settings gear stays visible on phones.


## 2026-11-28: Angular + Ionic + Capacitor version (`frontend/`)
- User asked to convert the whole front end to Angular + Ionic (web + native app) with exactly the same UI and behaviour. `frontend/` = Angular 20 + Ionic 8 (`provideIonicAngular`, `<ion-app>`) + Capacitor 7 (`android/` generated; iOS needs CocoaPods first). Node 20 on this Mac → Angular 20 / Capacitor 7 (newer need Node 22). Everything installed locally in `frontend/node_modules` (user: never touch the Mac's global packages; Python → venv).
- 1:1 port: each old module = a service/component with the same method names (`frontend/CONVERSION.md` has the file map). `src/styles.css` is a verbatim copy of `style.css` (don't edit separately); `app-root`/`ion-app` are `display: contents` and components use attribute selectors (`footer[app-player-bar]` …) so the DOM is identical. Ionic's global CSS is deliberately not loaded. Cross-component state = `core/ui-state.service.ts` signals.
- Run: `cd frontend && npm start` (port 4280), `npm run build` → `dist/frontend/browser`, `npm run android` / `npm run ios`. `.env` read by `scripts/env.mjs` (same VITE_* names) → git-ignored `src/environments/env.generated.ts`. Assets come from `../public`, song JSON copied to `src/app/data/`.
- Verified against the old app with `frontend/test/*.mjs` (headless Chrome via raw CDP, Node `--experimental-websocket`): DOM identical, screenshots pixel-identical, 22-step click test identical (DOM + localStorage) on desktop and phone, live lyrics identical.
- The old vanilla app in the repo root still exists and is what Netlify deploys until the user switches (Netlify base dir `frontend`, build `npm run build`, publish `dist/frontend/browser`). Any change now has to be made in both until the old one is removed.
- YouTube key referrer restriction must also allow `localhost:4280` and the native app origin. YouTube embeds inside the Android WebView are untested.

## 2026-11-28: SimpMusic architecture (YouTube Music through Django), Angular app only
(Same day this became **App mode's local fallback**, and the app split into Web / App: see the PURPOSE section at
the top. "Everything plays through <audio>" holds for App mode, not Web mode.)
- User asked to rebuild Marrow on SimpMusic's architecture for research (`../SimpMusic_Research_Design.md`, source in `../SimpMusic`): no YouTube Data API. Marrow's look kept; Ionic/Angular app + existing Django backend.
- Backend `/api/v1` (details + endpoint table in `backend/README.md`): `common/ domain/ providers/ services/ api/` packages + Django app `ytmusic` (models). InnerTube client (WEB_REMIX, visitorData, SAPISIDHASH), renderer parsers (fixtures in `backend/ytmusic/tests/fixtures`), yt-dlp stream tiers + Range proxy `stream/<videoId>`, lyrics chain SimpMusic → (Spotify disabled) → LRCLIB → BetterLyrics / YouTube with trace, radio (`next` RDAMVM, continuations), local playlists, likes, playback events → stats, PERF → `ResearchTrace` (research panel + CSV), optional cookie sign-in (Fernet). 60 backend tests.
- Gotchas fixed: googlevideo URLs are bound to the address family too (IPv6 URL fetched over IPv4 = 403) → `YT_FORCE_IPV4`; visitorData fetch is single-flight (continuations are bound to it); SQLite WAL + one background writer thread (was "database is locked"); proxy re-resolves the same tier on the first 403. SimpMusic Lyrics is Cloudflare-blocked from here (trace: blocked). No deno on this Mac (download was not allowed): yt-dlp works without a JS runtime for now; set `YTDLP_JS_RUNTIME` if it breaks.
- Frontend (`frontend/`): songs `yt:<videoId>` with `songAudio` = backend stream URL, so **everything plays through `<audio>`** (also with the screen off). Removed: `youtube.service.ts` (Data API), `audius*.ts`, the YouTube IFrame engine in `player.service.ts`, the card moon. Old `itunes:` cards are matched server-side (`/match`) and fall back to the 30 s preview. New: `core/ytmusic.ts` (API client, `trackToSong`, `YtSettings` in localStorage `ytSettingsLS`), `playback/radio.service.ts` (endless radio, album/playlist queues), `playback/playback-extras.service.ts` (listening events, SponsorBlock), `browse/view.service.ts` + `ytm-view.component.*` (album / artist / playlist / library / local playlist / stats / research / settings pages in the main view; ‹ › arrows = page history), `collection-card`, `track-list`, `playlist-picker`, `library-actions.service.ts`. Now Playing: Up next (collapsed to 1 row so lyrics keep room), artist/album links, Save, "via <provider>" on lyrics, word-level karaoke for RICH_SYNCED, lyrics offset. Search: Songs / Artists / Albums / Playlists + type-ahead. Home: YouTube Music Home shelves + the genre rows (now YT Music searches).
- New styles only in `frontend/src/research.css` (imported at the top of `src/angular-shell.css`; `styles.css` stays the verbatim copy). `environment.apiBase` from `MARROW_API_URL` (default `http://localhost:8000/api/v1`).
- E2E: `frontend/test/ytmusic.mjs` (25 checks, desktop + `MOBILE=1`, live services, cleans up its playlists). `test/functional.mjs` / `compare.mjs` (old vs new identical) no longer apply to search/online rows/playback sources: the Angular app now intentionally differs from the old vanilla app, which is unchanged and still what Netlify deploys (it still uses the YouTube Data API).

## 2026-11-30: share a playlist by link + Bone Blend
- **Share** (`browse/share/share.service.ts`): playlist page ⋯ → "Share · copy link" for own playlists (one stable
  token, live), mixes except Your Episodes (snapshot) and the shared page itself; catalog playlist pages have a
  "Share" pill (snapshot). Link = `https://marrow.fly.dev/listen/p/<token>` (dev: `<origin>/p/<token>`; the native
  app hands out the website link). Copy = `navigator.share` on touch devices, else clipboard + toast "Link copied"
  (Android WebView has no Web Share: clipboard; `@capacitor/share` would give the native sheet). Opening a link:
  `ShareService.start()` (called from the library sidebar) reads the path once, waits for the login gate, opens view
  `shared-playlist` (playlist page, read-only, "Save to your library" = copy). The address stays while that page is
  open (reload works: Caddy's SPA fallback serves the app for `/listen/p/…`), then goes back to `/listen/`.
- **Bone Blend** (`browse/blend/*`, `src/blend.css`; never "Spotify Blend" on screen): Profile → "Start a Bone
  Blend", or the library "+" form's "Or start a Bone Blend with friends". Page = view `blend` (playlist-page look:
  cover from the members' pictures drawn on a canvas, score, Invite, Story, ⋯ Members / Rename / Dig it up again /
  Leave); invite link `/listen/blend/<token>` → view `blend-invite` → Join (`ViewService.replace`). Each song row
  shows whose taste it came from (faces). Story = 1080×1920 PNG (`blend-story.ts`), Share (files) / Save image /
  Copy link. Blends are in the sidebar (`library-items.service.ts`, key `blend:<id>`). Max 10 members, login
  required (guest 403), last member leaving deletes it. Song picking + taste-match formula: `backend/README.md`.
- Backend: `ytmusic.ShareLink`, `Blend`, `BlendMember` (migration 0011, depends on 0010_merge_0009_search_recent_items_0009_taste_profile); endpoints in `backend/README.md`. Tests:
  `ytmusic/tests/test_share_blend.py`, e2e `frontend/test/share-blend.mjs` (two throwaway `e2e_sb_*` accounts).

## Status mail when the developer is away (user decision 2026-12-27, MANDATORY)
When the developer has left a job running ("I am not available") and it finishes (merged / deployed / failed and
stopped), send a short status email in simple Hinglish to **parvpaigwar@gmail.com** from the address Marrow
already uses for its OTP / verification emails (the Fly backend's SMTP settings: never print or copy the secrets).
How: `cd backend && ./fly.sh ssh console -C "python manage.py shell -c \"from django.core.mail import send_mail;
from django.conf import settings; send_mail('<subject>', '<body>', settings.DEFAULT_FROM_EMAIL,
['parvpaigwar@gmail.com'])\""`. Content: what went live (OTA / server / website / APK), test results incl.
failures and why, anything the developer must do. No secrets or tokens in the mail.

## Updates = OTA first, hard update only in rare cases (user decision 2026-12-27, MANDATORY)
- Every change ships by OTA (web bundle) or the server. Listeners must not have to do anything.
- A hard update (new APK + raising MIN_APP_VERSION) only when it is truly needed (rare: native code that can't
  wait). Ask the user first. Native-only parts should stay dormant / optional so the OTA works on the current APK.
- Today: package version and MIN_APP_VERSION stay 1.3.1 until such a rare case.

## Live (OTA) web updates for the Android app (2026-11-30, user decision)
Listeners never update by hand for web changes. `.github/workflows/web-bundle.yml`: every push to main touching
`frontend/` or `public/` builds the phone web app (same env as android-release.yml) and uploads `bundle-<ver>.zip` +
`bundle.json` ({version `X.Y.Z-web.<run>.<attempt>`, url, sha256 checksum, nativeVersion = package.json version}) to the
GitHub PRE-release `web-bundle` (never "latest", so update-check.ts / the landing page still see only APK releases).
`frontend/src/app/core/live-update.ts` (@capgo/capacitor-updater 7.51.23, manual mode, Capgo cloud + stats OFF in
capacitor.config.ts): native only; notifyAppReady every launch (a broken bundle rolls back); checks bundle.json at
launch + on resume (≤ every 30 min, CapacitorHttp), downloads in the background when nativeVersion == the installed
APK's version, switches on the next launch or on resume while nothing plays (never mid-song). A new APK discards old
bundles (resetWhenUpdate). Native changes (Java, permissions, icons, new plugins) still need a new APK: bump
package.json "version" + annotated tag vX.Y.Z → android-release.yml → in-app update popup. Bundles built after the
bump target the new APK only.

## Phone song page gestures + player bar heart (2026-12-02)
- **Player bar heart = a toggle** (`now-playing/like.service.ts`): it used to only ever like (the old likeButton.js
  port; a second tap just toasted "already liked"). Now `LibraryActionsService.toggleLike` (same path as the song
  page / track lists: `likedsongDataLS`, the `likedIds` signal, server `library/liked`), outline grey = not liked,
  green filled = liked (`.likeButton.is-liked`, CSS in `src/now-playing.css`); unlike toasts `unliked`.
- **Seek bar on the phone song page couldn't be dragged**: `src/touch.css` gave every `[role="slider"]`
  `touch-action: manipulation`, loaded after `now-playing.css` with the same specificity, so it beat
  `.App__seek-track { touch-action: none }` → a sideways drag became a browser pan → `pointercancel` → the drag was
  dropped (the player bar's `#progress-container` survived only through its id's specificity). Sliders are
  `touch-action: none` in touch.css now.
- **Swipe = change song** (`now-playing/song-swipe.ts`, installed by NowPanelComponent; phone sheet only): left =
  `nextFromUser`, right = `backwardButton`. Cover + title row follow the finger (rAF, outside the zone, transform /
  opacity), commit past 30% of the width or a fling (> 0.5 px/ms, ≥ 40px), else spring back; reduced motion = no
  slide. The sheet is `touch-action: pan-y` (vertical scroll stays the browser's; direction locked after 10px).
  Ignored when the touch starts on a slider / input / `.App__seek` / queue grip / visualizer / menus / anything that
  scrolls sideways. The click after a swipe is swallowed. Test: `test/np-gestures.mjs` (App mode, 390px touch, 24 checks).

## Jam: listen together in real time (2026-12-02, Spotify Jam / Group Session)
Backend `services/jam_service.py` + `api/views/jam.py` (`ytmusic.Jam`, `JamMember`, migration `0012_jam_sessions`;
endpoint table, transport choice and research notes in `backend/README.md` "Jam"). Frontend `frontend/src/app/jam/`
(`jam.service.ts` = everything that syncs, `jam-page.component.ts` = view kind `'jam'` (id = token),
`jam-banner.component.ts` = pill above the player bar while in a Jam, rendered once in `app.html`).
- **Model = one shared timeline, never audio**: `{song record, positionMs at positionAt (server epoch ms), playing}` +
  Jam queue + `version`. Each member's device plays the song itself through `PlaySongService.playSong` (app = the
  on-device link, web = the video player) and steers its own player onto `positionMs + (serverNow − positionAt)`.
- **Clock**: NTP-style samples, smallest round trip of the last 5 min wins: socket pings (5 after hello, then the
  20 s heartbeat) and HTTP `GET jams/time` (5 at join; every minute only while the socket is down).
- **Transport (2026-12-31, developer approved the plan) = WebSocket while in a Jam + long-poll fallback.** Opened
  on join / start / reload into a Jam, closed on leave / End / logout / app closed; no socket outside a Jam.
  `wss://<api>/ws/jam/<token>`, first frame `{type:"hello", auth, version}` (token never in the URL), server pushes
  `{type:"state", …}` (same JSON as `GET jams/<token>`) to every member on every change; own changes go up the
  same socket (`{type:"state", id, …}` → `ack` with the state); ping / pong every 20 s (Fly closes quiet
  connections; no pong in 10 s → reconnect), reconnect with backoff, immediately on `visibilitychange` → visible
  (app resumed). Server: ONE uvicorn process (`backend/marrow/asgi_app.py`, `start.sh`): sockets in asyncio with
  in-memory rooms (`services/jam_socket.py`), everything else = the unchanged Django WSGI app in 40 threads
  (a2wsgi); after a commit `jam_service` listeners push the Jam to its room (HTTP-made changes too). Fallback /
  old bundles: `GET jams/<token>?since=<version>&wait=25` + `POST …/state` as before (≤ 20 waiting polls, in-process
  Condition), and mixed Jams (socket + old HTTP members) stay in step. No Redis, no new machine. **Rollback:**
  `cd backend && ./fly.sh secrets set MARROW_SERVER=gunicorn` (old gunicorn command; apps fall back to polling).
  Details, protocol, numbers: `backend/README.md` "Jam". Page indicator: `JamService.transport` ('socket' | 'poll').
- **Play = start together**: the member who pressed Play keeps playing and shares a timeline anchored a moment
  ahead (`startAt` = now + 1.2 × round trip + 80 ms, 180–500 ms); paused members seek to the spot and start on
  their synced clock at `startAt` (late arrivals: normal formula + seek). **Pause** carries the exact position; all
  snap to it (> 50 ms off). Measured (70 ms each way + phone-like reconnect costs, `test/jam-latency.mjs`): pause
  ~650 → ~160 ms, seek ~220 → ~160 ms, song change ~680 → ~200 ms, play = ~250 ms by design with players 3–16 ms
  apart (was 40–60 ms).
- **Drift correction** every 250 ms outside Angular: < 40 ms nothing; ≤ 0.6 s → `PlayerService.setRate` (0.92–1.08,
  pitch kept); more → seek (+80 ms lead, 1.5 s cooldown). Web mode's video player only seeks (> 0.8 s).
- **Sharing local actions**: play / pause (`PlayerService.onPlayStateChange`) and seeks (`PlayerService.onSeek`;
  the Jam's own seeks are not shared) = EVERY member (developer's decision 2026-12-31; `canPlayPause` in the
  state). A new song from any route (`ui.nowSong` effect) / Next / Previous = the host, or everyone when the host
  flips "Let everyone control" (`canControl`). Over HTTP changes go out ONE request at a time, merged while one is
  on its way; over the socket they go at once (one ordered connection). Positions carry `at` (server ms) so the
  server anchors them where they were read. The publisher re-anchors the timeline when its song really starts
  (link lookup delay). Others: Next / Previous refused by `NavigationService.setJamGate` (toast "<host> picks the
  songs"); their own song pick is pulled back onto the Jam.
- **Song end**: the driver (host, or the first active member when the host is away and everyone controls) takes the
  Jam queue's first song, else its own autoplay picks and shares one; others wait (gate 'ended'). Repeat one on the
  driver = timeline back to 0. "Play next" (`LibraryActionsService.playNext`) adds to the Jam queue while in a Jam.
- **Ids by mode**: the record (`toJamSong`: id, name, singer, image, song, videoId, duration, artists…) is saved and
  played with playSong, which already handles foreign ids (app matches `itunes:` cards to the catalog, web plays a
  `yt:` record's video id); a library copy of the Jam's song counts as the same song. Mixed-mode Jams play the same
  song but a music video's intro can offset it, so the page says "Listening in the same mode keeps it tightest".
- **App mode = device catalog only (2026-12-27, developer: "Jam must use the internal API, not the official video
  API")**. Audit: App-mode code never reached the Data API / IFrame player (`playWeb` runs only under `isWeb`); the
  report came from the invite flow: the in-app Jam tab STARTED a Jam (no way to join one inside the app) and the
  invite link (`https://marrow.fly.dev/listen/jam/…`) tapped on a phone opens the browser = the website = Web mode =
  IFrame player (+ Data API search for itunes: songs). Fixes: the Jam tab / feature opens the Jam page when not in a
  Jam (Start a Jam + "Join a friend's Jam": paste the invite link → `jamTokenFrom` → invite page → Join, all inside
  the app; no native deep link needed); website pages show a tip "open the app, tap Jam, paste this link"
  (`#jamAppTip`, Web mode only). App members share CATALOG records: `toJamSong` sends a device-matched itunes: card
  as `yt:<videoId>`, and an itunes: card shared before its match is re-shared as `yt:<videoId>` when it really starts
  (re-anchor), so every app member plays that same video via InnerTube (one that already began matching the itunes:
  record itself lands on the same video and isn't restarted; later joiners skip the match). A website member's
  itunes: record (no video id) is matched on each app member's device (`api.match` → device search). Website members
  keep the video player for THEMSELVES only. Hard guards: `PlayerService.playYouTube` and
  `YoutubeService.findYouTubeVideo` refuse in App mode. Test `test/jam-innertube.mjs` (phone B joins by pasting the
  link; no googleapis/iframe_api/embed request from either page, engine 'audio', /player via /__yt + googlevideo or
  blob:, play/pause/seek/Next sync, itunes card → yt: record, website member's itunes record). Note: an ADMIN's
  native app can still be switched to Web mode with the Mode switch (then the whole app is the website pipeline).
- Rules: login required (guest 403), ≤ 10 listeners, one Jam per account (starting / joining leaves the old one),
  host leaving hands over to the longest-standing member, End = closed for everyone (404 `JAM_ENDED` → toast),
  stale Jams (nobody seen for a day) deleted when a new one starts. Reload: `GET jams` finds the Jam again.
- Entry points: Now Playing ⋯ menu "Start a Jam" (`.App__song-menu-jam`, side panel + song page + phone), Profile →
  More → "Start a Jam" (`#jamProfileRow`), invite link `/listen/jam/<token>` (dev: `<origin>/jam/<token>`;
  `JamService.startLinks`, opens after the login gate). Toast kinds `jam*` in `ui/toast.service.ts`.
- Not handled yet: SponsorBlock skips on a follower look like a seek and get pulled back; a host who is away and
  didn't allow everyone to control leaves the Jam stuck at a song's end; the socket on a real phone (screen off with
  the MarrowMedia foreground service, network switches, carrier NAT timeouts shorter than the 20 s heartbeat) and
  screen-off following are untested without a phone.
- Socket tests: backend `ytmusic/tests/test_jam_socket.py` (5, in-memory ASGI); e2e `frontend/test/jam-socket.mjs`
  (26: A + B sockets, D with WebSockets blocked = poll, C = old bundle over HTTP from Node; guest pause/play, start
  together < 50 ms, HTTP ↔ socket in both directions, dropped + stalled socket reconnect, guest song pick refused,
  leave / End close the socket) and `frontend/test/jam-latency.mjs` (numbers; `test/latency-proxy.mjs <listen>
  <target> 70 3 25` = phone-like network). Both need the backend under uvicorn (`MARROW_PORT=8070 sh start.sh`
  with the venv on PATH, or the uvicorn command in `backend/README.md`), not `runserver` (no WebSockets there: the
  app just long-polls).
- Tests: backend `ytmusic/tests/test_jam.py` (16, incl. a threaded long-poll wake-up); e2e `frontend/test/jam.mjs`
  (two Chromes, two throwaway `e2e_jam_*` accounts, App mode: start from ⋯, invite link, join, follow play / pause /
  seek / song change / Jam queue, control rules, phone page, End; measured drift 10–120 ms, pause reaches the other
  browser in ~110 ms). Run on a COPY of the DB (Django `SQLITE_PATH=<copy> runserver 8012`, dev server
  `MARROW_API_URL=http://localhost:8012/api/v1 npx ng serve --port 4298 --live-reload false --hmr false`).

### Jam links open the app (2026-12-31, branch f1231-jamlink; developer: "like an Amazon link opens the Amazon app")
- **New APK (native, dormant until the website APK is rebuilt from main; same version 1.3.1, no tag, MIN_APP_VERSION
  untouched):** `AndroidManifest.xml` MarrowActivity (singleTask, so a link while the app runs reaches the same
  activity) has two VIEW/BROWSABLE filters: verified App Links `https://marrow.fly.dev` + pathPrefix `/listen/jam/`,
  `/listen/p/`, `/listen/blend/` (`autoVerify`), and the custom scheme `marrow://jam|p|blend/<token>`. The website
  serves `/.well-known/assetlinks.json` (`frontend/deploy-web/well-known/assetlinks.json`, copied by the Dockerfile,
  Caddy `handle` = application/json, other `/.well-known/*` = 404) with package `com.parvpaigwar.marrow` + the
  release certificate SHA-256 `E2:2E:F4:03:36:96:DF:8F:E5:EB:36:86:EA:15:B6:B1:5D:E6:E2:AF:D9:3D:DB:26:CC:A9:87:5E:3F:4F:F9:EA`
  (read from the released APKs' public certificate, v1.3.1 and web-bundle/marrow.apk agree). A different signing key
  = update that file. Android verifies at install, so the website (with the file) must be deployed BEFORE phones
  install the new APK, or verification fails until Android retries (then links open the browser = the chooser below).
- **App (OTA):** `core/app-links.service.ts` (`AppLinksService.start()` from the Jam banner): `@capacitor/app`
  `appUrlOpen` (warm) + `App.getLaunchUrl()` (cold; handled once per WebView session via sessionStorage
  `marrowLaunchLinkSS`, since getLaunchUrl keeps answering it after a live-update reload) → `viewForAppLink` (https only
  for marrow.fly.dev; marrow://) → after the login gate: Jam invite page (`jam`, Join = accept; Back = decline),
  shared playlist, Blend invite. Search page / phone Now Playing / Library drawer step aside. The same link twice within
  3 s opens once. Old APKs never get such a link: harmless.
- **Website, Android phones only** (`jam/jam-app-choice.component.ts`, in `app.html` above the login screen): at
  `/listen/jam/<token>` a bottom card "Continue in app" / "Continue in web" BEFORE logging in. App = `jamAppIntent()`
  (`intent://jam/<t>#Intent;scheme=marrow;package=com.parvpaigwar.marrow;S.browser_fallback_url=<this page>?app=missing;end`);
  no app / an APK without the filter → Chrome opens the fallback → "Couldn't open the app" + Get the app
  (`/download/marrow.apk`) + Continue in web (the param is stripped). Web = today's flow (login, invite page, Join);
  remembered per tab (`marrowJamChoiceSS`). While the card shows, focus is kept on it (the login screen's autofocus
  would raise the phone keyboard over it). The Jam page shows "Open in the Marrow app" (`#jamOpenApp`) on Android
  web instead of the old paste tip (`#jamAppTip` removed; pasting the link inside the app still works). Desktop / iPhone:
  web flow only. A browser can't detect an installed app; with verified App Links a link tapped in a chat opens the
  app without the website at all.
- Dev hooks: `__marrowAppLink(url)` (a tap while running), `window.__marrowLaunchUrl` before startup (cold start).
  Test `frontend/test/jam-links.mjs` (37 checks; Django with `ALLOW_GUEST=false` on a DB copy). Checked on the Android
  emulator (debug APK): cold + warm `am start` of both link forms → one `[links] opening jam`, one activity; Chrome
  "Continue in app" → the app; with the v1.3.1 APK Chrome loads the fallback card. Phone-only: App Link
  verification (`adb shell pm get-app-links com.parvpaigwar.marrow`), Chrome's intent:// + fallback, chat apps.

## Sleep timer (2026-12-05, user: "set 1 hour, after exactly one hour the music stops by itself")
`playback/sleep-timer/sleep-timer.service.ts` (`SleepTimerService`: signals `mode` 'timer' | 'end-of-song' | null,
`active`, `remainingMs`, `label`, `fading`; `openPicker()`, `start(minutes | 'end-of-song')`, `extend(min)`, `cancel()`),
`sleep-picker.component.ts` (rendered once in `app.html`; bottom sheet with drag-to-close on phones, small dialog on
desktop; NavStack overlay 'sleep', Escape / Back / backdrop / ✕ close it), `src/sleep-timer.css`, toast kinds
`sleep` / `sleepSet`. Presets 5 / 10 / 15 / 30 / 45 min, 1 h, 2 h, Custom (hours + minutes steppers), End of this song;
while running: ring + "Pausing in 12:34 · at 01:20", +5 / +15 min, Turn off. Entry points: desktop player-bar
equalizer-bars menu ("Sleep timer" + time left) and a moon badge with the countdown in the player bar; phone Now
Playing page: moon (+ countdown) in the small tools row, and the ⋯ song menu (also on the desktop song page).
- Wall-clock deadline (`Date.now()`), checked by a self-scheduling timeout (1 s; 150 ms while fading), on every
  player time update / play-state change, and on visibilitychange / pageshow / focus. A deadline missed while the page
  slept pauses as soon as JS runs (no fade; console `[sleep] timer ended (late…)`).
- Last 30 s (half the timer if shorter) fade through `PlayerService.setFade()` (multiplies the listener's volume,
  slider untouched, also applied to a song that starts mid-fade), then `PlayerService.pause()` (new: pauses either
  engine, keeps song + position, the start / resume watchdogs stand down); a song still being looked up is cancelled
  like the Pause button does. Volume restored right after (700 ms for the video player). Play continues the song.
- End of this song: `NavigationService.setSleepGate` runs FIRST in onEnded (before Jam / repeat-one / next), so the
  song just stays paused at its end. A song that failed to load (error) still skips and keeps the mode armed.
- `marrowSleepLS` = {mode:'timer', deadline, total} | {mode:'end'}: a reload keeps it; logout (a signed-in user →
  none / another) or the login gate cancels it. Dev builds: `__marrowSleep(seconds | 'end' | 0)`.
- Test: `test/sleep-timer.mjs` (App mode; 45 checks: fade + pause at 8 s, no next song, volume back, toast, Play
  resumes, presets / custom / extend / turn off, reload keeps it, Back / Escape, End of song with Repeat one, missed
  deadline after a freeze, phones 390 / 360 sheet geometry) → screenshots `test/out/sleep-timer/`.
- Untested: the website's video player (web mode isn't played in tests: API quota) and real phones with the screen
  off (relies on MarrowMedia's foreground service keeping JS alive; on wake the late check pauses anyway).
## Greeting by the clock + drag-to-reorder handles (2026-12-05)
- **Greeting** (`core/greeting.ts` `GreetingService`, used by `browse/m-home` and `browse/main-view`, `#greeting`): the
  device's own clock (`new Date().getHours()`): 5–11 Good morning, 12–16 afternoon, 17–20 evening, 21–4 night, plus
  ", <Name>" (display name or username, first word, letters only, ≤ 12 chars; none for guests). Tagline = one of 4
  bone lines per part of the day, picked once per part per page load. A 60 s timer + visibilitychange + focus
  (outside Angular's zone; signals only change when the part changes) keep it right when the app stays open.
- **Reorder** (`ui/drag-reorder.ts` `DragReorder`, one engine for the Now Playing queue and playlist pages
  (`browse/track-list.component.ts`)): a ≡ handle (`.pl-grip` / `.App__queue-grip`, `fa-grip-lines`) on the FAR
  RIGHT of each row (own column; hidden while filtering / on shared playlists). Pressing it lifts the row at once
  (touch too: `touch-action: none`, the page never scrolls); a mouse may also grab the row after 6 px. The lifted row
  follows the pointer (transform + scale 1.025, `.is-lifted` shadow), the others slide by one row (transform
  transitions), near the scroller's top / bottom edge (nearest scrolling ancestor: queue box, phone song page, main
  view) it auto-scrolls; let go → it glides into its slot, then the data moves (zone.run) and the inline transforms
  are cleared in the same task (no flash). Escape / pointercancel = back to where it was. All writes in rAF outside
  Angular. Saving unchanged: own playlists `PUT library/playlists/<id>/order`, mixes preference `playlistOrders`,
  queue `PlayQueueService.moveUpNext/moveUpcoming`; Alt+↑/↓ (rows) and ↑/↓ on the queue handle still work. Queue:
  the "Now playing" row is highlighted with its equalizer in the handle column; rows show "artist • 3:16" when the
  length is known (playlist rows on phones too). Test: `test/greeting-reorder.mjs` (USER_NAME / PASS of a verified
  account; touch drags via CDP; screenshots in `test/out/greeting-reorder/`). `test/queue-ui.mjs` now expects the
  equalizer right of the title.
## Equalizer (2026-12-05, user: "an equalizer like the Flow Equalizer app")
Same feature set as that app, in Marrow's look (no name / logo / art copied): 5 / 10 / 12 bands (±12 dB), independent
switches for Bands, Bass boost, Virtualizer (3D / wider stereo), Volume boost and Limiter (threshold, ratio, attack,
release, post gain), 15 genre presets + the listener's own saved presets, auto-apply a preset when headphones / a
speaker connect (and another for the phone speaker; best effort: `devicechange` + output count), backup / restore
(JSON file) + the account copy. Entry points: player-bar equalizer-bars menu → "Equalizer", song page ⋯ menu →
"Equalizer" (phones too); `EqualizerService.open()` for anything else (features hub).
- Files: `playback/equalizer/` = `equalizer.service.ts` (state, persistence, routing, source hook, dev hook
  `window.__marrowEq`), `eq-model.ts` (bands, presets as log-frequency curves, sanitize), `eq-graph.ts` (Web Audio
  chain), `byte-stream.ts` (MediaSource feeder), `equalizer-sheet.component.ts` (overlay `equalizer` in the back
  stack; phones = full-height bottom sheet, desktop = dialog) + `src/equalizer.css`. Shared graph in
  `core/audio-route.ts` (`routeElement`: element → source → input → [EQ chain] → output → speakers; the visualizer's
  analyser taps `output`). `PlayerService.setSourceHook / restartSource / currentUrl`. Settings: localStorage
  `marrowEqLS` + preferences key `eq` (backend ALLOWED_KEYS), applied before the first song.
- **OTA, no new APK (finding 2026-12-05).** Web Audio on the one `<audio>` element everywhere. googlevideo sends CORS
  only to YouTube's own origins (curl with Origin music.youtube.com / www.youtube.com → `Access-Control-Allow-Origin`;
  https://localhost (the app's WebView), capacitor://localhost, http://localhost:4301, https://marrow.fly.dev, null →
  no header; OPTIONS → 400), so a direct catalog URL routed into Web Audio would go silent in the app. Fix in web code:
  with the EQ on (or once routed) the app fetches the song's bytes over CapacitorHttp (the phone's IP, no CORS) in
  512 KB ranges and appends them to a MediaSource (itag 140 = fragmented MP4 with a sidx box; webm/opus works
  sequentially); the element plays a same-origin `blob:` URL, which can be routed. Whole song fetched ahead (keeps
  playing with the screen off), long episodes 7 min ahead + old parts removed, sidx-based jumps for far seeks, a
  failed range → `endOfStream('network')` → the player's normal fresh-link recovery. Turning the EQ on mid-song
  reloads the song at the same second through the MediaSource. Rejected: a native `android.media.audiofx` plugin
  (needs an APK; session 0 is deprecated and the WebView doesn't publish its audio session), Capacitor's built-in
  `/_capacitor_http_interceptor_` proxy (needs `CapacitorHttp.enabled` in the APK's config + patches every fetch).
- EQ off (default) = the element is NOT routed at all (playback exactly as before). Browsers can't undo a routing:
  switching off later bypasses the chain (input → output) until the next launch / reload.
- Web mode's video player (cross-origin iframe) can't be tuned: the sheet shows a gentle note; previews are tuned.
- Test: `frontend/test/equalizer.mjs` (App mode; `marrowEqBytesLS=1` forces the MediaSource path in a browser so the
  app's path is tested end to end through the dev proxy). Screenshots `frontend/test/out/equalizer/`.
- Untested without a phone: AudioContext + MediaSource with the screen off on Android (the context is resumed on
  `play` / `statechange` / visibility; a system-suspended context = silence until resumed), CapacitorHttp throughput
  for the ranges (the visualizer already uses the same transport), auto-apply on Android WebView (output devices may
  not be listed).
## Offline downloads (2026-12-05, user: "a Download button in the app; nothing may load our server, the website must stay proper")
`frontend/src/app/playback/downloads/` (`downloads.service.ts` = `DownloadsService`: `open()`, `download(song)`,
`downloadMany(songs)`, `remove(id)`, `toggle`, `cancel`, `state(song)` / `isDownloaded` signals; `download-store.ts`,
`download-fetch.ts`, `download-button.component.ts`, `download-all.component.ts`, `downloads-page.component.ts`,
`download-sheet.component.ts`, `download-settings.component.ts`, `offline-banner.component.ts`), `src/downloads.css`.
- **Zero server load, OTA only (no APK needed):** no endpoint, no table, no native plugin / permission / npm plugin.
  The device resolves the audio link itself (`YtMusicApi.deviceStream` → `core/device/player.ts`, AAC itag 140 first)
  and fetches it in 1 MB ranges, 2 at a time, straight from googlevideo (phone: CapacitorHttp, base64 bodies decoded;
  browser App mode: the dev proxy `/__yt/gv` or the Marrow bridge; without the device engine → `NO_DEVICE`, never
  Django). A 401/403/404/410 = expired / refused link → `invalidateAudio` (next player client) and resolve again,
  keeping the bytes already fetched when itag + size match.
- **Marrow's own songs (2026-12-05, user tested "Night Changes"):** numeric ids download too, key `own:<n>` (catalog
  = `yt:<videoId>`, unchanged): the song's own file (`songAudio`, Cloudinary mp3; a CORS CDN, not our server) in the
  same ranges, mime from the extension (`audio/mpeg`), no device resolve / client blame. They play back under their
  numeric id (`toSong` uses the songsLS record), offline from blob: like the rest (PlaySongService's own-file branch +
  warmNext). iTunes 30 s previews (`itunes:<n>`) stay NOT downloadable. A download that comes back empty / short /
  not the advertised size is a failure (410 → fresh link), never stored.
- **Storage = IndexedDB inside the WebView** (APK 1.3.0+: real files instead, see "Downloads as files on the phone") (db `marrowDownloads`: `meta` index, `audio` = one Blob per song,
  `covers` = small cover Blob; written in ONE transaction). `navigator.storage.persist()` at the first download;
  the page shows `storage.estimate()`. Files belong to the DEVICE (logout keeps them, whoever is logged in sees them).
  Queue in localStorage `marrowDlQueueLS` (resumes after a restart; waits while offline), Wi-Fi only `marrowDlWifiLS`
  (`navigator.connection.type === 'cellular'`; unknown type = downloads run), sort `marrowDlSortLS`.
- **Playback:** `PlaySongService` asks `downloads.localUrl(song)` first → a blob: URL into `<audio>` (also for
  `warmNext`), so autoplay, queue, resume, Jam, visualizer (ranged blob fetch works) and lock screen are unchanged; a
  stored file that errors falls back to the network once (nobody blamed). Offline (`offlineMode`): NavigationService
  only takes downloaded songs from the queue (`playableOffline`), then the next song of Downloads (`nextOffline`).
- **UI:** download button (arrow → dashed ring queued → progress ring → check; tap on done asks "Remove?" inline,
  3 s) on the Now Playing song page + phone page (search result rows: in their ⋮ menu since 2026-12-10); "Download / Downloaded / 3 of 10" pill on
  playlist / album / Liked Songs pages; ⋮ item in track lists + the home song menu; badge on downloaded rows / cards;
  Downloads page (view kind `'downloads'`, pinned in the sidebar under Liked Songs + a library chip + Profile →
  Settings row with the Wi-Fi switch); Home "You're offline · Downloads" banner.
- **Website (Web mode):** the same buttons (ONE UI) open "Downloads live in the Marrow app" with the APK link
  (`/download/marrow.apk`); nothing is fetched (full songs there are a cross-origin video player that can't be saved).
- Limits / risks: the browser may evict non-persistent storage under pressure; whole songs are held in memory while
  they download (≈4–8 MB each, 2 at a time); covers can fail with 429 from the image hosts (retried, and backfilled
  from the Downloads page); googlevideo links expire after ~6 h (resolved right before each download); the native
  CapacitorHttp path is tested only with a mock (`test/downloads-native.mjs`), not yet on a phone. (Font Awesome +
  Figtree are bundled since 2026-12-27, so an offline cold start draws every icon.)
- Tests: `frontend/test/downloads.mjs` (App mode, desktop 47 checks, `MOBILE=1` 390 / `WIDTH=360` 48: progress
  ring, 403 re-resolve, page + sizes, CDP offline playback from blob:, offline autoplay, remove, reload + queue
  resume, Download all, no audio request to Django, Web-mode sheet without requests; screenshots
  `test/out/downloads/`), `node test/downloads-native.mjs` (12, mocked CapacitorHttp).

## Downloads as files on the phone (2026-12-14, APK 1.3.0 + OTA)
**Why downloads vanished after an update (investigated, evidence in code):** NOT the OTA bundle switch:
`@capgo/capacitor-updater` switches with `bridge.setServerBasePath()` which reloads the SAME `appUrl`
(`https://localhost`, `androidScheme: 'https'`, unchanged since the first APK), so IndexedDB (per origin) is the
same; `resetWhenUpdate` only goes back to the built-in bundle and deletes bundle folders (no WebView storage is
touched; nothing in the plugin or in Marrow calls deleteDatabase / WebStorage). An APK update through the installer
(same keystore) keeps app data too. IndexedDB only disappears with the APP DATA: uninstall + install (e.g. the APK
from the website after an "App not installed" signature clash with an Android Studio build, or the one hand-update
from 1.0.x done as uninstall), Settings → Clear storage, or the WebView evicting best-effort storage when the phone
runs low on space (`navigator.storage.persist()` was asked only at the first download, and the Android WebView has
no grant prompt). Tell-tale for the user's case: if they were also logged out after the update, the app data was
wiped (reinstall / clear). JS fix shipped OTA: persist() is asked at every start. Real fix: files outside app data.
- **Plugin `MarrowFiles`** (`android/.../marrow/files/MarrowFilesPlugin.java`, registered in MainActivity; manifest
  `WRITE_EXTERNAL_STORAGE maxSdkVersion 28` only; compiles with `./gradlew :app:compileDebugJavaWithJavac`). Default
  folder **Music/Marrow Music** (Android 10+: MediaStore `RELATIVE_PATH`, IS_PENDING, no permission for own files;
  6-9: public Music dir as files, permission asked at the first download). "Choose folder…" = SAF
  `ACTION_OPEN_DOCUMENT_TREE` (opens at Music/Marrow Music) + persistable read/write grant; "Use Music/Marrow Music"
  goes back. Files stay where they were saved when the folder changes.
- **Transfer:** the phone downloads the URL itself (`fetch`): 1 MB `Range` requests with HttpURLConnection into a
  private part file (`files/dl-parts/`), resumable; a 401/403/404/410 → JS invalidates the player client, resolves a
  new link and continues the part if itag + size match (else restart). Nothing big crosses the bridge (no OOM). Same
  phone network = the IP the googlevideo link is bound to; Cloudinary own songs the same way. `commit` copies the part
  into the folder as **"Artist - Title.ext"** (cleaned for FAT, ≤ 150 chars, " (2)" when taken; ext from the
  container: m4a / mp3 / webm…; MediaStore infers the MIME from the extension so it doesn't append its own).
- **Index = `Marrow Music.m3u`** in each folder: a real playlist other players see, whose `#MARROW:{json}` lines carry
  the song metadata (a .json can't live in Music/: MediaStore only takes audio / playlist types there). Startup
  `list()` merges every readable folder (default + every picked folder still granted): songs found are added
  (reinstall / cleared data), songs whose file was deleted elsewhere are dropped (index line too).
  After a reinstall on Android 10+ the old files belong to the previous install: "Choose folder…" → the Marrow Music
  folder brings them back ("Dug back up", toast `dlFound`); the picker note says so.
- **Playback:** `read({uri, offset, length})` chunks → Blob → blob: URL (seeking works, visualizer / EQ fetches and
  warmNext unchanged). Not `Capacitor.convertFileSrc`: its local server answers Range requests with the file from
  byte 0 (seeks break) and has no path for MediaStore / SAF files on Android 10.
- **Migration:** at start (+2.5 s), IndexedDB downloads (no `file`) are streamed into a part (512 KB base64 chunks) and
  committed; the IndexedDB audio is deleted only after the file is confirmed (same size). IndexedDB keeps the index
  entries (`DownloadMeta.file = {uri, name, folder}`) + covers.
- **Remove** = delete the file + its index line (+ IndexedDB entry). Files of a previous install can't be deleted by
  MediaStore without a user prompt (not done; pick the folder via SAF first, then they delete normally).
- **Old APKs (no plugin) + new OTA bundle, website:** unchanged (IndexedDB / "in the app" sheet) + persist().
- JS: `playback/downloads/download-files.ts` (plugin wrapper, `safeFileName`, `extFor`, `readFile`),
  `downloads.service.ts` (`onDevice`, `folder`, `chooseFolder`, `useDefaultFolder`, `syncFolder`, `migrate`),
  `download-location.component.ts` (Downloads page settings + Profile → Settings), toasts `dlFolder` / `dlFound` /
  `dlFolderFail`, CSS end of `src/downloads.css`. Mock: `window.__marrowFilesMock` (dev builds).
- Test: `test/downloads-folder.mjs` (mocked plugin with its own "phone storage" DB that survives a simulated
  reinstall; desktop 31/31, `MOBILE=1` 31/31); `test/downloads.mjs` still passes. Untested without a phone: the real
  MediaStore / SAF calls (insert MIME rules per Android version, .webm → .weba fallback), Android 6-9 permission flow,
  reading an old install's index with READ_MEDIA_AUDIO.

## Pause when headphones / Bluetooth go away (2026-12-10, user report on v1.1.1)
Like every music app: unplugging wired headphones or a Bluetooth audio device disconnecting PAUSES (it used to keep
playing on the phone speaker). Native (needs a new APK): `media/NowPlaying.java` registers a receiver for
`AudioManager.ACTION_AUDIO_BECOMING_NOISY` while the player is shown (playing or paused; `ContextCompat.registerReceiver`
with RECEIVER_EXPORTED: protected system broadcast, NOT_EXPORTED would add a permission the system sender lacks on
Android < 13), unregistered on `clear()`. `MarrowMediaPlugin` sends JS the event `becomingNoisy` (or, if the web app
has no such listener, a plain `pause` action). JS (`playback/media-session.service.ts becomingNoisy`): only if playing
or loading → the player bar's Play button (`NavigationService.pauseButton`: pauses / cancels a loading song; bar, lock
screen and resume stay right); the same unplug from two sources counts once (3 s). OTA fallback (`watchOutputs`):
`devicechange` + `enumerateDevices` real `audiooutput` count dropping. It never fires without a media permission (ids
empty) and the Android WebView lists no audio outputs, so on the phone with APK 1.1.1 there is NO reliable JS signal:
only the new APK fixes it. Dev hook `window.__marrowBecomingNoisy()`. Test: `test/noisy.mjs` (desktop 10/10,
`MOBILE=1` 10/10). Untested on a phone (Java compiled only by CI).
## Play from earbuds / notification after a pause (2026-12-14, user report on APK 1.1.1 / 1.2.0)
Report: pause from Bluetooth buds, then Play on the buds or the notification → sometimes nothing starts ("not
clickable"). Causes found and fixed (branch `f1214-resume`):
- **Native (APK ≥ 1.3.0)**, `media/`: (1) the JS hid the player after 10 min paused → session inactive, foreground
  service gone, process cached / frozen, and no media-button receiver → the buds' Play went nowhere (or to another
  app). Now `PAUSED_KEEP_MS` = 60 min (JS, OTA) and a non-exported receiver `MediaButtonEvents.java` is the session's
  `setMediaButtonReceiver` (mutable PendingIntent, explicit): a key while no session is active reaches `NowPlaying`;
  a Play-type key then shows the paused player again (`restoreForCommand`: state PAUSED, session active, service back;
  hidden again after 30 s if the web app never answers). (2) The buds' PLAY_PAUSE / HEADSETHOOK key was decided by
  MediaSessionCompat from OUR PlaybackState; out of step with the page it became a "pause" that did nothing. Now
  `onMediaButtonEvent` sends `playpause` (HEADSETHOOK: double press = next) and JS decides from the real element.
  (3) Notification button = explicit PLAY or PAUSE (what it shows; old PLAY_PAUSE intent still handled), started with
  `getForegroundService` on Android 8+ (a plain getService start from the background is refused). (4) Plugin events
  carry `at` (press time); play / playpause / next / previous are kept with `retainUntilConsumed` while the page has
  no listener (reload after a live update) and JS ignores presses older than 30 s.
- **JS (OTA)**: `media-session.service.ts handleNativeAction` decides from `player.getPlaybackTime().playing` (not a
  remembered flag); Play while already playing re-reports "playing" (fixes the notification); Play while a song is
  loading → `player.toggle()` (restarts a stale lookup, never cancels it); the website's navigator.mediaSession
  handlers use the same code. `NavigationService.pauseButton`: Pause while a song that already played re-buffers
  mid-song (ring spinning) used to take the "cancel the lookup" path → the song was forgotten → the next Play did a
  whole new lookup (~7 s, from the resume point; on a phone "nothing happens"). Now `PlayerService.rebuffering()`
  (new, 1 line) makes it a normal pause. Expired / refused links after a pause were already handled (`resumeAudio`,
  RESUME_TIMEOUT, `recoverAt`).
- Dev hooks: `window.__marrowMediaMock` (stands in for the plugin, set before the app starts),
  `window.__marrowMediaLog` (last 50 presses: action, playing, loading, what was done), `__marrowMediaAction(a, t, at)`.
- Test: `test/resume-remote.mjs` (A = mocked plugin, B = navigator.mediaSession; pause/play, buds key, Play while
  playing, Pause while re-buffering, page frozen via CDP, old link 403 via CDP Fetch, clock + 7 h, 60 s old press,
  Play during Next's lookup): desktop 43/43, `MOBILE=1` 43/43. Also green: `noisy.mjs` 10/10 + 10/10,
  `autoplay.mjs app` desktop + phone, `media-resume.mjs` 14/14 (its CDP port is now `CDP_PORT`).
- Untested without a phone (Java compiled only by CI): real buds / AVRCP keys, the receiver after a long pause, FGS
  restart from the background on Android 12+ (media-button / notification exemptions), the WebView renderer while
  paused for long, retained events across a live-update reload. Not handled: a process Android killed while paused
  (no WebView, nothing to resume; would need a MediaBrowserService for media resumption), audio focus.

## Earbuds / notification Play after 5–10 min paused (2026-12-27, live report: Realme RMX3521, Android 14, APK 1.3.1)
Report: pause, wait 5–10 min, then the earbuds' Play or the notification's Play does nothing until the app is opened.
Short pauses work. Root cause (LIKELY, not confirmed on the phone): nothing plays → the 60 s wake-lock grace ends and the
phone's battery manager (ColorOS / Realme freezes idle background apps even with a media foreground service; stock
Android 15 does something similar for a media FGS paused > 10 min) freezes Marrow's process and/or its WebView renderer.
The press still reaches Android / the native session, but the JS "action" listener only runs when the app wakes up
(usually when it is opened), and JS then DROPPED it: presses older than 30 s counted as "kept across a reload".
Checked: the foreground service stays in the foreground while paused (never stopForeground(DETACH)); Capacitor never
calls pauseTimers (KeepRunning true); an expired link after a long pause is already handled (`resumeAudio`).
- **OTA (frontend/src)**: `playback/media-session.service.ts`: a 15 s heartbeat + Page Lifecycle `resume` notice when
  the page was asleep (no timer ran for > 90 s; a hidden silent page still gets ≥ 1 timer/min) and remember those
  stretches. A press older than 30 s that was pressed WHILE this page was asleep (and after the page started, so not a
  reload's kept press) is acted on up to 5 min late (play / playpause (= play: nothing played then) / next /
  previous; several waiting presses = one burst, 3 s). Older → "late: too old", nothing starts by surprise. Every
  native press + every sleep goes to the admins' Playback log (`[media] press play 120 s late (page was asleep) → …`,
  `page was asleep 412 s (paused, hidden)`), so the next phone report shows whether the press arrived, and how late.
  `playback/background-play.service.ts` + `browse/background-play-setting.component.ts` (Profile → Settings, Android
  app only): "Play after a long pause" explains it and fixes it: new APK → Android's one-tap "let it run in the
  background" dialog + ✓ when allowed; APK 1.3.0 / 1.3.1 → opens Marrow's App info (`MarrowLocalMusic.openSettings`:
  Battery → allow background activity / Unrestricted); older → text only. After a late press: ONE toast "Your phone
  put Marrow to sleep" [Allow / Settings] (≤ 3 times, 3 days apart; localStorage `marrowBgHintLS`). Plugin proxy moved
  to `playback/marrow-media.ts`. Dev hook `window.__marrowBackgroundPlay`.
- **Needs an APK (optional, separate commit "needs APK (optional)")**: `MarrowMedia.batteryStatus()` /
  `requestBatteryExemption()` (PowerManager.isIgnoringBatteryOptimizations + ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
  manifest REQUEST_IGNORE_BATTERY_OPTIMIZATIONS). The JS works without it (calls reject → App info fallback).
- What OTA alone does NOT fix: while the phone keeps Marrow frozen, no JS runs, so the press still waits until
  something wakes the app (opening it). The real cure is the battery setting (now one tap away) or the APK dialog.
- Test: `test/resume-remote.mjs` (+ steps 10–12: clock jumps 4 / 10 / 3 min while the page is CDP-frozen; a 2 min late
  play-pause pair plays once at the same second; a 6 min old one doesn't; hint + Allow; Settings row; step 8 now
  presses before the page started): desktop 56/56, `MOBILE=1` 56/56. Also green: `noisy.mjs` 10/10 + 10/10,
  `media-resume.mjs` 14/14, `autoplay.mjs app` desktop + phone (run them one at a time: two at once on one dev server
  made a seek-to-end flaky). Untested without the phone: whether the press really is queued and delivered on wake
  (vs dropped), the ColorOS freezer itself.

## Offline never logs out; everything recovers when the network is back (2026-12-10)
User report (Android): offline → Profile "Not logged in", plain initial avatar, skeleton covers; still logged out
after the network came back until the app was restarted. Cause: at startup `auth/me` failed offline, so
`AccountService.user` stayed null (the token was kept, but nothing showed who it was) and nothing ever asked again.
- **Cached user per token**: localStorage `marrowUserLS` = {k: FNV hash of the token, user} (written by an effect on
  every user change, used only while it matches `marrowTokenLS`). Shown at once at startup, also offline.
  `AccountService.validate()` = auth/me: ONLY a 401 (INVALID_TOKEN / revoked) logs out (`forget()`: token + cache
  gone, Log in screen); no network, timeouts, 5xx never do (`isNetworkError`).
- **Reachability** `core/network.service.ts`: `netStatus` (plain module) is told by `YtMusicApi.request()` (fetch threw
  = down, any HTTP answer = up) and by the window 'offline' event. `NetworkService` probes `GET config` while down
  (backoff 3 s → 60 s) and at once on 'online', app resume (`@capacitor/app`) and when the page becomes visible.
  First answer after being down → `back` → AccountService re-checks the login → **`AccountService.reconnects`**
  (bumped; not a login change) → preferences load + send waiting keys, taste deltas + seeds (`TasteService.refresh`),
  library playlists / saved items, blends, search history (only if its load failed), What's new (if empty), home
  rows (`OnlineRowsService.recover()`: rebuilt only when some row failed; podcast rows too), skeleton covers
  (`image-fallback.ts retryFallenCovers`: a fallback keeps the URL in `data-cover-original`).
- **Likes outbox** (`LibraryActionsService.sendLike/flushLikes`): localStorage `marrowLikeOutboxLS` {scope u<id> |
  guest: {songKey: {like, track}}}, latest change per song wins, sent at startup / login and on every reconnect;
  dropped only when the server answered (or refused for a non-network reason).
- The existing "You're offline · Downloads" banner on Home (downloads feature) is the only offline indicator.
  No new packages (`@capacitor/network` isn't installed; the window events work in the Android WebView). All OTA.
- Test: `frontend/test/offline-auth.mjs` (Django with `ALLOW_GUEST=false` on a DB copy, `SQLITE_PATH` + `PY` for the
  verify step; desktop 28/28, `MOBILE=1` 28/28): offline reload keeps name / picture / profile / no Log in screen,
  like + preference made offline reach the server after reconnect without a reload, home rows + covers come back,
  server down without an 'offline' event recovers via the probe, a token revoked on the server logs out.
## Offline cold start draws the whole UI (2026-12-27, branch f1227-offline-ui, OTA)
User report (APK 1.3.1 + OTA): "offline, I open Marrow and the player UI breaks: the buttons don't show". Cause: the
icon font (Font Awesome 6.0.0 CSS + webfonts from cdnjs) and the text font (Figtree from Google Fonts, `@import` at the
top of `styles.css`) were the only things the shell needed from the internet; at an offline cold start (empty WebView
cache) every icon button drew empty (play / pause / next / shuffle / repeat / heart / + / tabs). Also offline: the
player bar's cover fell back to the skeleton record with `padding: 12%` (of the WIDE `.music` row) → a ~100 px cover
pushed the whole desktop bar down and cut the times off.
- **Bundled** in `frontend/src/fonts/` (listed first in angular.json "styles", so the build hashes them into
  `media/`): `fontawesome.css` (FA 6.0.0 all.min.css; .ttf fallbacks + FA5 / v4 alias faces removed, woff2 only),
  `webfonts/fa-solid-900 / fa-regular-400 / fa-brands-400.woff2` (unchanged, full: icon names are also built in TS, so
  no subsetting), `figtree.css` + `webfonts/figtree-latin(-ext).woff2` (variable 300–900, Google's own files +
  unicode ranges). Licences in `src/fonts/NOTICES.txt` (shipped as `/fonts/NOTICES.txt`): FA Free = icons CC BY 4.0,
  fonts OFL 1.1, CSS MIT; Figtree OFL 1.1. `index.html` no longer links any CDN. Added: fonts 285 KB (woff2, already
  compressed) + ~83 KB CSS (≈ 18 KB gzipped) → styles bundle 306 → 389 KB raw; OTA zip ≈ +300 KB.
- Icons whose names don't exist in FA 6.0.0 drew empty online too: `fa-display` → `fa-desktop` (player bar "Connect to
  a device", report page), `fa-chart-simple` → `fa-chart-column` (admin), `fa-person-walking-arrow-right` →
  `fa-right-from-bracket` (Jam / Blend Leave). Use only names in `src/fonts/fontawesome.css` (6.0.0).
- Missing glyph never collapses a button: player bar / tab bar / Now Playing buttons already have fixed sizes; the
  Browse button (top bar, sized by its glyph) got a matching `min-width`; bar cover fallback padding fixed (7 / 6 px).
  Rules at the end of `src/angular-shell.css`.
- No runtime network dependency is left for drawing the shell (offline only covers from image hosts fail → skeleton
  records, as before).
- Test: `frontend/test/offline-ui.mjs` (production build via `test/serve-dist.mjs`, Django on a DB copy; throwaway
  `e2e_offui_*` account): online load → browser cache cleared → every request that is not an app file fails (CDP
  Fetch: other hosts, Django, /__yt) → reload: no stylesheet / font / script from another host, FA + Figtree loaded,
  play glyph from the bundled font, every player / tab button ≥ 20 px with a glyph and not covered, same sizes +
  pixels as online, bar cover keeps its size, shuffle / like / Library tab react to clicks, brand font loads; plus
  "no icon-only button shrinks with all glyphs removed" on Home + Now Playing. `BASELINE=<out dir of a run on the old
  build>` compares the online look. Results: old build desktop 7/16, phone 8/17 (the bug); new build desktop 20/20,
  `MOBILE=1` 21/21, `WIDTH=360` 18/18; online look vs the old build: same buttons / sizes / positions / glyphs, control
  pixels identical. offline-auth 28/28 + 28/28 still pass. downloads.mjs: songs' audio refused by the catalog's bot
  check from this Mac during the run ("Sign in to confirm you're not a bot", same test on main passed minutes earlier);
  nothing in the downloads code changed.

## "Save to playlist" (+) on search rows and in the player bar (2026-12-10)
User (Android screenshots): the search rows' ⬇ button became a + and the player bar got a + too; both open the
existing "Save to playlist" picker (`LibraryActionsService.openPicker` / `addCurrentToPlaylist`, the same as the song
page's +: desktop pop-over, phone bottom sheet above the player bar; Back closes it through the existing 'menu'
overlay in `app.ts`). OTA only (no APK).
- Search rows (`browse/song-card.component.ts` input `actionsRow` + output `menu`, used by
  `browse/search-page.component.ts` for the Top results list and the Songs groups): `.cardAdd` (+) and `.cardMore` (⋮)
  at the row's end. ⋮ / long-press / right-click = the home song menu (`home-viz/song-menu.component.ts`: Play next,
  Save to playlist, Like, **Download**, Go to artist), so Download moved there; a downloaded song keeps the badge on its
  cover. The song menu now closes on the search body's scroll too and opens upward whenever it would reach the player
  bar (measured height, was a fixed 150 px). CSS at the end of `src/search-page.css`.
- Player bar (`now-playing/player-bar.component.ts`): `.App__bar-add` (+) before the heart in `.love`, same size as the
  heart (32 desktop, 44 phone, 40 below 400 px). CSS at the end of `src/now-playing.css`.
- Test: `frontend/test/add-to-playlist.mjs` (App mode; makes one verified throwaway `atp_*` user, so it needs
  `DB=<the SQLite copy the API runs on>`; desktop 32/32, `MOBILE=1` 390 33/33, `WIDTH=360` 33/33; screenshots
  `test/out/add-to-playlist/`). `test/downloads.mjs` now starts its downloads from the rows' ⋮ menu (desktop 56/56).
## Start-of-song stutter: catalog songs through the MediaSource, always (2026-12-14, branch f1214-stutter, OTA)
User report (Android app): songs never played before play ~1 s, stop, play 1 s… for the first 20–30 s; songs played
before are fine. Measured from this Mac (a Jio IP, like the phones) with Node probes on device-resolved links and
`frontend/test/start-stutter.mjs` (headless Chrome, CDP throttling 4g ≈ 9 Mbps / slow 1.6 Mbps, 150 ms, CPU 4×):
- **Root cause: googlevideo paces whole-file requests.** A plain `<audio>` can only ask for `Range: bytes=0-`; for
  many links googlevideo then sends ~2× playback speed in 16 KB lumps with gaps (a 12 MB song: 32 KB/s every time,
  in-app a long song got 120 / 300 / 501 KB after 5 / 10 / 15 s), and sometimes nothing at all for 15 s at the
  start of a fresh song (first test run: two songs stuck at 0:00 until the 15 s watchdog). Bounded ranges of the
  same link come at 1–3 MB/s. That matches "1 s play / 1 s stop until ~30 s in" (the buffer only grows at ~1×
  once the next-song warmer shares the link) and "played before = fine" (the WebView's HTTP cache has the bytes).
- Competition at the start: the next-song warmer (`PlayerService.preloadNext`) started 2–8 s into every song and
  downloaded the whole next song in parallel (up to 3.3 MB in the first 10 s); the visualizer's analysis fetched the
  same song a second time (1 MB × 3). No pause / seek / reload loop was found (all calls logged with stacks).
- Also found: ~1 in 8 VISIONOS links stop after the first ~900 KB (403 for any later range, and then for the whole
  link); IOS_PRODUCER links for the same songs were fine.
**Fix (all `frontend/src`, OTA):**
- `playback/equalizer/byte-stream.ts` feeds EVERY catalog song (googlevideo, or the dev `/__yt/gv` proxy / bridge;
  not iOS) through the same-origin MediaSource, equalizer on or off (`EqualizerService.wantsBytes` → `catalogAudio`).
  Ranges: 128 KB first (≈ 8 s, starts fast), 256 KB, 512 KB, then 1 MB; 2 in flight while < 20 s is buffered,
  then 3; the needed range is asked for twice if it hasn't come after 2.5 s while < 4 s is buffered (`hedged`);
  a seek / skipped intro aborts the old position's ranges and starts small again (also when it comes before the
  sidx map arrived). A refused range (403) asks PlaySongService for a fresh link (`setRelink`: invalidateAudio
  blames the client → the next client) and continues from the same byte, the element never notices; if that
  fails the client is blamed (health) and the usual error recovery runs.
- `byteCache` (same file): complete songs in memory (6 songs / 48 MB, ≤ 16 MB each), key = itag + clen + lmt
  (links' `id=` changes per lookup). Replays need no network; `Prefetch` loads the NEXT song into it only after the
  current song is completely fetched (SourceHook `prefetch`, replaces the warmer for catalog songs); the
  visualizer's analysis (`audio-analysis-track.ts`) takes the playing song's bytes from it instead of a 2nd download.
- Equalizer off still = not routed through Web Audio (only the source is a blob: URL now).
**Numbers (time to first sound / stalls in the first 30 s), before → after (last full run: 12/12 pass):**
4g off: 14.6 s / never started (2 of 2 songs stuck on the first run; 0.7–1.2 s on a good run) → 0.9–1.1 s, 0 stalls;
4g eq / balance: 3.9–11.7 s, 1 stall up to 3.5 s → 0.8–1.0 s, 0 stalls; slow off: 1.1–5.6 s → 1.7–2.0 s; slow eq /
balance: 6.3–7.2 s → 1.6–1.9 s, 0 stalls (incl. a song whose intro SponsorBlock skips at 1.9 s: was 7.7–8.5 s
stopped); long song (10 MB) off: paced 120 KB in 5 s → 4 MB in 5 s; NATIVE=1 (CapacitorHttp-like cost) 4g 1.7–2.5 s,
0 stalls; REFUSE=1 (a 403 at 900 KB): no reload, no stall. Earlier runs with a worse network: 4g up to 3.5 s.
Untested on a phone: CapacitorHttp speed for 1 MB ranges (it can't be cancelled; hedged / dropped ranges still
download), memory of the cache, screen-off start of the next song.
Test: `APP=http://localhost:4391/ CDP_PORT=9691 node --experimental-websocket test/start-stutter.mjs`
(`CASES=off,eq,balance NETS=4g,slow SONGS=2`, `NATIVE=1`, `REFUSE=1`, `QUERIES="title artist|…"` plays search
results, e.g. a long song); `equalizer.mjs` 56/56, `eq-balance.mjs` 47/47, `autoplay.mjs app` pass (run them one
after another: they share the guest's preferences).

## Phone: song restarting in its first 30 s (2026-12-15, branch f1215-phonefix, OTA)
Report (Realme RMX3521, Android 14, APK 1.3.0 + OTA 1.3.0-web.20.1, App mode, a 10:16 catalog song, on weak Wi-Fi):
the time ran 0:17 → 0:22, jumped to 0:00 with duration 0:00, came back ~0:25, paused, played…; worse after seeking to
the middle and back. 0:00 / duration 0:00 = `markLookup` + `playAudio` of the player's error recovery (`recoverAt` →
`reloadCurrent({resumeAt})` → fresh link → a NEW MediaSource from byte 0), i.e. the byte stream had failed.
**Ways the native path ended in a reload (most likely first):** 1) any single range failing for a network reason
(CapacitorHttp read timeout 30 s / connection reset / 5xx on a weak network) → `fail()` → `endOfStream('network')` →
element error → reload; no retry at all (reproduced in Chrome: old code 3 src loads + 2 errors in the first 40 s);
2) `QuotaExceededError` in the first 30 s: the whole song (up to 420 s ahead) was appended, and with nothing played
yet to remove (`cut <= 1`) it failed with 'quota' (a 10-min song ≈ 10 MB, SourceBuffer audio quota ≈ 12 MB; after a
seek to the middle both regions are kept → worse); replays from `byteCache` appended the whole song at once too;
3) far seek: the pump kept waiting for the old position's range (CapacitorHttp can't be cancelled) and, after a
seek BACK into audio that was already there, kept downloading at the far position → a gap → stall; 4) a refused
link whose fresh link is another format (songKey differs) → fail → reload; 5) start watchdog (15 s) while the
MediaSource was still filling on a slow phone network. Not found: total = 0 handling (a missing Content-Range fails
before playing), 206 vs 200 (now handled anyway: a 200 is cut to the asked range).
**Fix (all `frontend/src`):** `byte-stream.ts`: a range that fails for a network reason is asked again (3×, 0.6 / 1.2 /
2.4 s); never more than 6 MB ahead of the playhead (`MAX_AHEAD_BYTES`); SourceBuffer full = remove long-played and
far-away (earlier seek) audio, else keep the bytes and wait for the playhead (never an error); cached songs appended
gradually; a seek wakes the pump at once (`wake`); `retarget()` moves the download back to where the playhead's part
ends (seek back); stall check (playing, nothing buffered, no byte for 12 s → fail). **Safety net**
(`EqualizerService.streamFailed`): a failed stream no longer errors the element: the SAME song continues at the same
second from its direct link (as before v1.3.0), once per song; after 2 failures every song this session plays
direct (`byteFallback`). Equalizer routed → one fresh stream instead (a direct link would be silent). Start watchdog:
one more 15 s while bytes arrive (`SourceHook.busy`).
**Playback log** (`playback/playback-log.ts`, localStorage `marrowPlayLogLS`, last 120): ranges (from-to, ms, bytes,
failures / retries), element waiting / stalled / playing / pause / seeking / error, src changes (mediasource /
direct, host + itag only), recoveries; failures + path switches also go to the device diag log. Admins: Profile →
Settings → "Playback log" (`browse/playback-log.component.ts`, Copy log / Clear); `window.__marrowPlayLog()`.
Test: `test/native-playback.mjs` (CapacitorHttp-like base64 + delay, CDP fails ranges `FAILS=4,9,15` / `DROPALL=1`,
`NETTYPE=wifi|cellular`, a long song, seek to the middle and back; `MOBILE=1`; `window.__marrowNativeHttp` lets a
test replace the native transport). Untested on the phone itself (release WebView not debuggable): the admin log is
the way to read the next report.

## Next song slow on phones + sound breaking up in the background (2026-12-27, branch f1227-nextsong, OTA only)
**Report 1** (APK 1.3.1 + OTA, App mode): "when the song changes it doesn't play at once — the next song takes 10–18 s"
(0:00 / 0:00 with the loading ring, Up next from a playlist). Desktop Next was ~0.2 s.
**Root cause:** CapacitorHttp can't be cancelled. When the song changes, every audio range the old song (and the
next-song prefetch) already asked for still downloads to its end, and the new song's first range shares the
network with them. On Wi-Fi a song had up to 3 × 512 KB–1 MB in flight, plus the prefetch's 1 MB ranges: 2–4 MB of
leftovers, 10–20 s on weak Wi-Fi / one bar (1–2 Mbps). The next song's first bytes came only after the WHOLE read-ahead
of the current song (on Wi-Fi = the whole song), so on a slow network Next usually had nothing ready. A hedge (second
copy of a slow first range) after 2.5 s split the busy network further. Link lookups were not the cause (warmNext
already resolves the next queued song's link). Resolving links of songs further down was tried and dropped: the extra
/player calls got this Mac's IP bot-checked ("Sign in to confirm you're not a bot") within minutes.
**Fix (`playback/equalizer/byte-stream.ts`, `equalizer.service.ts`)**, only on the uncancellable transport
(CapacitorHttp, or a test's `__marrowNativeHttp`): ranges sized to ~2.5 s of the measured throughput (`netRate`,
`fitSize`, min 128 KB, max the usual size); ONE range in flight once 20 s is buffered (2 below that and while hidden);
first range 64 KB instead of 128 KB on a slow network (< 200 KB/s); no hedge while other ranges download (`inflight`).
The next song's head (512 KB, Data saver 256 KB) comes once the current song is 30 s ahead (`ByteStream.headReady`), in
network-sized pieces, and gives way while the playing song has < 30 s buffered (`Prefetch.yieldToStream`, every
transport: also after a seek / skipped intro); the rest of
the next song (Wi-Fi only) still waits for `settledAhead`. A new song that isn't the prefetched one stops that prefetch
(`mapSource`). Sound and Data saver unchanged (same links, same bytes; a head may come for a song that then gets
skipped: ≤ 512 KB). Browser fetches (website, dev) are cancellable and behave as before.
**Numbers** (`test/next-song.mjs`, MOBILE=1, CPU 4×, CapacitorHttp-like 150–300 ms bridge + base64; ms to first sound,
before → after): weak Wi-Fi 1 Mbps / 300 ms: Next 8638 → 324–491, quick Next (4 s in) 4282 → 3036–3134, tap the 4th Up
next row 6369 → 3451–4372, autoplay 4508 → 323–417; slow 1.6 Mbps Wi-Fi: Next 4230 → 336, quick Next 4066 → 2378, Up
next tap 5935 → 2522; 4g, connection type unknown: Next 351 → 309–377, quick 332 → 303–455, Up next 2805 → 1698–1964,
autoplay 286 → 251–465. What is left on slow networks is the /player lookup (~1 s) + the first 64 KB.
**Report 2** ("while a song plays in the background and I switch apps the sound breaks up; pause + play fixes it for a
while"; the developer's phone had the EQUALIZER on). Not reproducible in Chrome (it can't starve an audio thread the
way Android starves a backgrounded app). `test/bg-audio.mjs` (page hidden, CPU 6×, native-like ranges, EQ on): the
byte feed is fine while hidden, before and after (0 'waiting', 145–184 s buffered ahead, playhead = wall clock,
context running). So the likely cause is the routed Web Audio chain's work on a starved audio thread.
**Fix:** `eq-graph.ts` computes only what changes the sound: silent branches disconnected (limiter's dry or compressed
side, virtualizer side path, balance guard compressor + clipper) and neutral stages bypassed (bands all 0 dB, bass 0,
balance 100 / 100), swapped only while both ways sound the same (bypassed SETTLE_MS = 250 ms after the ramp to
neutral; put back before the gains move). `test/eq-cost.mjs` (OfflineAudioContext, 60 s, output identical to the
sample): default (limiter, flat) −49…57 % render work, preset bands + limiter −23…32 %, everything on −24 %, balance
only −67…75 %, master off −86 %, an ear above 100 % −7 %. `core/audio-route.ts`: the app's AudioContext asks for a
0.15 s output buffer (was 'playback'); context state changes while playing and the output's dropouts
(`AudioContext.playoutStats`, where the WebView has it) go to the Playback log (`[audio]`, on going to / coming back
from the background and every 30 s while playing), so the next report shows whether the phone drops samples.
Untested on a phone: whether this is enough. If the log still shows dropouts, the next step is native (a native player
+ native EQ) = a new APK. `window.__marrowEq.graph().edges` / `.context()` (dev builds) show the wiring.
Tests: `next-song.mjs` (NET=4g|slow|weak, NETTYPE=unknown|cellular|wifi), `bg-audio.mjs` (EQ=on|off), `eq-cost.mjs`
(BASE=<git ref>); native-playback 13/13 (wifi + cellular), start-stutter NATIVE=1 (off,eq 4g) 4/4, autoplay app,
downloads 56/56, production build pass. **Test gotcha (same day):** the Mac's audio output got stuck (every song,
also a plain MP3, stood at 0:00 in headless Chrome; MediaSource songs failed with error 3, on origin/main too):
`FAKE_AUDIO=1` makes `test/cdp.mjs` launch Chrome with `--disable-audio-output` (timer-driven fake output).

## Data use + Data saver (2026-12-14, branch f1214-data, all OTA)
User (Android app): "the app eats too much internet; use as little as possible, add a Data saver; audio quality must
NOT get worse". Lead rules: playback must stay as smooth as before (Next / autoplay start at once, start-stutter 0
stalls); OTA live-update download behaviour is NOT touched (core/live-update.ts, web-bundle workflow unchanged).
**Measure:** `frontend/test/data-usage.mjs` (CDP Network bytes per request, grouped: audio, images, catalog (gzip size,
like CapacitorHttp gets it; the dev proxy fetches uncompressed), api, lyrics, cdn, github, other; "app files" apart =
inside the APK / OTA bundle, no internet on a phone). Scenarios a) cold start + scroll the home, b) 3 songs × 60 s +
Next, then autoplay (time to first sound after each tap / Next / autoplay on the 4g profile), c) search → artist →
album, d) idle 5 min paused, e) reopen. Env: MOBILE=1, SAVER=1, NETTYPE=cellular|wifi|unknown (fakes
navigator.connection.type), SCEN, PLAY_S, IDLE_S, JSON. Needs a throwaway verified account: API + DB (SQLite copy).
Run on the production build: `node test/serve-dist.mjs <port>` (DIST=<dir>).
**Findings (before):** covers were the biggest waste: every slot asked for 544 px JPEG q90 (one artist photo 215 KB),
and `warmImages()` switched EVERY lazy cover of the home to eager (a long home ≈ 8–12 MB of covers, scrolled to or
not); the startup (paused) resume song was fetched whole at every launch (~3.7 MB); each song was fetched whole even
when skipped after seconds, plus the whole next song; the catalog home + genre searches were asked again at every
launch (in-memory cache only). Idle 5 min paused = 0 bytes (no polling loop fires while idle on the home). Fonts / icon
CSS came from the CDN with a 1-year cache (kept there at first to keep OTA zips small; bundled since 2026-12-27 because
an offline cold start drew empty icon buttons: +~290 KB in the bundle, see "Offline cold start draws the whole UI"). The Bone
Lounge pins are app files (in the APK / bundle): no internet.
**Changes:**
- `core/data-use.ts` (no imports: Data saver flag `marrowDataSaverLS`, `onWifi()` = connection.type wifi/ethernet and no
  saveData, `carefulWithData()` = saver or not Wi-Fi (unknown = careful), session counter: Resource Timing +
  `countBytes()` for CapacitorHttp audio / catalog (gzip ≈ 10 % of the JSON text), `window.__marrowDataUsed()`).
  `core/data-saver.ts` DataSaverService (switch; synced in the account as preference `home: {dataSaver}`: an existing
  key, because the server refuses unknown keys and an unsent unknown key would block every later save on an older
  backend; suggestion toast once when the system says saveData, never switched on by itself).
  `browse/data-saver-setting.component.ts` (Profile → Settings, above Downloads: "Data saver" switch "Music sounds the
  same; covers and extras use less data. Downloads wait for Wi-Fi." + "Data used since you opened Marrow").
- Covers (`core/media.ts`): catalog covers (googleusercontent / ggpht) as JPEG (WebP turned PNG-stored pictures into
  lossless WebP, 2.3× bigger), sized to the slot × screen ratio
  (max 2×): `imageUrl` / `bestThumb(…, 'card')` = ONE card size for every small / medium slot (cards, rows, queue,
  player bar, lock screen; same URL → fetched once), `bigCover` / 'large' / 544 = Now Playing cover, song page,
  visualizer disc, page heroes (one URL); `coverAt(px)` for list rows / chart caps. Data saver: 1×, quality 75, big
  covers 320. Never bigger than before (544). `#nowCover` is `loading="lazy"` (no download while the panel is hidden).
- `core/idle.ts warmImages`: Data saver = no warming; not on Wi-Fi = only covers within ~2 screens of the view.
- Audio (`playback/equalizer/byte-stream.ts`, same links, same bytes = same sound): on screen + not on Wi-Fi the
  playing song is fetched 90 s ahead (Data saver 45 s; steady ranges 512 KB, 2 in flight), the rest while it plays;
  hidden app (screen off) or Wi-Fi = whole song as before; paused on screen (the launch song) = 20 s only. The next
  song (Prefetch) starts when the current one's read-ahead is full (`settledAhead`), not on Wi-Fi only its first
  512 KB (Data saver 256 KB) into `byteCache.heads`; ByteStream starts from a head at once (Next stays instant), a
  song that starts mid-prefetch uses what came. Visualizer analysis never downloads a catalog song a second time
  (byteCache only) and nothing extra off Wi-Fi. The non-catalog warmer uses preload=metadata with Data saver.
- Catalog (`core/device/persist.ts` + `catalog.ts`): home feed, searches (first page), browse / moods, album, artist
  answers kept across launches in Cache Storage (per listener scope; home + searches 30 min, pages 1 h, moods 1 day).
- Recipe: a launch within 1 h of the last fetch skips the launch fetch (6 h timer unchanged). Friends "Listening now"
  polls only while visible. Downloads: Data saver = Wi-Fi only (`wifiOnlyNow`). No cover-colour fetch with Data saver.
**Numbers** — production build, cellular (navigator.connection.type faked), MB on the wire, before → after
(phone = 390 px @2.75×; a/c/e after = the JPEG-cover build, b/d after = the same code with WebP covers, images ≤ 1.2 MB
there; runs vary ±30 % because every run is a new listener with another home):
| scenario | phone | phone, Data saver | desktop |
|---|---|---|---|
| a cold start + scroll the home | 8.28 → 5.14 | → 1.90 | 2.16 → 2.85 (more covers loaded: 118 vs 69) |
| b 3 songs × 60 s + Next + autoplay | 21.5 → 12.1 | → 9.3 | 25.6 → 14.3 |
| c search → artist → album | 3.93 → 4.19 | → 2.00 | 2.96 → 1.14 |
| d idle 5 min, paused | 0 → 0 | | 0 → 0 |
| e reopen (a few minutes later) | 6.23 → 0.04 | → 0.08 | 9.17 → 0.01 |
| total | 40.0 → 21.5 | → 13.3 (no d) | 39.9 → 18.3 |
Time to first sound on the 4g profile (ms) before → after: phone Next 361/210/205 → 206/206/205, autoplay 202 → 196;
desktop Next 207/206/255 → 241/255/205, autoplay 260 → 238; Data saver Next 205/205/207, autoplay 231 (the next song
starts from the prefetched head). Covers alone (WebP vs JPEG sample of 40 real covers at 400 px): JPEG 2.3 MB, WebP
4.7 MB → JPEG.

Tests: `data-usage.mjs` (above), `data-saver.mjs` (switch, account copy, second device, card-sized JPEG covers, Data
saver sizes, no warming; desktop 14/14 + MOBILE=1 14/14). `equalizer.mjs` now expects the read-ahead window instead of
the whole song when not on Wi-Fi (56/56); start-stutter (off,eq 4g) 4/4 0 stalls, autoplay app, downloads 56/56 pass;
home.mjs / mobile-home.mjs fail the same checks on preview-1214 without these changes (episodes, Automatic vibe, cover
flow first row). Untested on a phone: navigator.connection.type in the Android WebView (if it
is missing, the app behaves as "not Wi-Fi": smaller read-ahead, next song head only), CapacitorHttp byte counting.

## Equalizer: left / right balance + friendlier sheet (2026-12-10, user: "one earbud is quieter, let me set more volume in one ear")
- **Balance** (`eq-model.ts` `balance: {left, right}` 0…150 %, 100 = as recorded; old saved settings without it = even;
  `panOf` / `withPan` turn the two levels into one −100…+100 balance number and back). In the Web Audio chain
  (`eq-graph.ts`) a balance stage sits right before `output`: up-mix to stereo (GainNode channelCount 2 / explicit /
  speakers, so a MONO source reaches both ears; the virtualizer's input `head` got the same fix) → splitter → one gain
  per ear → merger → guard (dry, or compressor −1 dB 20:1 + soft clipper, only while an ear is above 100 %).
  **Independent of the master switch**: master off = input → balance → output. `isActive` = effects active OR balance
  not even, so a balance alone routes the player (MediaSource path in the app, as before) and equalizer off + even =
  still NOT routed. "Test left / right" (`EqualizerService.testEar`): routed + playing → the music in that ear only for
  2.4 s (`EqGraph.soloEar`); otherwise three soft pips (440 Hz) in that ear at its level through the shared
  AudioContext (does not route the player).
- **Saving**: every change writes `marrowEqLS` at once and sends preferences key `eq` 400 ms after the last change
  (`saveState`: saving / saved / device = the account hasn't confirmed within 5 s); `PreferencesService.unsynced` (new
  signal: keys the server hasn't confirmed) + `flushNow()`. A pending local change wins over a server copy arriving
  meanwhile. Footer button "Saving…" (tap = save now) / "Saved ✓" / "Saved on this device". Backend unchanged (no shape
  check, 64 KB limit); `backend/ytmusic/tests/test_eq_preferences.py` (2) proves both shapes save.
- **Sheet layout**: big master card ("Equalizer is on / off" + ON/OFF switch `#eqMaster`), Presets, Bands, Bass &
  effects (Virtualizer is labelled "3D surround"), Limiter ("Fine-tune (for experts)"), Left & right balance
  (`#eqBalance`: two vertical ear sliders `bal:left` / `bal:right` with a 100 % mark, "Test left" / "Test right",
  one balance slider `bal:pan` with "Even / Left louder / Right only…" text, "Even" reset; double-tap = back to
  100 % / even), Auto-apply, Backup; sticky footer "Reset all" (tap twice; keeps own presets + auto-apply) + Save.
  Phones: touch targets ≥ 40 px (chips, test buttons, footer, close, master), switches 48×28. The balance card is never
  dimmed when the equalizer is off.
- Test: `frontend/test/eq-balance.mjs` (App mode; per-channel analysers via `__marrowEq.ears()` → {left, right, peak}:
  50 % left halves the L/R ratio, 0 % = silence in that ear, Test right mutes the left ear, 150 % keeps peaks ≤ 1,
  saved + account copy + reload + fresh device, Reset all → un-routed after reload; phones 390 / 360: targets,
  touch drag, no horizontal scroll; screenshots `test/out/eq-balance/`). `test/equalizer.mjs` still 56/56.
- Untested without a phone: how Android Bluetooth earbuds react (should be identical: plain stereo gains), the tone
  with the screen off.
## 8D sound in the equalizer (2026-12-31, branch f1231-8d, OTA only)
User: "more customization in the equalizer, like 8D sound (the 8D songs on YouTube): set 8D and EVERY song plays in 8D".
- **What 8D is** (research, no video downloaded): not a format, a mixing trick. The finished stereo mix goes through a
  binaural / 3D panner whose position is automated in a slow circle around the head (one turn every ~4–15 s), plus
  reverb for a room, best on headphones. The ear uses: level difference between the ears (much bigger for highs: the
  head shadows them), time difference (far ear up to ~0.65 ms later), duller highs when the sound is behind (outer
  ear), and a steady room around the moving source.
- **How it's built** (`playback/equalizer/eight-d.ts`, a stage of `eq-graph.ts` after the virtualizer, before volume
  boost / limiter; needs the master switch, like every effect): stereo → mono (1-channel 'speakers' node) → per ear
  a direct gain (highs) + a gain after a shared 1.5 kHz lowpass (lows) → a delay per ear (ITD) → merger → dry level →
  makeup 1.62 → out; room = lowpass → 4 feedback combs (2 per ear) → room level. Per ear, far side: highs −22 dB, lows
  −10 dB, delay 0.65 ms; behind: highs up to −6 dB; the lows keep constant power over both ears. The six moving values
  are **AudioParam automation curves** (`setValueCurveAtTime`, 40 points/s) computed in JS for the next 15 min (60 s
  right after a change, 15 min a second later) and topped up every minute / on visibilitychange: the audio thread runs
  them, so it keeps turning with the screen off even with throttled timers (if they ever ran out, the sound just stays
  where it is). Changes (speed / width / shape) restart the curves 30 ms ahead from exactly where the sound is
  (position integrated in JS) and glide (speed / width τ 80 ms, shape crossfade τ 120 ms): no clicks. Room = smoothed
  params. Switching 8D on / off = 0.2 s linear crossfade with the dry path (`EqGraph.applyE8`); off = the stage is
  stopped and dropped (no 8D nodes at all, only one extra pass-through gain pair in the chain); the room's combs and
  filter are disconnected while the room is 0 (feedback loops are computed whenever their output is pulled, even on
  silence: that was half the stage's cost before). Web mode's video player: no 8D, like the other effects.
- **Why this and not PannerNode('HRTF') / a ConvolverNode** (`test/eight-d.mjs` cost section; OfflineAudioContext in
  headless Chrome, fastest of 7 interleaved runs because other sessions loaded this Mac; ms to render 10 s at 48 kHz):
  whole chain, limiter on + flat: 8D off 152 → 8D on 211 (room 35) / 185 (room 0); bands + bass + boost 246 → 312.
  Stages alone: this 8D stage 58 (room 0: 29), a moving PannerNode HRTF 131, a ConvolverNode room (1.8 s) 249.
  8D off vs origin/main (`eq-cost.mjs`): identical output, render time within noise (0–4 %).
  First version used 6 OscillatorNodes (custom PeriodicWaves) for the movement: as costly as the HRTF panner; an
  automation curve on a gain is ~5× cheaper than an oscillator driving it, so curves won. The app had crackling on
  starved phones (see "Next song slow…"), so the cheapest stage that still has all the 8D cues was chosen.
- **Level / clipping**: measured on a music-like signal (mostly centred stereo, pinkish), 8D on vs off: room 0 −0.1 dB,
  room 35 −0.05, room 100 +0.3, figure eight −0.05. Peaks ≤ 1 with the limiter (0.97 for a 0.98-peak song + room 60).
  Limiter off + volume boost 100 % already overshoots 1 a little without 8D (the soft clipper's 2× oversampling
  filters; 1.20 without 8D, 1.12 with): not new.
- **Sheet** (`equalizer-sheet.component.ts`, `src/equalizer.css` "8D sound"): card `#eq8d` between Bass & effects /
  Limiter and Left & right balance: "8D sound" + "The song circles around your head · best with headphones" + switch
  `#eq8dOn` (on also switches the equalizer on); orbit picture (skull in the middle, the path of the movement, a note
  dot that follows the REAL position via `EqualizerService.e8Phase()`, rAF outside Angular, transform / opacity only,
  only while the sheet is open; front = up, behind = smaller + dimmer); presets Classic 8D (8 s, width 100, room 35),
  Slow orbit (14 s, 85, 50), Fast spin (4 s, 100, 20), Side to side (6 s, 90, 25, swing), Figure eight (10 s, 100,
  35); movement Circle / Side to side (an arc in front, no "behind") / Figure eight (a loop round each ear, crossing in
  the middle); sliders Speed (`e8:pace`, slow → fast, shows "8 s a turn"), Width (`e8:depth` %), Room (`e8:room`,
  0 = "Dry"). Desktop: orbit left of the controls; phones: orbit on top. Status line "On · Flat · 8D".
- **Settings**: `marrowEqLS` / preferences key `eq`, new field `e8: {on, speed 3–20 s, depth 0–100, room 0–100,
  shape circle|swing|eight}` (default off, 8 s, 100, 35, circle; old saved settings without it = off). Own presets
  save the 8D settings too (`CustomPreset.e8`, applied as saved). Reset all = 8D off. Backup / restore carry it.
- Tests: `frontend/test/eight-d.mjs` part 1 (no servers): L/R energy turns at 8 s / 4 s / swing 6 s (±0.25 s, swing
  ±11 dB), width 40 % swings less, behind duller with constant lows, level match ±1.5 dB, no clipping, off / off-again
  = no stage, live changes never drop out, cost table; part 2 (`APP` + `API`, App mode, FAKE_AUDIO=1): card, switch →
  routed + stage running + dry path dropped, preset, live L/R swing of the routed output, turn speed from
  `e8Phase()`, orbit moves, shape, Speed by keyboard, Room by mouse drag, account copy, reload, next song, own preset
  with 8D, off → stage dropped + music goes on; phones 390 / 360: tap switch + shape, touch targets, fits, no
  horizontal scroll; screenshots `test/out/eight-d/`. Results 2026-12-31: part 1 11/11, part 2 30/30 (desktop + 390 + 360);
  `bg-audio.mjs MOBILE=1 EQ=on E8=1` 8/8 (new check: still swinging ±12 dB after a hidden minute at CPU 6×) and
  `E8=0` 7/7; `equalizer.mjs` 56/56; `eq-balance.mjs` 47/47 (one earlier run 46/47: the live "ratio halves" check
  read 0.624 vs < 0.62 on a music passage; passed on the re-run); `eq-cost.mjs` all passed; production build pass.
  Run the app tests with the guest account's server `eq` cleared (`PATCH me/preferences {eq: null}`): an `eq` left
  there by another test wins over the test's localStorage.
- Untested without a phone + headphones: how convincing it sounds (tuned from the published cues, not by ear), the
  cost on a real phone's audio thread in the background, AudioParam curves over hours with the screen off.

## Share sheet: every app, not just "copy link" (2026-12-10, branch f1210-share)
User (Android app): "Share only copies the link; I want a share UI like other apps: WhatsApp, Instagram, Telegram…".
ONE API for every Share button: `ShareService.open({url, title, text?, subtitle?, image?, heading?})`
(`browse/share/share.service.ts`; `copy(url, title, extra)` = old name, same thing), `shareSong(song)` for songs.
- Order: (1) Android app with the **@capacitor/share 7.0.4** plugin (pinned; NEW APK needed: package.json +
  `android/capacitor.settings.gradle` / `app/capacitor.build.gradle`, CI's `npx cap sync android` writes the plugin
  list) → Android's own share sheet (every installed app; cancel = nothing). (2) A phone browser with
  `navigator.share` → the system sheet. (3) Everything else (APK 1.1.1 without the plugin = the Android WebView has no
  Web Share; desktop browsers) → **Marrow's own sheet** `ui/share-sheet.component.ts` + `src/share-sheet.css` (in
  app.html; bottom sheet with grip / drag on phones, 440 px dialog on desktop; NavStack overlay `share`, so Back /
  Escape / backdrop / ✕ close it): cover + "Share song / Share playlist / Invite to …" + title + subtitle, round
  buttons WhatsApp (`wa.me/?text=`), Instagram (no share address: copies the link, opens instagram.com = the app,
  toast "Paste it in Instagram"), Telegram (`t.me/share/url`), X (`twitter.com/intent/tweet`), Facebook (sharer),
  Messages (`sms:?&body=`), Email (`mailto:`), Copy link, More… (navigator.share, only where it exists), then the
  link row with Copy. Addresses: `shareTargetUrl()`. Leaving: `openExternal()` = `window.open(url, '_blank')`
  (Capacitor's WebViewClient hands every non-app address to Android = ACTION_VIEW → WhatsApp / mail / SMS app; the
  WebView never navigates away); in a browser mailto: / sms: go through a hidden anchor click. Brand icons = Font
  Awesome brands (bundled; loaded when a share starts, `warmIcons`); X is an inline SVG (FA 6.0 has no X logo).
- Song links: a one-song snapshot share (`POST library/shares`, source `song:<id>`) → `/listen/p/<token>`, which
  opens in Marrow (website + app) like any shared playlist. Logged out / offline / podcast episodes → the text
  "<title> – <artist>" + the website address. (Before: the song page copied a music.youtube.com / Apple link.)
- Entry points: Now Playing phone page share icon (`.App__np-share`, spinner while the link is made) + song ⋯ menu
  "Share" (`.App__song-menu-share`), home song ⋮ menu (`.m-menu-share`), track-list ⋮ menu (`.pl-menu-share`,
  every playlist / album / shared page), playlist page ⋯ "Share" (own playlists, mixes, shared pages), catalog
  playlist "Share" pill, Bone Blend Invite (+ "Share link" on the story), Jam Invite ("Invite sent" when handed
  over). The Blend story PICTURE still uses navigator.share with files / saves the image (sharing a file natively
  would need the Filesystem plugin).
- Dev builds: `window.__marrowShareMock = {share(opts)}` (set before start) stands in for the native plugin.
- Test: `frontend/test/share-sheet.mjs` (App mode, guest; desktop 24: every button's address via a recorded
  window.open / anchor click, copy + toast, More…, Back / Escape / backdrop, song link opens a 1-song shared page,
  playlist ⋯ and track ⋮ Share; `MOBILE=1` 390 and `WIDTH=360` 11: bottom sheet geometry, Back keeps the Now Playing
  page, mocked native plugin used instead of the sheet, phone browser → navigator.share). `share-blend.mjs` / `jam.mjs`
  pick "Copy link" in the sheet automatically. Untested without a phone: the real Android share sheet (plugin is
  compiled only by CI) and the WebView handing wa.me / mailto: / sms: links to the apps.

## OTA for older APKs (2026-12-10, after v1.2.0)
Bumping package.json to 1.2.0 made every new web bundle target only APK 1.2.0, so phones still on APK 1.1.1 stopped
getting live updates. Fix: `frontend/ota-apks.json` lists older APKs that ALSO take the bundle (`alsoFor`); web-bundle.yml
publishes `manifest-<apk>.json` for each (+ the current package version) and the shared `bundle.json` for
`bundleJsonFor`. `core/live-update.ts` reads `manifest-<installed apk>.json` first, then `bundle.json`. APK ≤ 1.2.0
builtin code reads ONLY bundle.json, so bundleJsonFor stays "1.1.1" until 1.1.1 phones have taken one new bundle;
**then (≈ a week, ~2026-12-17) set bundleJsonFor to "1.2.0"** so APK-1.2.0 phones get OTA again (they run the same
code built in until then). The update popup now compares with the INSTALLED APK version (`App.getInfo`), not the
bundle's package version, so a 1.1.1 phone running a 1.2.0-built bundle is still offered the 1.2.0 APK.

## Push notifications (2026-12-14, branch f1214-push; Firebase setup = `docs/PUSH_SETUP.md`, developer's job)
Firebase Cloud Messaging for the Android app, everything built and tested; push stays off (quietly) until the
developer does the Firebase console steps. No keys / `google-services.json` in the repo, ever.
User decisions 2026-12-14: NO new-release pushes (also not crowd-reported by phones; removed, `KnownRelease` dropped in
migration 0015); a daily **Song of the day** instead; come-back nudge after 2 days (replaces "we miss you" after 14);
every text in Marrow's voice with 4–5 random variants (`backend/services/push_texts.py`; Hinglish since 2026-12-27, below); admin composer to everyone
or one listener.
- **Native (APK 1.3.0)**: `@capacitor/push-notifications` 7.0.7 (capacitor.settings.gradle / capacitor.build.gradle);
  `google-services.json` written by `android-release.yml` from the repo secret `GOOGLE_SERVICES_JSON` (raw or base64;
  absent → APK without push, build still green; `app/build.gradle` applies google-services only if the file exists);
  small icon `res/drawable/ic_stat_marrow.xml` (monochrome skull) + accent `marrow_push_accent` #9B6BFF + default
  channel `marrow_news` (manifest meta-data). MarrowMedia no longer asks for POST_NOTIFICATIONS at first play when the
  push plugin is in the APK (one prompt, from the primer). Channels (created by JS on every start): Song of the day
  `marrow_song_of_day`, Friends & Jams `marrow_friends`, Recaps & reminders `marrow_recaps`, App news `marrow_news`
  ("Now playing" untouched).
- **JS (OTA)** `core/push.service.ts` (`inject(PushService)` in app.ts): only where `isPluginAvailable('PushNotifications')`
  (website / APK ≤ 1.2.0 = no-op; tests: `window.__marrowPushMock`). Logged in + allowed → `register()` → token →
  `POST me/devices {token, platform, appVersion, replaces?}`; logout → `unregister()` (the server deletes the phone
  with the login: `PushDevice.auth_token` CASCADE). Primer card `ui/push-primer.component.ts` ("A song a day, picked
  from your bones", Allow / Not now) 8 s after the first song plays in a session, never at launch; Not now = 14 days
  snooze, never again after 3 (`marrowPushPrimerLS`). Foreground push = toast kind `push` with Open
  (`ToastOptions.title/text`); tap (background / cold start, held until logged in) → `open(data)`: artist / album /
  playlist / shared-playlist / local-playlist / blend / jam / friends / whats-new / stats / admin (admins) / song
  (plays it) / home. Settings → Notifications (`browse/notification-settings.component.ts`, also on the website, per
  account): master, Song of the day, Friends, Weekly recap, Come-back nudges, App news, quiet hours (+ phone tz).
  Admin → Push tab (`browse/admin/admin-push.component.ts`): phones, sent / queued / failed in 24 h, Send test to me,
  composer (To: Everyone | One listener found by username / email; title, message; Opens: nothing / a page / a song
  found by search; preview; "Check reach" = listeners + phones, then Send, tap twice), "Sent by admins" history with
  sent / failed / waiting per send, latest pushes.
- **Backend** (`services/push_service.py` = the one door `notify()`; `services/push_triggers.py`; `push_texts.py`;
  `api/views/push.py`; models `PushDevice`, `NotificationPrefs`, `NotificationLog` (`sent_at` = the `now` notify was
  given), migrations 0014 + 0015): FCM HTTP v1 with an OAuth2 token from the service account in env
  `FIREBASE_SERVICE_ACCOUNT` (raw/base64; JWT RS256 via PyJWT + cryptography, cached), dead tokens (UNREGISTERED /
  invalid token / sender mismatch) disable the device; caps 3/24 h (5 per local day + 2.5 h apart since 2026-12-27, below) + 1 per kind per 20 h (friends: 10/24 h; test /
  admin messages / app news uncapped), dedupe keys, quiet hours → `queued`, sent by the hourly run when over (dropped
  after 14 h); unset key → `unconfigured` + one log line. Categories: song_of_day, friends, recap, reminders, news.
  Sending runs on its own background thread (inline in tests).
- **Triggers**: follow (once per follower), Jam join (host), Bone Blend join (other members), shared playlist saved
  (owner); **Song of the day** (11:00–14:59 local; liked +3 and each play in a year +1, not played for 14 days, top 20
  weighted at random, never a song of the day of the last 30 days; else the song most listeners played this week;
  catalog songs only; data `{type: song, id, title, artist, thumb}` → tap plays it); weekly recap (Monday ≥ 09:00
  local, ≥ 10 min listened); **come back** (≥ 48 h since the last PlaybackEvent, 18–21 h local, at most every 3 days,
  after 3 nudges without a play in between it stops until they play again); admin message to everyone (App news on) or
  one listener (`userId`, kind `admin_message`, only their master switch counts); "A new Marrow is out" after a
  release. Everything from Marrow's own data (the server never calls YouTube). Future (no data yet): a friend sends you
  a playlist directly, collaborative playlist edits.
- **Scheduling**: `.github/workflows/push-cron.yml` hourly → `POST internal/push/run` (`job` all | song | recap |
  comeback | queued) with `X-Push-Token` = secret `PUSH_CRON_TOKEN` (also a Fly secret; unset → 404 and the job is a
  no-op); `manage.py send_scheduled_push` does the same by hand. `android-release.yml` posts `{job: app_release}`
  after a real release.
- **5 a day + Hinglish (2026-12-27, branch f1227-push5, BACKEND ONLY: no app update needed)**: user: "ek din me 5-6
  notification, alag alag time pe, song of the day to bhejna hi hai agar user ne suna hai, sab Hinglish mein".
  `push_service`: `DAILY_CAP` 5 per LOCAL calendar day (was 3 / rolling 24 h), `SPACING` 2.5 h between non-friend
  pushes (`too_soon`; the song of the day is exempt), friend events unchanged (10 / 24 h). New kinds `song_morning`
  (subah 08:30–10:29, calm pick), `song_afternoon` (dopahar 14:00–17:29, from a playlist they made), `song_evening`
  (shaam 18:00–20:59, favourite artist), `song_night` (raat 21:00–21:59, calm / old liked song) = `push_triggers.SLOTS`,
  all in category `song_of_day` (the app's existing "Song of the day" switch turns all 5 off; channel
  `marrow_song_of_day`), data `{type: song, …}` like the song of the day. Each: own taste → this week's popular song;
  never a song any song push (or admin song message) brought in 30 days; skips songs played in 3 days; only for
  listeners with a play in the last 14 days; skipped (not queued) in quiet hours. Song of the day: every listener,
  11:00–14:59. `run_scheduled` order: song of the day, recap, come back, then the slots (new cron job name `slots`).
  ALL texts in simple Hinglish (`push_texts.py`; extra text kinds `song_playlist` / `song_artist` /
  `song_old_favourite` / `song_popular` for where the song came from; `duration_text` → "6 ghante 30 minute").
  Follow-up (same day, developer: "Marrow style, unique day by day"): all texts rewritten with clear Marrow flavour
  (haddiyan, khopdi, kabristan, crypt, skeleton, rattle 🦴💀), ≥ 14 variants per daily-song kind and ≥ 8 for the
  rest; `push_texts.pick_for(kind, user_id, step, avoid)` = the listener's own fixed shuffled order (seed user id +
  kind), step = local day number (recap: week, event kinds: count of earlier pushes of that kind) → no variant twice
  in any 14 days in a row; title templates unique across kinds + `avoid` (titles sent today) → never the same title
  twice a day. `pick()` (random) only for app news / the admin test (one text for everyone).
  Not changed (frontend, needs OTA): the Settings note still says "Around 11:00: …", the admin Push tab shows the new
  kinds by their raw names. Tests: `test_push.py` 35 (TextRotationTests, DailySlotTests: the IST day 08:37 / 11:37 / 14:37 / 18:37 /
  21:37, no repeats over 3 days, time zones, Monday recap inside the 5, quiet hours, song of the day for every
  listener with history, popular fallback; HinglishTextTests), all backend 322.
- Tests: backend `ytmusic/tests/test_push.py` (23; 32 since 2026-12-27), `frontend/test/push.mjs` (48 desktop + 48 `MOBILE=1`; needs
  `PYTHON` + `SQLITE_PATH` for its manage.py calls). Untested without Firebase + a phone: real delivery, the
  notification icon / channels, cold-start taps through Android.

## Collaborative playlists + Friends done properly (2026-12-31, branch f1231-collab, server + OTA only)
Developer: "two friends collaborate on one playlist (new or existing); both manage it and see it in their library" and
"the Friends section shows no proper name / picture / score; tapping a friend should open their profile".
Decisions: only **mutual friends** (both follow each other) can collaborate; tapping a friend = a profile page.
- **Models** (migration `ytmusic/0016_collaborative_playlists`, depends on 0015; a parallel branch adding its own 0016
  needs `makemigrations --merge`): `LocalPlaylist.collaborative` + `description` (≤ 300), `LocalPlaylistItem.added_by`
  + `added_at` (nullable; older rows = no face), `PlaylistCollaborator(playlist, user, added_by, added_at)` unique
  per playlist, max 10 (`MAX_PER_PLAYLIST`).
- **Permissions** (`services/library_service.py`: `accessible`, `playlist_for`, `add_collaborator`,
  `remove_collaborator`, `set_collaborative`): read + edit (add / remove / reorder songs, rename, cover, description,
  share link) = owner OR collaborator of a collaborative playlist; anyone else 404. Owner only: delete (collaborator →
  403 `OWNER_ONLY`; the UI shows "Leave playlist" instead), turn collaboration off (all collaborator rows go, their
  songs stay), add / remove collaborators. Collaborator removing themselves = leave. Adding needs a mutual follow
  (403 `NOT_MUTUAL`), not the guest, not a starter playlist. Concurrent edits: server is the truth; adds are
  serialized (row lock), duplicates skipped; a collaborative reorder sends `merge: true` (stale ids ignored, songs
  added meanwhile kept after the listed ones = last write wins for the order, no song lost). Endpoints: backend/README.md.
- **Friends** (`services/social_service.py`): `social/following` + new `social/followers` rows = picture, display name,
  @username, following / followsYou / mutual, `match` (Bone Blend's `pair_score`: 0.6 × top-artist overlap + 0.4 ×
  top-song overlap), `listening` (play started ≤ 10 min ago). `social/people/<username>` = the profile; top artists
  and shared collaborative playlists only between mutual friends. Never the email.
- **UI**: `browse/friends-page.component.ts` (Your friends · Follow you (Follow back) · Lately · Find listeners; a row
  opens the profile; the follow button stays the row's only `<button>`), `browse/friends/friend-page.component.ts`
  (view kind `'friend'`, id = username: big face, name, @username, followers / following, Friends badge, taste-match
  ring, Listening now card (tap = play), top artists, Playlists together, Follow / Unfollow, Invite to Jam (in a Jam →
  share its invite link; else opens the Jam page), Make a playlist together (mutual only; otherwise a note + toast
  "Follow each other first")), `browse/friends/friends.service.ts`, `ui/person-face.component.ts` (`span[app-face]`:
  picture or initial on a colour from the username), `browse/collab/collab-sheet.component.ts` (Collaborators sheet:
  owner adds mutual friends / removes / Stop collaborating, collaborator sees members + Leave; reuses the "New
  playlist" sheet look, its host moves to `<body>` so it covers the player bar / phone tab bar; NavStack 'dialog').
  Playlist page: kicker "Collaborative playlist", stacked faces of owner + collaborators (tap = sheet), "+ N others",
  owner name for collaborators, user-plus button + ⋯ "Collaborators / Invite collaborators", "Rename and describe"
  (name + description), owner's delete confirm warns collaborators, a face per song row = who added it
  (`track-list` reads `song.addedBy`). Library (sidebar, Your Library, phone Library tab) meta "Collaborative • <owner>",
  the "Save to playlist" picker lists collaborative playlists. Refetch: the open playlist page / friend profile /
  Friends page reload when the app comes back to the foreground (`visibilitychange`), the library list at most every
  30 s on focus; a playlist that vanished (owner deleted it / removed you) → toast "That playlist is gone" + Back.
  CSS: `src/friends.css`. Toasts: collabAdded / collabMade / collabLeft / collabNotMutual / collabGone.
- **Tests**: backend `ytmusic/tests/test_collab_playlists.py` (11). E2E (Django on a DB copy, `DB=` marks the throwaway
  accounts verified): `test/collab-playlist.mjs` (desktop 38, `MOBILE=1` 390 + 360 px 14), `test/friends.mjs`
  (desktop 30, `MOBILE=1` 15). Accounts `e2e_collab_*`.
- Not done: no realtime (refetch on open / focus is enough per the request); no "public playlists" on profiles (Marrow
  has none: a profile only shows collaborative playlists you share); share links of a collaborative playlist stay the
  owner's link (collaborators get the same one); push notifications for "added you to a playlist" not added.
