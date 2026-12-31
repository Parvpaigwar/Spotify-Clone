# Marrow backend (Django REST)

REST API for the Marrow player: accounts, playlists (with sharing and collaborators), liked songs,
play history, taste profile, settings, play queue, notifications and friend activity.
Django 5.2 + Django REST Framework + Simple JWT. SQLite by default.

## Setup

```bash
cd backend
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt
cp .env.example .env          # then set SECRET_KEY (command is in the file)
python manage.py migrate
python manage.py createsuperuser   # asks for email, username, password
python manage.py runserver 8000
```

- API: http://localhost:8000/api/ , admin: http://localhost:8000/admin/
- Tests: `python manage.py test`
- `.env` keys: `SECRET_KEY`, `DEBUG`, `ALLOWED_HOSTS`, `CORS_ALLOWED_ORIGINS` (defaults to the Vite dev server
  `http://localhost:5180` and the two Netlify sites), `DATABASE_URL` (empty = SQLite `db.sqlite3`; for Postgres
  use `postgres://user:pass@host:5432/db` and `pip install "psycopg[binary]"`), `JWT_ACCESS_MINUTES`, `JWT_REFRESH_DAYS`.

## Conventions

- Auth: `Authorization: Bearer <access>`. Access tokens last 60 min, refresh tokens 30 days and rotate on refresh
  (the old one is blacklisted). Everything needs a token except signup, login, refresh, health and share links.
- Lists are paginated: `{count, next, previous, results}`, 50 per page, `?page=2`.
- Song IDs are the client's IDs as strings: `"12"` (local library) or `"itunes:456"`.
- Wherever a song is sent (`song`, `songs`), it can be just the ID (song must already be known) or a full song object,
  which is created or updated. The object can use the API names (`id, name, singer, image, audio_url, genre, mood,
  duration_ms, youtube_query`) or the client's own shapes: `api/*.json` (`song` = audio path) and `songsLS`
  (`songName, songSinger, songImage, songAudio, youtubeQuery, duration` in seconds).
- Playlist roles: **owner** (everything), **editor** / collaborator (add, remove, reorder songs),
  **viewer** (read). Public playlists can be read by any logged-in user; anyone with the share token can read
  through the share link. Playlists you can't see return 404.
