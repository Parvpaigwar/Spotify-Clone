# Vanilla JS → Angular 20 + Ionic 8 + Capacitor 7 conversion contract

Goal: the Angular app in `frontend/` must look and behave **exactly** like the old vanilla app in the repo root
(`index.html`, `style.css`, `*.js`). Not one pixel or behaviour may change. The old app stays in the repo root as the
reference until the conversion is verified; read `../CLAUDE.md` for how every feature works.

## Ground rules (all agents)

1. **Same DOM, same CSS.** `src/styles.css` is a verbatim copy of `../style.css` — never edit it, never add
   component styles. Every element, id, class, attribute, `hidden`, `data-*`, `aria-*`, inline style and the order of
   elements must render exactly as the old `index.html` + JS produced them. CSS depends on structure
   (`.App` grid areas, `.App:has(#youtubeBox:not([hidden]))`, `body > .toast`, `body[data-mood]`, `body.is-playing` …).
2. **No wrapper elements.** Components that stand for an element of the old page use an **attribute selector** so the
   host *is* that element, e.g. `selector: 'footer[app-player-bar]'` used as
   `<footer app-player-bar id="playingBar" class="App__now-playing-bar">`. Use `<ng-container>` for logic-only
   wrappers. (`app-root` and `ion-app` are `display: contents` via `src/angular-shell.css`.)
3. **Elements that the old code showed/hid with `hidden` stay in the DOM** — bind `[hidden]`, don't `@if` them
   (the YouTube player is created on `#ytPlayer`, CSS uses `:not([hidden])`). Use `@if`/`@for` only for content the
   old code created/removed dynamically.
4. **Same logic, same names.** Each old module becomes the file listed below; the public methods keep the **same
   names, parameters, defaults and behaviour** as the old module's exports (so any agent can code against another's
   service by reading the old `.js` file). Port line by line; keep the comments that explain *why*. Don't "improve"
   algorithms, timings, texts, random choices, cache keys, localStorage keys or limits.
5. **Services** are `@Injectable({ providedIn: 'root' })`, injected with `inject()`. Pure helpers with no state may
   stay plain exported functions in a `.ts` file. The import graph of the old modules is acyclic — keep it so
   (no DI cycles). Event wiring that the old `main.js` did (onEnded → forward, etc.) lives in the app shell.
6. **Cross-component state goes through `core/ui-state.service.ts` signals** (already written). If old module A wrote
   into an element that belongs to component B, A sets a signal and B binds to it. Read-only DOM *queries* of the
   rendered page are allowed where the old logic depends on what is on the page (e.g. upNext reads the song cards
   and their row headings). Global things the old code put on `document.body` / `document.documentElement`
   (`body.is-playing`, `body.is-sunburnt`, `body[data-mood]`, `--mood-*`, `--player-bar-height`, `.toast` appended to
   body) may still be set there (inject `DOCUMENT`).
7. Environment values: `import { environment } from '<rel>/environments/environment'` →
   `environment.cloudinaryCloudName | youtubeApiKey | audiusApiKey` (replace `import.meta.env.VITE_*`).
8. Song JSON: `src/app/data/songs.json … songs5.json` (`import songs from './data/songs.json'`, `resolveJsonModule`
   is on). Assets are served from `../public` at `/images`, `/songs`, `/theme`, `/icons` exactly as before.
9. Types: `core/models.ts` (`SongData`, `StoredSong`, `SongId`, `NowSource`, `PanelMode`). TS `strict` is off;
   use `any` where the old code was loose rather than changing behaviour.
10. Only touch the files you own. Need something from another area? Code against the API defined here / the old
    module's exports. Never install packages globally; never edit `../` (old app) files. Don't run `git commit`.
11. Build check: `cd frontend && npx ng build --configuration development`. Errors caused by files another agent
    hasn't written yet are expected while agents work in parallel; your own files must be error-free.

## File map and owners

Paths are under `frontend/src/app/`.

