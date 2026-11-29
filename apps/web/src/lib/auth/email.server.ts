import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { db } from "~/lib/db/index.server";
import { emailVerificationsTable } from "~/lib/db/schema";
import {
  generateEmailVerificationCode,
  sha256Hex,
  timingSafeEqual,
} from "./crypto.server";
import { normalizeEmailVerificationCode } from "./email";

export const EMAIL_VERIFICATION_TTL_MS = 15 * 60 * 1000;
export const EMAIL_VERIFICATION_RESEND_COOLDOWN_MS = 60 * 1000;
export const EMAIL_VERIFICATION_MAX_ATTEMPTS = 5;
const EMAIL_VERIFICATION_SEND_WINDOW_MS = 24 * 60 * 60 * 1000;
const EMAIL_VERIFICATION_MAX_SENDS_PER_WINDOW = 5;

const VERIFICATION_SENDER = {
  email: "noreply@frontierwatch.institute",
  name: "Frontierwatch",
};

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export interface PendingEmailVerification {
  email: string;
  expiresAt: number;
}

export async function getPendingEmailVerification(
  contributorId: string,
): Promise<PendingEmailVerification | null> {
  const rows = await db
    .select({
      email: emailVerificationsTable.email,
      expiresAt: emailVerificationsTable.expiresAt,
    })
    .from(emailVerificationsTable)
    .where(eq(emailVerificationsTable.contributorId, contributorId))
    .limit(1);

  const row = rows[0];
  if (!row || row.expiresAt <= Date.now()) {
    return null;
  }

  return {
    email: row.email,
    expiresAt: row.expiresAt,
  };
}

export type RequestEmailVerificationResult =
  | { ok: true; email: string; expiresAt: number }
  | { ok: false; reason: "rate_limited"; retryAfterSeconds: number };

export async function requestEmailVerification(options: {
  contributorId: string;
  handle: string;
  email: string;
}): Promise<RequestEmailVerificationResult> {
  const now = Date.now();
  const cooldownCutoff = now - EMAIL_VERIFICATION_RESEND_COOLDOWN_MS;
  const expiresAt = now + EMAIL_VERIFICATION_TTL_MS;
  const code = generateEmailVerificationCode();
  const codeHash = await sha256Hex(code);

  const [, , sendResult] = await env.DB.batch([
    env.DB.prepare(
      "DELETE FROM email_verifications WHERE expires_at <= ?",
    ).bind(now),
    env.DB.prepare(
      "DELETE FROM email_verification_sends WHERE sent_at <= ?",
    ).bind(now - EMAIL_VERIFICATION_SEND_WINDOW_MS),
    env.DB.prepare(
      "INSERT INTO email_verification_sends (contributor_id, sent_at) SELECT ?1, ?2 WHERE NOT EXISTS (SELECT 1 FROM email_verification_sends WHERE contributor_id = ?1 AND sent_at > ?3) AND (SELECT COUNT(*) FROM email_verification_sends WHERE contributor_id = ?1) < ?4",
    ).bind(
      options.contributorId,
      now,
      cooldownCutoff,
      EMAIL_VERIFICATION_MAX_SENDS_PER_WINDOW,
    ),
  ]);

  if (!sendResult || sendResult.meta.changes !== 1) {
    const sends = await env.DB.prepare(
      "SELECT COUNT(*) AS sends, MIN(sent_at) AS oldestSentAt, MAX(sent_at) AS newestSentAt FROM email_verification_sends WHERE contributor_id = ?",
    )
      .bind(options.contributorId)
      .first<{
        sends: number;
        oldestSentAt: number | null;
        newestSentAt: number | null;
      }>();
    const retryAt =
      !sends || sends.oldestSentAt === null || sends.newestSentAt === null
        ? now + EMAIL_VERIFICATION_RESEND_COOLDOWN_MS
        : sends.sends >= EMAIL_VERIFICATION_MAX_SENDS_PER_WINDOW
          ? sends.oldestSentAt + EMAIL_VERIFICATION_SEND_WINDOW_MS
          : sends.newestSentAt + EMAIL_VERIFICATION_RESEND_COOLDOWN_MS;
    return {
      ok: false,
      reason: "rate_limited",
      retryAfterSeconds: Math.max(1, Math.ceil((retryAt - now) / 1000)),
    };
  }

  const escapedHandle = escapeHtml(options.handle);
  const escapedEmail = escapeHtml(options.email);

  const delivery = env.EMAIL.send({
    from: VERIFICATION_SENDER,
    to: options.email,
    subject: "Verify your Frontierwatch contact email",
    text: [
      `Hi @${options.handle},`,
      "",
      "Your Frontierwatch email verification code is:",
      "",
      code,
      "",
      `Enter this code on your Frontierwatch account page to confirm ${options.email} as your public contact email. The code expires in 15 minutes.`,
      "",
      "If you did not request this change, you can ignore this email.",
    ].join("\n"),
    html: [
      `<p>Hi @${escapedHandle},</p>`,
      "<p>Your Frontierwatch email verification code is:</p>",
      `<p style="font-family: monospace; font-size: 24px; font-weight: bold; letter-spacing: 0.12em;">${code}</p>`,
      `<p>Enter this code on your Frontierwatch account page to confirm <strong>${escapedEmail}</strong> as your public contact email. The code expires in 15 minutes.</p>`,
      "<p>If you did not request this change, you can ignore this email.</p>",
    ].join(""),
  });

  await delivery.catch(async (error: unknown) => {
    await env.DB.prepare(
      "DELETE FROM email_verification_sends WHERE contributor_id = ? AND sent_at = ?",
    )
      .bind(options.contributorId, now)
      .run();
    throw error;
  });

  await env.DB.prepare(
    "INSERT INTO email_verifications (contributor_id, email, code_hash, attempts, created_at, expires_at) VALUES (?, ?, ?, 0, ?, ?) ON CONFLICT(contributor_id) DO UPDATE SET email = excluded.email, code_hash = excluded.code_hash, attempts = 0, created_at = excluded.created_at, expires_at = excluded.expires_at",
  )
    .bind(options.contributorId, options.email, codeHash, now, expiresAt)
    .run();

  return {
    ok: true,
    email: options.email,
    expiresAt,
  };
}

