#!/usr/bin/env bash
# Builds both versions, then measures size. Run through dell-job.
set -euo pipefail
cd "$(dirname "$0")/../.."
base=$1 out=$2
(cd "$base/apps/web" && ./node_modules/.bin/vite build --outDir "$out/dist-main" --emptyOutDir >"$out/build-main.log" 2>&1)
(cd apps/web && ./node_modules/.bin/vite build --outDir "$out/dist-db" --emptyOutDir >"$out/build-db.log" 2>&1)
node prototypes/tanstack-db/size.mjs "$out/dist-main" "$out/dist-db"