### Agent A — core logic (`core/`)
| Old file(s) | New file | Export |
|---|---|---|
| `getSongsFromLS.js`, `saveData.js`, `getPlaysongData.js`, `savingPlaySongData.js`, `getLikedsongData.js`, purge loop at top of `main.js` | `core/storage.service.ts` | `StorageService`: `getSongsFromLS()`, `saveSong(song)`, `getPlaysongData()`, `savingPlaySongData(id)`, `getLikedsongData()`, `purgeOldAudiusIds()` |
| `media.js` | `core/media.ts` | `songUrl`, `imageUrl`, `FALLBACK_IMAGE` (functions/const) |
| `libraryCopy.js` | `core/library-copy.service.ts` | `LibraryCopyService`: `isItunesId`, `libraryCopy`, `playsInBackground` |
| `taste.js` | `core/taste.service.ts` | `TasteService`: `recordTaste`, `tasteScore`, `firstArtist`, `tasteRow` (returns `null` or `{ title?, load(): Promise<SongData[]> … }` — whatever the old one returned) |
| `upNext.js` | `core/up-next.service.ts` | `UpNextService`: `noteSkip`, `pickNext({ backgroundOnly })` |
| `playQueue.js` | `core/play-queue.service.ts` | `PlayQueueService`: `onUpNextChange`, `isInUpNext`, `setQueue`, `clearQueue`, `playNext`, `removeFromUpNext`, `peekQueue`, `nextInQueue(canPlay)` |
| `audiusMatch.js` | `core/audius-match.ts` | same pure functions |
| `audius.js` | `core/audius.service.ts` | `AudiusService`: `audiusStreamUrl`, `knownBackgroundVersion`, `findAudiusVersion`, `prefetchAudiusVersion`, `onBackgroundVersionFound`, `forgetAudiusVersion` |
| `onlineSongs.js` | `core/online-songs.service.ts` | `OnlineSongsService`: `searchItunes(query, limit, signal)` |
| `youtube.js` | `core/youtube.service.ts` | `YoutubeService`: `youtubeEnabled` (boolean property), `findYouTubeVideo(song)` |

