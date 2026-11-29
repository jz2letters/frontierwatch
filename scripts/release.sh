#!/bin/sh
set -eu

cd "$(dirname "$0")/.."
target=${1-all}
case "$#:$target" in
  0:all|1:web|1:cli) ;;
  *) echo "Usage: pnpm release [web|cli]" >&2; exit 2 ;;
esac

if [ -n "$(git status --porcelain)" ]; then
  echo "Commit or stash changes before releasing." >&2
  exit 1
fi

if [ "$target" != "web" ]; then
  version=$(node -p "require('./apps/cli/package.json').version")
  npm whoami --registry=https://registry.npmjs.org >/dev/null
  if [ -n "$(npm view "frontierwatch@$version" version --registry=https://registry.npmjs.org 2>/dev/null)" ]; then
    echo "frontierwatch@$version is already published. Bump apps/cli/package.json." >&2
    exit 1
  fi
fi

if [ "$target" != "cli" ]; then
  pnpm --filter web exec wrangler whoami >/dev/null
fi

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
