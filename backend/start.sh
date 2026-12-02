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

# One process with threads: SQLite allows one writer, and services/writer.py keeps a single background writer
# thread per process. Long timeout for the import endpoints (up to 10,000 tracks in one transaction).
# 32 threads: Jam long-polls (services/jam_service.py) hold up to 20 of them, the rest serve everything else.
exec gunicorn marrow.wsgi:application \
    --bind 0.0.0.0:8000 \
    --workers 1 \
    --threads 32 \
    --worker-class gthread \
    --timeout 120 \
    --access-logfile - \
    --forwarded-allow-ips "*"
