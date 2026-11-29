import { createFileRoute } from "@tanstack/react-router";
import {
  getSubmissionReferences,
  parseSubmissionId,
  type HeritageDirection,
} from "~/lib/submissions/index.server";

const DEFAULT_DEPTH = 2;
const MAX_DEPTH = 50;
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 200;

function parseDirection(raw: string | null): HeritageDirection | null {
  if (raw === null) {
    return "both";
  }
  if (raw === "both" || raw === "outgoing" || raw === "incoming") {
    return raw;
  }
  return null;
}

function parseDepth(raw: string | null): number | "all" | null {
  if (raw === null) {
    return DEFAULT_DEPTH;
  }
  if (raw === "all") {
    return "all";
  }
  const parsed = parseSubmissionId(raw);
  if (parsed === null || parsed > MAX_DEPTH) {
    return null;
  }
  return parsed;
}

function parseBooleanFlag(raw: string | null, fallback: boolean): boolean | null {
  if (raw === null) {
    return fallback;
  }
  if (raw === "true") {
    return true;
  }
  if (raw === "false") {
    return false;
  }
  return null;
}

export const Route = createFileRoute("/api/v1/submissions_/$id_/references")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const submissionId = parseSubmissionId(params.id);
        if (submissionId === null) {
          return Response.json({ error: "not_found" }, { status: 404 });
        }

        const searchParams = new URL(request.url).searchParams;
        const direction = parseDirection(searchParams.get("direction"));
        const depth = parseDepth(searchParams.get("depth"));
        const includeAncestorCitations = parseBooleanFlag(
          searchParams.get("includeAncestorCitations"),
          false,
        );
        const rawLimit = searchParams.get("limit");
        const limit =
          rawLimit === null ? DEFAULT_LIMIT : parseSubmissionId(rawLimit);

        if (
          direction === null ||
          depth === null ||
          includeAncestorCitations === null ||
          limit === null ||
          limit > MAX_LIMIT
        ) {
          return Response.json({ error: "invalid_query" }, { status: 400 });
        }

        const graph = await getSubmissionReferences({
          submissionId,
          direction,
          depth,
          includeAncestorCitations,
          limit,
        });
        if (!graph) {
          return Response.json({ error: "not_found" }, { status: 404 });
        }

        return Response.json(graph, { status: 200 });
      },
    },
  },
});
