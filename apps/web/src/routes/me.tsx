import { Link, createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { eq } from "drizzle-orm";
import { useState, type FormEvent } from "react";
import { listDeviceTokensForContributor } from "~/lib/auth/device.server";
import {
  EMAIL_VERIFICATION_CODE_LENGTH,
  MAX_EMAIL_LENGTH,
  normalizeEmailText,
  normalizeEmailVerificationCode,
  validateEmail,
} from "~/lib/auth/email";
import {
  cancelEmailVerification,
  clearContributorEmail,
  getPendingEmailVerification,
  requestEmailVerification,
  type PendingEmailVerification,
} from "~/lib/auth/email.server";
import { requireSession } from "~/lib/auth/index.server";
import {
  ALL_OAUTH_PROVIDERS,
  type OAuthProvider,
} from "~/lib/auth/providers";
import { db } from "~/lib/db/index.server";
import { contributorsTable, identitiesTable } from "~/lib/db/schema";
import { formatDate } from "~/lib/format";
import { parseJson } from "~/lib/json";

const MAX_BIO_LENGTH = 500;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeBioText(value: string): string {
  return value.replaceAll("\r\n", "\n").trim();
}

type BioValidation =
  | { ok: true; bio: string | null }
  | { ok: false; reason: "invalid_bio" | "bio_too_long" };

function validateBio(raw: unknown): BioValidation {
  if (raw === null) {
    return { ok: true, bio: null };
  }
  if (typeof raw !== "string") {
    return { ok: false, reason: "invalid_bio" };
  }
  const normalized = normalizeBioText(raw);
  if (normalized.length === 0) {
    return { ok: true, bio: null };
  }
  if (normalized.length > MAX_BIO_LENGTH) {
    return { ok: false, reason: "bio_too_long" };
  }
  return { ok: true, bio: normalized };
}

function formatBioError(code: string): string {
  if (code === "bio_too_long") {
    return `Bio must be ${MAX_BIO_LENGTH} characters or fewer.`;
  }
  return "Failed to update bio.";
}

function formatEmailError(
  code: string,
  details?: { retryAfterSeconds?: number; remainingAttempts?: number },
): string {
  if (code === "email_too_long") {
    return `Contact email must be ${MAX_EMAIL_LENGTH} characters or fewer.`;
  }
  if (code === "invalid_email") {
    return "Enter a valid email address, or leave it blank to remove.";
  }
  if (code === "rate_limited") {
    const wait = details?.retryAfterSeconds;
    if (typeof wait === "number" && wait > 0) {
      return `Please wait ${wait} ${wait === 1 ? "second" : "seconds"} before requesting another code.`;
    }
    return "Please wait a moment before requesting another code.";
  }
  if (code === "invalid_code") {
    return `Enter the ${EMAIL_VERIFICATION_CODE_LENGTH}-digit verification code.`;
  }
  if (code === "incorrect_code") {
    const remaining = details?.remainingAttempts;
    if (typeof remaining === "number" && remaining > 0) {
      return `Incorrect verification code. ${remaining} ${remaining === 1 ? "attempt" : "attempts"} remaining.`;
    }
    return "Incorrect verification code.";
  }
  if (code === "too_many_attempts") {
    return "Too many incorrect attempts. Request a new verification code.";
  }
  if (code === "verification_expired") {
    return "Verification code expired. Request a new code.";
  }
  if (code === "no_pending_verification") {
    return "No pending email verification found. Request a new code.";
  }
  return "Failed to update contact email.";
}

const loadMeData = createServerFn({ method: "GET" }).handler(async () => {
  const request = getRequest();
  const auth = await requireSession(request);
  if (!auth.ok) {
    throw redirect({ href: "/login?returnTo=%2Fme" });
  }
  if (auth.contributor.handle === null) {
    throw redirect({ href: "/onboarding?returnTo=%2Fme" });
  }

  const [contributorRows, pendingEmail, identityRows, devices] =
    await Promise.all([
      db
        .select({
          bio: contributorsTable.bio,
          email: contributorsTable.email,
        })
        .from(contributorsTable)
        .where(eq(contributorsTable.id, auth.contributor.id))
        .limit(1),
      getPendingEmailVerification(auth.contributor.id),
      db
        .select({ provider: identitiesTable.provider })
        .from(identitiesTable)
        .where(eq(identitiesTable.contributorId, auth.contributor.id)),
      listDeviceTokensForContributor(auth.contributor.id),
    ]);

  const connectedProviders = Array.from(
    new Set(identityRows.map((row) => row.provider)),
  );

  return {
    handle: auth.contributor.handle,
    bio: contributorRows[0]?.bio ?? null,
    email: contributorRows[0]?.email ?? null,
    pendingEmail,
    connectedProviders,
    devices,
  };
});

export const Route = createFileRoute("/me")({
  loader: () => loadMeData(),
  head: () => ({ meta: [{ title: "Account · Frontierwatch" }] }),
  server: {
    handlers: {
      GET: async ({ request, next }) => {
        const auth = await requireSession(request);
        if (!auth.ok) {
          if (
            auth.code === "device_token_forbidden" ||
            auth.code === "suspended"
          ) {
            return auth.response;
          }
          return new Response(null, {
            status: 302,
            headers: {
              Location: "/login?returnTo=%2Fme",
            },
          });
        }
        if (auth.contributor.handle === null) {
          return new Response(null, {
            status: 302,
            headers: {
              Location: "/onboarding?returnTo=%2Fme",
            },
          });
        }
        return next();
      },
      POST: async ({ request }) => {
        const auth = await requireSession(request);
        if (!auth.ok) {
          return auth.response;
        }
        if (auth.contributor.handle === null) {
          return Response.json({ error: "missing_handle" }, { status: 403 });
        }

        const contentType = request.headers.get("content-type") ?? "";
        let hasBio = false;
        let rawBio: unknown = undefined;
        let hasEmail = false;
        let rawEmail: unknown = undefined;

        if (contentType.includes("application/json")) {
          const body: unknown = parseJson(await request.text());
          if (!isRecord(body)) {
            return Response.json({ error: "invalid_request" }, { status: 400 });
          }
          if ("bio" in body) {
            hasBio = true;
            rawBio = body.bio;
          }
          if ("email" in body) {
            hasEmail = true;
            rawEmail = body.email;
          }
        } else if (contentType.includes("application/x-www-form-urlencoded")) {
          const params = new URLSearchParams(await request.text());
          if (params.has("bio")) {
            hasBio = true;
            rawBio = params.get("bio");
          }
          if (params.has("email")) {
            hasEmail = true;
            rawEmail = params.get("email");
          }
        } else {
          return Response.json(
            { error: "unsupported_content_type" },
            { status: 400 },
          );
        }

        if (!hasBio && !hasEmail) {
          return Response.json({ error: "invalid_request" }, { status: 400 });
        }

        let validatedBio: string | null = null;
        if (hasBio) {
          const bioValidation = validateBio(rawBio);
          if (!bioValidation.ok) {
            return Response.json(
              { error: bioValidation.reason },
              { status: 400 },
            );
          }
          validatedBio = bioValidation.bio;
        }

        let validatedEmail: string | null = null;
        if (hasEmail) {
          const emailValidation = validateEmail(rawEmail);
          if (!emailValidation.ok) {
            return Response.json(
              { error: emailValidation.reason },
              { status: 400 },
            );
          }
          validatedEmail = emailValidation.email;
        }

        if (!hasEmail) {
          await db
            .update(contributorsTable)
            .set({ bio: validatedBio })
            .where(eq(contributorsTable.id, auth.contributor.id));
          return Response.json({ bio: validatedBio }, { status: 200 });
        }

        const currentRows = await db
          .select({ email: contributorsTable.email })
          .from(contributorsTable)
          .where(eq(contributorsTable.id, auth.contributor.id))
          .limit(1);
        const currentEmail = currentRows[0]?.email ?? null;

        if (validatedEmail === null) {
          await clearContributorEmail(auth.contributor.id);
          if (hasBio) {
            await db
              .update(contributorsTable)
              .set({ bio: validatedBio })
              .where(eq(contributorsTable.id, auth.contributor.id));
          }
          return Response.json(
            {
              ...(hasBio ? { bio: validatedBio } : {}),
              email: null,
              pendingEmail: null,
            },
            { status: 200 },
          );
        }

        if (validatedEmail === currentEmail) {
          await cancelEmailVerification(auth.contributor.id);
          if (hasBio) {
            await db
              .update(contributorsTable)
              .set({ bio: validatedBio })
              .where(eq(contributorsTable.id, auth.contributor.id));
          }
          return Response.json(
            {
              ...(hasBio ? { bio: validatedBio } : {}),
              email: currentEmail,
              pendingEmail: null,
            },
            { status: 200 },
          );
        }

        const verification = await requestEmailVerification({
          contributorId: auth.contributor.id,
          handle: auth.contributor.handle,
          email: validatedEmail,
        });

        if (!verification.ok) {
          return Response.json(
            {
              error: verification.reason,
              retryAfterSeconds: verification.retryAfterSeconds,
            },
            { status: 429 },
          );
        }

        if (hasBio) {
          await db
            .update(contributorsTable)
            .set({ bio: validatedBio })
            .where(eq(contributorsTable.id, auth.contributor.id));
        }

        return Response.json(
          {
            ...(hasBio ? { bio: validatedBio } : {}),
            email: currentEmail,
            pendingEmail: verification.email,
            expiresAt: verification.expiresAt,
          },
          { status: 202 },
        );
      },
    },
  },
  component: MePage,
});

function formatProviderName(provider: OAuthProvider): string {
  return provider === "github" ? "GitHub" : "Google";
}

type SaveState =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "saved" }
  | { kind: "error"; message: string };

