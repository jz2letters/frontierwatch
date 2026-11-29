import { createFileRoute } from "@tanstack/react-router";
import { revokeDeviceTokenForContributor } from "~/lib/auth/device.server";
import { requireSession } from "~/lib/auth/index.server";

export const Route = createFileRoute("/account_/devices/$id/revoke")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const auth = await requireSession(request);
        if (!auth.ok) {
          return auth.response;
        }
        if (auth.contributor.handle === null) {
          return Response.json({ error: "missing_handle" }, { status: 403 });
        }
        const revoked = await revokeDeviceTokenForContributor({
          deviceTokenId: params.id,
          contributorId: auth.contributor.id,
        });
        if (!revoked) {
          return Response.json({ error: "not_found" }, { status: 404 });
        }
        return Response.json({ ok: true }, { status: 200 });
      },
    },
  },
});
