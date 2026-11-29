# The Marrow website (Angular build, Web mode) as static files behind Caddy, for Fly app "marrow-web".
# Built by scripts/deploy-web.sh, which copies the production build into ./site first.
FROM caddy:2.8.4-alpine
COPY Caddyfile /etc/caddy/Caddyfile
COPY site /srv
