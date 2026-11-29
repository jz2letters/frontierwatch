import { createFileRoute } from "@tanstack/react-router";
import { revokeDeviceTokenByHash } from "~/lib/auth/device.server";
import { requireDeviceToken } from "~/lib/auth/index.server";

export const Route = createFileRoute("/api/v1/auth/device_/logout")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await requireDeviceToken(request);
        if (!auth.ok) {
          return auth.response;
        }
        await revokeDeviceTokenByHash(auth.tokenHash);
        return Response.json({ ok: true }, { status: 200 });
      },
    },
  },
});
