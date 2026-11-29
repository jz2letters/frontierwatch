import { createFileRoute } from "@tanstack/react-router";
import {
  getSubmissionDetail,
  parseSubmissionId,
} from "~/lib/submissions/index.server";

export const Route = createFileRoute("/api/v1/submissions_/$id")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const url = new URL(request.url);
        const include = url.searchParams.get("include");
        if (include !== null && include !== "readme") {
          return Response.json({ error: "invalid_query" }, { status: 400 });
        }

        const submissionId = parseSubmissionId(params.id);
        const submission =
          submissionId === null
            ? null
            : await getSubmissionDetail(submissionId, url.origin, {
                includeReadme: include === "readme",
              });
        if (!submission) {
          return Response.json({ error: "not_found" }, { status: 404 });
        }
        return Response.json(submission, { status: 200 });
      },
    },
  },
});
