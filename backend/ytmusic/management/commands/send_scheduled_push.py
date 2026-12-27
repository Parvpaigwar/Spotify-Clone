"""Scheduled push notifications (services/push_triggers.run_scheduled): the daily song pushes (subah / song of the day /
dopahar / shaam / raat), weekly recap, come back, pushes held
by quiet hours. Normally the hourly GitHub Actions cron calls POST internal/push/run instead (no Fly cron needed);
this command does the same by hand: `fly ssh console -C "python manage.py send_scheduled_push"`."""

import json

from django.core.management.base import BaseCommand

from services import push_triggers


class Command(BaseCommand):
    help = "Send the scheduled push notifications (song / slots / recap / comeback / queued / all)"

    def add_arguments(self, parser):
        parser.add_argument("--job", default="all", choices=["all", "recap", "song", "slots", "comeback", "queued"])

    def handle(self, *args, **opts):
        self.stdout.write(json.dumps(push_triggers.run_scheduled(opts["job"]), default=str))
