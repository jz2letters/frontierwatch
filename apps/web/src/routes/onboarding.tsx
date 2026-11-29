import { env } from "cloudflare:workers";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { eq } from "drizzle-orm";
import { useState, type FormEvent } from "react";
import { sanitizeReturnTo } from "~/lib/auth/cookies.server";
import { normalizeHandleCandidate, validateHandle } from "~/lib/auth/handles";
import { requireSession } from "~/lib/auth/index.server";
import { db } from "~/lib/db/index.server";
import { contributorsTable } from "~/lib/db/schema";
import { parseJson } from "~/lib/json";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const loadOnboardingState = createServerFn({ method: "GET" })
  .validator((input: { returnTo?: string; suggested?: string }) => input)
  .handler(async ({ data }) => {
    const request = getRequest();
    const auth = await requireSession(request);
    if (!auth.ok) {
      throw redirect({ to: "/login" });
    }
    const returnTo = sanitizeReturnTo(data.returnTo, "/");
    if (auth.contributor.handle !== null) {
      throw redirect({ href: returnTo });
    }
    return {
      returnTo,
      suggested: normalizeHandleCandidate(data.suggested) ?? "",
    };
  });

export const Route = createFileRoute("/onboarding")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { returnTo?: string; suggested?: string } => ({
    ...(typeof search.returnTo === "string"
      ? { returnTo: search.returnTo }
      : {}),
    ...(typeof search.suggested === "string"
      ? { suggested: search.suggested }
      : {}),
  }),
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => loadOnboardingState({ data: deps }),
  server: {
    handlers: {
      GET: async ({ request, next }) => {
        const auth = await requireSession(request);
        const url = new URL(request.url);
        const currentPath = `${url.pathname}${url.search}`;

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
              Location: `/login?returnTo=${encodeURIComponent(currentPath)}`,
            },
          });
        }

        if (auth.contributor.handle !== null) {
          const returnTo = sanitizeReturnTo(
            url.searchParams.get("returnTo"),
            "/",
          );
          return new Response(null, {
            status: 302,
            headers: { Location: returnTo },
          });
        }

        return next();
      },
      POST: async ({ request }) => {
        const auth = await requireSession(request);
        if (!auth.ok) {
          return auth.response;
        }
        if (auth.contributor.handle !== null) {
          return Response.json(
            { error: "handle_already_set" },
            { status: 409 },
          );
        }

        const contentType = request.headers.get("content-type") ?? "";
        let rawHandle: unknown = undefined;
        let rawReturnTo: unknown = undefined;

        if (contentType.includes("application/json")) {
          const body: unknown = parseJson(await request.text());
          if (!isRecord(body)) {
            return Response.json({ error: "invalid_request" }, { status: 400 });
          }
          rawHandle = body.handle;
          rawReturnTo = body.returnTo;
        } else if (contentType.includes("application/x-www-form-urlencoded")) {
          const params = new URLSearchParams(await request.text());
          rawHandle = params.get("handle");
          rawReturnTo = params.get("returnTo");
        } else {
          return Response.json(
            { error: "unsupported_content_type" },
            { status: 400 },
          );
        }

        if (typeof rawHandle !== "string") {
          return Response.json({ error: "invalid_format" }, { status: 400 });
        }

        const validation = validateHandle(rawHandle.trim());
        if (!validation.ok) {
          return Response.json({ error: validation.reason }, { status: 400 });
        }

        const updateResult = await env.DB.prepare(
          "UPDATE contributors SET handle = ? WHERE id = ? AND handle IS NULL AND NOT EXISTS (SELECT 1 FROM contributors WHERE handle = ?)",
        )
          .bind(validation.handle, auth.contributor.id, validation.handle)
          .run();

        if (updateResult.meta.changes !== 1) {
          const rows = await db
            .select({ handle: contributorsTable.handle })
            .from(contributorsTable)
            .where(eq(contributorsTable.id, auth.contributor.id))
            .limit(1);
          if (rows[0]?.handle !== null && rows[0]?.handle !== undefined) {
            return Response.json(
              { error: "handle_already_set" },
              { status: 409 },
            );
          }
          return Response.json({ error: "handle_taken" }, { status: 409 });
        }

        const returnTo = sanitizeReturnTo(
          typeof rawReturnTo === "string" ? rawReturnTo : undefined,
          "/",
        );

        return Response.json(
          {
            handle: validation.handle,
            returnTo,
          },
          { status: 200 },
        );
      },
    },
  },
  component: OnboardingPage,
});

function formatOnboardingError(code: string): string {
  if (code === "handle_taken") {
    return "That handle is already taken. Choose another one.";
  }
  if (code === "reserved") {
    return "That handle is reserved and unavailable.";
  }
  if (code === "handle_already_set") {
    return "Your handle has already been set.";
  }
  return "Handle must be 3–30 characters using lowercase letters, digits, and hyphens, without leading or trailing hyphens.";
}

function OnboardingPage() {
  const { returnTo, suggested } = Route.useLoaderData();
  return (
    <OnboardingForm
      key={suggested}
      returnTo={returnTo}
      suggested={suggested}
    />
  );
}

function OnboardingForm({
  returnTo,
  suggested,
}: {
  returnTo: string;
  suggested: string;
}) {
  const [handle, setHandle] = useState(suggested);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    const validation = validateHandle(handle.trim());
    if (!validation.ok) {
      setError(formatOnboardingError(validation.reason));
      return;
    }

    setSubmitting(true);
    const response = await fetch("/onboarding", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        handle: validation.handle,
        returnTo,
      }),
    });

    if (response.ok) {
      const payload: unknown = await response.json();
      const nextUrl =
        isRecord(payload) && typeof payload.returnTo === "string"
          ? payload.returnTo
          : returnTo;
      window.location.assign(nextUrl);
      return;
    }

    const payload: unknown = await response.json();
    const code =
      isRecord(payload) && typeof payload.error === "string"
        ? payload.error
        : "invalid_format";
    setError(formatOnboardingError(code));
    setSubmitting(false);
  }

  async function onSignOut() {
    await fetch("/api/v1/auth/logout", { method: "POST" });
    window.location.assign("/login");
  }

  return (
    <div className="block">
      <h1>Choose your handle</h1>
      <p className="muted">
        Handles are permanent. Use 3–30 lowercase letters, digits, or hyphens.
      </p>
      <p className="muted">
        Submissions are public and permanent. By claiming a handle you agree to
        publish them under{" "}
        <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>,
        attributed to your handle.
      </p>
      {error && <div className="notice-error">{error}</div>}
      <form onSubmit={onSubmit}>
        <label htmlFor="handle-input" className="field-label">
          Handle
        </label>
        <input
          id="handle-input"
          name="handle"
          type="text"
          className="text-input"
          value={handle}
          onChange={(event) => setHandle(event.target.value)}
          autoComplete="username"
          required
        />
        <div className="button-row">
          <button type="submit" className="btn" disabled={submitting}>
            {submitting ? "Saving..." : "Claim handle"}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={onSignOut}
          >
            Sign out
          </button>
        </div>
      </form>
    </div>
  );
}
