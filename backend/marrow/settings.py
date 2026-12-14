"""Django settings for the Marrow backend. Values come from backend/.env locally and from the environment on Fly.io
(see fly.toml + `fly secrets`). With no env changes local development behaves as before (DEBUG from .env, SQLite in
backend/db.sqlite3, guest access, YouTube pipeline on)."""

import os
import sys
from datetime import timedelta
from pathlib import Path

import dj_database_url
from django.core.exceptions import ImproperlyConfigured
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")


def env_bool(name, default=False):
    return os.getenv(name, str(default)).strip().lower() in ("1", "true", "yes", "on")


def env_list(name, default=""):
    return [item.strip() for item in os.getenv(name, default).split(",") if item.strip()]


DEBUG = env_bool("DEBUG", False)
SECRET_KEY = os.getenv("SECRET_KEY", "")
if not SECRET_KEY:
    if DEBUG:
        SECRET_KEY = "dev-only-insecure-key-change-me"
    else:
        raise ImproperlyConfigured("SECRET_KEY must be set when DEBUG is off.")

ALLOWED_HOSTS = env_list("ALLOWED_HOSTS", "localhost,127.0.0.1")

INSTALLED_APPS = [
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    "rest_framework",
    "rest_framework_simplejwt.token_blacklist",
    "corsheaders",
    "accounts",
    "music",
    "library",
    "social",
    "ytmusic",
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "whitenoise.middleware.WhiteNoiseMiddleware",  # admin static files under gunicorn (no nginx on Fly)
    "corsheaders.middleware.CorsMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "marrow.urls"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

WSGI_APPLICATION = "marrow.wsgi.application"

# SQLite by default (SQLITE_PATH, default backend/db.sqlite3; /data/db.sqlite3 on the Fly volume);
# set DATABASE_URL (e.g. postgres://...) to use another database.
SQLITE_PATH = os.getenv("SQLITE_PATH") or str(BASE_DIR / "db.sqlite3")
DATABASES = {
    "default": dj_database_url.parse(
        os.getenv("DATABASE_URL") or f"sqlite:///{SQLITE_PATH}",
        conn_max_age=600,
    )
}

if DATABASES["default"]["ENGINE"].endswith("sqlite3"):
    # The stream proxy and the research traces make concurrent requests normal: wait for the write lock
    # (instead of "database is locked"), take it up front, and use WAL so readers never block on a writer.
    DATABASES["default"]["CONN_MAX_AGE"] = 0
    DATABASES["default"]["OPTIONS"] = {
        "timeout": 20,
        "transaction_mode": "IMMEDIATE",
        "init_command": "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;",
    }

AUTH_USER_MODEL = "accounts.User"

# The only password rule: at least 6 characters, any characters allowed (developer decision 2026-12-02).
AUTH_PASSWORD_VALIDATORS = [{"NAME": "accounts.validators.MinimumLengthValidator"}]

LANGUAGE_CODE = "en-us"
TIME_ZONE = "UTC"
USE_I18N = True
USE_TZ = True

STATIC_URL = "static/"
STATIC_ROOT = BASE_DIR / "staticfiles"
STORAGES = {
    "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
    "staticfiles": {"BACKEND": "whitenoise.storage.CompressedManifestStaticFilesStorage" if not DEBUG
                    else "django.contrib.staticfiles.storage.StaticFilesStorage"},
}
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

# CORS: the Vite / Angular / Ionic dev servers, the Netlify sites, and the Capacitor app origins
# (iOS = capacitor://localhost, Android = https://localhost or http://localhost). The app origins are always
# allowed, also when CORS_ALLOWED_ORIGINS is set in the environment.
APP_ORIGINS = ["capacitor://localhost", "https://localhost", "http://localhost", "https://parvspotify.netlify.app",
               "https://marrow.fly.dev", "https://marrow-web.fly.dev"]  # the Angular website on Fly (app marrow; marrow-web = old name)
CORS_ALLOWED_ORIGINS = list(dict.fromkeys(env_list(
    "CORS_ALLOWED_ORIGINS",
    "http://localhost:5180,http://localhost:4280,http://localhost:8100,capacitor://localhost,http://localhost,https://parvspotify.netlify.app,https://marrow-7.netlify.app",
) + APP_ORIGINS))
# Local development: any localhost / 127.0.0.1 port (test dev servers on other ports). Never on Fly (DEBUG off).
CORS_ALLOWED_ORIGIN_REGEXES = [r"^http://(localhost|127\.0\.0\.1):\d+$"] if DEBUG else []
# Only the Django admin uses CSRF (the /api/v1 token API is csrf_exempt). Needed for the admin login on Fly.
CSRF_TRUSTED_ORIGINS = env_list("CSRF_TRUSTED_ORIGINS", "")

REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": (
        "rest_framework_simplejwt.authentication.JWTAuthentication",
    ),
    "DEFAULT_PERMISSION_CLASSES": ("rest_framework.permissions.IsAuthenticated",),
    "DEFAULT_PAGINATION_CLASS": "rest_framework.pagination.PageNumberPagination",
    "PAGE_SIZE": 50,
}

