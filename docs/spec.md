# Frontierwatch Specifications

## Routes

### Pages

- `/`: Home page
- `/submissions`
- `/contributors`
- `/@<handle>`: Contributor profile pages
- `/login`: Sign in with GitHub or Google
- `/onboarding`: Choose a permanent contributor handle (requires an active session with `handle = null`)
- `/device`: Confirm a CLI device code and approve or deny a machine sign-in (`GET` displays the request; `POST` approves or denies)
- `/account`: View handle, connected OAuth providers (and connect missing providers), and signed-in machines with revocation

### API

#### Auth & Account

- `GET /auth/$provider`: Starts OAuth sign-in (`intent=sign-in`, default) or linking (`intent=link`) for `github` or `google`
- `GET /auth/$provider/callback`: Completes the OAuth flow, validates `state` and PKCE, creates or resolves the contributor, and issues a browser session cookie
- `POST /auth/logout`: Deletes the calling browser session and clears the session cookie
- `POST /auth/device`: Starts a CLI device login (`{ label?: string }`) and returns `{ deviceCode, userCode, verificationUrl, verificationUrlComplete, expiresIn, interval }`
- `POST /auth/device/token`: Exchanges an approved `deviceCode` for a `fw_…` Bearer device token once (`authorization_pending`, `access_denied`, `expired_token`, or `approved`)
- `POST /auth/device/logout`: Revokes only the calling Bearer device token
- `POST /onboarding`: Claims a permanent handle for the signed-in contributor (`{ handle, returnTo? }`)
- `POST /device`: Approves or denies a pending device login (`{ userCode, decision: "approve" | "deny" }`)
- `POST /account/devices/$id/revoke`: Revokes a signed-in machine belonging to the calling contributor
- `GET /api/me`: Returns `{ id, handle, createdAt }` for the authenticated contributor

#### Submissions

Submissions are immutable + append-only.

`GET /submissions` List and search submissions
`POST /submissions` Create a new submission
`GET /submissions/<id>` Get a single submission

## Authentication

Protected endpoints identify the contributor from either:

- A browser session cookie (`fw_session`, `HttpOnly`, `SameSite=Lax`, `Secure` on HTTPS, 30-day lifetime), or
- A machine device token sent via `Authorization: Bearer fw_…` (90-day lifetime).

If an `Authorization` header is present and invalid, expired, or revoked, the request fails with `401` and never falls back to a session cookie.

Account management (`/account`, `/account/devices/$id/revoke`), onboarding (`/onboarding`), and device approval (`/device`) accept a browser session cookie only and reject Bearer device tokens with `403`. Cookie-authenticated non-GET requests must include an `Origin` header matching the request URL origin.

### Auth Responses

| Case | Status |
|---|---|
| Missing, malformed, unknown, expired, or revoked credential | `401` |
| Suspended contributor | `403` |
| Contributor without a handle where one is required | `403` |
| Device token on an account-management or device-approval endpoint | `403` |
| Failed cross-site check | `403` |

Browser pages redirect to `/login` or `/onboarding` (preserving `returnTo`) in place of `401` and missing-handle `403`.

## CLI (`fw`)

Packaged as `@frontierwatch/cli` (`apps/cli`). Credentials are stored in `$XDG_CONFIG_HOME/frontierwatch/credentials.json` (default `~/.config/frontierwatch/credentials.json`) with mode `0600`, keyed by server origin.

- `fw login [--label <name>]`: Runs the browser-approved device flow and stores the machine credential
- `fw whoami`: Calls `GET /api/me` and prints the signed-in contributor handle
- `fw logout`: Calls `POST /auth/device/logout` and removes the local credential for the target origin
- `--origin <url>` / `FW_ORIGIN`: Overrides the default `https://www.frontierwatch.institute` origin

## Admin Operations

Admins suspend or restore a contributor by toggling `contributors.suspended` directly in D1. Suspension takes effect immediately for all sessions and device tokens and is reversible.

Suspend a contributor (remote):

```sh
pnpm --filter web exec wrangler d1 execute DB --remote --config wrangler.jsonc \
  --command "UPDATE contributors SET suspended = 1 WHERE handle = '<handle>'"
```

Restore a contributor (remote):

```sh
pnpm --filter web exec wrangler d1 execute DB --remote --config wrangler.jsonc \
  --command "UPDATE contributors SET suspended = 0 WHERE handle = '<handle>'"
```

Use `--local` in place of `--remote` when testing against a local D1 database.
