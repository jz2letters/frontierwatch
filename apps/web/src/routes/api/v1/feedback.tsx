import { createFileRoute } from "@tanstack/react-router";
import { requireContributor } from "~/lib/auth/index.server";
import { createFeedback } from "~/lib/feedback/index.server";
import { parseJson } from "~/lib/json";

export const Route = createFileRoute("/api/v1/feedback")({
  server: {
    handlers: {
      GET: () =>
        Response.json(
          { error: "method_not_allowed" },
          { status: 405, headers: { Allow: "POST" } },
        ),
      POST: async ({ request }) => {
        const auth = await requireContributor(request);
        if (!auth.ok) {
          return auth.response;
        }

        const contentType = request.headers.get("content-type") ?? "";
        if (!contentType.includes("application/json")) {
          return Response.json(
            { error: "unsupported_content_type" },
            { status: 400 },
          );
        }

        const body: unknown = parseJson(await request.text());
        const result = await createFeedback({
          contributorId: auth.contributor.id,
          deviceTokenId:
            auth.method === "bearer" ? auth.deviceTokenId : null,
          body,
        });

        if (!result.ok) {
          if (result.status === 429) {
            return Response.json(
              {
                error: result.error,
                retryAfterSeconds: result.retryAfterSeconds,
              },
              {
                status: 429,
                headers: {
                  "Retry-After": String(result.retryAfterSeconds),
                },
              },
            );
          }
          return Response.json(
            { error: result.error },
            { status: result.status },
          );
        }

        return Response.json(result.feedback, { status: 201 });
      },
    },
  },
});
