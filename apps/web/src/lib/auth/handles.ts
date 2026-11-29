const HANDLE_PATTERN = /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/;

export const RESERVED_HANDLES: ReadonlySet<string> = new Set([
  "login",
  "logout",
  "account",
  "auth",
  "api",
  "onboarding",
  "device",
  "submissions",
  "contributors",
  "contribute",
  "contributing",
  "admin",
  "frontierwatch",
  "root",
  "system",
  "support",
  "security",
  "staff",
  "help",
  "about",
  "settings",
  "openai",
  "anthropic",
  "deepmind",
  "google",
  "google-deepmind",
  "meta",
  "meta-ai",
  "xai",
  "mistral",
  "cohere",
  "deepseek",
  "alibaba",
  "qwen",
  "baidu",
  "bytedance",
  "microsoft",
  "nvidia",
  "amazon",
  "apple",
  "ssi",
  "thinking-machines",
  "poolside",
  "inflection",
  "stability",
  "huggingface",
  "hugging-face",
  "allenai",
  "ai2",
  "eleuther",
  "eleutherai",
  "epoch",
  "epoch-ai",
  "metr",
  "apollo",
  "redwood",
]);

export type HandleValidationResult =
  | { ok: true; handle: string }
  | { ok: false; reason: "invalid_format" | "reserved" };

export function validateHandle(raw: string): HandleValidationResult {
  if (!HANDLE_PATTERN.test(raw)) {
    return { ok: false, reason: "invalid_format" };
  }
  if (RESERVED_HANDLES.has(raw)) {
    return { ok: false, reason: "reserved" };
  }
  return { ok: true, handle: raw };
}

export function normalizeHandleCandidate(
  raw: string | null | undefined,
): string | null {
  if (!raw) {
    return null;
  }
  const candidate = raw.trim().toLowerCase();
  const result = validateHandle(candidate);
  return result.ok ? result.handle : null;
}
