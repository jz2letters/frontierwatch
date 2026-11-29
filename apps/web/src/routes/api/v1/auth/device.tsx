import { createFileRoute } from "@tanstack/react-router";
import {
  createDeviceAuthorization,
  normalizeDeviceLabel,
} from "~/lib/auth/device.server";
import { parseJson } from "~/lib/json";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export const Route = createFileRoute("/api/v1/auth/device")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        let rawLabel: unknown = undefined;
        const contentType = request.headers.get("content-type") ?? "";
        if (contentType.includes("application/json")) {
          const body: unknown = parseJson(await request.text());
          if (!isRecord(body)) {
            return Response.json({ error: "invalid_request" }, { status: 400 });
          }
          rawLabel = body.label;
        }

        const label = normalizeDeviceLabel(rawLabel);
        if (label === null) {
          return Response.json({ error: "invalid_label" }, { status: 400 });
        }

        const origin = new URL(request.url).origin;
        const created = await createDeviceAuthorization({ origin, label });
        return Response.json(created, { status: 200 });
      },
    },
  },
});
