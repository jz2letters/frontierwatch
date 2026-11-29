import { createFileRoute } from "@tanstack/react-router";
import {
  deleteSessionByCookie,
  isSameOriginMutation,
} from "~/lib/auth/index.server";
import {
  SESSION_COOKIE_NAME,
  clearCookie,
  isSecureRequest,
  parseCookies,
} from "~/lib/auth/cookies.server";

export const Route = createFileRoute("/api/v1/auth/logout")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const sessionToken = parseCookies(request).get(SESSION_COOKIE_NAME);
        if (sessionToken) {
          if (!isSameOriginMutation(request)) {
            return Response.json(
              { error: "cross_site_forbidden" },
              { status: 403 },
            );
          }
          await deleteSessionByCookie(sessionToken);
        }

        const secure = isSecureRequest(request);
        const headers = new Headers({
          "Set-Cookie": clearCookie(SESSION_COOKIE_NAME, secure),
        });

        const contentType = request.headers.get("content-type") ?? "";
        const accept = request.headers.get("accept") ?? "";
        if (
          contentType.includes("application/x-www-form-urlencoded") &&
          accept.includes("text/html")
        ) {
          headers.set("Location", "/login");
          return new Response(null, { status: 303, headers });
        }

        headers.set("Content-Type", "application/json");
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers,
        });
      },
    },
  },
});
