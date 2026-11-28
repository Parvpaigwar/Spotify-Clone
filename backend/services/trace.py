"""Stores every PERF line (common.perf) in the ResearchTrace table for the /debug page and CSV export (§21.3)."""


def _db_sink(stage, ms, video, provider, result, extra):
    from ytmusic.models import ResearchTrace

    from .writer import background

    row = dict(stage=stage[:64], provider=(provider or "")[:32], result=(result or "")[:32],
               latency_ms=ms, video_id=(video or "")[:32], extra=extra or {})
    background(lambda: ResearchTrace.objects.create(**row))


def install_sink():
    from common.perf import add_sink

    add_sink(_db_sink)
