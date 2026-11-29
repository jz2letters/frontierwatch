import { createFileRoute } from "@tanstack/react-router";
import { requireContributor } from "~/lib/auth/index.server";

export const Route = createFileRoute("/api/v1/me")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const auth = await requireContributor(request);
        if (!auth.ok) {
          return auth.response;
        }
        return Response.json(
          {
            id: auth.contributor.id,
            handle: auth.contributor.handle,
            createdAt: auth.contributor.createdAt,
          },
          { status: 200 },
        );
      },
    },
  },
});
