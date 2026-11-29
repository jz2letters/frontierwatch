import { createFileRoute } from "@tanstack/react-router";
import { requireSession } from "~/lib/auth/index.server";
import {
  OAUTH_FLOW_COOKIE_NAME,
  OAUTH_FLOW_TTL_SECONDS,
  encodeOAuthFlowState,
  isOAuthIntent,
  isSecureRequest,
  sanitizeReturnTo,
  serializeCookie,
} from "~/lib/auth/cookies.server";
import { createPkceChallenge, randomBase64Url } from "~/lib/auth/crypto.server";
import { buildAuthorizeUrl, isOAuthProvider } from "~/lib/auth/providers.server";

export const Route = createFileRoute("/api/v1/auth/$provider")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        if (!isOAuthProvider(params.provider)) {
          return Response.json({ error: "not_found" }, { status: 404 });
        }

        const url = new URL(request.url);
        const rawIntent = url.searchParams.get("intent") ?? "sign-in";
        if (!isOAuthIntent(rawIntent)) {
          return Response.json({ error: "invalid_intent" }, { status: 400 });
        }

        const returnTo = sanitizeReturnTo(
          url.searchParams.get("returnTo"),
          rawIntent === "link" ? "/me" : "/",
        );

        if (rawIntent === "link") {
          const auth = await requireSession(request);
          if (!auth.ok) {
            if (auth.status === 401) {
              return new Response(null, {
                status: 302,
                headers: {
                  Location: `/login?returnTo=${encodeURIComponent(returnTo)}`,
                },
              });
            }
            return auth.response;
          }
          if (auth.contributor.handle === null) {
            return new Response(null, {
              status: 302,
              headers: {
                Location: `/onboarding?returnTo=${encodeURIComponent(returnTo)}`,
              },
            });
          }
        }

        const state = randomBase64Url(32);
        const codeVerifier = randomBase64Url(32);
        const codeChallenge = await createPkceChallenge(codeVerifier);
        const redirectUri = `${url.origin}/api/v1/auth/${params.provider}/callback`;

        const authorizeUrl = buildAuthorizeUrl({
          provider: params.provider,
          redirectUri,
          state,
          codeChallenge,
        });

        const flowCookieValue = encodeOAuthFlowState({
          provider: params.provider,
          state,
          codeVerifier,
          intent: rawIntent,
          returnTo,
        });

        const headers = new Headers({
          Location: authorizeUrl,
          "Set-Cookie": serializeCookie(OAUTH_FLOW_COOKIE_NAME, flowCookieValue, {
            maxAge: OAUTH_FLOW_TTL_SECONDS,
            secure: isSecureRequest(request),
          }),
        });

        return new Response(null, { status: 302, headers });
      },
    },
  },
});
