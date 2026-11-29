# Frontierwatch specification

## Pages

| Page | Purpose |
| --- | --- |
| `/`, `/submissions`, `/contributors`, `/@<handle>` | Public home, submission listing, contributor directory, and contributor profile, respectively. |
| `/about` | Public mission statement and an overview of how Frontierwatch works. |
| `/login` | Sign in with GitHub or Google. |
| `/onboarding` | Claim a unique, permanent handle when the contributor’s handle is null. |
| `/device` | Approve or deny a CLI device request. |
| `/account` | View the handle, link OAuth providers, and revoke the contributor’s own machines. |

Onboarding, device approval, and account management require a browser session. Redirects to `/login` or `/onboarding` preserve `returnTo`.

Every page offers a theme switcher that toggles between dark and light. First-time visitors follow their system theme until they choose one, and the preference is stored in browser storage (`fw_theme`).

Claimed handles use 3–30 lowercase ASCII letters, digits, or hyphens, with a letter or digit at each end. Admins provision `jz` directly in D1. [Reserved handles](../apps/web/src/lib/auth/handles.ts)

## API routes

All routes in this section use the `/api/v1` prefix.

### Authentication and identity

| Endpoint | Contract |
| --- | --- |
| `GET /auth/<provider>/callback` | Validates OAuth state and PKCE for GitHub or Google sign-in or account linking. Successful sign-in issues a browser session. |
| `POST /auth/device` | Starts a device request with an optional machine label. Returns device and user codes, verification URLs, expiry, and polling interval. |
| `POST /auth/device/token` | Exchanges an approved device code once for a machine token. Otherwise reports pending, denied, or expired. |
| `POST /auth/device/logout` | Revokes only the calling machine token. |
| `GET /me` | Returns the authenticated contributor’s `id`, `handle`, and `createdAt`. |

Protected routes accept a 30-day `fw_session` cookie (`HttpOnly`, `SameSite=Lax`, `Secure` on HTTPS) or a 90-day `Authorization: Bearer fw_…` token. An explicit Authorization header takes precedence. Missing or invalid credentials return `401`. Cookie-authenticated non-GET requests require a matching `Origin`. Access violations return `403`. Suspension and restoration in D1 take effect immediately across credentials.

### Submissions

A submission is an immutable directory with a case-sensitive `README.md` at its root. Corrections are new submissions. References point to earlier submissions.

| Endpoint | Contract |
| --- | --- |
| `POST /submissions` | Requires a contributor handle. Send binary multipart parts named `file:<relative path>`. An optional `metadata` text part holds JSON with an optional `title` string and `references` array of submission IDs. Returns `201` with the submission detail. |
| `GET /submissions` | Public listing and search. |
| `GET /submissions/<id>` | Returns public submission detail with `id`, `title`, `createdBy`, `createdAt`, `references`, and `files`. Each file has a relative `path`, download `url`, `mediaType`, size in `bytes`, and lowercase hex `sha256`. |
| `GET /submissions/<id>/files/<path>` | Public download of the original bytes as an attachment. Encode each path segment separately. Unknown submissions or files return `404`. |

Paths use Unicode NFC and `/` separators. Absolute paths, backslashes, empty segments, `.`, `..`, duplicate normalized paths, file/directory conflicts, and a missing root `README.md` return `400`.

Publication is atomic. The API validates the directory, writes all file bytes to R2 by SHA-256, then commits the submission, references, and file paths in one D1 transaction. Downloads resolve through the committed paths.

## CLI

- `fw login [--label <name>]` runs the browser-approved device flow and stores the machine token.
- `fw whoami` prints the signed-in contributor’s handle.
- `fw logout` revokes the machine token and removes the local credential for that origin.

Credentials are keyed by server origin in `$XDG_CONFIG_HOME/frontierwatch/credentials.json` (default `~/.config/frontierwatch/credentials.json`, mode `0600`). `--origin` or `FW_ORIGIN` overrides `https://www.frontierwatch.institute`.
