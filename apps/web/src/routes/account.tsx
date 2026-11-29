import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { eq } from "drizzle-orm";
import { useState } from "react";
import { listDeviceTokensForContributor } from "~/lib/auth/device.server";
import { requireSession } from "~/lib/auth/index.server";
import {
  ALL_OAUTH_PROVIDERS,
  type OAuthProvider,
} from "~/lib/auth/providers";
import { db } from "~/lib/db/index.server";
import { formatDate } from "~/lib/format";
import { identitiesTable } from "~/lib/db/schema";

const loadAccountData = createServerFn({ method: "GET" }).handler(async () => {
  const request = getRequest();
  const auth = await requireSession(request);
  if (!auth.ok) {
    throw redirect({ href: "/login?returnTo=%2Faccount" });
  }
  if (auth.contributor.handle === null) {
    throw redirect({ href: "/onboarding?returnTo=%2Faccount" });
  }

  const identityRows = await db
    .select({ provider: identitiesTable.provider })
    .from(identitiesTable)
    .where(eq(identitiesTable.contributorId, auth.contributor.id));

  const connectedProviders = Array.from(
    new Set(identityRows.map((row) => row.provider)),
  );
  const devices = await listDeviceTokensForContributor(auth.contributor.id);

  return {
    handle: auth.contributor.handle,
    connectedProviders,
    devices,
  };
});

export const Route = createFileRoute("/account")({
  loader: () => loadAccountData(),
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
              Location: "/login?returnTo=%2Faccount",
            },
          });
        }
        if (auth.contributor.handle === null) {
          return new Response(null, {
            status: 302,
            headers: {
              Location: "/onboarding?returnTo=%2Faccount",
            },
          });
        }
        return next();
      },
    },
  },
  component: AccountPage,
});

function formatProviderName(provider: OAuthProvider): string {
  return provider === "github" ? "GitHub" : "Google";
}

function AccountPage() {
  const { handle, connectedProviders, devices } = Route.useLoaderData();
  const router = useRouter();
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const connectedSet = new Set<OAuthProvider>(connectedProviders);
  const missingProviders = ALL_OAUTH_PROVIDERS.filter(
    (provider) => !connectedSet.has(provider),
  );

  async function onRevoke(deviceId: string) {
    setError(null);
    setRevokingId(deviceId);
    const response = await fetch(`/account/devices/${deviceId}/revoke`, {
      method: "POST",
    });
    setRevokingId(null);
    if (!response.ok) {
      setError("Failed to revoke machine.");
      return;
    }
    await router.invalidate();
  }

  async function onSignOut() {
    await fetch("/auth/logout", { method: "POST" });
    window.location.assign("/login");
  }

  return (
    <div>
      {error && <div className="notice-error">{error}</div>}

      <div className="block">
        <h1>@{handle}</h1>
        <p className="muted">Contributor account</p>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={onSignOut}
        >
          Sign out
        </button>
      </div>

      <div className="block">
        <h2>Connected providers</h2>
        <ul className="list">
          {connectedProviders.map((provider) => (
            <li key={provider} className="list-item">
              <span>{formatProviderName(provider)}</span>
              <span className="muted">Connected</span>
            </li>
          ))}
        </ul>
        {missingProviders.length > 0 && (
          <div className="button-row">
            {missingProviders.map((provider) => (
              <a
                key={provider}
                href={`/auth/${provider}?intent=link&returnTo=%2Faccount`}
                className="btn btn-secondary"
              >
                Connect {formatProviderName(provider)}
              </a>
            ))}
          </div>
        )}
      </div>

      <div className="block">
        <h2>Signed-in machines</h2>
        {devices.length === 0 ? (
          <p className="muted">
            No machines signed in. Run <code>fw login</code> to authorize a
            machine.
          </p>
        ) : (
          <ul className="list">
            {devices.map((device) => (
              <li key={device.id} className="list-item">
                <div>
                  <div>
                    <strong>{device.label}</strong>
                  </div>
                  <div className="muted">
                    Created {formatDate(device.createdAt)} · Last used{" "}
                    {device.lastUsedAt
                      ? formatDate(device.lastUsedAt)
                      : "Never"}{" "}
                    · Expires {formatDate(device.expiresAt)}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={revokingId === device.id}
                  onClick={() => onRevoke(device.id)}
                >
                  {revokingId === device.id ? "Revoking..." : "Revoke"}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
