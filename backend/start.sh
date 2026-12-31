#!/bin/sh
# Container entrypoint (Fly.io). Migrations run here, not in fly.toml's release_command: Fly's release machine
# has no volume mounted, so it would migrate a throwaway SQLite file instead of /data/db.sqlite3.
set -e

if [ "$(id -u)" = "0" ]; then
    # Fly mounts the volume root-owned: hand it to the app user, then drop privileges.
    mkdir -p /data
    chown -R marrow:marrow /data
    exec su marrow -s /bin/sh -c "$0"
fi

python manage.py migrate --noinput

# ONE process (SQLite allows one writer; services/writer.py keeps a single background writer thread per process;
# the Jam WebSocket rooms live in this process's memory). Default (2026-12-31): uvicorn serves the Jam WebSockets
# (/ws/jam/<token>) in asyncio and every other request through the unchanged Django WSGI app in a pool of
# WSGI_THREADS (40) threads (marrow/asgi_app.py). Fly's proxy closes idle connections: the app pings every 20 s and
# uvicorn sends protocol pings every 20 s too.
# Rollback without a code change: `fly secrets set MARROW_SERVER=gunicorn` (or [env] in fly.toml) → the old gunicorn
# command below; the app then falls back to long-polling by itself.
if [ "${MARROW_SERVER:-uvicorn}" = "gunicorn" ]; then
    # Long timeout for the import endpoints (up to 10,000 tracks in one transaction).
    # 32 threads: Jam long-polls (services/jam_service.py) hold up to 20 of them, the rest serve everything else.
    exec gunicorn marrow.wsgi:application \
        --bind "0.0.0.0:${MARROW_PORT:-8000}" \
        --workers 1 \
        --threads 32 \
        --worker-class gthread \
        --timeout 120 \
        --access-logfile - \
        --forwarded-allow-ips "*"
fi

exec uvicorn marrow.asgi_app:application \
    --host 0.0.0.0 \
    --port "${MARROW_PORT:-8000}" \
    --workers 1 \
    --proxy-headers \
    --forwarded-allow-ips "*" \
    --ws websockets-sansio \
    --ws-max-size 65536 \
    --ws-ping-interval 20 \
    --ws-ping-timeout 20 \
    --timeout-keep-alive 75 \
    --timeout-graceful-shutdown 20 \
    --no-server-header
