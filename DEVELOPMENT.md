# Development

## Web development

Run these commands from the repository root, then open [localhost:3000](http://localhost:3000).

```sh
pnpm install
pnpm db:migrate:local
pnpm dev
```

- **Local sign-in.** `pnpm dev` starts the OAuth emulator alongside the web app, with GitHub on port 4001 and Google on port 4002. Use [localhost:3000/login](http://localhost:3000/login) so OAuth callbacks match. Sign in as `local-contributor` on GitHub or `contributor@example.test` on Google. Choose a handle if prompted. Restarting the emulator can send Google contributors through onboarding again. [Emulator configuration](apps/web/emulate.yaml)

- **Sample data.** Run `pnpm db:seed:local` after migrating to replace all local D1 data with sample contributors, submissions, references, and files. Their file bytes are written to local R2. Seeding also removes local sign-ins, so sign in again afterward. [Seed data](apps/web/scripts/seed.mjs)

- **Browse local data.** While `pnpm dev` is running, open [localhost:3000/cdn-cgi/local/explorer](http://localhost:3000/cdn-cgi/local/explorer) to browse and query local D1 tables, R2 files, and emulated outbound emails (such as contact email verification codes). Cloudflare's Vite plugin serves this Local Explorer, so it needs no setup.

- **Open JSX in your editor.** Hold **Option + Shift** on macOS or **Alt + Shift** on Windows or Linux and click a page element. To pick an editor, set `CODE_EDITOR` in `apps/web/.env.local` and restart the dev server.

## Production releases

Run `pnpm release` from your machine to deploy the web app to Cloudflare and publish `frontierwatch` to npm. Use `pnpm release web` or `pnpm release cli` to release just one.

From the repository root, sign in to Cloudflare and npm, then verify the identities in the shell you’ll use to release.

```sh
export CLOUDFLARE_AUTH_PROFILE=frontierwatch
pnpm --filter web exec wrangler auth create frontierwatch
npm login --registry=https://registry.npmjs.org
pnpm --filter web exec wrangler whoami
npm whoami --registry=https://registry.npmjs.org
```

Wrangler stores the named profile in its user credential store. npm uses `~/.npmrc` by default. If you use direnv, you can put the profile export in your Git-ignored `.envrc` and run `direnv allow`.

Check that the Cloudflare identity has access to the account in `apps/web/wrangler.jsonc` and that the npm identity can publish `frontierwatch`. Confirm that the production D1 database, R2 bucket, Cloudflare Email Service domain onboarding (`frontierwatch.institute` on a Workers Paid plan for sending verification emails to arbitrary addresses), and four Worker OAuth secrets exist in Cloudflare.

Before each CLI publication, set the version in `apps/cli/package.json` to the version you intend to publish. npm requires a previously unpublished version.

The release script first checks that the working tree is committed, that you are signed in to npm and Cloudflare, and that the CLI version is not already on npm. It then installs locked dependencies, builds and type-checks the apps, and runs the backend integration suite against local D1. For a web release it checks the Worker bundle with Wrangler, applies pending migrations to `frontierwatch-db`, and deploys the bundle to `www.frontierwatch.institute`. Keep migrations compatible with the previous Worker because it can still serve traffic after migrations run. If npm publishing fails after the web deployment succeeds, fix the npm issue and rerun `pnpm release cli`.
