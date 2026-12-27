# Push notifications: Firebase setup checklist (developer)

All code is in the repo (Claude.md "Push notifications"). Until these steps are done everything keeps working and
push is simply off: the APK builds without Firebase, the server logs `push: FIREBASE_SERVICE_ACCOUNT not set …` and
sends nothing, the hourly cron does nothing. Nothing here is ever committed: no keys, no `google-services.json`.

Order matters a little: steps 1–4 can happen any time; the APK (step 7) must be built AFTER step 3, and only phones on
that APK (1.3.0 or newer) can receive pushes.

## 1. Firebase project
1. https://console.firebase.google.com → **Add project** → name it e.g. `marrow-music` (Google Analytics: off is fine).
2. Project settings → General: note the **Project ID** (the server reads it from the key in step 4, nothing to copy).
3. Cloud Messaging is on by default for new projects. If Project settings → **Cloud Messaging** shows
   "Firebase Cloud Messaging API (V1): Disabled", click ⋮ → *Manage API in Google Cloud Console* → **Enable**.
   (The old "legacy server key" API is not used.)

## 2. Add the Android app
1. Project overview → **Add app** → Android.
2. Android package name: **`com.parvpaigwar.marrow`** (exactly; CI refuses a google-services.json without it).
3. App nickname: `Marrow Music`. Debug signing certificate SHA-1: optional for push (needed only for other Firebase
   features), but add the release one anyway:
   - from the keystore: `keytool -list -v -keystore ../marrow-signing/<keystore>.p12 -storetype PKCS12` → "SHA1", or
   - from any Android release run on GitHub: step "Name and check it" prints the certificate digests.
4. **Register app** → **Download google-services.json**. Skip the "add the SDK" steps (already done in the repo).

## 3. google-services.json → GitHub secret `GOOGLE_SERVICES_JSON`
GitHub repo → Settings → Secrets and variables → Actions → **New repository secret**:
- Name `GOOGLE_SERVICES_JSON`, value = the whole file content (raw JSON is fine; base64 works too).
- or from the terminal: `gh secret set GOOGLE_SERVICES_JSON < ~/Downloads/google-services.json`

`.github/workflows/android-release.yml` writes it to `frontend/android/app/google-services.json` before Gradle runs
(the file is git-ignored); `app/build.gradle` then applies the google-services plugin. Without the secret the step
prints "APK without push notifications" and the build carries on.
For a local Android Studio build: copy the file to `frontend/android/app/google-services.json` (never commit it).

## 4. Service account key → Fly secret `FIREBASE_SERVICE_ACCOUNT`
1. Firebase console → Project settings → **Service accounts** → *Firebase Admin SDK* → **Generate new private key**
   → a JSON file downloads. Treat it like a password (it can send pushes to every listener).
2. Put it on the Fly backend (run it yourself; base64 keeps the newlines of the private key intact):
   ```
   cd backend
   ./fly.sh secrets set FIREBASE_SERVICE_ACCOUNT="$(base64 -i ~/Downloads/marrow-music-firebase-adminsdk-xxxx.json)" -a marrow-bones-api
   ```
   (Fly restarts the machine with the secret.) Then delete the downloaded key file or keep it in a password manager.
3. Check: Profile → Admin → **Push** no longer shows "Push isn't connected to Firebase on the server yet".

## 5. Cron secret `PUSH_CRON_TOKEN` (song of the day, weekly recap, come-back nudges, quiet-hours queue, new-version push)
One random value, stored twice (Fly + GitHub):
```
TOKEN=$(openssl rand -hex 32)
cd backend && ./fly.sh secrets set PUSH_CRON_TOKEN="$TOKEN" -a marrow-bones-api
gh secret set PUSH_CRON_TOKEN --body "$TOKEN"
```
- `.github/workflows/push-cron.yml` runs every hour (free GitHub Actions cron) and calls
  `POST https://marrow-bones-api.fly.dev/api/v1/internal/push/run` with header `X-Push-Token`. Without the secret the
  endpoint answers 404 and the workflow does nothing.
- `android-release.yml` uses the same secret after publishing a release: "A new Marrow is out" to listeners with App
  news on (real releases only; `v1.3.0-rc1` style test tags are skipped).
- Try it once by hand: Actions → "Push notifications (hourly)" → Run workflow. The job summary shows what was sent.
- GitHub pauses scheduled workflows after 60 days without commits; re-enable it in the Actions tab if that happens.

## 6. Deploy the backend
Push to main (the backend auto-deploys, `deploy-backend.yml`; migration `ytmusic.0014_push_notifications` runs on
start). Nothing else on Fly: no cron machine, no extra cost.

## 7. Build the APK (1.3.0)
The push plugin (`@capacitor/push-notifications`), the skull notification icon and the channels need a new APK:
bump `frontend/package.json` "version" to 1.3.0 and push the tag `v1.3.0` (Claude.md "App updates"). The web part
(settings, primer, deep links) also reaches older APKs over the air, where it stays quietly off.

