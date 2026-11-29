import { createFileRoute } from "@tanstack/react-router";
import {
  createSessionForContributor,
  findOrCreateContributorForIdentity,
  linkIdentityToContributor,
  requireSession,
} from "~/lib/auth/index.server";
import {
  OAUTH_FLOW_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  clearCookie,
  decodeOAuthFlowState,
  isSecureRequest,
  parseCookies,
  serializeCookie,
} from "~/lib/auth/cookies.server";
import { timingSafeEqual } from "~/lib/auth/crypto.server";
import { normalizeHandleCandidate } from "~/lib/auth/handles";
import {
  exchangeCodeForIdentity,
  isOAuthProvider,
} from "~/lib/auth/providers.server";

function wantsHtml(request: Request): boolean {
  const accept = request.headers.get("accept") ?? "";
  return accept.includes("text/html");
}

function errorResponse(
  request: Request,
  status: number,
  code: string,
  message: string,
  clearFlowHeader: string,
  backHref: string,
): Response {
  const headers = new Headers();
  headers.append("Set-Cookie", clearFlowHeader);
  if (wantsHtml(request)) {
    headers.set("Content-Type", "text/html; charset=utf-8");
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Frontierwatch</title></head><body><main><h1>Authentication error</h1><p>${message}</p><p><a href="${backHref}">Return</a></p></main></body></html>`;
    return new Response(html, { status, headers });
  }
  headers.set("Content-Type", "application/json");
  return new Response(JSON.stringify({ error: code }), { status, headers });
}

export const Route = createFileRoute("/api/v1/auth/$provider_/callback")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        if (!isOAuthProvider(params.provider)) {
          return Response.json({ error: "not_found" }, { status: 404 });
        }

        const secure = isSecureRequest(request);
        const clearFlowHeader = clearCookie(OAUTH_FLOW_COOKIE_NAME, secure);
        const url = new URL(request.url);
        const cookies = parseCookies(request);
        const flow = decodeOAuthFlowState(cookies.get(OAUTH_FLOW_COOKIE_NAME));
        const returnedState = url.searchParams.get("state");

        if (
          !flow ||
          flow.provider !== params.provider ||
          !returnedState ||
          !timingSafeEqual(returnedState, flow.state)
        ) {
          return errorResponse(
            request,
            400,
            "invalid_oauth_state",
            "Sign-in session expired or state did not match. Please try again.",
            clearFlowHeader,
            "/login",
          );
        }

        const providerError = url.searchParams.get("error");
        if (providerError) {
          const headers = new Headers({
            Location: flow.intent === "link" ? "/me" : "/login",
          });
          headers.append("Set-Cookie", clearFlowHeader);
          return new Response(null, { status: 302, headers });
        }

        const code = url.searchParams.get("code");
        if (!code) {
          return errorResponse(
            request,
            400,
            "missing_code",
            "Missing authorization code.",
            clearFlowHeader,
            "/login",
          );
        }

        const redirectUri = `${url.origin}/api/v1/auth/${params.provider}/callback`;
        const identity = await exchangeCodeForIdentity({
          provider: params.provider,
          code,
          redirectUri,
          codeVerifier: flow.codeVerifier,
        });

        if (flow.intent === "link") {
          const auth = await requireSession(request);
          if (!auth.ok) {
            return errorResponse(
              request,
              auth.status,
              auth.code,
              "A valid session is required to connect another provider.",
              clearFlowHeader,
              "/login",
            );
          }

          if (auth.contributor.handle === null) {
            const headers = new Headers({
              Location: `/onboarding?returnTo=${encodeURIComponent(flow.returnTo)}`,
            });
            headers.append("Set-Cookie", clearFlowHeader);
            return new Response(null, { status: 302, headers });
          }

          const linkResult = await linkIdentityToContributor({
            provider: params.provider,
            providerUserId: identity.providerUserId,
            contributorId: auth.contributor.id,
          });

          if (!linkResult.ok) {
            return errorResponse(
              request,
              409,
              "identity_already_linked",
              "That provider account is already connected to another contributor.",
              clearFlowHeader,
              "/me",
            );
          }

          const headers = new Headers({ Location: flow.returnTo });
          headers.append("Set-Cookie", clearFlowHeader);
          return new Response(null, { status: 302, headers });
        }

        const contributor = await findOrCreateContributorForIdentity(
          params.provider,
          identity.providerUserId,
        );

        if (contributor.suspended) {
          return errorResponse(
            request,
            403,
            "suspended",
            "This contributor account is suspended.",
            clearFlowHeader,
            "/login",
          );
        }

        const sessionToken = await createSessionForContributor(contributor.id);
        const headers = new Headers();
        headers.append("Set-Cookie", clearFlowHeader);
        headers.append(
          "Set-Cookie",
          serializeCookie(SESSION_COOKIE_NAME, sessionToken, {
            maxAge: SESSION_TTL_SECONDS,
            secure,
          }),
        );

        if (contributor.handle === null) {
          const onboardingParams = new URLSearchParams();
          if (flow.returnTo !== "/") {
            onboardingParams.set("returnTo", flow.returnTo);
          }
          if (params.provider === "github") {
            const suggested = normalizeHandleCandidate(identity.suggestedHandle);
            if (suggested) {
              onboardingParams.set("suggested", suggested);
            }
          }
          const query = onboardingParams.toString();
          headers.set("Location", query ? `/onboarding?${query}` : "/onboarding");
          return new Response(null, { status: 302, headers });
        }

        headers.set("Location", flow.returnTo);
        return new Response(null, { status: 302, headers });
      },
    },
  },
});