### Agent B — playback engine (`playback/`)
| Old file(s) | New file | Export |
|---|---|---|
| `player.js` | `playback/player.service.ts` | `PlayerService`: `onTimeUpdate`, `onPlayStateChange`, `onEnded`, `preloadNext`, `playAudio`, `playYouTube`, `stop`, `toggle`, `getPlaybackTime`, `seek`, `setVolume`, `closeNowPanel`, `openNowPanel`, `toggleNowPanel`. Owns the `<audio>` element (create it in the service, or bind to `#audioPlayer` in the player bar — Agent B decides and tells Agent D's markup via this doc: **decision: the player bar template keeps `<audio id="audioPlayer"></audio>` inside `#player`; PlayerService looks it up lazily by id on first use**). Writes panel state to `UiStateService` (`panelHidden`, `panelMode`, `panelExpanded`); the YouTube IFrame player is created on `#ytPlayer` (rendered by the now-panel component). `--player-bar-height` ResizeObserver + `#youtubeBox` scroll → `panelAtLyrics` are done by Agent D's components. Visibility/pagehide handling stays here. |
| `playSong.js` | `playback/play-song.service.ts` | `PlaySongService`: `playSong(id, { autoplay })`. Sets `UiStateService.barSong` instead of writing `#playingBar*`. |
| `forwardButton.js`, `backwardButton.js`, `pauseButton.js`, `nextFromUser` + `currentSong` + `onEnded`/`onPlayStateChange` wiring from `main.js` | `playback/navigation.service.ts` | `NavigationService`: `forwardButton()`, `backwardButton()`, `pauseButton()`, `nextFromUser()`, `currentSong()`, `init()` (subscribes onEnded → finish taste + forward; onPlayStateChange → `UiStateService.isPlaying` + `body.is-playing`; `setupMediaSession({ next: nextFromUser, previous: backwardButton })`). The shell calls `init()` once. |
| `mediaSession.js` | `playback/media-session.service.ts` | `MediaSessionService`: `setMediaSong`, `setupMediaSession` |
| `nowPanel.js` | `playback/now-panel.service.ts` | `NowPanelService`: `setNowSong(song)`, `setNowSource(kind)` → `UiStateService.nowSong / nowSource` (Agent D renders them) |

### Agent C — app shell and browsing UI (`app.ts`, `shell/`, `browse/`, `ui/toast.service.ts`)
| Old | New |
|---|---|
| `index.html` structure + `main.js` wiring | `app.ts` (+ `app.html`): `<ion-app><div class="App">` with, in this order: `<header app-top-bar class="App__top-bar">`, `<nav app-library class="App__nav-bar" aria-label="Your Library">`, `<main app-main-view class="App__main-view">`, `<aside app-now-panel …>` (Agent D component, see below), `<footer app-player-bar …>` (Agent D component). Startup order of `main.js`: purge old audius ids → save/render local cards → search → bone lounge → online rows (+ taste row) → `playSong(1, { autoplay: false })` → `NavigationService.init()`. Cards must be **saved to songsLS before** `playSong(1)` runs. |
| top bar (index.html 17-66), settings menu + light-mode joke, `.comingSoon`/`.navbuttons`/`.App__user`, home button (= `location.reload()`) | `shell/top-bar.component.ts` (`header[app-top-bar]`) |
| library sidebar (69-169), `.likedSongsPlaylist`, `.sidebuttons`, `.playlistButton` | `shell/library.component.ts` (`nav[app-library]`) |
| main view (172-311): chips, `#searchResults`, greeting/quick links, lounge, `#tasteRow`, 5 local rows, `#onlineRows`, bottom footer, "Show all/Show less" | `browse/main-view.component.ts` (`main[app-main-view]`) + child components as Agent C sees fit (row, song card) |
| `homeSongsCards.js` (`createSongCard`, cards, Play next button, moon badge) | `browse/song-card.component.ts` (`div[app-song-card]` rendering `.App__section-grid-item` exactly as the `<template id="songTemplate">` + JS did) |
| `search.js` | `browse/search.service.ts` and/or component(s); input `#searchInput` lives in the top bar, results in `#searchResults` (main view). |
| `onlineRows.js` | `browse/online-rows.component.ts` (or inside main view) |
| `boneLounge.js` | `browse/bone-lounge.component.ts` |
| `likedSongsPlaylist.js` | `browse/liked-songs.service.ts` `LikedSongsService.likedSongsPlaylist()` |
| `showToast.js` | `ui/toast.service.ts` `ToastService.showToast(kind, name?, { time, onClick }?)` — the toast element must be a direct child of `<body>` (`body > .toast`), same markup/classes/timings as before. |
| `shuffleButton.js` | not needed (shuffle shows Coming Soon; done in the player bar) |

### Agent D — now playing UI (`now-playing/`)
| Old | New |
|---|---|
| player bar (index.html 386-440) incl. like, controls, progress (`progressBar.js`), volume (`volume.js`), `#nowPanelToggle`, shuffle/repeat/extra Coming Soon, phone tap on `.function .music` → `toggleNowPanel`; `--player-bar-height` ResizeObserver (was in player.js) | `now-playing/player-bar.component.ts` (`footer[app-player-bar]`, host `id="playingBar" class="App__now-playing-bar"`). Keeps `<audio id="audioPlayer"></audio>` inside `#player`. Binds `UiStateService.barSong` (marquee) and `isPlaying` (icon `#runPauseButton`). |
| `marquee.js` | `now-playing/marquee.directive.ts` (same DOM it produced: inner `.scrollText` etc.) |
| `likeButton.js` | `now-playing/like.service.ts` `LikeService.likeButton()` (+ heart state exactly as old) |
| `vehicles.js` + ride lane `#rideLane` | `now-playing/vehicles.service.ts` (`VEHICLES`, `setVehicle`, `vehicleName`, `riderPicture`) + `now-playing/ride-lane.component.ts` (`div[app-ride-lane]`, host `id="rideLane" class="App__ride-lane"`) |
| `moods.js` | `now-playing/moods.service.ts` `MoodsService`: `MOODS`, `moodFor`, `applyVibe` (body `data-mood`, `--mood-skull`, `#nowVibe` pill content via a signal) |
| Now Playing panel (index.html 314-384) + phone title tap → `toggleNowPanel`, ✕ → `closeNowPanel`, scroll → `panelAtLyrics` | `now-playing/now-panel.component.ts` (`aside[app-now-panel]`, host `id="youtubeBox" class="App__now-panel"`, binds `[attr.hidden]`/`data-mode`/`.is-expanded`/`.is-at-lyrics` from `UiStateService`; renders `nowSong`/`nowSource` exactly as old nowPanel.js did) |
| `lyrics.js` | `now-playing/lyrics.service.ts` `LyricsService`: `showLyrics(song, { synced })`, `useUnsyncedLyrics()` + rendering in the panel (rAF sync loop, puller, auto-scroll — same behaviour) |

## Agreed cross-agent calls (summary)
- Cards → `PlayQueueService.clearQueue()`, `StorageService.saveSong(song)`, `PlaySongService.playSong(id)`.
- Player bar buttons → `NavigationService.pauseButton() / backwardButton() / nextFromUser()`, `LikeService.likeButton()`,
  `PlayerService.toggleNowPanel() / seek() / setVolume() / onTimeUpdate()`, `ToastService.showToast('comingSoon', 'name')`.
- `PlaySongService` → `NowPanelService`, `LyricsService.showLyrics / useUnsyncedLyrics`, `MoodsService.applyVibe`,
  `MediaSessionService.setMediaSong`, `UiStateService.barSong`, `PlayerService`, core services.
- `PlayerService` → `ToastService.showToast`, `StorageService`.
- `UpNextService` → `MoodsService.moodFor` (Agent D's service; pure function of the song).
- Search focus: `UiStateService.focusSearch.update(n => n + 1)`; the top bar focuses `#searchInput` when it changes.

## Status (2026-11-28): conversion complete and verified
- All four parts ported; dev + production builds pass (initial bundle 578 kB / 160 kB gzipped).
- Verified against the old app in headless Chrome (`test/`):
  - `compare.mjs`: normalised DOM of the whole page identical on desktop 1440×900 and phone 400×850; screenshots
    pixel-identical (occasional small diffs over remote images also happen old-vs-old = image load timing).
  - `functional.mjs`: 22 steps (play card, pause/play, like, Play next button + right-click, forward via Play next,
    forward via picker, backward, Show all, settings + light-mode joke, outside click, Coming Soon, Liked Songs, Now
    Playing toggle, search with stubbed iTunes, play search result, mute, clear search): DOM, localStorage, audio state
    and body classes identical after every step, desktop and phone; no console errors.
  - `lyrics.mjs`: live LRCLIB lyrics — same active line, same past lines, same scroll, karaoke fill and car position
    within a frame, desktop and phone. `sheet.mjs`: phone sheet open/scroll/is-at-lyrics/collapse identical.
- Fixes made during testing: now-panel no longer re-measures `is-at-lyrics` on every show/hide; `openNowPanel` doesn't
  measure a panel that was closed again before render.
- Not covered by automated tests: real YouTube playback (blocked in tests to save quota), Audius matches, hidden-page /
  lock-screen behaviour, drag on the ride lane. The code is a line-by-line port of these paths.
- Native: `android/` generated (Capacitor 7). iOS not generated: needs CocoaPods (`npx cap add ios` after installing it).
  This Mac has no JDK/Android SDK, so the APK was not built here.

## 2026-11-28: the Angular app now differs from the old one on purpose
YouTube Music through Marrow's Django backend (SimpMusic architecture) replaced iTunes + the YouTube Data API +
the IFrame player + Audius in this app only. Everything plays through `<audio>`; new pages (album, artist, playlist,
library, stats, research, settings) live in the main view. `test/functional.mjs` / `compare.mjs` (old vs new
identical) no longer hold for search, online rows and playback; `test/ytmusic.mjs` covers the new behaviour.
See `../Claude.md` ("2026-11-28: SimpMusic architecture") and `../backend/README.md`.
