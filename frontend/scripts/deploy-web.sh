#!/bin/sh
# Build the website (landing page at /, the app at /listen; Web mode on the live site, App mode only for admins, with
# the Marrow bridge) against the Fly API and deploy it to the Fly app "marrow" (frontend/deploy-web). Uses the project-local Fly CLI
# (backend/fly.sh). Songs/images come from Cloudinary when VITE_CLOUDINARY_CLOUD_NAME is set, so the 120 MB of
# local MP3s are left out of the site then.
set -e
cd "$(dirname "$0")/.."
export MARROW_API_URL="${MARROW_API_URL:-https://marrow-bones-api.fly.dev/api/v1}"
# "Continue with Google": the Web OAuth client id (from the environment or frontend/.env / the repo's .env, read by
# scripts/env.mjs). Without it the site simply has no Google button.
[ -n "$MARROW_GOOGLE_CLIENT_ID" ] || grep -qs '^MARROW_GOOGLE_CLIENT_ID=.' .env ../.env || echo "Note: MARROW_GOOGLE_CLIENT_ID is not set: no Google button on the site."
npm run build
rm -rf deploy-web/site
cp -R dist/frontend/browser deploy-web/site
# Landing page at "/" (Caddyfile): frontend/landing → site/landing (screenshots in landing/out and the design notes
# stay behind). The app itself is served at /listen and every other path.
rsync -a --exclude out --exclude '*.md' landing/ deploy-web/site/landing/
cp landing/CREDITS.md deploy-web/site/landing/CREDITS.md
# The Android APK is not part of the site: /download/marrow.apk redirects to the latest GitHub release (Caddyfile).
if grep -q "cloudinaryCloudName: '[^']" src/environments/env.generated.ts 2>/dev/null || grep -q '"cloudinaryCloudName": "[^"]' src/environments/env.generated.ts 2>/dev/null; then
  rm -rf deploy-web/site/songs
  echo "Cloudinary is set: local MP3s left out of the site."
fi
cd deploy-web
../../backend/fly.sh deploy --config fly.toml --ha=false --remote-only
