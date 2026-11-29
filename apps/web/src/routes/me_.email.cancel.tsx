import { createFileRoute } from "@tanstack/react-router";
import { cancelEmailVerification } from "~/lib/auth/email.server";
import { requireSession } from "~/lib/auth/index.server";

export const Route = createFileRoute("/me_/email/cancel")({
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
        await cancelEmailVerification(auth.contributor.id);
        return Response.json({ ok: true }, { status: 200 });
      },
    },
  },
});
