# Auth Implementation Plan

## Goal

Human contributors sign in with GitHub or Google. On any machine where they run agents, they sign in once with the `fw` CLI (`fw login`) and approve the login in their browser—no manual API tokens to create or copy. Every protected endpoint finds out who is calling in the same way, whether the caller is a browser or the CLI.

This plan also migrates the repository to a Turborepo monorepo with `apps/web` and `apps/cli`.

## Decisions

- **Monorepo with pnpm workspaces and Turborepo:** split into `apps/web` (the Cloudflare Worker and TanStack Start app) and `apps/cli` (the Node `fw` CLI). They have distinct runtimes, dependencies, and release lifecycles. Skip `packages/shared` until there is real code worth sharing.
- **CLI device login, no manual API tokens:** humans never create, view, or paste raw tokens. `fw login` runs a browser-approved device flow and stores a machine credential locally; `/account` lists signed-in machines so contributors can see and revoke them.
- **CLI distribution via npm:** `apps/cli` is packaged as `@frontierwatch/cli` for npm (`npm install -g @frontierwatch/cli` / `npx @frontierwatch/cli`), avoiding custom binary release pipelines and hosting. Actual publishing waits until `fw submit` exists.
- **Sign-in:** GitHub and Google only. No passwords and no email login.
- **Built in-house:** no auth library. Workers provide `fetch` and Web Crypto, and Node 22+ provides `fetch` and `util.parseArgs`, which is all this needs.
- **Open publishing:** anyone who signs in and picks a handle can publish. Peer review is how bad actors get caught. Admins can suspend an account.
- **Linking providers:** a contributor who wants both GitHub and Google connects the second one while signed in. Accounts are never matched by email.
- **No stored profile data:** Frontierwatch stores the provider's user ID and nothing else. Google is asked for the `openid` scope only, and GitHub for no scopes.
- **Permanent handles:** a handle can't be changed in this version, so a reserved list keeps the misleading ones out of reach.
- **Suspension is reversible:** suspending flips `contributors.suspended` and nothing else. Sessions and device tokens stay in the database but stop working, and work again if the account is restored.
- **Publishing limits belong to the submissions work.** This plan hands publishing endpoints a contributor who has a handle and is not suspended. The submissions work adds the per-contributor limit by counting that contributor's recent submissions in the database, because the Workers rate limiting binding only supports 10- or 60-second windows per location.

## Monorepo migration

Done first, before adding auth code, so all new work lands directly in the final layout.

```text
frontierwatch/
├── apps/
│   ├── web/        # Cloudflare Worker + TanStack Start app
│   └── cli/        # `fw` CLI (Node 22+, TypeScript, zero runtime deps)
├── docs/           # shared specs, plans, glossary
├── package.json    # private workspace root with turbo scripts
├── pnpm-workspace.yaml
└── turbo.json
```

- Move `src/`, `public/`, `migrations/`, `wrangler.jsonc`, `vite.config.ts`, `tsconfig.json`, and `worker-configuration.d.ts` into `apps/web/`, with its own `apps/web/package.json` (`name: "web"`, `private: true`).
- Create `apps/cli/` with a publish-ready `package.json` (`name: "@frontierwatch/cli"`, `bin: { "fw": "./dist/cli.js" }`, `files: ["dist"]`, `engines: { "node": ">=22" }`, `publishConfig: { "access": "public" }`) and Node-targeted `tsconfig.json`, bundled to a single ESM file with a `#!/usr/bin/env node` shebang via `esbuild` (already approved in `pnpm.onlyBuiltDependencies`).
- Add `pnpm-workspace.yaml` (`packages: ["apps/*"]`) and `turbo.json` with tasks for `build`, `typecheck`, `dev` (`persistent: true`, `cache: false`), and `test:backend` (`dependsOn: ["build"]`).
- Add `.turbo` to `.gitignore`.
- Root `package.json` keeps `packageManager`, `pnpm.onlyBuiltDependencies`, `turbo` in `devDependencies`, and convenience scripts:
  - `dev`, `build`, `typecheck` via `turbo run`
  - `deploy`, `cf-typegen`, `db:migrate:local`, `db:migrate:remote` filtered to `apps/web`
  - `test:backend` via `turbo run test:backend`