SIMPLE_JWT = {
    "ACCESS_TOKEN_LIFETIME": timedelta(minutes=int(os.getenv("JWT_ACCESS_MINUTES", "60"))),
    "REFRESH_TOKEN_LIFETIME": timedelta(days=int(os.getenv("JWT_REFRESH_DAYS", "30"))),
    "ROTATE_REFRESH_TOKENS": True,
    "BLACKLIST_AFTER_ROTATION": True,
    "UPDATE_LAST_LOGIN": True,
}

if not DEBUG:
    SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
    SESSION_COOKIE_SECURE = True
    CSRF_COOKIE_SECURE = True

# Faster tests: cheap password hashing under `manage.py test`.
if "test" in sys.argv:
    PASSWORD_HASHERS = ["django.contrib.auth.hashers.MD5PasswordHasher"]


# ---------------------------------------------------------------------------
# YouTube Music research pipeline (SimpMusic architecture, see SimpMusic_Research_Design.md §14-16)
# ---------------------------------------------------------------------------
# Off on the hosted server (Fly.io): YouTube blocks cloud IPs, so the app fetches YouTube Music on the device and
# every endpoint that would contact YouTube answers 503 PIPELINE_DISABLED. On (default) = local research mode.
YOUTUBE_PIPELINE = env_bool("YOUTUBE_PIPELINE", True)
# Requests without `Authorization: Token <token>` act as the auto-created "guest" user. Default = DEBUG
# (local: on, so the app works without logging in; Fly: off -> 401 AUTH_REQUIRED).
ALLOW_GUEST = env_bool("ALLOW_GUEST", DEBUG)

# Email verification (services/email_verification.py). Links point at the frontend: FRONTEND_URL + "/?verify=<token>".
FRONTEND_URL = os.getenv("FRONTEND_URL", "http://localhost:4280")
# No EMAIL_HOST -> console backend (the email is printed in the runserver log). On Fly: SMTP from `fly secrets`.
EMAIL_HOST = os.getenv("EMAIL_HOST", "")
EMAIL_BACKEND = os.getenv("EMAIL_BACKEND") or (
    "django.core.mail.backends.smtp.EmailBackend" if EMAIL_HOST else "django.core.mail.backends.console.EmailBackend"
)
EMAIL_PORT = int(os.getenv("EMAIL_PORT", "587"))
EMAIL_HOST_USER = os.getenv("EMAIL_HOST_USER", "")
EMAIL_HOST_PASSWORD = os.getenv("EMAIL_HOST_PASSWORD", "")
EMAIL_USE_TLS = env_bool("EMAIL_USE_TLS", True)
EMAIL_TIMEOUT = 15
DEFAULT_FROM_EMAIL = os.getenv("DEFAULT_FROM_EMAIL", "Marrow Music <bones@marrow.invalid>")
# Where emails load their images from (public/email/*.png on the website); defaults to FRONTEND_URL.
EMAIL_ASSET_BASE = os.getenv("EMAIL_ASSET_BASE", "")

# Pictures (profile pictures, playlist covers) on Cloudinary (common/media_store.py). All three set -> uploads go there
# and only the URL is stored; any missing -> data URLs in the DB as before. Secrets: `fly secrets` on Fly, never committed.
CLOUDINARY_CLOUD_NAME = os.getenv("CLOUDINARY_CLOUD_NAME") or os.getenv("VITE_CLOUDINARY_CLOUD_NAME", "")
CLOUDINARY_API_KEY = os.getenv("CLOUDINARY_API_KEY", "")
CLOUDINARY_API_SECRET = os.getenv("CLOUDINARY_API_SECRET", "")
if len(sys.argv) > 1 and sys.argv[1] == "test":  # tests never upload for real (they mock media_store's HTTP calls)
    CLOUDINARY_CLOUD_NAME = CLOUDINARY_API_KEY = CLOUDINARY_API_SECRET = ""

