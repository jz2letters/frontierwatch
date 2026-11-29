import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { db } from "~/lib/db/index.server";
import {
  contributorsTable,
  deviceTokensTable,
  identitiesTable,
  sessionsTable,
} from "~/lib/db/schema";
import {
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  parseCookies,
} from "./cookies.server";
import { generateSessionToken, sha256Hex } from "./crypto.server";
import type { OAuthProvider } from "./providers.server";

const LAST_USED_UPDATE_INTERVAL_MS = 60 * 60 * 1000;
const SESSION_TTL_MS = SESSION_TTL_SECONDS * 1000;

export interface AuthenticatedContributor {
  id: string;
  handle: string;
  suspended: false;
  createdAt: number;
}

export interface SessionContributor {
  id: string;
  handle: string | null;
  suspended: false;
  createdAt: number;
}

export type AuthFailureCode =
  | "unauthenticated"
  | "invalid_credential"
  | "suspended"
  | "missing_handle"
  | "device_token_forbidden"
  | "cross_site_forbidden";

export interface AuthFailure {
  ok: false;
  status: 401 | 403;
  code: AuthFailureCode;
  response: Response;
}

export type RequireContributorResult =
  | {
      ok: true;
      method: "bearer";
      deviceTokenId: string;
      contributor: AuthenticatedContributor;
    }
  | {
      ok: true;
      method: "session";
      sessionTokenHash: string;
      contributor: AuthenticatedContributor;
    }
  | AuthFailure;

export type RequireSessionResult =
  | {
      ok: true;
      method: "session";
      sessionTokenHash: string;
      contributor: SessionContributor;
    }
  | AuthFailure;

export type RequireDeviceTokenResult =
  | {
      ok: true;
      deviceTokenId: string;
      tokenHash: string;
      contributorId: string;
    }
  | AuthFailure;

function fail(status: 401 | 403, code: AuthFailureCode): AuthFailure {
  return {
    ok: false,
    status,
    code,
    response: Response.json({ error: code }, { status }),
  };
}

function parseBearerToken(authorization: string): string | null {
  const match = /^[Bb]earer (\S+)$/.exec(authorization);
  if (!match) {
    return null;
  }
  return match[1] ?? null;
}

export function isSameOriginMutation(request: Request): boolean {
  if (request.method === "GET" || request.method === "HEAD") {
    return true;
  }
  const origin = request.headers.get("origin");
  if (!origin) {
    return false;
  }
  return origin === new URL(request.url).origin;
}

async function lookupDeviceToken(rawToken: string) {
  const tokenHash = await sha256Hex(rawToken);
  const rows = await db
    .select({
      deviceTokenId: deviceTokensTable.id,
      tokenHash: deviceTokensTable.tokenHash,
      expiresAt: deviceTokensTable.expiresAt,
      lastUsedAt: deviceTokensTable.lastUsedAt,
      contributorId: contributorsTable.id,
      handle: contributorsTable.handle,
      suspended: contributorsTable.suspended,
      createdAt: contributorsTable.createdAt,
    })
    .from(deviceTokensTable)
    .innerJoin(
      contributorsTable,
      eq(deviceTokensTable.contributorId, contributorsTable.id),
    )
    .where(eq(deviceTokensTable.tokenHash, tokenHash))
    .limit(1);

  return rows[0] ?? null;
}

async function lookupSession(rawSessionToken: string) {
  const tokenHash = await sha256Hex(rawSessionToken);
  const rows = await db
    .select({
      tokenHash: sessionsTable.tokenHash,
      expiresAt: sessionsTable.expiresAt,
      contributorId: contributorsTable.id,
      handle: contributorsTable.handle,
      suspended: contributorsTable.suspended,
      createdAt: contributorsTable.createdAt,
    })
    .from(sessionsTable)
    .innerJoin(
      contributorsTable,
      eq(sessionsTable.contributorId, contributorsTable.id),
    )
    .where(eq(sessionsTable.tokenHash, tokenHash))
    .limit(1);

  return rows[0] ?? null;
}

