import { createFileRoute } from "@tanstack/react-router";
import { confirmEmailVerification } from "~/lib/auth/email.server";
import { requireSession } from "~/lib/auth/index.server";
import { parseJson } from "~/lib/json";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export const Route = createFileRoute("/me_/email/verify")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await requireSession(request);
        if (!auth.ok) {
          return auth.response;
        }
        if (auth.contributor.handle === null) {
          return Response.json({ error: "missing_handle" }, { status: 403 });
        }

        const contentType = request.headers.get("content-type") ?? "";
        let rawCode: unknown = undefined;

        if (contentType.includes("application/json")) {
          const body: unknown = parseJson(await request.text());
          if (!isRecord(body)) {
            return Response.json({ error: "invalid_request" }, { status: 400 });
          }
          rawCode = body.code;
        } else if (contentType.includes("application/x-www-form-urlencoded")) {
          const params = new URLSearchParams(await request.text());
          rawCode = params.get("code");
        } else {
          return Response.json(
            { error: "unsupported_content_type" },
            { status: 400 },
          );
        }

        const result = await confirmEmailVerification({
          contributorId: auth.contributor.id,
          rawCode,
        });

        if (result.ok) {
          return Response.json({ email: result.email }, { status: 200 });
        }

        if (result.reason === "invalid_code") {
          return Response.json({ error: "invalid_code" }, { status: 400 });
        }
        if (result.reason === "no_pending_verification") {
          return Response.json(
            { error: "no_pending_verification" },
            { status: 404 },
          );
        }
        if (result.reason === "expired") {
          return Response.json(
            { error: "verification_expired" },
            { status: 410 },
          );
        }
        if (result.reason === "too_many_attempts") {
          return Response.json(
            { error: "too_many_attempts" },
            { status: 429 },
          );
        }
        return Response.json(
          {
            error: "incorrect_code",
            remainingAttempts: result.remainingAttempts,
          },
          { status: 400 },
        );
      },
    },
  },
});
