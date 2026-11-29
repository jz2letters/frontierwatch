import { env } from "cloudflare:workers";
import { desc, eq } from "drizzle-orm";
import { db } from "~/lib/db/index.server";
import {
  contributorsTable,
  deviceAuthorizationsTable,
  deviceTokensTable,
} from "~/lib/db/schema";
import {
  generateDeviceCode,
  generateDeviceToken,
  generateUserCode,
  normalizeUserCode,
  sha256Hex,
} from "./crypto.server";

export const DEVICE_AUTH_TTL_SECONDS = 10 * 60;
export const DEVICE_AUTH_POLL_INTERVAL_SECONDS = 2;
const DEVICE_AUTH_TTL_MS = DEVICE_AUTH_TTL_SECONDS * 1000;
const DEVICE_TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_LABEL_LENGTH = 100;

export type DeviceAuthorizationStatus =
  | "pending"
  | "approved"
  | "denied"
  | "consumed";

export function normalizeDeviceLabel(raw: unknown): string | null {
  if (raw === undefined || raw === null) {
    return "CLI";
  }
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return "CLI";
  }
  if (trimmed.length > MAX_LABEL_LENGTH) {
    return null;
  }
  return trimmed;
}

export interface CreatedDeviceAuthorization {
  deviceCode: string;
  userCode: string;
  verificationUrl: string;
  verificationUrlComplete: string;
  expiresIn: number;
  interval: number;
}

export async function createDeviceAuthorization(options: {
  origin: string;
  label: string;
}): Promise<CreatedDeviceAuthorization> {
  const now = Date.now();
  const expiresAt = now + DEVICE_AUTH_TTL_MS;
  const deviceCode = generateDeviceCode();
  const deviceCodeHash = await sha256Hex(deviceCode);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const userCode = generateUserCode();
    const [, insertResult] = await env.DB.batch([
      env.DB.prepare(
        "DELETE FROM device_authorizations WHERE expires_at <= ?",
      ).bind(now),
      env.DB.prepare(
        "INSERT INTO device_authorizations (device_code_hash, user_code, label, status, contributor_id, created_at, expires_at) VALUES (?, ?, ?, 'pending', NULL, ?, ?) ON CONFLICT(user_code) DO NOTHING",
      ).bind(deviceCodeHash, userCode, options.label, now, expiresAt),
    ]);

    if (insertResult && insertResult.meta.changes === 1) {
      const verificationUrl = `${options.origin}/device`;
      const verificationUrlComplete = `${verificationUrl}?code=${encodeURIComponent(userCode)}`;
      return {
        deviceCode,
        userCode,
        verificationUrl,
        verificationUrlComplete,
        expiresIn: DEVICE_AUTH_TTL_SECONDS,
        interval: DEVICE_AUTH_POLL_INTERVAL_SECONDS,
      };
    }
  }

  throw new Error("Failed to allocate unique device user code");
}

export interface PendingDevicePreview {
  userCode: string;
  label: string;
  status: DeviceAuthorizationStatus;
  expiresAt: number;
  expired: boolean;
}

export async function lookupDeviceAuthorizationByUserCode(
  rawUserCode: string,
): Promise<PendingDevicePreview | null> {
  const userCode = normalizeUserCode(rawUserCode);
  if (!userCode) {
    return null;
  }

  const rows = await db
    .select({
      userCode: deviceAuthorizationsTable.userCode,
      label: deviceAuthorizationsTable.label,
      status: deviceAuthorizationsTable.status,
      expiresAt: deviceAuthorizationsTable.expiresAt,
    })
    .from(deviceAuthorizationsTable)
    .where(eq(deviceAuthorizationsTable.userCode, userCode))
    .limit(1);

  const row = rows[0];
  if (!row) {
    return null;
  }

  return {
    userCode: row.userCode,
    label: row.label,
    status: row.status,
    expiresAt: row.expiresAt,
    expired: row.expiresAt <= Date.now(),
  };
}

export type DeviceDecision = "approve" | "deny";

export type DecideDeviceResult =
  | { ok: true; status: "approved" | "denied" }
  | { ok: false; reason: "invalid_code" | "not_found" | "expired" | "invalid_state"; currentStatus?: DeviceAuthorizationStatus };

export async function decideDeviceAuthorization(options: {
  rawUserCode: string;
  decision: DeviceDecision;
  contributorId: string;
}): Promise<DecideDeviceResult> {
  const userCode = normalizeUserCode(options.rawUserCode);
  if (!userCode) {
    return { ok: false, reason: "invalid_code" };
  }

  const nextStatus = options.decision === "approve" ? "approved" : "denied";
  const now = Date.now();

  const updateResult = await env.DB.prepare(
    "UPDATE device_authorizations SET status = ?, contributor_id = ? WHERE user_code = ? AND status = 'pending' AND expires_at > ?",
  )
    .bind(nextStatus, options.contributorId, userCode, now)
    .run();

  if (updateResult.meta.changes === 1) {
    return { ok: true, status: nextStatus };
  }

  const existing = await lookupDeviceAuthorizationByUserCode(userCode);
  if (!existing) {
    return { ok: false, reason: "not_found" };
  }
  if (existing.expired) {
    return { ok: false, reason: "expired" };
  }
  return {
    ok: false,
    reason: "invalid_state",
    currentStatus: existing.status,
  };
}