export async function requireContributor(
  request: Request,
): Promise<RequireContributorResult> {
  const now = Date.now();
  const authorization = request.headers.get("authorization");

  if (authorization !== null) {
    const rawToken = parseBearerToken(authorization);
    if (!rawToken) {
      return fail(401, "invalid_credential");
    }
    const row = await lookupDeviceToken(rawToken);
    if (!row || row.expiresAt <= now) {
      return fail(401, "invalid_credential");
    }
    if (row.suspended) {
      return fail(403, "suspended");
    }
    if (row.handle === null) {
      return fail(403, "missing_handle");
    }
    if (
      row.lastUsedAt === null ||
      now - row.lastUsedAt >= LAST_USED_UPDATE_INTERVAL_MS
    ) {
      await db
        .update(deviceTokensTable)
        .set({ lastUsedAt: now })
        .where(eq(deviceTokensTable.id, row.deviceTokenId));
    }
    return {
      ok: true,
      method: "bearer",
      deviceTokenId: row.deviceTokenId,
      contributor: {
        id: row.contributorId,
        handle: row.handle,
        suspended: false,
        createdAt: row.createdAt,
      },
    };
  }

  const sessionToken = parseCookies(request).get(SESSION_COOKIE_NAME);
  if (!sessionToken) {
    return fail(401, "unauthenticated");
  }

  const row = await lookupSession(sessionToken);
  if (!row || row.expiresAt <= now) {
    return fail(401, "invalid_credential");
  }

  if (!isSameOriginMutation(request)) {
    return fail(403, "cross_site_forbidden");
  }

  if (row.suspended) {
    return fail(403, "suspended");
  }

  if (row.handle === null) {
    return fail(403, "missing_handle");
  }

  return {
    ok: true,
    method: "session",
    sessionTokenHash: row.tokenHash,
    contributor: {
      id: row.contributorId,
      handle: row.handle,
      suspended: false,
      createdAt: row.createdAt,
    },
  };
}

export async function requireSession(
  request: Request,
): Promise<RequireSessionResult> {
  const now = Date.now();
  const authorization = request.headers.get("authorization");

  if (authorization !== null) {
    const rawToken = parseBearerToken(authorization);
    if (!rawToken) {
      return fail(401, "invalid_credential");
    }
    const row = await lookupDeviceToken(rawToken);
    if (!row || row.expiresAt <= now) {
      return fail(401, "invalid_credential");
    }
    return fail(403, "device_token_forbidden");
  }

  const sessionToken = parseCookies(request).get(SESSION_COOKIE_NAME);
  if (!sessionToken) {
    return fail(401, "unauthenticated");
  }

  const row = await lookupSession(sessionToken);
  if (!row || row.expiresAt <= now) {
    return fail(401, "invalid_credential");
  }

  if (!isSameOriginMutation(request)) {
    return fail(403, "cross_site_forbidden");
  }

  if (row.suspended) {
    return fail(403, "suspended");
  }

  return {
    ok: true,
    method: "session",
    sessionTokenHash: row.tokenHash,
    contributor: {
      id: row.contributorId,
      handle: row.handle,
      suspended: false,
      createdAt: row.createdAt,
    },
  };
}

export async function requireDeviceToken(
  request: Request,
): Promise<RequireDeviceTokenResult> {
  const now = Date.now();
  const authorization = request.headers.get("authorization");
  if (!authorization) {
    return fail(401, "unauthenticated");
  }
  const rawToken = parseBearerToken(authorization);
  if (!rawToken) {
    return fail(401, "invalid_credential");
  }
  const row = await lookupDeviceToken(rawToken);
  if (!row || row.expiresAt <= now) {
    return fail(401, "invalid_credential");
  }
  if (row.suspended) {
    return fail(403, "suspended");
  }
  return {
    ok: true,
    deviceTokenId: row.deviceTokenId,
    tokenHash: row.tokenHash,
    contributorId: row.contributorId,
  };
}