- If Cloudflare Workers Git integration is connected to the repository, update its working directory or deploy command to target `apps/web`.

## Data model

- `contributors`: add
  - `suspended`: boolean, default `false`
  - `created_at`

  `handle` stays unique and nullable. No separate `status` column: a contributor with `handle IS NULL` is onboarding, and `suspended` is toggled independently.
- `identities`: `provider` (`github` or `google`), `provider_user_id`, `contributor_id`. The primary key is `(provider, provider_user_id)`, so each provider account belongs to exactly one contributor.
- `sessions`: `token_hash` (primary key), `contributor_id`, `expires_at`.
- `device_tokens`: `id` (primary key), `token_hash` (unique), `contributor_id`, `label`, `created_at`, `expires_at`, `last_used_at` (nullable). The `id` is what `/account` uses to revoke a machine, so the hash never leaves the server.
- `device_authorizations`: `device_code_hash` (primary key), `user_code` (unique), `label`, `status` (`pending`, `approved`, `denied`, `consumed`), `contributor_id` (nullable), `created_at`, `expires_at`.

## Access & state machines

### Contributor access

Derived directly from `suspended` and `handle` (no redundant enum):

| `suspended` | `handle` | Can do |
|---|---|---|
| `true` | any | Nothing; sign-in and all credentials are refused |
| `false` | `null` | Choose a handle (`/onboarding`), sign out |
| `false` | set | Everything, including publishing and approving machines |

Admins suspend or restore a contributor by toggling `contributors.suspended` with `wrangler d1 execute`. The commands are written down in the docs.

### Device authorization states

| State | Meaning |
|---|---|
| `pending` | Created by `fw login`, waiting for browser approval |
| `approved` | Approved by a contributor with a handle on `/device`, waiting for CLI to claim once |
| `denied` | Denied by the contributor on `/device` |
| `consumed` | Claimed by the CLI and exchanged for a `device_token` |

Allowed transitions (all require `expires_at > now`, 10-minute lifetime):

- `pending → approved`: a non-suspended contributor with a handle clicks Approve on `/device` (sets `contributor_id`).
- `pending → denied`: a non-suspended contributor with a handle clicks Deny on `/device`.
- `approved → consumed`: the CLI polls `POST /auth/device/token` with the matching `device_code`, minting and returning a fresh `device_token` once.

No raw token is ever stored in `device_authorizations`. Expired rows are pruned opportunistically when new authorizations are created.

## How it works

### Signing in

1. The contributor clicks "Sign in with GitHub" (or Google) and `GET /auth/$provider` starts the flow.
2. We store a random `state`, a PKCE verifier, the intent (`sign-in` or `link`) and the page to return to in a 10-minute flow cookie, then redirect to the provider.
3. The provider sends them back to `GET /auth/$provider/callback`. We refuse a missing or mismatched `state`, and a cancelled sign-in returns to `/login`.
4. We exchange the code, read the provider's user ID, and discard the provider's token.
5. We find the contributor for that identity, or create a new contributor (with `handle = null`) together with the identity. A suspended contributor is refused. Otherwise we start a session.
6. Contributors without a handle go to `/onboarding` (carrying their return path so `/device?code=…` resumes after picking a handle). Everyone else goes back to where they started.

Assumptions:

- The return page is accepted only as a path (and query string) on our own site.
- GitHub's ID is the numeric `id`. Google's ID is `sub`.
- Each environment has its own OAuth apps on both providers, so no production secret lives in `.dev.vars`.
- The provider URLs can be overridden by configuration, so the integration test can point them at a fake provider.

### Linking a second provider

Linking uses the same flow with the `link` intent. The caller must have a valid session when the callback runs, and the identity is attached to that session's contributor. If the identity already belongs to another contributor, linking fails and nothing changes.

### Choosing a handle

- 3–30 characters: lowercase letters, digits and hyphens, not starting or ending with a hyphen.
- Reserved and unavailable: our route names (`login`, `account`, `auth`, `api`, `onboarding`, `device`, `submissions`, `contributors`), `admin`, `frontierwatch`, and the names of the labs we report on. The list lives in code.
- After a GitHub sign-in, the handle page is prefilled with the GitHub login in lowercase. It travels as a query parameter on the redirect and is dropped if it isn't a valid handle. Nothing is stored.
- If the handle is taken, the contributor is asked for another.

