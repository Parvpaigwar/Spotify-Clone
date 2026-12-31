"""Production entry point (2026-12-31): ONE uvicorn process that serves
  - `/ws/jam/<token>`: the Jam WebSockets (services/jam_socket.py, asyncio, rooms in memory), and
  - every other request: the unchanged Django WSGI app (marrow/wsgi.py) in a thread pool of WSGI_THREADS threads
    (a2wsgi), so sync views, the Jam long-polls and the 120 s imports behave exactly like they did under gunicorn
    gthread (1 worker × 32 threads). Django's own ASGI handler is deliberately NOT used for the views: it runs every
    sync view on one shared thread (thread_sensitive), which would serialize the whole API.
One process on purpose: SQLite allows one writer and services/writer.py keeps one background writer thread per
process; the Jam rooms are in this process's memory.

Run (backend/start.sh):
  uvicorn marrow.asgi_app:application --host 0.0.0.0 --port 8000 --proxy-headers --forwarded-allow-ips '*' \
          --ws websockets-sansio --ws-max-size 65536 --ws-ping-interval 20 --ws-ping-timeout 20 --timeout-keep-alive 75
Rollback: MARROW_SERVER=gunicorn in the Fly env makes start.sh start the old gunicorn command (no WebSockets; the
app falls back to long-polling by itself).
"""

import asyncio
import os

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "marrow.settings")

from a2wsgi import WSGIMiddleware  # noqa: E402

from marrow.wsgi import application as django_wsgi  # noqa: E402  (runs django.setup())
from services import jam_socket  # noqa: E402

WSGI_THREADS = int(os.getenv("WSGI_THREADS", "40"))
http_app = WSGIMiddleware(django_wsgi, workers=WSGI_THREADS)


async def application(scope, receive, send):
    kind = scope["type"]
    if kind == "http":
        return await http_app(scope, receive, send)
    if kind == "websocket":
        if scope.get("path", "").startswith("/ws/jam/"):
            return await jam_socket.serve(scope, receive, send)
        await receive()
        await send({"type": "websocket.close", "code": 4404})
        return
    if kind == "lifespan":
        while True:
            msg = await receive()
            if msg["type"] == "lifespan.startup":
                jam_socket.hub.bind(asyncio.get_running_loop())
                await send({"type": "lifespan.startup.complete"})
            elif msg["type"] == "lifespan.shutdown":
                await send({"type": "lifespan.shutdown.complete"})
                return
