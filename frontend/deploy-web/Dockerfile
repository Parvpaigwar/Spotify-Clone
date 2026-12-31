# The Marrow website as static files behind Caddy, for Fly app "marrow": landing page at /, the Angular app (Web mode)
# at /listen. Built by scripts/deploy-web.sh, which copies the production build + frontend/landing into ./site first.
FROM caddy:2.8.4-alpine
COPY Caddyfile /etc/caddy/Caddyfile
# Fail the build (not the live site) if the routing config is invalid
RUN caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
COPY site /srv
# Android App Links: Jam / share / Blend links open the installed app (AndroidManifest.xml autoVerify). Public data:
# the package name + the release certificate's SHA-256 (from the released APK, not the keystore).
COPY well-known/assetlinks.json /srv/.well-known/assetlinks.json