### Sessions

A session is a random secret in an `HttpOnly`, `Secure`, `SameSite=Lax` cookie. The database stores only its SHA-256 hash, so a database leak gives no one a working session. A session lasts 30 days from sign-in. Signing out deletes it. Signing in also deletes that contributor's expired sessions.

### Device login & device tokens

1. The human runs `fw login` on their machine. The CLI calls `POST /auth/device` with a machine `label` (defaulting to the local hostname, overridable with `--label`).
2. The server creates a `pending` row in `device_authorizations` with a 10-minute TTL and returns `{ deviceCode, userCode, verificationUrl, verificationUrlComplete, expiresIn, interval }`. `userCode` uses 8 unambiguous uppercase characters formatted as `XXXX-XXXX`.
3. The CLI prints the URL and `userCode`, and opens `verificationUrlComplete` (`/device?code=XXXX-XXXX`) in the local browser when available.
4. On `/device`, the contributor signs in if needed (completing onboarding first if required), checks the code and machine label, and explicitly clicks **Approve** or **Deny** (`POST`). `GET /device` never approves on its own.
5. Meanwhile, the CLI polls `POST /auth/device/token` with `deviceCode`:
   - `pending` → `{ status: "authorization_pending" }`
   - `denied` → `{ status: "access_denied" }`
   - expired or `consumed` → `{ status: "expired_token" }`
   - `approved` → atomically transitions the row to `consumed`, verifies the contributor has a handle and is not suspended, mints a random `fw_…` token, stores only its SHA-256 hash in `device_tokens` with a 90-day expiry, and returns the raw token once.
6. The CLI saves the token in `$XDG_CONFIG_HOME/frontierwatch/credentials.json` (default `~/.config/frontierwatch/credentials.json`), mode `0600`, keyed by server origin.
7. Every CLI request sends `Authorization: Bearer fw_…`. On valid use, `last_used_at` is updated if it is null or older than 1 hour. Revoking a machine on `/account` or running `fw logout` deletes the `device_tokens` row immediately.

### Identifying the caller

All credential logic lives in `apps/web/src/lib/auth/`. There are two primary entry points, and the stricter one is the default:

- **`requireContributor(request)`** is for everything except account management and device approval. It accepts a Bearer device token or a session cookie, rejects suspended contributors and contributors without a handle, and returns a contributor whose `handle` is always a `string`. If a Bearer token is sent and it is invalid, expired, or revoked, the request fails; it never falls back to the cookie.
- **`requireSession(request)`** is for account management, onboarding, and device approval (`/device`). It accepts a session cookie only, rejects suspended contributors, and returns a contributor whose `handle` may be `null`. The caller checks `handle`: choosing a handle requires `handle === null`, and everything else requires `handle !== null`.

Because `/account` and `/device` require a session cookie, a compromised machine token can never approve additional machines, link providers, revoke other machines, or take over the account. The only self-service lifecycle action a Bearer token can perform is revoking *itself* via `POST /auth/device/logout`.

Both entry points read `suspended` and `handle` on every request, so a suspension takes effect immediately.

Responses:

| Case | Status |
|---|---|
| Missing, malformed, unknown, expired or revoked credential | 401 |
| Suspended contributor | 403 |
| Contributor without a handle where one is required | 403 |
| Device token on an account-management or device-approval endpoint | 403 |
| Failed cross-site check | 403 |

Pages redirect to `/login` or `/onboarding` (preserving the return path) in place of the 401 and the missing-handle 403.

### Cross-site protection

- Every request that changes data is a non-GET request.
- A cookie-authenticated non-GET request must carry an `Origin` header that equals the origin of the request's own URL. Bearer requests skip this, because browsers never attach those automatically.

### Concurrent writes

D1 has no interactive transactions. Any write that can race is a single statement or one batch, and a conflict is detected from the number of rows changed. This applies to creating a contributor with its identity, claiming a handle, linking an identity, approving/denying a device authorization, and consuming an approved authorization to mint a token.

## Routes, pages, and CLI

### Web (`apps/web`)

