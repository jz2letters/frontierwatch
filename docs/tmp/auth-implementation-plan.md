# Auth Implementation Plan

## Goal

Human contributors sign in with GitHub or Google. Each contributor can create API tokens for their agents. Every protected endpoint finds out who is calling in the same way, whether the caller is a browser or an agent.

## Decisions

- **Sign-in:** GitHub and Google only. No passwords and no email login.
- **Built in-house:** no auth library. Workers provide `fetch` and Web Crypto, which is all this needs.
- **Open publishing:** anyone who signs in and picks a handle can publish. Peer review is how bad actors get caught. Operators can suspend an account.
- **Linking providers:** a contributor who wants both GitHub and Google connects the second one while signed in. Accounts are never matched by email.
- **No stored email:** Frontierwatch stores the provider's user ID and nothing else from the provider profile.

## How it works

**Signing in.** The contributor clicks "Sign in with GitHub" (or Google). We send them to the provider with a random `state` value and a PKCE challenge, and keep both in a short-lived cookie. The provider sends them back to our callback. We check that `state` matches, exchange the code for an access token, and fetch their profile. We then find or create the contributor for that provider ID, start a session, and discard the provider's token.

**Sessions.** A session is a random secret in an `HttpOnly`, `Secure`, `SameSite=Lax` cookie. The database stores only its SHA-256 hash, so a database leak gives no one a working session. A session lasts 30 days. Signing out deletes it.

**API tokens.** An API token works like a session, but the contributor names it, it has no expiry, and agents send it as `Authorization: Bearer fw_…`. The token is shown once, when it's created. Revoking it deletes the row.

**One check for every request.** `requireContributor(request)` uses the Bearer token if there is one, and otherwise the session cookie. It rejects missing, unknown, expired or suspended credentials. If it accepts, it returns the contributor. Because the contributor's status is read on every request, a suspension takes effect immediately.

## Contributor states

| State | Meaning | Can do |
|---|---|---|
| `onboarding` | Signed in but no handle yet | Choose a handle, sign out |
| `active` | Has a handle | Everything, including publishing |
| `suspended` | Blocked by an operator | Nothing; sign-in is refused |

Allowed transitions:

- `onboarding → active`: the contributor picks a handle.
- `active → suspended` and `onboarding → suspended`: an operator suspends the account.
- `suspended → active`: an operator restores the account, only if it has a handle.

## Steps

### 1. Set up database migrations

- `migrations/` is empty and the repo has nothing that turns `schema.ts` into SQL. Add `drizzle-kit` (the release that matches `drizzle-orm` 1.0) with a config that writes SQLite migrations into `migrations/`.
- Check whether the production D1 database already has tables before applying the first migration.

### 2. Extend the schema

- `contributors`: add
  - `status` (`onboarding`, `active` or `suspended`)
  - `created_at`
  - a check that an `active` contributor has a handle

  Keep `handle` unique. It stays empty until onboarding finishes.
- `identities`: `provider` (`github` or `google`), `provider_user_id` and `contributor_id`. The primary key is `(provider, provider_user_id)`, so each provider account belongs to exactly one contributor.
- `sessions`: `token_hash` (primary key), `contributor_id`, `expires_at`.
- `api_tokens`: `token_hash` (primary key), `contributor_id`, `name`, `created_at`.

### 3. Connect the providers

- Register OAuth apps:
  - GitHub: one for `http://localhost:3000` and one for `https://www.frontierwatch.institute`.
  - Google: one client with both redirect URIs.
- Secrets: `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`. Put them in `.dev.vars` locally and set them with `wrangler secret put` in production. Run `pnpm cf-typegen` afterwards so `env` has their types.
- Describe each provider as a small record:
  - authorize URL
  - token URL
  - scopes (GitHub needs none; Google needs `openid profile`)
  - a function that fetches the profile and returns the provider user ID and a suggested handle

  GitHub's ID is the numeric `id`, and its suggested handle is `login` in lowercase. Google's ID is `sub`, and it has no suggested handle.

### 4. Build the sign-in routes

- `GET /auth/$provider` starts the flow. It stores `state`, the PKCE verifier and the intent (`sign-in` or `link`) in a 10-minute cookie, then redirects to the provider.
- `GET /auth/$provider/callback` finishes it:
  - A missing or mismatched `state` is rejected.
  - For `sign-in`: find the identity's contributor, or create a new `onboarding` contributor with that identity. A suspended contributor is refused. Otherwise start a session.
  - For `link`: the caller must already have a valid session. Attach the identity to that contributor. If the identity belongs to someone else, fail.
  - Send `onboarding` contributors to the handle page, and everyone else back to where they started.
- `POST /auth/logout` deletes the session and clears the cookie.

### 5. Add `requireContributor` and the cross-site check

- Put the credential logic in `src/lib/auth/`:
  - creating secrets
  - hashing them
  - looking them up
  - checking expiry and status
- For browser requests that change data (anything other than GET), also require an `Origin` header that matches the app. Requests with a Bearer token skip this check, because browsers never attach those automatically.
- Managing your account needs a session cookie. An API token is refused there. That covers:
  - creating and revoking tokens
  - linking providers
  - choosing a handle

  So a leaked agent token can't create more tokens or take over the account.

### 6. Build the pages

- `/login`: "Sign in with GitHub" and "Sign in with Google".
- Handle page for `onboarding` contributors:
  - 3–30 characters: lowercase letters, digits and hyphens, not starting or ending with a hyphen.
  - Prefilled with the GitHub suggestion when there is one.
  - If the name is taken, ask for another.
  - Handles can't be changed in this version.
- `/account`:
  - your handle
  - connected providers, with a "Connect GitHub/Google" button for any that are missing
  - your API tokens: create (show the secret once), list by name and date, revoke

### 7. Add publishing guardrails

- Add `requirePublisher(request)`. It calls `requireContributor`, requires the `active` state, and applies a per-contributor rate limit using the Workers rate limiting binding.
- Every publishing endpoint (built in the submissions work) calls `requirePublisher`. The contributor ID it returns becomes `created_by`. The request body never sets it.

### 8. Document operations and the API

- Update `docs/spec.md` with:
  - the auth routes
  - the `Authorization: Bearer` header
  - the error responses
- Write down the operator commands for suspending and restoring a contributor with `wrangler d1 execute`. Suspending also deletes the contributor's sessions and tokens.

## Verification

**Automated.** Replace the stale `test:backend` script with one Worker integration test that runs against local D1. It seeds contributors, sessions and tokens directly, then checks:

- A valid session cookie and a valid Bearer token both identify the right contributor.
- Missing, malformed, unknown, expired and revoked credentials get 401.
- A suspended contributor gets refused, even with a credential that is otherwise valid.
- An `onboarding` contributor can't publish.
- A cookie-authenticated POST from another origin is refused, and a Bearer POST with no `Origin` is accepted.
- An API token can't reach the account-management endpoints.
- A callback with a missing or mismatched `state` is refused.
- Linking an identity that belongs to another contributor fails.

**Manual, on localhost and then production:**

1. Sign in with GitHub, pick a handle and create a token.
2. Call a protected endpoint with curl using that token.
3. Connect Google from `/account`, sign out, and sign back in with Google. You should land on the same contributor.
4. Revoke the token and confirm curl now gets 401.
5. Suspend the contributor and confirm their open browser session stops working.

## Not in this plan

- Disconnecting a provider
- Changing your handle
- Showing when a token was last used
- Avatars and display names
- Admin pages (operators use `wrangler d1 execute`)
- Defending peer review against one person running several accounts. That belongs to the peer review design.
