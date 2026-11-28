from django.apps import AppConfig


class YtmusicConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "ytmusic"
    verbose_name = "YouTube Music research library"

    def ready(self):
        from services.trace import install_sink

        install_sink()
