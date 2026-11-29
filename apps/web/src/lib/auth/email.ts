export const MAX_EMAIL_LENGTH = 254;
export const EMAIL_VERIFICATION_CODE_LENGTH = 6;
const MAX_EMAIL_LOCAL_LENGTH = 64;

const EMAIL_PATTERN =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

export type EmailValidationResult =
  | { ok: true; email: string | null }
  | { ok: false; reason: "invalid_email" | "email_too_long" };

export function normalizeEmailText(value: string): string {
  return value.trim();
}

export function validateEmail(raw: unknown): EmailValidationResult {
  if (raw === null) {
    return { ok: true, email: null };
  }
  if (typeof raw !== "string") {
    return { ok: false, reason: "invalid_email" };
  }
  const normalized = normalizeEmailText(raw);
  if (normalized.length === 0) {
    return { ok: true, email: null };
  }
  if (normalized.length > MAX_EMAIL_LENGTH) {
    return { ok: false, reason: "email_too_long" };
  }
  const atIndex = normalized.indexOf("@");
  if (
    atIndex <= 0 ||
    atIndex > MAX_EMAIL_LOCAL_LENGTH ||
    !EMAIL_PATTERN.test(normalized)
  ) {
    return { ok: false, reason: "invalid_email" };
  }
  return { ok: true, email: normalized };
}

export function normalizeEmailVerificationCode(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const compact = raw.trim().replaceAll(/[\s-]+/g, "");
  if (!/^\d{6}$/.test(compact)) {
    return null;
  }
  return compact;
}
