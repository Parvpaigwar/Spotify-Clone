"""PERF lines (§21.3), e.g. `PERF video=abc stage=stream.extract tier=1 ms=1601`.

Providers call perf(); services register a sink that stores each line in the ResearchTrace table.
This keeps providers free of Django model imports (dependency rule of §14.2).
"""

import logging
import time
from contextlib import contextmanager

log = logging.getLogger("perf")
_sinks = []


def add_sink(fn):
    if fn not in _sinks:
        _sinks.append(fn)


def perf(stage: str, ms: float, *, video: str = "", provider: str = "", result: str = "", **extra):
    fields = {"video": video, "stage": stage, "provider": provider, "result": result, **extra, "ms": int(ms)}
    log.info("PERF " + " ".join(f"{k}={v}" for k, v in fields.items() if v not in ("", None)))
    for sink in _sinks:
        try:
            sink(stage=stage, ms=int(ms), video=video, provider=provider, result=result, extra=extra)
        except Exception:  # a broken sink must never break a request
            log.exception("perf sink failed")


@contextmanager
def timer():
    """with timer() as t: ...; t() -> elapsed ms"""
    start = time.perf_counter()
    yield lambda: (time.perf_counter() - start) * 1000
