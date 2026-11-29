import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { useState, type FormEvent } from "react";
import {
  decideDeviceAuthorization,
  lookupDeviceAuthorizationByUserCode,
  type DeviceDecision,
} from "~/lib/auth/device.server";
import { requireSession } from "~/lib/auth/index.server";
import { parseJson } from "~/lib/json";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDeviceDecision(value: unknown): value is DeviceDecision {
  return value === "approve" || value === "deny";
}

const loadDevicePage = createServerFn({ method: "GET" })
  .validator((input: { code?: string }) => input)
  .handler(async ({ data }) => {
    const request = getRequest();
    const auth = await requireSession(request);
    if (!auth.ok) {
      const returnPath = data.code
        ? `/device?code=${encodeURIComponent(data.code)}`
        : "/device";
      throw redirect({
        href: `/login?returnTo=${encodeURIComponent(returnPath)}`,
      });
    }
    if (auth.contributor.handle === null) {
      const returnPath = data.code
        ? `/device?code=${encodeURIComponent(data.code)}`
        : "/device";
      throw redirect({
        href: `/onboarding?returnTo=${encodeURIComponent(returnPath)}`,
      });
    }

    const authorization = data.code
      ? await lookupDeviceAuthorizationByUserCode(data.code)
      : null;

    return {
      handle: auth.contributor.handle,
      code: data.code ?? "",
      authorization,
    };
  });

export const Route = createFileRoute("/device")({
  validateSearch: (search: Record<string, unknown>): { code?: string } =>
    typeof search.code === "string" ? { code: search.code } : {},
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => loadDevicePage({ data: deps }),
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

        if (auth.contributor.handle === null) {
          return new Response(null, {
            status: 302,
            headers: {
              Location: `/onboarding?returnTo=${encodeURIComponent(currentPath)}`,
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
        let rawUserCode: unknown = undefined;
        let rawDecision: unknown = undefined;

        if (contentType.includes("application/json")) {
          const body: unknown = parseJson(await request.text());
          if (!isRecord(body)) {
            return Response.json({ error: "invalid_request" }, { status: 400 });
          }
          rawUserCode = body.userCode;
          rawDecision = body.decision;
        } else if (contentType.includes("application/x-www-form-urlencoded")) {
          const params = new URLSearchParams(await request.text());
          rawUserCode = params.get("userCode");
          rawDecision = params.get("decision");
        } else {
          return Response.json(
            { error: "unsupported_content_type" },
            { status: 400 },
          );
        }

        if (typeof rawUserCode !== "string" || !isDeviceDecision(rawDecision)) {
          return Response.json({ error: "invalid_request" }, { status: 400 });
        }

        const result = await decideDeviceAuthorization({
          rawUserCode,
          decision: rawDecision,
          contributorId: auth.contributor.id,
        });

        if (!result.ok) {
          if (result.reason === "invalid_code") {
            return Response.json({ error: "invalid_code" }, { status: 400 });
          }
          if (result.reason === "not_found") {
            return Response.json({ error: "not_found" }, { status: 404 });
          }
          if (result.reason === "expired") {
            return Response.json({ error: "expired" }, { status: 410 });
          }
          return Response.json(
            { error: "invalid_state", status: result.currentStatus },
            { status: 409 },
          );
        }

        return Response.json({ status: result.status }, { status: 200 });
      },
    },
  },
  component: DevicePage,
});

function DevicePage() {
  const data = Route.useLoaderData();
  return <DeviceApproval key={data.code} {...data} />;
}

function DeviceApproval({
  handle,
  code,
  authorization,
}: ReturnType<typeof Route.useLoaderData>) {
  const navigate = useNavigate();
  const [inputCode, setInputCode] = useState(code);
  const [resultStatus, setResultStatus] = useState<
    "approved" | "denied" | null
  >(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function onLookup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    await navigate({
      to: "/device",
      search: { code: inputCode.trim() || undefined },
    });
  }

  async function onDecide(decision: DeviceDecision) {
    if (!authorization) {
      return;
    }
    setError(null);
    setSubmitting(true);

    const response = await fetch("/device", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        userCode: authorization.userCode,
        decision,
      }),
    });

    const payload: unknown = await response.json();
    setSubmitting(false);

    if (
      response.ok &&
      isRecord(payload) &&
      (payload.status === "approved" || payload.status === "denied")
    ) {
      setResultStatus(payload.status);
      return;
    }

    if (isRecord(payload) && payload.error === "expired") {
      setError("This device code has expired. Run fw login again.");
      return;
    }
    setError("This device request is no longer pending.");
  }

  if (resultStatus === "approved") {
    return (
      <div className="block">
        <h1>Machine approved</h1>
        <div className="notice-success">
          Approved as @{handle}. You can return to your terminal.
        </div>
      </div>
    );
  }

  if (resultStatus === "denied") {
    return (
      <div className="block">
        <h1>Request denied</h1>
        <p className="muted">The machine sign-in request was denied.</p>
      </div>
    );
  }

  return (
    <div className="block">
      <h1>Authorize a machine</h1>
      <p className="muted">Signed in as @{handle}.</p>
      {error && <div className="notice-error">{error}</div>}

      {!code ? (
        <form onSubmit={onLookup}>
          <label htmlFor="code-input" className="field-label">
            Device code
          </label>
          <input
            id="code-input"
            name="code"
            type="text"
            className="text-input"
            placeholder="XXXX-XXXX"
            value={inputCode}
            onChange={(event) => setInputCode(event.target.value)}
            required
          />
          <div className="button-row">
            <button type="submit" className="btn">
              Continue
            </button>
          </div>
        </form>
      ) : !authorization ? (
        <div>
          <div className="notice-error">
            No pending sign-in found for code {code}.
          </div>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => navigate({ to: "/device", search: { code: undefined } })}
          >
            Enter a different code
          </button>
        </div>
      ) : authorization.expired || authorization.status !== "pending" ? (
        <div>
          <div className="notice-error">
            {authorization.expired
              ? "This device code has expired. Run fw login again."
              : `This request has already been ${authorization.status}.`}
          </div>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => navigate({ to: "/device", search: { code: undefined } })}
          >
            Enter a different code
          </button>
        </div>
      ) : (
        <div>
          <p>Confirm that you want to sign in the following machine:</p>
          <p className="muted">
            Only approve if you just ran <code>fw login</code> yourself. The
            machine name is chosen by whoever started the request, and approving
            lets that machine publish under your handle for 90 days.
          </p>
          <p>
            <strong>Machine:</strong> {authorization.label}
          </p>
          <div className="code-display">{authorization.userCode}</div>
          <div className="button-row">
            <button
              type="button"
              className="btn"
              disabled={submitting}
              onClick={() => onDecide("approve")}
            >
              Approve
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={submitting}
              onClick={() => onDecide("deny")}
            >
              Deny
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