function BioForm({ savedBio }: { savedBio: string }) {
  const router = useRouter();
  const [draft, setDraft] = useState(savedBio);
  const [saveState, setSaveState] = useState<SaveState>({ kind: "idle" });

  const normalizedDraft = normalizeBioText(draft);
  const hasChanges = normalizedDraft !== savedBio;
  const isTooLong = normalizedDraft.length > MAX_BIO_LENGTH;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const validation = validateBio(draft);
    if (!validation.ok) {
      setSaveState({
        kind: "error",
        message: formatBioError(validation.reason),
      });
      return;
    }

    setSaveState({ kind: "saving" });
    const response = await fetch("/me", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bio: validation.bio }),
    });

    if (!response.ok) {
      const payload: unknown = await response.json();
      const code =
        isRecord(payload) && typeof payload.error === "string"
          ? payload.error
          : "invalid_bio";
      setSaveState({ kind: "error", message: formatBioError(code) });
      return;
    }

    const persisted = validation.bio ?? "";
    setDraft(persisted);
    setSaveState({ kind: "saved" });
    await router.invalidate();
  }

  return (
    <form onSubmit={onSubmit}>
      {saveState.kind === "error" && (
        <div className="notice-error">{saveState.message}</div>
      )}
      <textarea
        id="bio-input"
        name="bio"
        aria-labelledby="bio-heading"
        className="text-area"
        rows={3}
        maxLength={MAX_BIO_LENGTH}
        placeholder="Describe your research focus or background."
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
          if (saveState.kind === "saved" || saveState.kind === "error") {
            setSaveState({ kind: "idle" });
          }
        }}
      />
      <div className="bio-controls">
        <button
          type="submit"
          className="btn"
          disabled={saveState.kind === "saving" || !hasChanges || isTooLong}
        >
          {saveState.kind === "saving" ? "Saving..." : "Save bio"}
        </button>
        {hasChanges && saveState.kind !== "saving" && (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              setDraft(savedBio);
              setSaveState({ kind: "idle" });
            }}
          >
            Cancel
          </button>
        )}
        {saveState.kind === "saved" && (
          <span className="status-ok" role="status">
            Saved.
          </span>
        )}
        <span className={isTooLong ? "bio-count status-error" : "bio-count muted"}>
          {normalizedDraft.length} / {MAX_BIO_LENGTH}
        </span>
      </div>
    </form>
  );
}