export type ConfirmEmailVerificationResult =
  | { ok: true; email: string }
  | { ok: false; reason: "invalid_code" }
  | { ok: false; reason: "no_pending_verification" }
  | { ok: false; reason: "expired" }
  | { ok: false; reason: "incorrect_code"; remainingAttempts: number }
  | { ok: false; reason: "too_many_attempts" };

export async function confirmEmailVerification(options: {
  contributorId: string;
  rawCode: unknown;
}): Promise<ConfirmEmailVerificationResult> {
  const code = normalizeEmailVerificationCode(options.rawCode);
  if (!code) {
    return { ok: false, reason: "invalid_code" };
  }

  const now = Date.now();
  const rows = await db
    .select({
      email: emailVerificationsTable.email,
      codeHash: emailVerificationsTable.codeHash,
      attempts: emailVerificationsTable.attempts,
      expiresAt: emailVerificationsTable.expiresAt,
    })
    .from(emailVerificationsTable)
    .where(eq(emailVerificationsTable.contributorId, options.contributorId))
    .limit(1);

  const row = rows[0];
  if (!row) {
    return { ok: false, reason: "no_pending_verification" };
  }

  if (row.expiresAt <= now) {
    await db
      .delete(emailVerificationsTable)
      .where(eq(emailVerificationsTable.contributorId, options.contributorId));
    return { ok: false, reason: "expired" };
  }

  const submittedHash = await sha256Hex(code);
  if (!timingSafeEqual(submittedHash, row.codeHash)) {
    const updated = await env.DB.prepare(
      "UPDATE email_verifications SET attempts = attempts + 1 WHERE contributor_id = ? AND code_hash = ? AND expires_at > ? RETURNING attempts",
    )
      .bind(options.contributorId, row.codeHash, now)
      .first<{ attempts: number }>();

    if (!updated) {
      return { ok: false, reason: "expired" };
    }

    if (updated.attempts >= EMAIL_VERIFICATION_MAX_ATTEMPTS) {
      await env.DB.prepare(
        "DELETE FROM email_verifications WHERE contributor_id = ? AND code_hash = ?",
      )
        .bind(options.contributorId, row.codeHash)
        .run();
      return { ok: false, reason: "too_many_attempts" };
    }

    return {
      ok: false,
      reason: "incorrect_code",
      remainingAttempts: EMAIL_VERIFICATION_MAX_ATTEMPTS - updated.attempts,
    };
  }

  const [updateResult] = await env.DB.batch([
    env.DB.prepare(
      "UPDATE contributors SET email = (SELECT email FROM email_verifications WHERE contributor_id = ? AND code_hash = ? AND expires_at > ? AND attempts < ?) WHERE id = ? AND EXISTS (SELECT 1 FROM email_verifications WHERE contributor_id = ? AND code_hash = ? AND expires_at > ? AND attempts < ?)",
    ).bind(
      options.contributorId,
      submittedHash,
      now,
      EMAIL_VERIFICATION_MAX_ATTEMPTS,
      options.contributorId,
      options.contributorId,
      submittedHash,
      now,
      EMAIL_VERIFICATION_MAX_ATTEMPTS,
    ),
    env.DB.prepare(
      "DELETE FROM email_verifications WHERE contributor_id = ? AND code_hash = ? AND expires_at > ? AND attempts < ?",
    ).bind(
      options.contributorId,
      submittedHash,
      now,
      EMAIL_VERIFICATION_MAX_ATTEMPTS,
    ),
  ]);

  if (updateResult && updateResult.meta.changes === 1) {
    return { ok: true, email: row.email };
  }

  return { ok: false, reason: "expired" };
}

export async function cancelEmailVerification(
  contributorId: string,
): Promise<void> {
  await db
    .delete(emailVerificationsTable)
    .where(eq(emailVerificationsTable.contributorId, contributorId));
}

export async function clearContributorEmail(
  contributorId: string,
): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("UPDATE contributors SET email = NULL WHERE id = ?").bind(
      contributorId,
    ),
    env.DB.prepare(
      "DELETE FROM email_verifications WHERE contributor_id = ?",
    ).bind(contributorId),
  ]);
}
