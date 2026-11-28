"""One background thread for best-effort writes (research traces, song upserts, format records).

SQLite allows one writer at a time; doing these writes from every request thread made other requests fail with
"database is locked". Here they are queued and written by a single thread, so requests never wait on them.
Under `manage.py test` they run inline (deterministic tests).
"""

import logging
import queue
import sys
import threading

from django.db import close_old_connections

log = logging.getLogger("youtube")
_jobs: "queue.Queue" = queue.Queue(maxsize=5000)
_thread = None
_lock = threading.Lock()
INLINE = "test" in sys.argv


def _run():
    while True:
        job = _jobs.get()
        try:
            job()
        except Exception:
            log.exception("background write failed")
        finally:
            if _jobs.empty():
                close_old_connections()


def background(job) -> None:
    if INLINE:
        job()
        return
    global _thread
    with _lock:
        if _thread is None or not _thread.is_alive():
            _thread = threading.Thread(target=_run, name="marrow-db-writer", daemon=True)
            _thread.start()
    try:
        _jobs.put_nowait(job)
    except queue.Full:  # research data is best-effort: drop rather than slow playback down
        log.warning("background write queue full; dropped one write")
