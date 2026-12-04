#!/bin/sh
# Builds what the e2e server runs and lays it out the way the Docker image
# does: the compiled backend in app-build/dist and the web app in app-build/frontend/dist,
# which is where app.factory.ts looks for it (two levels up from dist/backend).
# The copy keeps the repo root free of a stray frontend/ folder. The folder
# name has no leading dot: express refuses to send files from a dot folder.
set -e
here="$(cd "$(dirname "$0")" && pwd)"
cd "$here/../.."
node_modules/.bin/nest build
(cd src/frontend && node_modules/.bin/tsc && node_modules/.bin/vite build)
rm -rf "$here/app-build"
mkdir -p "$here/app-build/frontend"
cp -R dist "$here/app-build/dist"
cp -R src/frontend/dist "$here/app-build/frontend/dist"