# "Continue with Google" (services/google_auth.py): the OAuth client ids whose Google ID tokens we accept (the `aud`
# claim), comma-separated: the Web client id (website + the Android app, which asks for a token FOR the web client)
# and, harmless extra, the Android client id. Empty -> POST auth/google answers 503 GOOGLE_DISABLED.
GOOGLE_CLIENT_IDS = env_list("GOOGLE_CLIENT_IDS")

# Push notifications (services/push_service.py, docs/PUSH_SETUP.md). FIREBASE_SERVICE_ACCOUNT = the Firebase
# service-account key JSON (raw or base64; `fly secrets set`), empty -> every push is a logged no-op.
# PUSH_CRON_TOKEN = shared secret of the hourly GitHub Actions cron (POST internal/push/run); empty -> that endpoint 404s.
FIREBASE_SERVICE_ACCOUNT = os.getenv("FIREBASE_SERVICE_ACCOUNT", "")
PUSH_CRON_TOKEN = os.getenv("PUSH_CRON_TOKEN", "")
if len(sys.argv) > 1 and sys.argv[1] == "test":  # tests never reach Firebase (they set fake keys + mock HTTP)
    FIREBASE_SERVICE_ACCOUNT = PUSH_CRON_TOKEN = ""

CACHES = {"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache", "LOCATION": "marrow"}}

# Feature flags (≈ SimpMusic's Full/FOSS build variants): a disabled provider is skipped in every chain.
FEATURES = {
    "SIMPMUSIC": env_bool("FEATURE_SIMPMUSIC_LYRICS", True),  # may be Cloudflare-blocked on your network
    "LRCLIB": env_bool("FEATURE_LRCLIB", True),
    "BETTER_LYRICS": env_bool("FEATURE_BETTER_LYRICS", True),
    "YOUTUBE": env_bool("FEATURE_YOUTUBE_CAPTIONS", True),
    "SPOTIFY": False,  # not implemented: needs a personal sp_dc cookie + reverse-engineered TOTP secret (§10)
    "SPONSORBLOCK": env_bool("FEATURE_SPONSORBLOCK", True),
    "RYD": env_bool("FEATURE_RYD", True),
}

YT = {
    "HL": os.getenv("YT_HL", "en"),
    "GL": os.getenv("YT_GL", "IN"),
    "WEB_REMIX_VERSION": os.getenv("YT_WEB_REMIX_VERSION", "1.20260304.03.00"),
    "REQUEST_TIMEOUT": 15,
    # googlevideo URLs are IP-bound: extract and stream over the same address family (IPv4).
    "FORCE_IPV4": env_bool("YT_FORCE_IPV4", True),
    # Optional JS runtime for yt-dlp's signature / n-challenge solver: path to deno, or node >= 22.
    # Without one yt-dlp falls back to player clients that don't need it (works today, may break).
    "JS_RUNTIME": os.getenv("YTDLP_JS_RUNTIME", ""),
}
LRCLIB_USER_AGENT = "MarrowResearchClient/0.1 (local research prototype)"

# Key that encrypts stored YouTube cookies (Fernet). Empty = derived from SECRET_KEY.
ACCOUNT_ENCRYPTION_KEY = os.getenv("ACCOUNT_ENCRYPTION_KEY", "")

LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "filters": {"redact": {"()": "common.redact.RedactFilter"}},
    "handlers": {"console": {"class": "logging.StreamHandler", "filters": ["redact"]}},
    "root": {"handlers": ["console"], "level": "WARNING"},
    "loggers": {
        name: {"handlers": ["console"], "level": "INFO", "propagate": False}
        for name in ("perf", "youtube", "streams", "lyrics", "push")
    },
}

# Android app hard-update floor (GET config → minAppVersion). Set with `fly secrets set MIN_APP_VERSION=1.3.0` only
# AFTER that APK release is on GitHub; phones below it get the hard update popup at their next launch / resume.
MIN_APP_VERSION = os.getenv("MIN_APP_VERSION", "").strip()