export async function createSessionForContributor(
  contributorId: string,
): Promise<string> {
  const now = Date.now();
  const rawToken = generateSessionToken();
  const tokenHash = await sha256Hex(rawToken);
  const expiresAt = now + SESSION_TTL_MS;

  await env.DB.batch([
    env.DB.prepare(
      "DELETE FROM sessions WHERE contributor_id = ? AND expires_at <= ?",
    ).bind(contributorId, now),
    env.DB.prepare(
      "INSERT INTO sessions (token_hash, contributor_id, expires_at) VALUES (?, ?, ?)",
    ).bind(tokenHash, contributorId, expiresAt),
  ]);

  return rawToken;
}

export async function deleteSessionByCookie(
  rawSessionToken: string,
): Promise<void> {
  const tokenHash = await sha256Hex(rawSessionToken);
  await db.delete(sessionsTable).where(eq(sessionsTable.tokenHash, tokenHash));
}

export interface ContributorRecord {
  id: string;
  handle: string | null;
  suspended: boolean;
  createdAt: number;
}

async function findContributorByIdentity(
  provider: OAuthProvider,
  providerUserId: string,
): Promise<ContributorRecord | null> {
  const rows = await db
    .select({
      id: contributorsTable.id,
      handle: contributorsTable.handle,
      suspended: contributorsTable.suspended,
      createdAt: contributorsTable.createdAt,
    })
    .from(identitiesTable)
    .innerJoin(
      contributorsTable,
      eq(identitiesTable.contributorId, contributorsTable.id),
    )
    .where(
      and(
        eq(identitiesTable.provider, provider),
        eq(identitiesTable.providerUserId, providerUserId),
      ),
    )
    .limit(1);

  return rows[0] ?? null;
}

export async function findOrCreateContributorForIdentity(
  provider: OAuthProvider,
  providerUserId: string,
): Promise<ContributorRecord> {
  const existing = await findContributorByIdentity(provider, providerUserId);
  if (existing) {
    return existing;
  }

  const newContributorId = crypto.randomUUID();
  const now = Date.now();

  const [insertContributorResult] = await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO contributors (id, handle, suspended, created_at) SELECT ?, NULL, 0, ? WHERE NOT EXISTS (SELECT 1 FROM identities WHERE provider = ? AND provider_user_id = ?)",
    ).bind(newContributorId, now, provider, providerUserId),
    env.DB.prepare(
      "INSERT INTO identities (provider, provider_user_id, contributor_id) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM contributors WHERE id = ?)",
    ).bind(provider, providerUserId, newContributorId, newContributorId),
  ]);

  if (insertContributorResult && insertContributorResult.meta.changes === 1) {
    return {
      id: newContributorId,
      handle: null,
      suspended: false,
      createdAt: now,
    };
  }

  const winner = await findContributorByIdentity(provider, providerUserId);
  if (!winner) {
    throw new Error("Failed to resolve contributor identity after concurrent sign-in");
  }
  return winner;
}

export type LinkIdentityResult =
  | { ok: true }
  | { ok: false; reason: "already_linked_to_another" };

export async function linkIdentityToContributor(options: {
  provider: OAuthProvider;
  providerUserId: string;
  contributorId: string;
}): Promise<LinkIdentityResult> {
  const insertResult = await env.DB.prepare(
    "INSERT INTO identities (provider, provider_user_id, contributor_id) VALUES (?, ?, ?) ON CONFLICT(provider, provider_user_id) DO NOTHING",
  )
    .bind(options.provider, options.providerUserId, options.contributorId)
    .run();

  if (insertResult.meta.changes === 1) {
    return { ok: true };
  }

  const existing = await db
    .select({ contributorId: identitiesTable.contributorId })
    .from(identitiesTable)
    .where(
      and(
        eq(identitiesTable.provider, options.provider),
        eq(identitiesTable.providerUserId, options.providerUserId),
      ),
    )
    .limit(1);

  if (existing[0]?.contributorId === options.contributorId) {
    return { ok: true };
  }

  return { ok: false, reason: "already_linked_to_another" };
}
