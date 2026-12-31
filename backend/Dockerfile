# Marrow API for Fly.io: Django (WSGI, in a thread pool) + Jam WebSockets, both in one uvicorn process
# (marrow/asgi_app.py, start.sh), SQLite on the volume mounted at /data.
FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app

COPY requirements.txt .
RUN pip install -r requirements.txt

COPY . .

# Admin CSS/JS for whitenoise. Build-time only dummy key; the real SECRET_KEY comes from `fly secrets`.
RUN SECRET_KEY=collectstatic-only DEBUG=false python manage.py collectstatic --noinput

# Non-root user; /data (the Fly volume) is chowned at start because the mount is root-owned.
RUN useradd --create-home --uid 1000 marrow \
    && mkdir -p /data \
    && chown -R marrow:marrow /app /data \
    && chmod +x /app/start.sh

EXPOSE 8000
CMD ["/app/start.sh"]
