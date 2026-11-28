# Marrow — Angular + Ionic + Capacitor

The Marrow music player as an Angular 20 + Ionic 8 app that runs on the web and as a native app (Capacitor 7).
It is a 1:1 port of the vanilla JS app in the repo root: same DOM, same `style.css`, same behaviour and localStorage keys.
See `CONVERSION.md` for how the old files map to the new ones.

## Run (everything stays inside this folder; nothing is installed globally)

```bash
cd frontend
npm install
npm start            # dev server on http://localhost:4280 (reads ../.env → src/environments/env.generated.ts)
npm run build        # production build → dist/frontend/browser
```

`.env` (repo root, or `frontend/.env`) uses the same names as before: `VITE_CLOUDINARY_CLOUD_NAME`,
`VITE_YOUTUBE_API_KEY`, `VITE_AUDIUS_API_KEY`. The YouTube key's HTTP-referrer restriction must also allow
`localhost:4280` (and the app's own origin) or YouTube lookups fail and songs fall back to 30 s previews.

## Native app

```bash
npm run android      # build + cap sync + open Android Studio (needs Android Studio / JDK)
npm run ios          # build + cap sync + open Xcode (needs Xcode + CocoaPods; run `npx cap add ios` once first)
```

## Tests (old app vs this app, headless Chrome, no extra packages)

Start the old app (`npx vite --port 5180 --strictPort` in the repo root) and this one (`npm start`), then in `test/`:

```bash
node --experimental-websocket compare.mjs      # normalised DOM + pixel diff, desktop and phone
node --experimental-websocket functional.mjs   # 22 user actions, DOM + localStorage compared after each (MOBILE=1 for phone)
node --experimental-websocket lyrics.mjs       # live LRCLIB lyrics sync, desktop + phone sheet
node --experimental-websocket sheet.mjs        # phone Now Playing sheet open/scroll/collapse
```
