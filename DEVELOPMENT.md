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

`main` is always production-ready:

- **CI (`.github/workflows/ci.yml`):** Runs `pnpm exec turbo run typecheck test:backend` (which builds both `web` and `frontierwatch`) on every pull request and push to `main`.
- **Web app & D1 migrations (Cloudflare Workers Builds):** Configured on the `frontierwatch` Worker to build and deploy `main` only (with non-production/PR builds disabled for public repo safety). Root directory `/`, build command `pnpm --filter web build`, deploy command:

  ```sh
  pnpm --filter web exec wrangler d1 migrations apply DB --remote --config wrangler.jsonc --force && pnpm --filter web exec wrangler deploy --config dist/server/wrangler.json
  ```

  Keep migrations backward-compatible with the previous Worker because it can still serve traffic after migrations run.
- **CLI package (`.github/workflows/release-cli.yml`):** Release Please watches `main` for Conventional Commits (`feat:`, `fix:`, `feat!:`) touching `apps/cli`, opens/updates a Release PR bumping `apps/cli/package.json` and `apps/cli/CHANGELOG.md`, and publishes `frontierwatch` to npm via **npm Trusted Publishing (OIDC)** with provenance when the Release PR is merged.

### One-time GitHub / Cloudflare / npm setup

- **GitHub:** Enable branch protection on `main` requiring the `verify` CI check, enable **Allow GitHub Actions to create and approve pull requests** (Settings → Actions → General → Workflow permissions) so Release Please can open Release PRs, and prefer Squash & Merge with Conventional Commit PR titles.
- **Cloudflare Workers Builds:** Connect the `frontierwatch` Worker to `jz2letters/frontierwatch` (`main` only, non-production builds off, watch paths `apps/web/**`, `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `turbo.json`), and ensure its build token has **D1:Edit** and **Workers Scripts:Edit**. Confirm that the production D1 database, R2 bucket, Cloudflare Email Service domain onboarding (`frontierwatch.institute` on a Workers Paid plan for sending verification emails to arbitrary addresses), and four Worker OAuth secrets exist in Cloudflare.
- **npm Trusted Publishing:** In the `frontierwatch` package settings on npmjs.com, add GitHub Actions as a Trusted Publisher for owner `jz2letters`, repository `frontierwatch`, workflow `release-cli.yml` (no `NPM_TOKEN` secret needed).

### Manual release fallback

Run `pnpm release` from your machine to deploy the web app to Cloudflare and publish `frontierwatch` to npm manually. Use `pnpm release web` or `pnpm release cli` to release just one.

From the repository root, sign in to Cloudflare and npm, then verify the identities in the shell you’ll use to release.

```sh
export CLOUDFLARE_AUTH_PROFILE=frontierwatch
pnpm --filter web exec wrangler auth create frontierwatch
npm login --registry=https://registry.npmjs.org
pnpm --filter web exec wrangler whoami
npm whoami --registry=https://registry.npmjs.org
```

Wrangler stores the named profile in its user credential store. npm uses `~/.npmrc` by default. If you use direnv, you can put `export CLOUDFLARE_AUTH_PROFILE=frontierwatch` (and `export CLOUDFLARE_ACCOUNT_ID=...` if your Cloudflare login has access to multiple accounts) in your Git-ignored `.envrc` and run `direnv allow`.

Before each manual CLI publication, set the version in `apps/cli/package.json` (and `.release-please-manifest.json`) to the version you intend to publish. npm requires a previously unpublished version.

The release script checks that the working tree is committed, that you are signed in to npm and Cloudflare, and that the CLI version is not already on npm. It then installs locked dependencies, builds and type-checks the apps, runs the backend integration suite against local D1, applies pending migrations to `frontierwatch-db`, deploys the bundle to `www.frontierwatch.institute`, and publishes `apps/cli`. If npm publishing fails after the web deployment succeeds, fix the npm issue and rerun `pnpm release cli`.
