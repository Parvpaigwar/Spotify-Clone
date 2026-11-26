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
