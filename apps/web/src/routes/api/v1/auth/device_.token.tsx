import { createFileRoute } from "@tanstack/react-router";
import { pollDeviceAuthorization } from "~/lib/auth/device.server";
import { parseJson } from "~/lib/json";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export const Route = createFileRoute("/api/v1/auth/device_/token")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const body: unknown = parseJson(await request.text());
        if (
          !isRecord(body) ||
          typeof body.deviceCode !== "string" ||
          body.deviceCode.length === 0
        ) {
          return Response.json({ error: "invalid_request" }, { status: 400 });
        }

        const result = await pollDeviceAuthorization(body.deviceCode);
        if (result.status === "forbidden") {
          return Response.json({ error: result.reason }, { status: 403 });
        }
        return Response.json(result, { status: 200 });
      },
    },
  },
});
