import { env } from "cloudflare:workers";

export const MAX_FEEDBACK_MESSAGE_LENGTH = 16_384;
export const MAX_FEEDBACK_CONTEXT_LENGTH = 4_096;
export const FEEDBACK_RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;
export const FEEDBACK_RATE_LIMIT_MAX_COUNT = 10;

export interface CreatedFeedback {
  id: number;
  createdAt: number;
}

export type CreateFeedbackResult =
  | { ok: true; feedback: CreatedFeedback }
  | {
      ok: false;
      status: 400;
      error: "invalid_request" | "invalid_message" | "invalid_context";
    }
  | {
      ok: false;
      status: 429;
      error: "rate_limited";
      retryAfterSeconds: number;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function createFeedback(options: {
  contributorId: string;
  deviceTokenId: string | null;
  body: unknown;
}): Promise<CreateFeedbackResult> {
  if (!isRecord(options.body)) {
    return { ok: false, status: 400, error: "invalid_request" };
  }

  const rawMessage = options.body.message;
  if (typeof rawMessage !== "string") {
    return { ok: false, status: 400, error: "invalid_message" };
  }

  const message = rawMessage.trim();
  if (message.length === 0 || message.length > MAX_FEEDBACK_MESSAGE_LENGTH) {
    return { ok: false, status: 400, error: "invalid_message" };
  }

  let serializedContext: string | null = null;
  const rawContext = options.body.context;
  if (rawContext !== undefined && rawContext !== null) {
    if (!isRecord(rawContext)) {
      return { ok: false, status: 400, error: "invalid_context" };
    }
    const encoded = JSON.stringify(rawContext);
    if (encoded.length > MAX_FEEDBACK_CONTEXT_LENGTH) {
      return { ok: false, status: 400, error: "invalid_context" };
    }
    serializedContext = encoded;
  }

  const now = Date.now();
  const windowStart = now - FEEDBACK_RATE_LIMIT_WINDOW_MS;
  const inserted = await env.DB.prepare(
    "INSERT INTO feedback (contributor_id, device_token_id, message, context, created_at) SELECT ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM feedback WHERE contributor_id = ? AND created_at > ?) < ? RETURNING id, created_at",
  )
    .bind(
      options.contributorId,
      options.deviceTokenId,
      message,
      serializedContext,
      now,
      options.contributorId,
      windowStart,
      FEEDBACK_RATE_LIMIT_MAX_COUNT,
    )
    .first<{ id: number; created_at: number }>();

  if (!inserted) {
    const oldest = await env.DB.prepare(
      "SELECT MIN(created_at) AS oldest_created_at FROM feedback WHERE contributor_id = ? AND created_at > ?",
    )
      .bind(options.contributorId, windowStart)
      .first<{ oldest_created_at: number | null }>();
    const remainingMs =
      oldest && oldest.oldest_created_at !== null
        ? Math.max(
            1000,
            oldest.oldest_created_at + FEEDBACK_RATE_LIMIT_WINDOW_MS - now,
          )
        : FEEDBACK_RATE_LIMIT_WINDOW_MS;
    return {
      ok: false,
      status: 429,
      error: "rate_limited",
      retryAfterSeconds: Math.ceil(remainingMs / 1000),
    };
  }

  return {
    ok: true,
    feedback: {
      id: inserted.id,
      createdAt: inserted.created_at,
    },
  };
}
