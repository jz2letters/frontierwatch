import { createFileRoute } from "@tanstack/react-router";
import { requireContributor } from "~/lib/auth/index.server";
import {
  MAX_PUBLISH_REQUEST_BYTES,
  listSubmissions,
  parseSubmissionId,
  publishSubmission,
} from "~/lib/submissions/index.server";
import {
  decodeRelevanceCursor,
  parseNonNegativeInt,
  parseSha256Hex,
} from "~/lib/submissions/search";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

export const Route = createFileRoute("/api/v1/submissions")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const params = new URL(request.url).searchParams;
        const rawBefore = params.get("before");
        const rawAfter = params.get("after");
        const rawCursor = params.get("cursor");
        const rawLimit = params.get("limit");
        const rawSort = params.get("sort");
        const rawReferences = params.get("references");
        const rawReferencedBy = params.get("referencedBy");
        const rawSha256 = params.get("sha256");
        const rawSince = params.get("since");
        const rawUntil = params.get("until");

        const query = params.get("q")?.trim() || undefined;
        const createdBy = params.get("createdBy")?.trim() || undefined;

        const before = parseSubmissionId(rawBefore);
        const after = parseSubmissionId(rawAfter);
        const cursorOffset =
          rawCursor === null ? null : decodeRelevanceCursor(rawCursor);
        const limit =
          rawLimit === null ? DEFAULT_LIMIT : parseSubmissionId(rawLimit);
        const references = parseSubmissionId(rawReferences);
        const referencedBy = parseSubmissionId(rawReferencedBy);
        const sha256 = parseSha256Hex(rawSha256);
        const since = parseNonNegativeInt(rawSince);
        const until = parseNonNegativeInt(rawUntil);

        const sort =
          rawSort === null
            ? query !== undefined
              ? "relevance"
              : "recent"
            : rawSort === "recent" ||
                rawSort === "relevance" ||
                rawSort === "oldest"
              ? rawSort
              : null;

        if (
          sort === null ||
          (sort === "relevance" && query === undefined) ||
          (rawBefore !== null && before === null) ||
          (rawAfter !== null && after === null) ||
          (rawCursor !== null && cursorOffset === null) ||
          (before !== null && sort !== "recent") ||
          (after !== null && sort !== "oldest") ||
          (cursorOffset !== null && sort !== "relevance") ||
          limit === null ||
          limit > MAX_LIMIT ||
          (rawReferences !== null && references === null) ||
          (rawReferencedBy !== null && referencedBy === null) ||
          (rawSha256 !== null && sha256 === null) ||
          (rawSince !== null && since === null) ||
          (rawUntil !== null && until === null)
        ) {
          return Response.json({ error: "invalid_query" }, { status: 400 });
        }

        const page = await listSubmissions({
          limit,
          sort,
          before: before ?? undefined,
          after: after ?? undefined,
          cursorOffset: cursorOffset ?? undefined,
          query,
          createdBy,
          references: references ?? undefined,
          referencedBy: referencedBy ?? undefined,
          sha256: sha256 ?? undefined,
          since: since ?? undefined,
          until: until ?? undefined,
        });
        return Response.json(page, { status: 200 });
      },
      POST: async ({ request }) => {
        const auth = await requireContributor(request);
        if (!auth.ok) {
          return auth.response;
        }

        const contentType = request.headers.get("content-type") ?? "";
        if (!contentType.includes("multipart/form-data")) {
          return Response.json(
            { error: "unsupported_content_type" },
            { status: 400 },
          );
        }

        const contentLength = Number(request.headers.get("content-length"));
        if (!Number.isSafeInteger(contentLength) || contentLength <= 0) {
          return Response.json({ error: "length_required" }, { status: 411 });
        }
        if (contentLength > MAX_PUBLISH_REQUEST_BYTES) {
          return Response.json(
            { error: "request_too_large", maxBytes: MAX_PUBLISH_REQUEST_BYTES },
            { status: 413 },
          );
        }

        const result = await publishSubmission({
          form: await request.formData(),
          contributorId: auth.contributor.id,
          origin: new URL(request.url).origin,
        });
        if (!result.ok) {
          if (result.failure.error === "quota_exceeded") {
            return Response.json(result.failure, {
              status: 429,
              headers: {
                "Retry-After": String(result.failure.retryAfterSeconds),
              },
            });
          }
          return Response.json(result.failure, { status: 400 });
        }

        return Response.json(result.submission, {
          status: 201,
          headers: { Location: `/api/v1/submissions/${result.submission.id}` },
        });
      },
    },
  },
});