export type PollDeviceResult =
  | { status: "authorization_pending" }
  | { status: "access_denied" }
  | { status: "expired_token" }
  | { status: "forbidden"; reason: "suspended" | "missing_handle" }
  | { status: "approved"; token: string; expiresAt: number; handle: string };

export async function pollDeviceAuthorization(
  deviceCode: string,
): Promise<PollDeviceResult> {
  const now = Date.now();
  const deviceCodeHash = await sha256Hex(deviceCode);

  const rows = await db
    .select({
      deviceCodeHash: deviceAuthorizationsTable.deviceCodeHash,
      label: deviceAuthorizationsTable.label,
      status: deviceAuthorizationsTable.status,
      contributorId: deviceAuthorizationsTable.contributorId,
      expiresAt: deviceAuthorizationsTable.expiresAt,
    })
    .from(deviceAuthorizationsTable)
    .where(eq(deviceAuthorizationsTable.deviceCodeHash, deviceCodeHash))
    .limit(1);

  const row = rows[0];
  if (!row || row.expiresAt <= now || row.status === "consumed") {
    return { status: "expired_token" };
  }
  if (row.status === "pending") {
    return { status: "authorization_pending" };
  }
  if (row.status === "denied") {
    return { status: "access_denied" };
  }

  if (!row.contributorId) {
    return { status: "expired_token" };
  }

  const contributorRows = await db
    .select({
      id: contributorsTable.id,
      handle: contributorsTable.handle,
      suspended: contributorsTable.suspended,
    })
    .from(contributorsTable)
    .where(eq(contributorsTable.id, row.contributorId))
    .limit(1);

  const contributor = contributorRows[0];
  if (!contributor) {
    return { status: "expired_token" };
  }
  if (contributor.suspended) {
    return { status: "forbidden", reason: "suspended" };
  }
  if (contributor.handle === null) {
    return { status: "forbidden", reason: "missing_handle" };
  }

  const consumeResult = await env.DB.prepare(
    "UPDATE device_authorizations SET status = 'consumed' WHERE device_code_hash = ? AND status = 'approved' AND expires_at > ? AND EXISTS (SELECT 1 FROM contributors WHERE id = device_authorizations.contributor_id AND suspended = 0 AND handle IS NOT NULL)",
  )
    .bind(deviceCodeHash, now)
    .run();

  if (consumeResult.meta.changes !== 1) {
    const refreshed = await db
      .select({
        handle: contributorsTable.handle,
        suspended: contributorsTable.suspended,
      })
      .from(contributorsTable)
      .where(eq(contributorsTable.id, row.contributorId))
      .limit(1);
    const current = refreshed[0];
    if (current?.suspended) {
      return { status: "forbidden", reason: "suspended" };
    }
    if (current && current.handle === null) {
      return { status: "forbidden", reason: "missing_handle" };
    }
    return { status: "expired_token" };
  }

  const rawToken = generateDeviceToken();
  const tokenHash = await sha256Hex(rawToken);
  const tokenId = crypto.randomUUID();
  const tokenExpiresAt = now + DEVICE_TOKEN_TTL_MS;

  await db.insert(deviceTokensTable).values({
    id: tokenId,
    tokenHash,
    contributorId: contributor.id,
    label: row.label,
    createdAt: now,
    expiresAt: tokenExpiresAt,
    lastUsedAt: null,
  });

  return {
    status: "approved",
    token: rawToken,
    expiresAt: tokenExpiresAt,
    handle: contributor.handle,
  };
}

export interface DeviceTokenSummary {
  id: string;
  label: string;
  createdAt: number;
  expiresAt: number;
  lastUsedAt: number | null;
}

export async function listDeviceTokensForContributor(
  contributorId: string,
): Promise<DeviceTokenSummary[]> {
  return db
    .select({
      id: deviceTokensTable.id,
      label: deviceTokensTable.label,
      createdAt: deviceTokensTable.createdAt,
      expiresAt: deviceTokensTable.expiresAt,
      lastUsedAt: deviceTokensTable.lastUsedAt,
    })
    .from(deviceTokensTable)
    .where(eq(deviceTokensTable.contributorId, contributorId))
    .orderBy(desc(deviceTokensTable.createdAt));
}

export async function revokeDeviceTokenForContributor(options: {
  deviceTokenId: string;
  contributorId: string;
}): Promise<boolean> {
  const result = await env.DB.prepare(
    "DELETE FROM device_tokens WHERE id = ? AND contributor_id = ?",
  )
    .bind(options.deviceTokenId, options.contributorId)
    .run();

  return result.meta.changes === 1;
}

export async function revokeDeviceTokenByHash(
  tokenHash: string,
): Promise<void> {
  await db
    .delete(deviceTokensTable)
    .where(eq(deviceTokensTable.tokenHash, tokenHash));
}