## 8. Test on a phone
1. Install the 1.3.0 APK, log in, play a song. After a few seconds the card "A song a day, picked from your
   bones" appears → **Allow** → Android's prompt → Allow. (Android 12 and older: no prompt, it is on already.)
2. Profile → Admin → **Push**: "phones can get pushes" ≥ 1 → **Send test to me** → the phone buzzes within seconds
   (also with Marrow closed). Tap it → Marrow opens the Admin page.
3. With Marrow open, the same test shows as a Marrow toast with "Open" instead.
4. Long-press a Marrow notification → the channels are listed: Song of the day, Friends & Jams, Recaps & reminders, App news
   (+ Now playing). Each can be turned off in Android too.
5. Profile → Settings → Notifications: turn kinds off / set quiet hours; the server respects them.

## If something doesn't arrive
- Admin → Push "Latest pushes": `Not sent (not set up)` = step 4 missing; `Failed` = Firebase refused (check the Fly
  logs: `cd backend && ./fly.sh logs -a marrow-bones-api | grep push`); a device that Firebase calls UNREGISTERED is
  switched off by itself and comes back when the phone registers again (next app start).
- "phones can get pushes" = 0: the APK was built without `GOOGLE_SERVICES_JSON` (CI log: "APK without push
  notifications"), or the listener never allowed notifications (Profile → Settings → Notifications asks again; if
  Android says "blocked", it's Android settings → Apps → Marrow Music → Notifications).
- Quiet hours hold pushes until they end (default 22:00–08:00 in the phone's time zone); the admin test ignores them.
- Caps: at most 5 non-friend pushes per listener per local day, ≥ 2.5 h apart (the song of the day is exempt from the
  spacing), one per kind a day (friend events: their own cap of 10 / 24 h, no spacing), each follow / recap / daily
  song once (`backend/services/push_service.py`). Admin messages, app news and the test are not capped. The cron's
  job summary shows per kind why nothing went out (`not_now`, `quiet`, `too_soon`, `capped`, `inactive`, `no_song` …).
- Song of the day needs something to pick: a listener with no likes / plays gets this week's most played song among
  Marrow listeners; with no plays on the server at all nothing is sent ("no_song" in the cron's job summary).

## What gets sent (texts: `backend/services/push_texts.py`, simple Hinglish with Marrow flavour)
Texts: ≥ 14 variants per daily-song kind, ≥ 8 for the others. Each listener walks through a kind's variants in their own
shuffled order (seeded by user id + kind), one step per local day (recap: per week; friend events / come back: per
push), so the same variant of a kind never comes back within 14 days in a row, different listeners get different texts
the same day, and every title is unique across kinds (never the same title twice in one day).
Up to **5 a day** per listener (user decision 2026-12-27), in the phone's own time zone. Every daily song push plays
its song on tap, comes from the listener's own taste (fallback: this week's most played song on Marrow), and is
never a song any song push brought in the last 30 days (so never twice on one day). The server never calls YouTube.

| Kind | When (local time) | Song / content | Setting |
|---|---|---|---|
| Subah (`song_morning`) | 08:30–10:29 | a calm song of their own (lofi / acoustic / unplugged… in the name), else their taste | Song of the day |
| **Song of the day** (`song_of_day`) | 11:00–14:59, ALWAYS (every listener; exempt from the 2.5 h spacing) | loved but not played for 2 weeks; else this week's popular song | Song of the day |
| Dopahar (`song_afternoon`) | 14:00–17:29 | a song from a playlist they made ("Road Trip se: …") | Song of the day |
| Shaam (`song_evening`) | 18:00–20:59 | a song by their favourite artist (plays of 30 days + likes) | Song of the day |
| Raat (`song_night`) | 21:00–21:59 ("sone se pehle") | a calm song, else an old liked song not played for a month | Song of the day |
| Follow / Jam join / Bone Blend join / playlist saved | when it happens (once per person and thing; own cap) | — | Friends |
| Weekly recap | Monday from 09:00 (≥ 10 min listened last week) | "Pichhle hafte aapne 6 ghante 30 minute gaane sune" | Weekly recap |
| Come back | ≥ 48 h without a play, 18:00–21:59, at most every 3 days, stops after 3 unanswered until they play again | — | Come-back nudges |
| New Marrow version | after a real release (android-release.yml) | — | App news |
| Admin message | Admin → Push: everyone (App news on) or one listener (only their master switch counts) | admin's own text | App news / — |

- Subah / dopahar / shaam / raat only go to listeners who played something in the last 14 days (someone who stopped
  gets the song of the day and the come-back nudges, not 5 a day). They skip songs played in the last 3 days.
- Daily song pushes are skipped (not held) in quiet hours; the next hourly run inside the window tries again.
- A typical day in India (cron at :07 UTC = :37 IST): 08:37 subah · 11:37 song of the day · 14:37 dopahar · 18:37
  shaam · 21:37 raat. On a Monday the recap takes one of these places (5 a day at most).