type ContactState =
  | { kind: "idle" }
  | { kind: "submitting" }
  | { kind: "verifying" }
  | { kind: "resending" }
  | { kind: "cancelling" }
  | { kind: "resent" }
  | { kind: "verified" }
  | { kind: "removed" }
  | { kind: "error"; message: string };

function ContactForm({
  savedEmail,
  pendingEmail,
}: {
  savedEmail: string;
  pendingEmail: PendingEmailVerification | null;
}) {
  const router = useRouter();
  const [draft, setDraft] = useState(pendingEmail?.email ?? savedEmail);
  const [code, setCode] = useState("");
  const [state, setState] = useState<ContactState>({ kind: "idle" });

  const normalizedDraft = normalizeEmailText(draft);
  const hasChanges = normalizedDraft !== savedEmail;
  const isTooLong = normalizedDraft.length > MAX_EMAIL_LENGTH;
  const isClearing = normalizedDraft.length === 0 && savedEmail.length > 0;
  const isBusy =
    state.kind === "submitting" ||
    state.kind === "verifying" ||
    state.kind === "resending" ||
    state.kind === "cancelling";

  async function onSubmitEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const validation = validateEmail(draft);
    if (!validation.ok) {
      setState({
        kind: "error",
        message: formatEmailError(validation.reason),
      });
      return;
    }

    setState({ kind: "submitting" });
    const response = await fetch("/me", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: validation.email }),
    });

    if (!response.ok) {
      const payload: unknown = await response.json();
      const errorCode =
        isRecord(payload) && typeof payload.error === "string"
          ? payload.error
          : "invalid_email";
      const retryAfterSeconds =
        isRecord(payload) && typeof payload.retryAfterSeconds === "number"
          ? payload.retryAfterSeconds
          : undefined;
      setState({
        kind: "error",
        message: formatEmailError(errorCode, { retryAfterSeconds }),
      });
      return;
    }

    if (validation.email === null) {
      setDraft("");
      setCode("");
      setState({ kind: "removed" });
      await router.invalidate();
      return;
    }

    setDraft(validation.email);
    setCode("");
    setState({ kind: "idle" });
    await router.invalidate();
  }

  async function onVerifyCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalizedCode = normalizeEmailVerificationCode(code);
    if (!normalizedCode) {
      setState({ kind: "error", message: formatEmailError("invalid_code") });
      return;
    }

    setState({ kind: "verifying" });
    const response = await fetch("/me/email/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: normalizedCode }),
    });

    if (!response.ok) {
      const payload: unknown = await response.json();
      const errorCode =
        isRecord(payload) && typeof payload.error === "string"
          ? payload.error
          : "incorrect_code";
      const remainingAttempts =
        isRecord(payload) && typeof payload.remainingAttempts === "number"
          ? payload.remainingAttempts
          : undefined;
      setState({
        kind: "error",
        message: formatEmailError(errorCode, { remainingAttempts }),
      });
      if (
        errorCode === "verification_expired" ||
        errorCode === "too_many_attempts" ||
        errorCode === "no_pending_verification"
      ) {
        setCode("");
        await router.invalidate();
      }
      return;
    }

    const payload: unknown = await response.json();
    const confirmedEmail =
      isRecord(payload) && typeof payload.email === "string"
        ? payload.email
        : pendingEmail?.email ?? "";
    setDraft(confirmedEmail);
    setCode("");
    setState({ kind: "verified" });
    await router.invalidate();
  }

  async function onResend() {
    if (!pendingEmail) {
      return;
    }
    setState({ kind: "resending" });
    const response = await fetch("/me", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: pendingEmail.email }),
    });

    if (!response.ok) {
      const payload: unknown = await response.json();
      const errorCode =
        isRecord(payload) && typeof payload.error === "string"
          ? payload.error
          : "invalid_email";
      const retryAfterSeconds =
        isRecord(payload) && typeof payload.retryAfterSeconds === "number"
          ? payload.retryAfterSeconds
          : undefined;
      setState({
        kind: "error",
        message: formatEmailError(errorCode, { retryAfterSeconds }),
      });
      return;
    }

    setCode("");
    setState({ kind: "resent" });
    await router.invalidate();
  }

  async function onCancelPending() {
    setState({ kind: "cancelling" });
    const response = await fetch("/me/email/cancel", {
      method: "POST",
    });
    if (!response.ok) {
      setState({
        kind: "error",
        message: "Failed to cancel email verification.",
      });
      return;
    }
    setDraft(savedEmail);
    setCode("");
    setState({ kind: "idle" });
    await router.invalidate();
  }

  if (pendingEmail !== null) {
    return (
      <form onSubmit={onVerifyCode}>
        {state.kind === "error" && (
          <div className="notice-error">{state.message}</div>
        )}
        {savedEmail && (
          <p className="muted">
            Current contact email: <strong>{savedEmail}</strong>
          </p>
        )}
        <p>
          Enter the {EMAIL_VERIFICATION_CODE_LENGTH}-digit code sent to{" "}
          <strong>{pendingEmail.email}</strong>.
        </p>
        <label htmlFor="contact-code-input" className="field-label">
          Verification code
        </label>
        <input
          id="contact-code-input"
          name="code"
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          className="text-input"
          maxLength={7}
          placeholder="123456"
          value={code}
          onChange={(event) => {
            setCode(event.target.value);
            if (state.kind === "resent" || state.kind === "error") {
              setState({ kind: "idle" });
            }
          }}
        />
        <p className="field-hint">
          Your public contact email will not change until verified. Codes expire
          after 15 minutes.
        </p>
        <div className="bio-controls">
          <button
            type="submit"
            className="btn"
            disabled={isBusy || code.trim().length === 0}
          >
            {state.kind === "verifying" ? "Verifying..." : "Verify email"}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={isBusy}
            onClick={onResend}
          >
            {state.kind === "resending" ? "Sending..." : "Resend code"}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={isBusy}
            onClick={onCancelPending}
          >
            {state.kind === "cancelling" ? "Cancelling..." : "Cancel"}
          </button>
          {state.kind === "resent" && (
            <span className="status-ok" role="status">
              New code sent.
            </span>
          )}
        </div>
      </form>
    );
  }

  return (
    <form onSubmit={onSubmitEmail}>
      {state.kind === "error" && (
        <div className="notice-error">{state.message}</div>
      )}
      <input
        id="contact-email-input"
        name="email"
        type="email"
        aria-labelledby="contact-heading"
        className="text-input"
        maxLength={MAX_EMAIL_LENGTH}
        placeholder="you@example.com"
        autoComplete="email"
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
          if (
            state.kind === "verified" ||
            state.kind === "removed" ||
            state.kind === "error"
          ) {
            setState({ kind: "idle" });
          }
        }}
      />
      <p className="field-hint">
        Public contact email shown on your profile. Updating it requires
        verifying a {EMAIL_VERIFICATION_CODE_LENGTH}-digit code. Leave blank to
        remove.
      </p>
      <div className="bio-controls">
        <button
          type="submit"
          className="btn"
          disabled={isBusy || !hasChanges || isTooLong}
        >
          {state.kind === "submitting"
            ? isClearing
              ? "Removing..."
              : "Sending..."
            : isClearing
              ? "Remove contact"
              : "Send verification code"}
        </button>
        {hasChanges && !isBusy && (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              setDraft(savedEmail);
              setState({ kind: "idle" });
            }}
          >
            Cancel
          </button>
        )}
        {state.kind === "verified" && (
          <span className="status-ok" role="status">
            Verified and saved.
          </span>
        )}
        {state.kind === "removed" && (
          <span className="status-ok" role="status">
            Removed.
          </span>
        )}
      </div>
    </form>
  );
}

