import { isOAuthProvider, type OAuthProvider } from "./providers.server";

export const SESSION_COOKIE_NAME = "fw_session";
export const OAUTH_FLOW_COOKIE_NAME = "fw_oauth_flow";
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
export const OAUTH_FLOW_TTL_SECONDS = 10 * 60;

export type OAuthIntent = "sign-in" | "link";

export interface OAuthFlowState {
  provider: OAuthProvider;
  state: string;
  codeVerifier: string;
  intent: OAuthIntent;
  returnTo: string;
}

export function isSecureRequest(request: Request): boolean {
  const url = new URL(request.url);
  if (url.protocol === "https:") {
    return true;
  }
  return request.headers.get("x-forwarded-proto") === "https";
}

export function parseCookies(request: Request): Map<string, string> {
  const header = request.headers.get("cookie");
  const cookies = new Map<string, string>();
  if (!header) {
    return cookies;
  }
  for (const part of header.split(";")) {
    const separatorIndex = part.indexOf("=");
    if (separatorIndex === -1) {
      continue;
    }
    const name = part.slice(0, separatorIndex).trim();
    const value = part.slice(separatorIndex + 1).trim();
    if (name.length > 0 && !cookies.has(name)) {
      cookies.set(name, value);
    }
  }
  return cookies;
}

interface CookieOptions {
  maxAge: number;
  secure: boolean;
}

export function serializeCookie(
  name: string,
  value: string,
  options: CookieOptions,
): string {
  const segments = [
    `${name}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${options.maxAge}`,
  ];
  if (options.secure) {
    segments.push("Secure");
  }
  return segments.join("; ");
}

export function clearCookie(name: string, secure: boolean): string {
  return serializeCookie(name, "", { maxAge: 0, secure });
}

export function sanitizeReturnTo(
  value: string | null | undefined,
  fallback = "/",
): string {
  if (!value) {
    return fallback;
  }
  if (
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\") ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    return fallback;
  }
  if (!URL.canParse(value, "https://frontierwatch.invalid")) {
    return fallback;
  }
  const parsed = new URL(value, "https://frontierwatch.invalid");
  if (parsed.origin !== "https://frontierwatch.invalid") {
    return fallback;
  }
  return `${parsed.pathname}${parsed.search}`;
}

export function isOAuthIntent(value: string): value is OAuthIntent {
  return value === "sign-in" || value === "link";
}

export function encodeOAuthFlowState(flow: OAuthFlowState): string {
  const params = new URLSearchParams({
    provider: flow.provider,
    state: flow.state,
    codeVerifier: flow.codeVerifier,
    intent: flow.intent,
    returnTo: flow.returnTo,
  });
  return encodeURIComponent(params.toString());
}

export function decodeOAuthFlowState(
  rawCookie: string | undefined,
): OAuthFlowState | null {
  if (!rawCookie) {
    return null;
  }
  if (/%[^0-9A-Fa-f]|%[0-9A-Fa-f]$/.test(rawCookie)) {
    return null;
  }
  const params = new URLSearchParams(decodeURIComponent(rawCookie));
  const provider = params.get("provider");
  const state = params.get("state");
  const codeVerifier = params.get("codeVerifier");
  const intent = params.get("intent");
  const returnTo = params.get("returnTo");

  if (!provider || !isOAuthProvider(provider)) {
    return null;
  }
  if (!state || !codeVerifier) {
    return null;
  }
  if (!intent || !isOAuthIntent(intent)) {
    return null;
  }
  return {
    provider,
    state,
    codeVerifier,
    intent,
    returnTo: sanitizeReturnTo(returnTo, intent === "link" ? "/account" : "/"),
  };
}