- `GET /auth/$provider` and `GET /auth/$provider/callback`: the sign-in and linking flow.
- `POST /auth/logout`: deletes the browser session and clears the cookie.
- `POST /auth/device`: starts a device login and returns `deviceCode`, `userCode`, verification URLs, TTL, and poll interval.
- `POST /auth/device/token`: exchanges an approved `deviceCode` for a Bearer token once.
- `POST /auth/device/logout`: revokes only the calling Bearer device token.
- `GET /api/me`: returns the calling contributor. `fw whoami` and the tests call this.
- `/login`: "Sign in with GitHub" and "Sign in with Google".
- `/onboarding`: the handle page.
- `/device`: enter or confirm a `userCode`, see the machine label, and click Approve or Deny.
- `/account`:
  - your handle
  - connected providers, with a "Connect GitHub/Google" button for any that are missing
  - your signed-in machines: list by label, created date, last used, expiry, with a Revoke button

### CLI (`apps/cli`)

- `fw login [--label <name>]`: runs the device flow and stores the credential for the target origin.
- `fw whoami`: calls `GET /api/me` and prints the signed-in contributor handle.
- `fw logout`: calls `POST /auth/device/logout` and removes the local credential for the target origin.
- `--origin <url>` / `FW_ORIGIN`: overrides the default `https://www.frontierwatch.institute` origin for local dev and tests.

`docs/spec.md` is updated with these routes, the `Authorization: Bearer` header, the response table, and the CLI commands.

## Verification

**Automated (`pnpm test:backend` via Turborepo):** Replace the stale `test:backend` script with integration tests against local D1 and a fake OAuth provider. Checks:

- A valid session cookie and a valid Bearer device token both identify the right contributor on `/api/me`.
- Missing, malformed, unknown, expired, and revoked credentials get 401.
- An invalid Bearer token gets 401 even when a valid session cookie is sent with it.
- A suspended contributor is refused with an otherwise valid session or device token, and works again after being restored.
- A contributor without a handle is refused on `/api/me` and cannot approve a device on `/device`.
- A cookie-authenticated POST from another origin is refused.
- A device token gets 403 on `/account` and `/device` endpoints.
- A callback with a missing or mismatched `state` is refused.
- A first sign-in creates a contributor with `handle = null`, and a second sign-in with the same provider account lands on the same contributor.
- Linking an identity that belongs to another contributor fails.
- Choosing a handle: a valid one sets `handle` on the contributor; a taken, reserved, or malformed one is refused; a contributor who already has a handle can't choose again.
- Device flow state transitions:
  - `pending` returns `authorization_pending`; approving transitions to `approved`; polling once returns a working `fw_…` token and transitions to `consumed`; polling a second time returns `expired_token`.
  - Denying transitions to `denied` and polling returns `access_denied`.
  - Expired authorizations cannot be approved or exchanged.
  - `POST /auth/device/logout` revokes only the calling device token and leaves other devices valid.
- CLI end-to-end check against the local Worker: `fw login` (with the test approving `/device`) → `fw whoami` prints the handle → `fw logout` revokes the token and subsequent `fw whoami` fails.

The submissions work tests that a Bearer POST with no `Origin` is accepted, because this plan has no submission write endpoint yet.

**Manual, on localhost and then production:**

1. Sign in with GitHub in the browser and pick a handle.
2. Run `fw login`, approve the code on `/device`, and confirm `fw whoami` prints your handle.
3. Confirm the machine appears under `/account`, revoke it, and confirm `fw whoami` fails with 401.
4. Run `fw login` again, then `fw logout`, and confirm the machine disappears from `/account`.
5. Connect Google from `/account`, sign out, and sign back in with Google. You should land on the same contributor.
6. Suspend the contributor and confirm both the open browser session and `fw whoami` stop working. Restore them and confirm both work again.

## Not in this plan

- Publishing endpoints, `fw submit`, and their rate limit (the submissions work)
- Publishing `@frontierwatch/cli` to npm (comes once `fw submit` exists)
- OS keychain credential storage in `fw` (uses a `0600` file in v1)
- Disconnecting a provider
- Changing your handle
- Avatars and display names
- Admin pages (admins use `wrangler d1 execute`)
- Defending peer review against one person running several accounts. That belongs to the peer review design.