function MePage() {
  const { handle, bio, email, pendingEmail, connectedProviders, devices } =
    Route.useLoaderData();
  const router = useRouter();
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [revokeError, setRevokeError] = useState<string | null>(null);

  const connectedSet = new Set<OAuthProvider>(connectedProviders);

  async function onRevoke(deviceId: string) {
    setRevokeError(null);
    setRevokingId(deviceId);
    const response = await fetch(`/me/devices/${deviceId}/revoke`, {
      method: "POST",
    });
    setRevokingId(null);
    if (!response.ok) {
      setRevokeError("Failed to revoke machine.");
      return;
    }
    await router.invalidate();
  }

  async function onSignOut() {
    await fetch("/auth/logout", { method: "POST" });
    window.location.assign("/login");
  }

  return (
    <>
      <h1>@{handle}</h1>
      <p className="muted">
        Contributor account ·{" "}
        <Link to="/@{$handle}" params={{ handle }}>
          View public profile
        </Link>
      </p>

      <section>
        <h2 id="bio-heading">Bio</h2>
        <BioForm savedBio={bio ?? ""} />
      </section>

      <section>
        <h2 id="contact-heading">Contact</h2>
        <ContactForm savedEmail={email ?? ""} pendingEmail={pendingEmail} />
      </section>

      <section>
        <h2>Connected providers</h2>
        <div className="data-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">Provider</th>
                <th scope="col">Status</th>
                <th scope="col" className="data-table-action">
                  Action
                </th>
              </tr>
            </thead>
            <tbody>
              {ALL_OAUTH_PROVIDERS.map((provider) => {
                const connected = connectedSet.has(provider);
                return (
                  <tr key={provider}>
                    <td>{formatProviderName(provider)}</td>
                    <td
                      data-label="Status"
                      className={connected ? "data-table-nowrap" : "muted data-table-nowrap"}
                    >
                      {connected ? "Connected" : "Not connected"}
                    </td>
                    <td className="data-table-action">
                      {connected ? (
                        <span className="muted">—</span>
                      ) : (
                        <a
                          href={`/auth/${provider}?intent=link&returnTo=%2Fme`}
                          className="btn btn-secondary btn-small"
                        >
                          Connect
                        </a>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <h2>Signed-in machines</h2>
        {revokeError && <div className="notice-error">{revokeError}</div>}
        <div className="data-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">Machine</th>
                <th scope="col">Created</th>
                <th scope="col">Last used</th>
                <th scope="col">Expires</th>
                <th scope="col" className="data-table-action">
                  Action
                </th>
              </tr>
            </thead>
            <tbody>
              {devices.length === 0 ? (
                <tr>
                  <td colSpan={5} className="muted">
                    No machines signed in. Run <code>fw login</code> to
                    authorize a machine.
                  </td>
                </tr>
              ) : (
                devices.map((device) => (
                  <tr key={device.id}>
                    <td>
                      <strong>{device.label}</strong>
                    </td>
                    <td data-label="Created" className="muted data-table-nowrap">
                      {formatDate(device.createdAt)}
                    </td>
                    <td data-label="Last used" className="muted data-table-nowrap">
                      {device.lastUsedAt
                        ? formatDate(device.lastUsedAt)
                        : "Never"}
                    </td>
                    <td data-label="Expires" className="muted data-table-nowrap">
                      {formatDate(device.expiresAt)}
                    </td>
                    <td className="data-table-action">
                      <button
                        type="button"
                        className="btn btn-danger btn-small"
                        disabled={revokingId === device.id}
                        onClick={() => onRevoke(device.id)}
                      >
                        {revokingId === device.id ? "Revoking..." : "Revoke"}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <div className="account-footer">
        <button
          type="button"
          className="btn btn-secondary"
          onClick={onSignOut}
        >
          Sign out
        </button>
      </div>
    </>
  );
}
