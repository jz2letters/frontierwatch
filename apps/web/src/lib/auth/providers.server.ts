import { env } from "cloudflare:workers";
import {
  ALL_OAUTH_PROVIDERS,
  isOAuthProvider,
  type OAuthProvider,
} from "./providers";

export { ALL_OAUTH_PROVIDERS, isOAuthProvider, type OAuthProvider };

interface ProviderConfig {
  clientId: string;
  clientSecret: string;
  authorizeUrl: string;
  tokenUrl: string;
  userUrl: string;
}

function getProviderConfig(provider: OAuthProvider): ProviderConfig {
  if (provider === "github") {
    const clientId = env.GITHUB_CLIENT_ID;
    const clientSecret = env.GITHUB_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
      throw new Error("GitHub OAuth credentials are not configured");
    }
    return {
      clientId,
      clientSecret,
      authorizeUrl: env.GITHUB_AUTHORIZE_URL ?? "https://github.com/login/oauth/authorize",
      tokenUrl: env.GITHUB_TOKEN_URL ?? "https://github.com/login/oauth/access_token",
      userUrl: env.GITHUB_USER_URL ?? "https://api.github.com/user",
    };
  }

  const clientId = env.GOOGLE_CLIENT_ID;
  const clientSecret = env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error("Google OAuth credentials are not configured");
  }
  return {
    clientId,
    clientSecret,
    authorizeUrl: env.GOOGLE_AUTHORIZE_URL ?? "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: env.GOOGLE_TOKEN_URL ?? "https://oauth2.googleapis.com/token",
    userUrl: env.GOOGLE_USERINFO_URL ?? "https://openidconnect.googleapis.com/v1/userinfo",
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function buildAuthorizeUrl(options: {
  provider: OAuthProvider;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}): string {
  const config = getProviderConfig(options.provider);
  const url = new URL(config.authorizeUrl);
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", options.redirectUri);
  url.searchParams.set("state", options.state);
  url.searchParams.set("code_challenge", options.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");

  if (options.provider === "google") {
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", "openid");
  }

  return url.toString();
}

export interface ProviderIdentity {
  providerUserId: string;
  suggestedHandle: string | null;
}

export async function exchangeCodeForIdentity(options: {
  provider: OAuthProvider;
  code: string;
  redirectUri: string;
  codeVerifier: string;
}): Promise<ProviderIdentity> {
  const config = getProviderConfig(options.provider);
  const body = new URLSearchParams({
    client_id: config.clientId,
    client_secret: config.clientSecret,
    code: options.code,
    redirect_uri: options.redirectUri,
    code_verifier: options.codeVerifier,
  });

  if (options.provider === "google") {
    body.set("grant_type", "authorization_code");
  }

  const tokenResponse = await fetch(config.tokenUrl, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: body.toString(),
  });

  if (!tokenResponse.ok) {
    throw new Error(
      `OAuth token exchange failed for ${options.provider} with status ${tokenResponse.status}`,
    );
  }

  const tokenPayload: unknown = await tokenResponse.json();
  if (
    !isRecord(tokenPayload) ||
    typeof tokenPayload.access_token !== "string" ||
    tokenPayload.access_token.length === 0
  ) {
    throw new Error(`OAuth token response missing access_token for ${options.provider}`);
  }

  const accessToken = tokenPayload.access_token;

  const userHeaders: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    Accept:
      options.provider === "github"
        ? "application/vnd.github+json"
        : "application/json",
  };
  if (options.provider === "github") {
    userHeaders["User-Agent"] = "Frontierwatch";
  }

  const userResponse = await fetch(config.userUrl, {
    headers: userHeaders,
  });

  if (!userResponse.ok) {
    throw new Error(
      `OAuth profile fetch failed for ${options.provider} with status ${userResponse.status}`,
    );
  }

  const profilePayload: unknown = await userResponse.json();
  if (!isRecord(profilePayload)) {
    throw new Error(`Invalid OAuth profile payload for ${options.provider}`);
  }

  if (options.provider === "github") {
    if (
      typeof profilePayload.id !== "number" ||
      !Number.isInteger(profilePayload.id)
    ) {
      throw new Error("GitHub user response missing numeric id");
    }
    const login =
      typeof profilePayload.login === "string" ? profilePayload.login : null;
    return {
      providerUserId: String(profilePayload.id),
      suggestedHandle: login,
    };
  }

  if (
    typeof profilePayload.sub !== "string" ||
    profilePayload.sub.length === 0
  ) {
    throw new Error("Google userinfo response missing sub");
  }

  return {
    providerUserId: profilePayload.sub,
    suggestedHandle: null,
  };
}
