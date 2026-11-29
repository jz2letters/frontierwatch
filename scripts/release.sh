#!/bin/sh
set -eu

cd "$(dirname "$0")/.."
target=${1-all}
case "$#:$target" in
  0:all|1:web|1:cli) ;;
  *) echo "Usage: pnpm release [web|cli]" >&2; exit 2 ;;
esac

. ./.envrc
pnpm install --frozen-lockfile
pnpm exec turbo run typecheck test:backend

if [ "$target" != "cli" ]; then
  pnpm --filter web exec wrangler deploy --dry-run --config dist/server/wrangler.json
  pnpm db:migrate:remote
  pnpm --filter web exec wrangler deploy --config dist/server/wrangler.json
fi

if [ "$target" != "web" ]; then
  cd apps/cli
  npm publish
fi