- Taste points (same as the client's `taste.js`): play +1, finish +2, like +3, skip in the first 20 s −1.5.
  Scores are kept per first credited artist and per genre; a score that drops to 0 or below is removed.

## Endpoints

All paths start with `/api/`.

| Method | Path | What it does |
|---|---|---|
| GET | `health/` | Health check (no auth) |
| **Auth** | | |
| POST | `auth/signup/` | `{email, username, password, display_name?}` → `{user, access, refresh}` |
| POST | `auth/login/` | `{login (email or username), password}` → `{user, access, refresh}` |
| POST | `auth/token/refresh/` | `{refresh}` → new `{access, refresh}` |
| POST | `auth/logout/` | `{refresh}` → blacklists it (205) |
| GET, PATCH | `auth/me/` | My profile (`email, username, display_name, avatar_url, bio`) |
| POST | `auth/change-password/` | `{old_password, new_password}` → logs out other sessions, returns new tokens |
| **Users** | | |
| GET | `users/?search=` | Find people by username / display name |
| GET | `users/<username>/` | Profile with follower counts, `is_following`, `follows_you` |
| POST, DELETE | `users/<username>/follow/` | Follow (notifies them) / unfollow |
| GET | `users/<username>/followers/` | Followers |
| GET | `users/<username>/following/` | Following |
| GET | `friends/activity/` | Last song each person I follow played (skips people with `share_activity` off) |
| **Songs** | | |
| POST | `songs/` | Upsert one song object or a list (max 500) |
| GET | `songs/<id>/` | One song |
| **Playlists** | | |
| GET | `playlists/?scope=all\|mine\|shared&search=&sort=recent\|alpha` | Mine + shared with me |
| POST | `playlists/` | Create (`name` optional → "My Playlist #n", `description, cover, is_public, is_collaborative`) |
| GET | `playlists/<id>/` | Detail with `items` (position, song, added_by, added_at) and `my_role` |
| PATCH, PUT, DELETE | `playlists/<id>/` | Update / delete (owner) |
| POST | `playlists/<id>/songs/` | Add `{song}` or `{songs: [...]}`, optional `position`; duplicates are skipped and listed in `skipped` (owner/editor) |
| DELETE | `playlists/<id>/songs/<song_id>/` | Remove a song (owner/editor) |
| POST | `playlists/<id>/reorder/` | `{song_ids: [full order]}` or `{song_id, to_position}` (owner/editor) |
| POST | `playlists/<id>/share-token/` | New share link token, old link stops working (owner) |
| POST | `playlists/<id>/share/` | `{user: username or email, role: viewer\|editor}`; notifies them (owner) |
| DELETE | `playlists/<id>/share/<username>/` | Owner removes someone, or a user leaves |
| GET | `playlists/<id>/collaborators/` | Owner + shares with roles |
| POST | `playlists/<id>/duplicate/` | Copy into my library (`{name?}`) |
| GET | `playlists/shared/<token>/` | Read-only share link (no auth) |
| POST | `playlists/shared/<token>/save/` | Copy a shared playlist into my library |
| POST | `playlists/shared/<token>/join/` | Add it to my library without copying: editor if collaborative, else viewer |
| **Library** | | |
| GET | `library/?search=&sort=recent\|alpha` | "Your Library": playlists, liked songs count, artists (from likes + plays), albums (always empty for now) |
| GET, POST | `library/liked/` | Liked songs, newest first / like `{song}` (+3 taste) |
| GET | `library/liked/ids/` | All liked song IDs |
| GET, DELETE | `library/liked/<song_id>/` | Is it liked? / unlike |
| GET | `library/history/?event=play` | All play / finish / skip events, newest first |
| GET | `library/history/recent/?limit=20` | Recently played, distinct songs |
| GET, DELETE | `library/taste/` | Taste profile `{artists: {name: score}, genres: {...}}` / reset |
| POST | `library/taste/events/` | `{song, event: play\|finish\|skip, seconds?}` → saved to history + taste updated |
| GET, PATCH | `library/settings/` | `shuffle, repeat_mode (off\|all\|one), volume (0-100), share_activity` |
| GET, PUT, PATCH | `library/queue/` | `{song_ids, position, up_next}` (PUT replaces everything) |
| **Notifications** | | |
| GET | `notifications/?unread=1` | What's new, plus `unread_count` |
| POST | `notifications/<id>/read/` | Mark one read |
| POST | `notifications/read-all/` | Mark all read |

Notification kinds: `playlist_shared`, `followed`, `collaborator_joined`, `song_added`; each has a ready-made
`message` (e.g. `"Parv shared \"Graveyard Shift\" with you"`).

---

# YouTube Music research pipeline (`/api/v1`, SimpMusic architecture)

A local research re-implementation of how SimpMusic gets music (see `../../SimpMusic_Research_Design.md`):
Marrow's Angular/Ionic app talks **only** to this backend; the backend imitates YouTube Music's own web client
(InnerTube), resolves playable audio with **yt-dlp**, proxies the bytes, and runs SimpMusic's lyrics fallback chain.
No YouTube Data API key is used anywhere. **Research only, keep it local** (design doc §1): no public deployment,
no redistribution, your own (throwaway) account if you sign in, and if a service blocks you, stop.

## Run it

```bash
cd backend
venv/bin/pip install -r requirements.txt     # adds httpx, yt-dlp, defusedxml, PyYAML, cryptography
venv/bin/python manage.py migrate
venv/bin/python manage.py runserver 8000     # threaded: one long audio stream doesn't block other requests
# then: cd ../frontend && npm start  → http://localhost:4280
```

- Tests (offline, fixtures under `ytmusic/tests/fixtures/`): `venv/bin/python manage.py test`
- End-to-end in headless Chrome against the live services: `cd frontend && node --experimental-websocket test/ytmusic.mjs` (`MOBILE=1` for phone size)
- Optional JS runtime for yt-dlp's signature / `n` solving: `YTDLP_JS_RUNTIME=/path/to/deno` (or node ≥ 22). Without it
  yt-dlp uses player clients that don't need one (works today; this is the part YouTube breaks most often → `pip install -U yt-dlp`).
- `.env` options: `YT_GL` (region, default `IN`), `YT_HL`, `YT_WEB_REMIX_VERSION` (bump when InnerTube starts failing),
  `YT_FORCE_IPV4` (default on, see below), `FEATURE_SIMPMUSIC_LYRICS` / `FEATURE_LRCLIB` / `FEATURE_BETTER_LYRICS` /
  `FEATURE_YOUTUBE_CAPTIONS` / `FEATURE_SPONSORBLOCK` / `FEATURE_RYD`, `ACCOUNT_ENCRYPTION_KEY` (Fernet key for the stored cookie).
- Phone / native app: run `runserver 0.0.0.0:8000`, add the Mac's LAN IP to `ALLOWED_HOSTS`, and build the app with
  `MARROW_API_URL=http://<mac-ip>:8000/api/v1`.

## Layers (design doc §14.2, dependency rule: api → services → domain/providers; providers never import models)

| Package | ≈ SimpMusic | What's in it |
|---|---|---|
| `common/` | `core/common` | itag table + quality presets (`itags.py`), log redaction of cookies / tokens / googlevideo URLs (`redact.py`), `PERF` lines (`perf.py`) |
| `domain/` | `core/domain` | dataclasses (Track, Collection, Shelf, StreamFormat, Lyrics…), interfaces, `track_match.py` (TrackMatch.kt: ±3 s, version words, Dice ≥ 0.6, artist), `lrc.py` (LRC + enhanced LRC) |
| `providers/youtube/` | `kotlinYtmusicScraper` | `clients.py` (WEB_REMIX 1.20260304.03.00 …), `innertube.py` (visitorData from sw.js_data, SAPISIDHASH, search/browse/next/suggestions), `parsers.py` (renderer trees → domain; unknown items skipped, wrapped `next` rows kept), `streams.py` (yt-dlp tiers: default → android_vr/ios → tv/web_safari, range check, multi-language order, captions) |
| `providers/lyrics/` | `lyricsService` | SimpMusic Lyrics (read-only; 403 → `ProviderBlocked`), LRCLIB (+ Lyricsfile YAML, safe loader), BetterLyrics (TTML, defusedxml), YouTube (captions, else YT Music's Lyrics tab) |
| `providers/sponsorblock.py`, `ryd.py` | — | SponsorBlock segments, Return YouTube Dislike |
| `services/` | repository impls | catalog (search/home/album/artist/playlist/queue/match, cached), stream (format cache, per-video lock), lyrics (fallback chain + trace), library, analytics, preferences, saved (Your Library items), social (follows + activity), accounts (Fernet-encrypted cookie), `writer.py` (single background DB writer), `trace.py` (PERF → `ResearchTrace`) |
| `ytmusic/` (Django app) | Room DB | Song, Album, Artist, StreamFormatRecord (no URL!), LyricsCache, DeletedLyrics, LocalPlaylist(+Item), PlaybackEvent, SearchHistory, ProviderAccount, ResearchTrace, UserPreferences, SavedItem, Follow |
| `api/` | — | views + urls for `/api/v1`, one error shape `{"error": {"code", "message", "source"}}` |

Things learned while building it (keep them):
- **googlevideo URLs are IP-bound, including the address family.** This Mac has IPv4 and IPv6; a URL extracted over
  IPv6 and fetched over IPv4 gets an instant 403. yt-dlp and the proxy are pinned to IPv4 (`YT_FORCE_IPV4`).
- **One `visitorData` per session.** Continuation tokens are bound to it; parallel first requests used to fetch
  several and home paging came back empty. The fetch is single-flight now.
- **SQLite + concurrent requests:** WAL, 20 s busy timeout, `IMMEDIATE` transactions, and all best-effort writes
  (traces, song upserts, format records) go through one background writer thread.
- On a googlevideo 403 the proxy re-resolves the **same tier** first (expired URL), then the next tier.
- SimpMusic Lyrics (`api-lyrics.simpmusic.org`) answers 403 (Cloudflare) from this network, so it shows as `blocked`
  in every trace and LRCLIB answers. Spotify (lyrics + Canvas, §10) is **not implemented**: it needs a personal `sp_dc`
  cookie and a reverse-engineered TOTP secret (`FEATURES["SPOTIFY"] = False`, shown as `disabled` in traces).

## Two modes: local research server vs hosted (Fly.io)

| Setting (env) | Local default | Fly.io | Effect |
|---|---|---|---|
| `YOUTUBE_PIPELINE` | `true` | `false` | Off: every endpoint that contacts YouTube (search, suggestions, home, browse, albums, artists, playlists, songs, queue, match, stream + stream info, `accounts/youtube`, the YOUTUBE lyrics provider) answers **503** `{"error":{"code":"PIPELINE_DISABLED","source":"server"}}`. YouTube blocks cloud IPs, so the app fetches YouTube Music on the device. |
| `ALLOW_GUEST` | = `DEBUG` (on locally) | `false` | Requests without a token act as the auto-created user **guest**. Off: **401** `AUTH_REQUIRED`. |
| `SQLITE_PATH` | `backend/db.sqlite3` | `/data/db.sqlite3` | SQLite file (ignored when `DATABASE_URL` is set). |
| `CSRF_TRUSTED_ORIGINS` | empty | `https://marrow-api.fly.dev` | Admin login only; `/api/v1` is a token API (csrf_exempt). |

`GET /api/v1/config` (no auth, also the Fly health check) → `{youtubePipeline, allowGuest, features}`; the app reads it
to decide whether to call YouTube Music itself.

## Marrow accounts (`/api/v1/auth`, not YouTube)

Header: `Authorization: Token <token>`. Tokens are opaque (`secrets.token_urlsafe(32)`), returned once; the server stores
only `sha256(token)` (`ytmusic.AuthToken`). They don't expire; logout deletes that one token. Redacted from logs
(`common/redact.py`). Users are the project's `accounts.User` (email is optional at signup: a hidden placeholder is stored
and `email` comes back as `""`). Without a header: guest user if `ALLOW_GUEST`, else 401. A header with an unknown token
is always 401 `INVALID_TOKEN` (also in guest mode).

| Method | Path | Body | Answer | Errors |
|---|---|---|---|---|
| POST | `auth/signup` | `{username, email}` (2026-12-03: no password; the account gets an unusable one, the 6-digit code is emailed, then the app asks "Set your password"). `password` is still accepted (v1.1.0 apps send `{username, password, email?}`; then the email stays optional) | 201 `{token, user, resumed: false, codeSent}`; **200** `{…, resumed: true}` when the SAME username + SAME email belong to an account that is still unverified, has no password and no Google account (a half-finished signup): logged back in + the code sent again (`codeSent: false` = held back by the 1/minute limit, the earlier code still works) | 400 `BAD_REQUEST` (no username) / `EMAIL_REQUIRED` (no password and no email) / `INVALID_USERNAME` (1-30 of `A-Za-z0-9._-`) / `INVALID_EMAIL` / `WEAK_PASSWORD` ("Password must be at least 6 characters": the only rule, any characters allowed; `accounts/validators.py`), 409 `USERNAME_TAKEN` (case-insensitive; `guest`, `admin`, `root`, `marrow` reserved; also every other clash with an existing name, and a signup WITH a password never resumes) / `EMAIL_TAKEN` |
| POST | `auth/login` | `{username, password}` (`username` may be the email) | 200 `{token, user}` | 401 `INVALID_CREDENTIALS` |
| POST | `auth/logout` | — (token in header) | 204 | 401 `AUTH_REQUIRED` |
| GET | `auth/me` | — | 200 `{user}` | 401 `AUTH_REQUIRED` (no header, also in guest mode) / `INVALID_TOKEN` |
| POST | `auth/avatar` | `{avatar}`: a skull path from `common/skulls.py`, a JPEG/PNG/WebP data URL ≤ 400 KB (uploaded to Cloudinary when configured, see "Pictures on Cloudinary"), one of Marrow's own Cloudinary picture URLs, or `null` to clear (validated by `library_service.clean_image`, same as playlist covers) | 200 `{user}` (`user.avatar` = the picture URL / skull path or `null`; also in signup/login/me) | 400 `BAD_REQUEST`, 413 `PAYLOAD_TOO_LARGE`, 502 `IMAGE_STORE_FAILED`, 403 `LOGIN_REQUIRED` (guest: the frontend keeps it in localStorage `marrowAvatarLS`), 401 |
| PATCH (or POST) | `auth/profile` | `{displayName}` (token): trimmed, inner spaces collapsed, ≤ 40 characters, no control / bidi characters; `""` / `null` = none (the username is shown) | 200 `{user}` | 400 `INVALID_NAME` / `BAD_REQUEST`, 403 `LOGIN_REQUIRED` (guest), 401 |
| POST | `auth/password` | `{current, password}` (token): `current` required when the account has a usable password (not for Google-only accounts / passwordless signups: "Set a password" / "Set your password") | 200 `{user}`; every OTHER token of the account is deleted (other devices logged out), this one stays | 400 `WRONG_PASSWORD` / `WEAK_PASSWORD` (≥ 6 characters) / `BAD_REQUEST`, 403 `LOGIN_REQUIRED` (guest) / `NOT_VERIFIED` (a passwordless account sets its first password only after the code), 401 |
| POST | `auth/email` | `{email}` (token) | 200 `{user}`: email set/changed, unverified again, a verification email is sent | 400 `INVALID_EMAIL`, 409 `EMAIL_TAKEN`, 429 `RATE_LIMITED`, 401 |
| POST | `auth/verify/resend` | — (token) | 200 `{sent: true, retryAfter: 60}` | 400 `NO_EMAIL`, 409 `ALREADY_VERIFIED`, 429 `RATE_LIMITED` (1 email/minute/user, cache), 502 `EMAIL_FAILED`, 401 |
| POST | `auth/verify` | `{token}` (no login needed) | 200 `{user, starterPlaylists: []}` (`starterPlaylists` is always empty since 2026-12-02; kept for older apps) | 400 `INVALID_TOKEN` (tampered / other purpose / older email) / `TOKEN_EXPIRED` |
| POST | `auth/verify-code` | `{code}` (token; spaces ignored) | same as `auth/verify` | 400 `CODE_INVALID` (+ `attemptsLeft`) / `CODE_EXPIRED` / `NO_CODE` / `NO_EMAIL`, 429 `TOO_MANY_ATTEMPTS` (5 wrong tries kill the code; + `attemptsLeft: 0`), 409 `ALREADY_VERIFIED`, 401 |
| POST | `auth/google` | `{idToken}`: a Google ID token (website: Google Identity Services; Android app: Credential Manager) | 200 (existing account) / 201 (new) `{token, user, created, starterPlaylists: []}` | 503 `GOOGLE_DISABLED` (no `GOOGLE_CLIENT_IDS`), 400 `BAD_REQUEST` / `GOOGLE_EMAIL_UNVERIFIED`, 401 `GOOGLE_TOKEN_INVALID` / `GOOGLE_TOKEN_EXPIRED`, 409 `GOOGLE_ACCOUNT_CONFLICT` (the email's account is linked to another Google account) / `GOOGLE_RETRY`, 403 `ACCOUNT_DISABLED`, 502 `GOOGLE_UNREACHABLE` (Google's keys) |

`user` = `{id, username, email, emailVerified, isAdmin, avatar, displayName, hasPassword, google: {email} | null,
needsVerification}` (`email` is `""` for the no-email placeholder; `needsVerification` (2026-12-03) = no
`email_verified_at` and no Google account: the app's full-screen gate shows while it is true).
Verification emails: subject "Your Marrow Music code: 123 456", sender name always "Marrow Music"
(`services/emails.sender()` keeps the address of `DEFAULT_FROM_EMAIL` and replaces its display name).

### Email verification (`services/email_verification.py`)
- Signup with an email (or `auth/email`, or `auth/verify/resend`) sends "Your Marrow code: 482 913" (plain text +
  HTML): a 6-digit code (`secrets.randbelow`, 10 minutes) as the hero, plus a small fallback link
  `FRONTEND_URL/?verify=<token>` (the frontend posts the token to `auth/verify` and removes it from the URL).
- Code: only `HMAC-SHA256(SECRET_KEY, "user id:email:code")` is stored, in `ytmusic.EmailCode` (one row per user,
  replaced, attempts reset, on every send; a DB row rather than the locmem cache so a Fly restart keeps it). Each
  check claims an attempt first (atomic `attempts < 5` update), so parallel guesses can't exceed 5. An email change
  makes the old code `NO_CODE`; verifying either way deletes the row.
- Token: `TimestampSigner(salt="marrow.accounts.verify-email")` over `{user id, email}`, 3 days. A different salt
  (purpose) or a changed email makes it invalid. `accounts.User.email_verified_at` (null = not verified; existing
  users start unverified); changing the email clears it.
- First verification ever → the welcome email, once per user (`User.starter_playlists_at` is the "sent" mark,
  claimed with one conditional UPDATE). **No playlists any more:** until 2026-12-02 it also created 3 starter
  playlists (Graveyard Shift, Bone Lounge, Skeleton Party; `LocalPlaylist.starter_key`). Removed (user decision).
  Delete the existing ones after the deploy (idempotent; prints per-user counts and which ones the listener had
  changed, deletes them all anyway):
  `./fly.sh ssh console -C "python manage.py remove_starter_playlists --dry-run"`, then without `--dry-run`.
- Email settings (env): no `EMAIL_HOST` → console backend (local dev: the email is printed in the runserver log).
  On Fly set `FRONTEND_URL` (the website URL) and SMTP: `EMAIL_HOST`, `EMAIL_PORT` (587), `EMAIL_HOST_USER`,
  `EMAIL_HOST_PASSWORD` (a `fly secrets set`, never in fly.toml), `EMAIL_USE_TLS` (true), `DEFAULT_FROM_EMAIL`.
  `EMAIL_BACKEND` overrides the choice.

### Continue with Google (`services/google_auth.py`, `accounts.GoogleAccount`)
Why: verification emails land in spam. Google already verified a Google account's email, so a Google sign-in skips
the code (`email_verification.mark_verified`, the same effects as the code: verified + the welcome email once).
- Verify (PyJWT + Google's JWKS `https://www.googleapis.com/oauth2/v3/certs`, cached 1 h; no extra library): RS256
  signature, `aud` ∈ `GOOGLE_CLIENT_IDS`, `iss` = `accounts.google.com` / `https://accounts.google.com`, `exp`/`iat`
  (60 s leeway), `sub`, `email_verified` true.
- Account: (1) the one linked to the Google `sub`; (2) else the account with the same email: linked. If that account
  had NOT verified its email, its password is made unusable and its tokens revoked (whoever made it never proved the
  address; otherwise someone could sign up with another person's email and share their account later); a verified
  account keeps its password; (3) else a new account: username from the Google first name / name / email (ASCII,
  `A-Za-z0-9._-`, reserved names skipped, made unique with 2, 3…), unusable password (log in with Google), avatar =
  the Google picture URL, display name = the Google name. The Marrow email is never changed by a later Google login.
- `GET config` → `googleSignIn: true|false` (the frontend hides its button when false).
- Tests: `ytmusic/tests/test_google_auth.py` (mocked verifier + real RS256 tokens signed with a throwaway key).

**Setup (done by hand once, free) in Google Cloud Console** (https://console.cloud.google.com):
1. Create a project (top bar → project picker → New project → name "Marrow").
2. Google Auth Platform (APIs & Services → OAuth consent screen) → Get started: app name **Marrow**, support email =
   your Gmail, Audience **External**, contact email, agree → Create. Branding: add the logo, home page
   `https://marrow.fly.dev`, privacy policy / terms links if you have them, authorised domain `fly.dev`
   (or your own domain). Data access: the default scopes `openid`, `email`, `profile` are enough (non-sensitive, so
   no Google review is needed). Audience → **Publish app** (In production); while it is "Testing", only the test
   users you list can sign in.
3. Clients → Create client → **Web application**, name "Marrow web". Authorised JavaScript origins:
   `https://marrow.fly.dev` and `http://localhost:4280` (and `http://localhost` for other dev ports; add your own
   domain if the site moves). No redirect URIs needed (popup / ID token flow). Copy the client id
   (`…apps.googleusercontent.com`); there is no secret to keep for this flow.
4. Clients → Create client → **Android**, name "Marrow Android": package name `com.parvpaigwar.marrow`, SHA-1 of the
   RELEASE signing key. Get it (the SHA-1 is not secret) from either
   - the GitHub Actions log of `android-release.yml`, step "Name and check it" (`apksigner verify --print-certs`
     prints `Signer #1 certificate SHA-1 digest: …`; write it as `AA:BB:…` in the console), or
   - the keystore: `keytool -list -v -keystore marrow-release.p12 -storetype pkcs12 -alias marrow` (or
     `apksigner verify --print-certs marrow.apk` on a downloaded release APK).
   For local Android Studio debug builds create a second Android client with the debug key's SHA-1
   (`keytool -list -v -keystore ~/.android/debug.keystore -alias androiddebugkey -storepass android`).
   Nothing from the Android client goes into the app: the app asks for a token for the WEB client id, Google checks
   package + SHA-1 behind the scenes. (Wrong / missing SHA-1 → the app says Google sign-in isn't set up.)
5. Server: `cd backend && ./fly.sh secrets set GOOGLE_CLIENT_IDS=<web client id>,<android client id>` (the web id is
   the one that matters; the server redeploys itself). Locally: `GOOGLE_CLIENT_IDS=<web id>` in `backend/.env`.
6. Builds (the web client id is public, it ends up in the page):
   - GitHub → repo Settings → Secrets and variables → Actions → **Variables** → `MARROW_GOOGLE_CLIENT_ID` = the web
     client id (read by `android-release.yml` and `web-bundle.yml`; the next APK / OTA bundle shows the button).
   - Website: `MARROW_GOOGLE_CLIENT_ID=<web id>` in `frontend/.env` (or the repo's `.env`, or the environment), then
     `cd frontend && ./scripts/deploy-web.sh`. Local dev: the same `.env` line, then restart `npm start`.
   No CSP is set by `frontend/deploy-web/Caddyfile`; if one is added later it must allow `https://accounts.google.com`
   (script-src, frame-src, connect-src, style-src for `/gsi/style`) and `https://*.googleusercontent.com` (img-src,
   the profile pictures).
7. The Android button needs a new APK (native plugin `MarrowGoogle`); older APKs running a newer OTA bundle simply
   don't show it.

Per user: likes (`ytmusic.LikedSong`), local playlists, playback events + analytics, search history, the YouTube cookie
(`ProviderAccount`). Shared by everyone: the song/album catalog cache, lyrics cache and "wrong lyrics" list,
stream format records, and **research traces** (written by the PERF sink on the background writer thread, outside any
request, so there's no user to attach; the endpoint still needs a user). Another user's playlist is a 404.
Rows recorded before accounts existed were given to `guest` (migration `ytmusic.0003_assign_rows_to_guest`).

## Endpoints (`/api/v1/…`; every endpoint except `health`, `config`, `auth/*` and `stream/*` needs a user: token or guest)

| Method | Path | Returns |
|---|---|---|
| GET | `health` | `{status}` |
| GET | `config` | `{youtubePipeline, allowGuest, features}` (no auth) |
| GET | `search?q=&filter=songs\|videos\|albums\|artists\|playlists\|podcasts\|episodes&cont=&record=1` | `{tracks, collections, shelves, continuation}` (`record=1`: save in search history). `podcasts` → collections with `kind: "playlist"` and `browseId` `MPSP…` (the show page); `episodes` → tracks with `videoType: MUSIC_VIDEO_TYPE_PODCAST_EPISODE`, `album` = the show (`MPSP…`), `artists` = the show's name without a link (release dates are dropped) |
| GET | `search/suggestions?q=` | type-ahead |
| GET · POST · DELETE | `search/history` | the search page's history, per user: `{history, items}` = my last 20 distinct searches (newest first, case-insensitive dedupe) + my 20 recent opened results (see `search/recent`) · record `{query}` (201; the app / website search on their own; 200 raw rows kept per user) · `DELETE ?q=<text>` forgets that query (any case; 204) · `DELETE` clears the queries AND the recent items (204). Works without the pipeline |
| POST | `search/recent` | `{kind: song\|artist\|album\|playlist, id, title, subtitle?, thumbnail?, data?}`: a result played / opened from search goes to the front of my recent items (one row per kind + id, 20 kept; table `SearchRecentItem`). `thumbnail` must be http(s) or a `/path` (else dropped), `data` (songs: the playable record) ≤ 4 KB. 201 `{items}`. A table rather than a preferences key: recording one item is one upsert that can't race with other preference writes |
| DELETE | `search/recent/<kind>/<id>` | remove one recent item (204, also when absent; the id may contain `/`) |
| GET | `home?cont=` | `{sections: [{title, tracks, collections}], continuation}` (FEmusic_home, follows continuations to ≥ 8 shelves) |
| GET | `browse/<browseId>` | sections of any browse page (charts, moods, …) |
| GET | `albums/<MPRE… or MPSP…>` · `playlists/<id, VL… or MPSP…>?cont=` · `artists/<UC…>` | header + tracks (+ more shelves) · artist header + shelves + radio id. `MPSP…` = podcast show: browsed as is (no `VL`), episodes as tracks with `durationS` from "2 hr 6 min" |
| GET | `songs/<videoId>` · `queue/<videoId>?playlistId=&cont=` | one track · up next / radio (`RDAMVM<id>`), endless with `cont` |
| GET | `match?title=&artist=&duration=` | best YouTube Music song for a title/artist (old iTunes cards) |
| GET | `stream/<videoId>?quality=low\|normal\|high` | **audio bytes**, `Range` forwarded (206). No token (an `<audio src>` can't send one) |
| GET | `stream/<videoId>/info` | itag, mime, bitrate, source tier, expiry (never the URL) |
| GET / POST / DELETE | `lyrics/<videoId or local:N>?provider=SIMPMUSIC\|LRCLIB\|BETTER_LYRICS\|YOUTUBE&title=&artist=&duration=&refresh=1&youtube=0` | `{lyrics, trace}` · `{lrc}` user lyrics · "wrong lyrics" (provider copy remembered and skipped). `youtube=0` (and always when the pipeline is off): the YOUTUBE step is not called and shows as `{"provider":"YOUTUBE","result":"skipped"}` in the trace (the app does YouTube lyrics on the device) |
| GET | `sponsorblock/<videoId>` · `dislikes/<videoId>` | skip segments · RYD votes |
| GET · POST/DELETE | `library/liked` · `library/liked/<videoId>` (`{track}`) | liked songs · like / unlike |
| GET/POST · GET/PATCH/DELETE · POST/DELETE | `library/playlists` · `library/playlists/<id>` · `library/playlists/<id>/items[/<videoId>]` | local playlists |
| PATCH | `library/playlists/<id>` `{title}` | rename → the playlist JSON (same as GET). 400 `BAD_REQUEST` blank title, 404 `NOT_FOUND` someone else's |
| PUT | `library/playlists/<id>/order` `{videoIds: [...]}` | reorder → the playlist JSON (same as GET). `videoIds` must be a permutation of the current items' videoIds, else 400 `BAD_REQUEST`; 404 `NOT_FOUND` someone else's. Items are ordered by `LocalPlaylistItem.position` everywhere |
| — | **Collaborative playlists** (2026-12-31) | Every `library/playlists*` endpoint accepts the owner OR a collaborator of a collaborative playlist (`library_service.playlist_for`; anyone else 404). List = own + collaborating, newest first. Playlist JSON adds `description`, `collaborative`, `isOwner`; collaborative ones (and any not owned by the caller) add `owner` + `collaborators` (`{username, displayName, avatar[, addedAt]}`, never the email) and per track `addedBy` (person or null). Collaborators may add / remove / reorder / rename / cover / describe; owner only: DELETE (collaborator → 403 `OWNER_ONLY`), `collaborative`, adding / removing others |
| POST | `library/playlists` `{title, image?, description?, collaborators?: [usernames]}` | create; `collaborators` = "Make a playlist together" (mutual friends only, checked in the same transaction: a bad name creates nothing; 403 `NOT_MUTUAL`, 404 `USER_NOT_FOUND`, 403 `LOGIN_REQUIRED` guest) |
| PATCH | `library/playlists/<id>` `{description}` · `{collaborative: false}` | description (≤ 300 chars, whitespace collapsed) · owner turns collaboration off = every collaborator row deleted (their songs stay); `true` just sets the flag |
| PUT | `library/playlists/<id>/order` `{videoIds, merge: true}` | collaborative merge: ids no longer in the playlist are ignored, songs the sender didn't know (added meanwhile) keep their order after the listed ones; duplicates still 400. Without `merge` it stays strict |
| GET · POST · DELETE | `library/playlists/<id>/collaborators` · `…/collaborators` `{username}` · `…/collaborators/<username>` | `{…playlist, owner, collaborators, friends (the owner's mutual friends not in yet; [] for collaborators), max: 10}` · owner adds a **mutual friend** (201 playlist JSON; 403 `NOT_MUTUAL` one-way, 400 `TOO_MANY` past 10, 400 yourself / starter playlist, idempotent; turns `collaborative` on) · owner removes anyone (200 playlist JSON), a collaborator removes only themselves = **leave** (204), else 403 `OWNER_ONLY` |
| GET · POST · DELETE | `library/saved?kind=` · `library/saved` `{kind, id, title, subtitle?, thumbnails?, data?}` · `library/saved/<kind>/<id>` | saved artists / albums / playlists / podcast episodes: `{items: [{kind, id, title, subtitle, thumbnails, data, savedAt}]}` newest first · 201 the item (re-saving the same kind+id updates it, 200) · 204 (also when it wasn't saved). `kind` ∈ `artist\|album\|playlist\|episode` and `id` ≤ 64 chars, else 400 `BAD_REQUEST`; `data` (any JSON, e.g. the episode's track JSON) ≤ 64 KB, else 413 `PAYLOAD_TOO_LARGE` |
| GET · PATCH | `me/preferences` | `{preferences}` (`{}` if none) · shallow-merge a JSON object of top-level keys (`{"key": null}` stores null) → `{preferences}`. Keys: `style, playback, playlistOrders, home, whatsNewSeenAt, nowPlayingSize, resume, appIcon`; the server-only key `appIconCustom` (set by `me/app-icon`) is returned but can't be PATCHed (400) and doesn't count towards the 64 KB; other keys / not an object → 400 `BAD_REQUEST`; merged object > 64 KB → 413 `PAYLOAD_TOO_LARGE` |
| POST | `me/app-icon` | `{image}`: the listener's own app icon picture, a JPEG/PNG/WebP data URL ≤ 400 KB (512×512, cropped in the browser; `clean_image`), or `null` to remove it. Uploaded to Cloudinary `marrow/app-icons/<user id>` (overwritten; deleted on remove; data URL kept when Cloudinary isn't configured), stored as preference `appIconCustom`; removing it while `appIcon` = "custom" sets `appIcon` to "default" | 200 `{appIconCustom, preferences}` | 400 `BAD_REQUEST`, 413 `PAYLOAD_TOO_LARGE`, 502 `IMAGE_STORE_FAILED`, 403 `LOGIN_REQUIRED` (guest), 401, 405 |
| GET · POST | `me/taste` | Personal home (services/taste_service.py). GET → `{taste: {artists, genres, updatedAt}, seeds: {listenAgain (2+ plays in 180 days, with `plays`), recent, liked, topArtists [{name, plays}] (90 days, Marrow's own `local:` songs excluded), searches}}`; a missing profile is built once from the account's PlaybackEvent + LikedSong (play +1, finished +2, like +3). POST `{artists: {name: delta}, genres: {...}}` ADDS the deltas (several devices add up) → `{taste}`; ≤ 60 names per kind, each step within ±10, scores ≤ 0 dropped; bad shape → 400. Login (or guest) required; never calls YouTube |
| GET | `social/users?q=` | `{users: [{username, following}]}`: case-insensitive contains search over active Marrow users (exact, then prefix, then other matches; max 20), never yourself or `guest`; empty `q` → `[]` |
| GET · POST · DELETE | `social/following` · `social/following` `{username}` · `social/following/<username>` | `{users: [{username, displayName, avatar, following, followsYou, mutual, match, listening, since}]}` newest first (≤ 200; `match` = Bone Blend's pair score 0–100, `listening` = `{track, playedAt}` for a play started in the last 10 min, else null; follow answers `mutual` too) · follow (201 `{username, since}`, idempotent) · unfollow (204). 404 `USER_NOT_FOUND` (unknown, inactive or `guest`: nobody can follow the guest), 400 `BAD_REQUEST` yourself, 403 `LOGIN_REQUIRED` when the guest follows/unfollows |
| GET | `social/followers` | people who follow me, same row shape as `social/following` (the Friends page's "Follow you": follow back = mutual friends) |
| GET | `social/people/<username>` | a listener's profile as I see it: the row fields + `isMe`, `followers`, `followingCount`, and only between **mutual friends** (or yourself) `topArtists` (≤ 6 names, Bone Blend's artist points) and `playlists` (collaborative playlists both are in). 404 `USER_NOT_FOUND` unknown / inactive / guest. `social/users?q=` rows also carry `displayName, avatar, followsYou, mutual` |
| GET | `social/activity` | `{activity: [{username, displayName, avatar, track, playedAt}]}`: plays of the people I follow in the last 7 days = each friend's latest play + the 20 most recent plays among them, deduplicated, newest first. `track` = library track JSON (`liked` from my point of view). Guest: `[]` |
| POST | `events/playback` `{track, startedAt, listenedS, clientId?, endedAt?, mediaDurationS?, mode?, platform?, device?}` | listening event. Same `clientId` again (checkpoint when the page is hidden, then the final send) = the SAME row updated (seconds never lowered); `listenedS` capped at `mediaDurationS` + 2 (a 30 s preview). `mode` web / app, `platform` web / android / ios |
| GET | `analytics/summary?days=7&tz=<getTimezoneOffset()>` | minutes (REAL minutes, see "Minutes listened" below), plays, top tracks/artists, hour histogram (local time) |
| GET | `admin/stats?tz=<getTimezoneOffset()>` | Legacy one-call overview (older app copies). **Admins only** (`is_staff`; everyone else, guest included, 403 `FORBIDDEN`; no token without ALLOW_GUEST = 401). `users`, `plays` {…, minutes7d = real minutes}, `library`, `searches`, `charts`, `topSongs` / `topArtists`, `latestUsers`, `activity`. Tests: `ytmusic/tests/test_admin.py` |

#### Admin panel (`api/views/admin.py`, `services/admin_service.py`, `services/listening.py`; all **admins only**, 403 `FORBIDDEN` for everyone else incl. guest)
Lists answer `{results, page, size, total, pages}` (`page`, `size` ≤ 100). `tz` = the admin's `getTimezoneOffset()`; `period` = `today` (admin's local midnight) · `7d` · `30d` · `all`. Never returns passwords or tokens (devices = the login's user agent only).

| Method | Path | Answer |
|---|---|---|
| GET | `admin/overview?tz&period=` | `users` {total, verified, admins, newToday, new7d, new30d, activeNow (≤ 5 min), dau, wau, mau}, `listening` {today, 7d, 30d, all, guest: {plays, minutes (real), loggedMinutes (raw sum), listeners}, avgSessionMin, sessions30d}, `library` {playlists, starterPlaylists, likes, likes7d, follows, blends, saved}, `searches` {total, period}, `top` {songs, artists, searches, genres (summed taste scores)} for the period, `modes` / `platforms` {key: {plays, minutes}}, `devices` [{name, count}] (logins used in 30 days), `charts` {signups, plays, minutes, listeners: 30 days}, `heatmap` [7 weekdays (Mon first)][24 hours] real minutes (30 days), `reports` counts, `how` {plain-words notes per number} |
| GET | `admin/users?q=&sort=joined\|seen\|plays\|minutes\|name\|likes\|searches&dir=asc\|desc&filter=verified\|unverified\|admin\|active7d\|inactive30d\|new7d\|noplays&page=` | listeners: id, username, displayName, email (full), avatar, joined, verified, hasPassword, isAdmin, lastSeen, activeNow, plays, minutes, plays7d, minutes7d, likes, playlists, searches, reports |
| GET | `admin/users/<id>?tz` | `profile`, `totals` {plays, minutes, loggedMinutes, plays7d, minutes7d, likes, playlists, searches, following, followers, blends, saved, reports, sessions, avgSessionMin}, `lastPlayed` {song, at, seconds}, `firstPlayedAt`, `topSongs`, `topArtists`, `taste` {artists, genres}, `hours` [24], `chart` (minutes / day, 30 days), `devices` [{name, userAgent, since, lastUsed}], `platforms`, `modes`, `history` (page 1), `searches`, `likes`, `playlistsList` (with songs), `recentItems`, `saved`, `following`, `followers`, `blends`, `reports`. 404 `NOT_FOUND` |
| GET | `admin/users/<id>/history\|searches\|likes?page=` | one list, newest first (history rows: at, endedAt, song, seconds (real), loggedSeconds, mode, platform) |
| POST | `admin/users/<id>/verify` | `{verified: true\|false}` (2026-12-03, the Verified toggle): true = `email_verified_at` set (waiting codes dropped, the welcome email once ever when the account has a real email) and, ONLY when the account has no usable password and no Google account, the password becomes `123456` (developer's decision; a password of the listener's own is never overwritten); false = only the flag cleared. → `{id, verified, verifiedAt, hasPassword, needsVerification, passwordSet, message ("Verified. Password set to 123456." / "Verified." / "No longer verified."), verifiedTotal}` (= the overview's verified count). 400 `BAD_REQUEST` (not a boolean / the guest user), 404, 405 (not POST) |
| GET | `admin/activity?kind=play\|like\|playlist\|starter\|signup\|search\|report\|follow\|blend&user=<id>&page=` | merged feed newest first: {kind, at, user, username, text, detail, seconds?, videoId?, reportId?, otherUserId?}; `{results, page, hasMore}` (no deeper than 2,000 items) |
| GET | `admin/songs?period=&q=&sort=plays\|minutes\|listeners\|recent\|skips\|title&dir=asc\|desc&page=` | one row per song GROUP (`videoId` = the group key, `ids` = every id it was played under): plays (play rule below), minutes (real), seconds, listeners (with a play), skips, lastPlayed; + `plays`, `minutes` of the whole list. Default: plays, then seconds, then key, high → low |
| GET | `admin/songs/<any id of the song>?period=` | `song` (group brief + `ids`), `totals` {plays, minutes, listeners, events, skips, likes, inPlaylists}, `listeners` [{user, plays, minutes, seconds, skips, lastPlayed}], `ids` [{videoId, title, plays, events}], `chart` {hourly, series}, `log` (≤ 500 listens: at, user, seconds, loggedSeconds, play, counted = play / short / overlap, videoId, mode, platform), `recent` (= log[:50]), `likedBy`, `how` |
| GET | `admin/metric/<key>?period=&tz=&filter=<name>.<value>` | what is behind one number (`services/admin_metrics.py`): `{key, period, title, note, unit, sum, filter {name, value, label}, totals [{key, label, value, metric?, period?, filter?}], chart {title, unit, hourly, series [{date, label, count}]}, tables [{id, title, columns [{key, label, type}], rows, total, sort, dir}]}`. Keys: minutes · plays · listeners · sessions (tables: listeners, songs, artists, play log) · modes · platforms · active · activeNow · signups · verified · likes · playlists · searches · reports · devices · genres. Filters: day (local YYYY-MM-DD), slot (`<weekday 0=Mon>-<hour>`), mode, platform, artist, user, query, device, genre. 404 for an unknown key |
| GET | `admin/badge` | `{newReports}` (reports no admin opened yet) |
| GET | `admin/reports?status=open\|in_progress\|fixed\|wont_fix\|active&kind=bug\|suggestion\|other&user=&q=&page=` | reports + `counts` {open, in_progress, fixed, wont_fix, new, total}; each {id, kind, title, status, statusLabel, reply, repliedAt, createdAt, imageCount, preview, user {id, username, email, avatar}, adminNew} |
| GET · PATCH | `admin/reports/<id>` · `{status?, reply?}` | full report (body, context, images [{url, storage}], repliedBy); GET marks it seen; PATCH sets status / reply (400 bad status) |

**Plays** (`services/listening.py`, 2026-12-02): before, every PlaybackEvent row was a play: 0-2 s skips, the same song
in a 2nd tab, e2e test tabs; the top song of the local DB had 58 "plays" (7 real). Now a play = real seconds ≥ min(30 s,
half the song) (30 s for unknown lengths, e.g. `local:` songs); listens of the same song GROUP by one listener that
overlap in time are one listen (one play, seconds added); replays / repeat-one loops don't overlap, so each is a play.
Song groups (`services/song_identity.py`): same normalised title (feat. / From / Official / Lyrics … dropped) + a shared
artist + lengths within 10 s; key = the smallest plain YouTube id, else `it:`, else other (`yt:` prefix ignored).
**Audit**: `python manage.py admin_audit [--tz Asia/Kolkata,UTC,…] [--periods …] [--quick] [--now ISO]` recomputes every
admin number from the tables with code written apart from these services and compares it with the API views (called as
an unsaved staff user); read-only (`mode=ro` SQLite connection + `PRAGMA query_only`, Postgres read-only session).
Production: `./fly.sh ssh console -C "python manage.py admin_audit --quick"`. Exit 1 on any mismatch.

**Minutes listened** (`services/listening.py`, fixed 2026-12-02): `SUM(listened_s)` counted far too much (local DB: 2,003 logged minutes, 748 real). Now per listener: each listen capped at the song length (and 3 h), the listen covers [startedAt, startedAt + seconds], overlapping parts of ONE listener's listens count once (two tabs / devices at once, duplicate sends). The app also sends better rows (real wall-clock seconds while playing, one `clientId` per listen, the file's length). Sessions = listens with < 30 min of silence between them.

#### Bug reports / suggestions (`api/views/reports.py`, `services/report_service.py`; login required, guest 403 `LOGIN_REQUIRED`)
| Method | Path | Body | Answer / errors |
|---|---|---|---|
| POST | `reports` | multipart: `kind` (bug / suggestion / other), `title` (≤ 120), `body` (≤ 5,000), `context` (JSON text: appVersion, mode, platform, screen, viewport, pixelRatio, songId, songTitle, page, userAgent, language, online, time, timezone; other keys dropped), `images` (0-3 JPEG/PNG/WebP files, ≤ 5 MB each). JSON without images also works | 201 report JSON. 400 `BAD_REQUEST`, 413 `PAYLOAD_TOO_LARGE`, 429 `RATE_LIMITED` (10 / hour) |
| GET | `reports` | | `{reports: [... status, statusLabel, reply, replyNew, imageCount, preview], unreadReplies}` (my own only) |
| GET | `reports/<id>` | | my report (body, context, images, reply); marks the reply read. 404 for someone else's |

Screenshots go to **Cloudinary** (`common/media_store.py`, signed upload, folder `marrow/reports/<user id>/`, stored as the full-size `f_auto,q_auto` URL) when `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` are set; otherwise (tests, a server without the keys) or when Cloudinary fails they are stored in the DB as data URLs. On Fly the developer sets them once (never committed):
`cd backend && ./fly.sh secrets set CLOUDINARY_CLOUD_NAME=yw5hugio CLOUDINARY_API_KEY=<key> CLOUDINARY_API_SECRET=<secret>`.
Tests: `ytmusic/tests/test_reports.py`, `test_admin_panel.py`, `test_admin_counting.py`.
| GET | `research/traces?limit=` · `research/traces?format=csv` | latest PERF traces + per stage/provider/result summary · CSV export |
| GET / POST / DELETE | `accounts/youtube` (`{cookie}`) | sign-in status · sign in with your own music.youtube.com cookie · sign out (per Marrow user; pipeline only) |
| POST | `import/spotify/parse` | Spotify data export → `{playlists: [{title, items: [{title, artist, album, spotifyUri}]}], skipped, truncated, files}` (see below) |
| POST | `library/import` | `{playlists: [{title, tracks: [track JSON]}]}` → 201 `{created: [{id, title, count}], skipped}` |

### Share a playlist by link + Bone Blend (`api/views/share.py`, `services/share_service.py`, `services/blend_service.py`)

Links: `https://marrow.fly.dev/listen/p/<token>` (playlist) and `…/listen/blend/<token>` (Blend invite); on a dev
server `<origin>/p/<token>`. Tokens are `secrets.token_urlsafe(16)` (22 chars). Reading works without a login
(`@public_reads`, like lyrics); the app still asks for an account before anything plays.

| Method | Path | Body | Answer |
|---|---|---|---|
| POST | `library/playlists/<id>/share` | — | `{token, path: "/p/<token>"}`: the playlist's one stable token (`ytmusic.ShareLink`, created on the first call). 404 someone else's |
| POST | `library/shares` | `{source: "mix:daily-mix" \| "playlist:<id>", title, image?, tracks: [track JSON]}` | `{token, path}`: a **snapshot** of a made-for-you mix / catalog playlist (≤ 500 tracks; `image` = `/theme/…` or https). The same `source` again refreshes the snapshot under the same token. 400 `BAD_REQUEST` |
| GET | `shared/<token>` | — (no login needed) | `{token, kind: "playlist"\|"snapshot", source, title, image, thumbnail, owner: {username, displayName, avatar}, isOwner, count, updatedAt, tracks: [track JSON + liked]}`. Own playlists are live (renames, new songs). 404 `NOT_FOUND` (deleted / wrong) |
| POST | `shared/<token>/save` | — | 201 the viewer's new playlist (a copy; a snapshot's art becomes a random skull) |
| GET · POST | `blends` | — · `{title?}` | `{blends: [{id, title, count, members}]}` · 201 the Blend (creator = first member; default name "<name>'s Bone Blend") |
| GET · PATCH | `blends/<id>?refresh=1` · `{title}` | | the Blend: `{id, title, inviteToken, invitePath, createdBy, builtOn, maxMembers: 10, members: [{id, username, displayName, avatar, match}], match: {group, pair}, count, tracks: [track JSON + from: [user ids]], connecting: [...]}`. Members only (404 otherwise); `refresh=1` rebuilds now |
| POST | `blends/<id>/leave` | — | `{deleted}`: the last member leaving deletes the Blend |
| GET | `blends/invite/<token>` | — (no login needed) | `{title, members, memberCount, maxMembers, full, joined, id (only when joined)}` |
| POST | `blends/invite/<token>/join` | — | the Blend (idempotent). 409 `BLEND_FULL` (10 members), 403 `LOGIN_REQUIRED` (guest), 401 |

**Blend playlist** (≈ 50 songs, rebuilt once a day on the first read, and after a join / leave): per member, points
per song = liked 3 + plays in the last 90 days (1 each, max 10) + in one of their playlists 1. (1) Songs 2+ members
have come first (most members, then summed points), credited to all of them; (2) then members take turns (start
rotates daily) with their next song from their top 30 (shuffled with a blend+day seed; songs by an artist another
member also plays first), credited to that member.
**Taste match**: top songs = 50 by points, top artists = 20 by summed points (first artist, case-insensitive);
`overlap(X, Y) = |X ∩ Y| / min(|X|, |Y|)`; pair = `round(100 × (0.6 × overlap(artists) + 0.4 × overlap(songs)))`;
member score = average of their pair scores; group = average over all pairs (2 members: the pair score). The overlap
coefficient (not Jaccard) keeps a small library from always scoring low. Shown with one line of explanation in the
Members sheet.

### Jam: listen together in real time (`api/views/jam.py`, `services/jam_service.py`)

Like Spotify Jam / Group Session: a host starts a Jam, friends join with a link (`/listen/jam/<token>`), and every
member hears the same song at the same second on their own device. Researched designs (2026-12-02): Spotify Jam
(host + shared queue, "guest controls" switch, link / QR invite, host leaving ends it), Discord listen-along and
Jellyfin SyncPlay / Syncplay (a shared position + server clock; each client corrects its own drift: small drift →
playback speed, big drift → seek; typical thresholds ~0.04 s dead zone, ~1–2 s seek).

**What the server stores** (`ytmusic.Jam`, `JamMember`, migration `0012_jam_sessions`): one *timeline*, never audio:
`{song, positionMs, positionAt (server epoch ms), playing}` + `queue` + `version`. Position now =
`positionMs + (serverNow − positionAt)` while playing. Each member's device plays the song itself through its own
pipeline (app = the on-device link, web = the video player) and steers its player onto the timeline. Clock: every
answer carries `serverTime`; the client pings `GET jams/time` a few times (NTP-style, the sample with the smallest
round trip wins: `offset = serverTime − (sent + received) / 2`) and again every minute.

**Transport (2026-12-31) = a WebSocket while the member is in a Jam, long-polling as the fallback.**
Why the change: with a phone-like network (70 ms each way, a new connection costs 3 round trips, carriers drop quiet
connections after ~25 s; `frontend/test/latency-proxy.mjs`) a pause took ~650 ms median / up to 1.1 s to reach the
other member over HTTP (new request from the actor + the other member's long-poll answer; connections that went
quiet have to be set up again), more on a real phone. Spotify does the same thing in principle: every Spotify
client keeps a WebSocket to Spotify's "dealer" open and state changes are pushed down it (learned from the
open-source librespot; Spotify hasn't published Jam's internals). We send our changes up the same socket too.

- `wss://<api host>/ws/jam/<token>` (`services/jam_socket.py`), opened by the app only while in a Jam (join / start
  stay HTTP; leave / End / logout / app closed close it). First frame `{type:"hello", auth:<Marrow token>,
  version}` (the token is never in the URL: access logs) → `{type:"state", hello:true, …same JSON as GET
  jams/<token>}`. Then the server pushes `{type:"state", …}` to every member after every change (HTTP-made ones
  too). Client frames: `{type:"state", id, positionMs?, playing?, at?, startAt?, song?, queue?}` (short forms
  `play` / `pause` / `seek` / `song {record}` / `queue_add {song}`) → `{type:"ack", id, state}` to the sender or
  `{type:"error", id, code, message}`; `{type:"ping", t}` → `{type:"pong", t, serverTime}` (clock samples +
  heartbeat every 20 s; also refreshes the member's "active" mark); `{type:"sync"}` → the current state. Errors
  `JAM_ENDED` / `JAM_LEFT` are followed by a close (4404 / 4403); bad login 4401; a page from a foreign origin is
  refused before the handshake (allowed: `CORS_ALLOWED_ORIGINS` = the website + the app WebView origins
  `https://localhost` / `capacitor://localhost` / `http://localhost`, and any localhost port in DEBUG; no Origin
  header = not a browser, allowed, the token is still required). Limits: 16 KB frames, 40 frames/s, 400 sockets,
  75 s without a frame closes it.
- Server: ONE uvicorn process (`marrow/asgi_app.py`, started by `start.sh`): `/ws/jam/*` = asyncio with the rooms
  in memory (token → sockets); every other request = the unchanged Django WSGI app in a pool of 40 threads
  (`a2wsgi`), so views, the long polls (≤ 20 waiting) and the 120 s imports behave as under gunicorn gthread
  (Django's own ASGI handler is not used for views: it would run every sync view on one shared thread). Socket DB
  work runs in its own 8-thread pool. After a commit `jam_service` calls its listeners with the Jam's token (the
  same hook also wakes the long polls), the room reads the Jam once and pushes it to everyone; a version already
  pushed is not sent twice. Still one process (SQLite writer, `services/writer.py`), no Redis, no extra machine.
- Fallback: a page whose socket can't connect (or dropped) uses `GET jams/<token>?since=<version>&wait=25` +
  `POST jams/<token>/state` exactly as before, and keeps retrying the socket (backoff 1 → 10 s, 30 s after 4
  failures; at once when the app comes back to the foreground; a socket without a pong for 10 s is dropped).
  Changes still on their way when a socket drops are resent over HTTP. Old app bundles (not yet updated by OTA)
  only know the long poll: their changes reach socket members and vice versa (same hook), so mixed Jams work.
- Timeline anchor: a Play anchors the timeline a moment AHEAD (`startAt` = now + 1.2 × round trip + 80 ms,
  180–500 ms, sent by the client; the server keeps any `at` / `startAt` within ±2 s of its clock, else stamps now).
  The member who pressed Play keeps playing; paused members get the state before `startAt`, seek to `positionMs`
  and press play on their synced clock at `startAt`. Pause carries the exact position (paused timelines are
  stamped now) and everyone snaps to it (> 50 ms off).
- Permissions (developer's decision 2026-12-31): every member may Play / Pause / seek (`canPlayPause: true` in the
  state); a new song / the queue order = the host, or everyone with `everyoneControls` (`canControl`).
- Production: `start.sh` runs `uvicorn marrow.asgi_app:application --host 0.0.0.0 --port 8000 --workers 1
  --proxy-headers --forwarded-allow-ips "*" --ws websockets-sansio --ws-max-size 65536 --ws-ping-interval 20
  --ws-ping-timeout 20 --timeout-keep-alive 75 --timeout-graceful-shutdown 20 --no-server-header`; new pinned deps
  `uvicorn`, `a2wsgi`, `websockets`, `h11`, `click` (gunicorn stays). Fly's `http_service` passes WebSockets as
  they are (same port 8000); each open socket counts as one request toward `concurrency` (150 / 200 = room for
  ~15 full Jams + normal traffic; raise it if Jams grow). **Rollback without a code change:**
  `cd backend && ./fly.sh secrets set MARROW_SERVER=gunicorn` (restarts the machine on the old gunicorn command; no
  sockets → every app falls back to long-polling by itself); `./fly.sh secrets unset MARROW_SERVER` goes back.
- Run locally like production: `SQLITE_PATH=<copy> DEBUG=1 SECRET_KEY=x MARROW_PORT=8070 sh start.sh` (with the
  venv on PATH; migrates, then uvicorn on 0.0.0.0:8070), or `venv/bin/uvicorn marrow.asgi_app:application --port
  8070 --ws websockets-sansio` (`runserver` still works for everything except the socket: the app then long-polls).

Measured (2026-12-31, two headless Chromes on this Mac through `test/latency-proxy.mjs` = 70 ms each way, new
connection +3 round trips, quiet connections dropped after 25 s; `frontend/test/jam-latency.mjs`; ms from the
actor's tap to the other member's `<audio>` event, median / p95):

| Action | Long poll (before) | WebSocket (after) |
|---|---|---|
| Pause host → guest | 659 / 796 | 162 / 167 |
| Pause guest → host | 649 / 1123 (only with "everyone controls"; else pulled back) | 163 / 173 |
| Play host → guest | 218 / 223 | 251 / 251 (= the shared start, by design) |
| Play guest → host | 214 / 259 | 252 / 253 |
| Players apart 1.5 s after a Play | 39–42 / 49 | 3–6 / 16 |
| Seek | 217–236 / 429 | 159–161 / 163 |
| Song change (guest starts the new song) | 681 / 3736 | 196 / 217 |
| Pause after 30 s quiet | 651 / 754 | 160 / 162 |
| Play after 30 s quiet | 611 / 813 | 251 / 252 |

With only the 70 ms delay (connections never dropped) the long poll was already ~185 ms for pause / play / seek
(socket: ~160 / 252 / 160): most of the old delay on phones is new connections + the request → answer → new
request dance, which the open socket removes. The fallback (sockets blocked) measured the same as before.

| Method | Path | Body | Answer |
|---|---|---|---|
| GET | `jams/time` | — (no login) | `{serverTime}` |
| GET · POST | `jams` | — · `{song?, positionMs?, playing?, queue?, everyoneControls?}` | `{jam: state \| null, serverTime}` (the Jam I'm in) · 201 state of the new Jam (leaves any other Jam first) |
| GET | `jams/<token>?since=&wait=` | — | member: **state** `{joined: true, token, invitePath: "/jam/<token>", version, host, isHost, everyoneControls, canControl, maxMembers: 10, members: [{id, username, displayName, avatar, isHost, active}], state: {song, positionMs, positionAt, playing, updatedBy}, queue: [song], serverTime}`; not a member / no login: invite `{joined: false, token, host, members, memberCount, maxMembers, full, song, playing}`. 404 `JAM_ENDED` |
| PATCH | `jams/<token>` | `{everyoneControls}` | host only (403 `NOT_HOST`) |
| POST | `jams/<token>/join` | — | state. 409 `JAM_FULL`, 403 `LOGIN_REQUIRED` (guest) |
| POST | `jams/<token>/leave` | — | `{left, closed}`; the host leaving hands the Jam to the longest-standing member; the last one closes it |
| POST | `jams/<token>/end` | — | host only: closes it for everyone (their next poll gets 404 `JAM_ENDED`) |
| POST | `jams/<token>/state` | `{song?, positionMs?, playing?, queue?, at?, startAt?}` | play / pause / seek (`positionMs`, `playing`): any member; `song` / `queue`: host, or anyone with `everyoneControls` (else 403 `NOT_ALLOWED`); the position refers to `startAt` / `at` (server ms, ±2 s) or else to its arrival; without `positionMs` a playing timeline keeps running. The state carries `startAt` while a Play's shared start is still ahead |
| WS | `/ws/jam/<token>` (not under `/api/v1`) | hello / ping / state / sync frames (above) | the same state JSON pushed on every change |
| POST | `jams/<token>/queue` | `{song}` | any member appends a song (≤ 50, `addedBy`); the host's device takes them in order when a song ends |

Song records = the small playable shape the app stores (`{id, name, singer, image, song, videoId?, duration?,
artists?, album?}`, ≤ 4 KB). Ids differ by mode (`yt:<videoId>` in app mode, `itunes:<n>` in web mode, numbers for
Marrow's own songs): each device plays a record through its own `playSong`, which already handles foreign ids
(app mode matches an `itunes:` card to the catalog by title + artist + length; web mode plays a `yt:` record's
video id in the video player). Same-mode members sync tightly; mixed modes play the same song but may differ by a
music video's intro, so the frontend recommends being in the same mode. Stale Jams (no member seen for a day) are
deleted when a new Jam starts. Tests: `ytmusic/tests/test_jam.py`, `ytmusic/tests/test_jam_socket.py` (in-memory
ASGI sockets: hello / ping, guest pause reaches the host, startAt, refused song change, HTTP changes reach sockets,
leave / End close them, refused logins / members / origins, bad frames); e2e `frontend/test/jam-socket.mjs`.
App-mode members never use the official video API for a Jam (2026-12-27): they share catalog records
(`yt:<videoId>`; a device-matched `itunes:` card goes out as `yt:<videoId>`) and resolve audio on the device
(InnerTube); only a website member plays the record in the video player, on their own device. The server stores
whatever record arrives (no change needed here).

### Push notifications (`api/views/push.py`, `services/push_service.py`, `services/push_triggers.py`)

Firebase Cloud Messaging HTTP v1 to the Android app (setup: `docs/PUSH_SETUP.md`). Env `FIREBASE_SERVICE_ACCOUNT`
(service-account JSON, raw or base64; unset = every push is a logged no-op), `PUSH_CRON_TOKEN` (hourly cron secret;
unset = `internal/push/run` answers 404).

| Method | Path | |
|---|---|---|
| POST / DELETE | `me/devices` | `{token, platform, appVersion, replaces?}` register this phone (bound to the login; logout deletes it) / `{token?}` forget |
| GET / PATCH | `me/notifications` | `{enabled, categories: {song_of_day, friends, recap, reminders, news}, quietHours: {enabled, start, end}, tz, tzOffset}` (+ `devices` on GET) |
| GET | `admin/push` | staff: configured, devices, listeners, sent / queued / failed in 24 h, by kind, latest 20, `sends` (what admins sent: audience, sent / failed / waiting per send) |
| GET | `admin/push/search?q=` | staff: listeners (username / email / name, with their phone count) + songs Marrow knows, for the composer |
| POST | `admin/push/test` | staff: a test push to your own phones → `{status, devices, configured}` |
| POST | `admin/push/broadcast` | staff: `{title ≤ 80, body ≤ 240, link: {type, id?, title?, artist?, thumb?}, dryRun (default true), userId?}` → `{count, devices}`; everyone with App news on, or one listener (`userId`; only their master switch counts) |
| POST | `internal/push/run` | header `X-Push-Token`; `{job: all \| song \| recap \| comeback \| queued \| app_release, version?}` |

`notify(user, kind, …)` decides: active devices → settings (master + category) → dedupe key → caps (3 per 24 h and 1
per kind; friend events 10; test / news uncapped) → quiet hours (held as `queued`) → FCM. Statuses in
`NotificationLog`: sent, queued, failed, dropped, unconfigured. Texts: `services/push_texts.py` (variants per kind).
Tests: `ytmusic/tests/test_push.py`.

### Playlist import

`POST import/spotify/parse`: multipart with one or more files (any field name), or JSON `{files: [{name, text}]}`,
`{name?, text}`, or the export JSON itself. Recognised by content: `Playlist1.json`, `Playlist2.json`, …
(`{"playlists":[{"name","items":[{"track":{"trackName","artistName","albumName","trackUri"}}]}]}`; `episode` items are
skipped, `localTrack` items kept when they have a name, also decoded from `spotify:local:artist:album:title:sec`) and
`YourLibrary.json` (`{"tracks":[{"artist","album","track","uri"}]}` → playlist **"Liked on Spotify"**). Unknown keys are
ignored. Caps: 500 playlists, 10,000 items (`truncated: true`). Upload limit 20 MB (413 `PAYLOAD_TOO_LARGE`). No network
calls: the device matches the songs on YouTube Music, then sends them to `library/import`. Errors: 400 `BAD_REQUEST`
(no files / invalid JSON / not UTF-8), 422 `NOT_SPOTIFY_EXPORT`.

`POST library/import`: creates all playlists for the current user in one transaction (same track JSON as
`library/playlists/<id>/items`; needs `videoId`). Tracks without a `videoId`, duplicates within a playlist and items past
the caps are counted in `skipped`; an empty title becomes "Imported playlist". 20 MB limit. 400 `BAD_REQUEST` for an empty list.

## Deploy to Fly.io

The hosted backend runs with `YOUTUBE_PIPELINE=false` and `ALLOW_GUEST=false` (see `fly.toml`): accounts, per-user data,
lyrics from LRCLIB / BetterLyrics / SimpMusic, SponsorBlock / RYD and playlist import. It never contacts YouTube.
Files: `Dockerfile` (python:3.13-slim, runs as the non-root user `marrow`), `start.sh` (runs `migrate` against
the volume, then ONE uvicorn process: Jam WebSockets + the Django WSGI app in 40 threads, `marrow/asgi_app.py`;
`MARROW_SERVER=gunicorn` = the old gunicorn 1 worker × 32 threads), `.dockerignore`, `fly.toml`.

The Fly CLI is installed **inside the project** (nothing system-wide): `backend/.tools/fly/bin/flyctl` (git-ignored,
official release, checksum-verified), run through `./fly.sh`, which keeps the login / config in
`backend/.tools/fly-config` instead of `~/.fly`. Use `./fly.sh` wherever Fly's docs say `fly`. To update it, download
a newer `flyctl_<v>_macOS_<arch>.tar.gz` from github.com/superfly/flyctl/releases into `.tools/fly/bin`.

```bash
cd backend
./fly.sh auth login               # opens the browser once
./fly.sh launch --no-deploy       # keep the existing fly.toml; pick the app name (if not "marrow-api", also change
                                  # ALLOWED_HOSTS, CSRF_TRUSTED_ORIGINS and the health check Host header in fly.toml)
./fly.sh volumes create marrow_data --size 1 --region sin
./fly.sh secrets set SECRET_KEY="$(venv/bin/python -c 'from django.core.management.utils import get_random_secret_key as g; print(g())')"
./fly.sh deploy --ha=false
# optional, for /admin/:
./fly.sh ssh console -C "python manage.py createsuperuser"
```

- **Keep exactly 1 machine.** The database is a SQLite file on the `marrow_data` volume; a volume belongs to one machine
  and SQLite can't be shared between machines. That's why `--ha=false`, `min_machines_running = 1` and
  `auto_stop_machines = "off"`; never `fly scale count 2`. (For more machines, move to Postgres via `DATABASE_URL`.)
- Migrations run in `start.sh`, not as a `release_command`: Fly's release machine has no volume mounted.
- CORS: the Capacitor origins (`capacitor://localhost`, `https://localhost`, `http://localhost`) and
  `https://parvspotify.netlify.app` are always allowed; set `CORS_ALLOWED_ORIGINS` (comma-separated) to replace the rest.
- Then build the app with `MARROW_API_URL=https://marrow-api.fly.dev/api/v1`.
- Back up the database: `fly ssh sftp get /data/db.sqlite3`.

### Pictures on Cloudinary (profile pictures + playlist covers, `common/media_store.py`)
Uploaded avatars (`accounts.User.avatar`) and playlist covers (`LocalPlaylist.image`) are no longer kept as base64 data
URLs (≤ 400 KB each) in SQLite: the API still takes a data URL, validates it exactly as before
(`library_service.clean_image`), uploads it to Cloudinary (signed REST call with httpx, no SDK) and stores only the
URL, e.g. `https://res.cloudinary.com/<cloud>/image/upload/f_auto,q_auto,c_fill,w_400,h_400/v…/marrow/avatars/<user id>.jpg`.
- Public ids: `marrow/avatars/<user id>`, `marrow/covers/<user id>/<playlist id>` (overwrite + CDN invalidate on a
  new picture; the version in the URL changes, so browsers reload it). Replaced by a skull / removed / playlist deleted
  → the old upload is deleted (`release_image`, after the commit; only the owner's own public ids, never anyone else's).
- Stored values allowed: a skull path, a data URL (fallback below), or one of OUR Cloudinary pictures under `marrow/`
  (sending the stored URL back keeps it; another listener's picture, e.g. a saved copy of a shared playlist, is
  copied server-side into your own folder). Any other https URL → 400.
- Not configured (any of `CLOUDINARY_CLOUD_NAME` / `CLOUDINARY_API_KEY` / `CLOUDINARY_API_SECRET` missing; always in
  `manage.py test`) → data URLs in the DB exactly as before. Cloudinary down / refusing → 502 `IMAGE_STORE_FAILED`,
  nothing stored (a new playlist is not created).
- Locally: put the three variables in `backend/.env` (git-ignored) to test uploads; `CLOUDINARY_CLOUD_NAME` falls
  back to `VITE_CLOUDINARY_CLOUD_NAME`.
- Tests: `ytmusic/tests/test_media_store.py` (every Cloudinary call mocked).

**One-time setup on Fly** (run it yourself; the values are read from the repo-root `.env` and piped straight into
Fly, nothing is printed; `secrets import` restarts the machine):
```bash
cd backend
{ grep -E '^CLOUDINARY_API_(KEY|SECRET)=' ../.env; sed -n 's/^VITE_CLOUDINARY_CLOUD_NAME=/CLOUDINARY_CLOUD_NAME=/p' ../.env; } \
  | ./fly.sh secrets import
./fly.sh secrets list    # shows only names + digests: CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET, CLOUDINARY_CLOUD_NAME
```
Then, after the code with this change is deployed, move the existing data URLs (idempotent, batched, safe to re-run;
`--dry-run` only counts):
```bash
./fly.sh ssh console -C "python manage.py move_images_to_cloudinary --dry-run"
./fly.sh ssh console -C "python manage.py move_images_to_cloudinary"
```
It prints `avatars: N data URLs, N moved, 0 failed, …` and the same for covers. Failed rows keep their data URL; run
it again. Not a Django migration on purpose (network + secrets must never block a deploy). SQLite gives the freed
space back only after `VACUUM`; optional: `./fly.sh ssh console -C "python manage.py dbshell"` → `VACUUM;` (back up first).
