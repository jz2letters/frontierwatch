import { createFileRoute } from "@tanstack/react-router";
import {
  decodeFilePath,
  headSubmissionFile,
  listSubmissionFiles,
  openSubmissionFile,
  parseSubmissionId,
  type SubmissionFileMeta,
} from "~/lib/submissions/index.server";
import { isValidPercentEncoded } from "~/lib/submissions/preview";
import {
  normalizeDirectoryPrefix,
  normalizeMediaTypeFilter,
} from "~/lib/submissions/search";

const FILE_PATH_SEGMENT_OFFSET =
  "/api/v1/submissions/:id/files/".split("/").length - 1;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

function contentDisposition(path: string): string {
  const filename = encodeURIComponent(path.split("/").at(-1) ?? path).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename*=UTF-8''${filename}`;
}

function baseFileHeaders(file: SubmissionFileMeta): Record<string, string> {
  return {
    "Content-Type": file.mediaType,
    "Content-Disposition": contentDisposition(file.path),
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "sandbox; default-src 'none'",
    "Accept-Ranges": "bytes",
    "Cache-Control": "public, max-age=31536000, immutable",
    ETag: `"${file.sha256}"`,
  };
}

function parseRecursive(raw: string | null): boolean | null {
  if (raw === null) {
    return false;
  }
  if (raw === "true") {
    return true;
  }
  if (raw === "false") {
    return false;
  }
  return null;
}

function splitFilePathSegments(url: string): string[] {
  return new URL(url).pathname.split("/").slice(FILE_PATH_SEGMENT_OFFSET);
}

async function handleListFiles(
  request: Request,
  rawId: string,
): Promise<Response> {
  const submissionId = parseSubmissionId(rawId);
  if (submissionId === null) {
    return Response.json({ error: "not_found" }, { status: 404 });
  }

  const url = new URL(request.url);
  const searchParams = url.searchParams;
  const rawPrefix = searchParams.get("prefix") ?? "";
  const prefix = normalizeDirectoryPrefix(rawPrefix);
  const recursive = parseRecursive(searchParams.get("recursive"));
  const rawLimit = searchParams.get("limit");
  const limit =
    rawLimit === null ? DEFAULT_LIMIT : parseSubmissionId(rawLimit);
  const rawMediaType = searchParams.get("mediaType");
  const mediaType =
    rawMediaType === null
      ? undefined
      : (normalizeMediaTypeFilter(rawMediaType) ?? null);
  const query = searchParams.get("q")?.trim() || undefined;
  const rawAfter = searchParams.get("after");
  const after =
    rawAfter === null || rawAfter.length === 0
      ? undefined
      : rawAfter.normalize("NFC");

  if (
    prefix === null ||
    recursive === null ||
    limit === null ||
    limit > MAX_LIMIT ||
    mediaType === null
  ) {
    return Response.json({ error: "invalid_query" }, { status: 400 });
  }

  const page = await listSubmissionFiles({
    submissionId,
    origin: url.origin,
    prefix,
    recursive,
    query,
    mediaType,
    limit,
    after,
  });
  if (!page) {
    return Response.json({ error: "not_found" }, { status: 404 });
  }

  return Response.json(page, { status: 200 });
}

export const Route = createFileRoute("/api/v1/submissions_/$id_/files/$")({
  server: {
    handlers: {
      HEAD: async ({ request, params }) => {
        const segments = splitFilePathSegments(request.url);
        if (segments.length === 0) {
          return new Response(null, { status: 405 });
        }
        if (!segments.every(isValidPercentEncoded)) {
          return new Response(null, { status: 400 });
        }
        const submissionId = parseSubmissionId(params.id);
        const path = decodeFilePath(segments);
        const file =
          submissionId === null || path === null
            ? null
            : await headSubmissionFile(submissionId, path);
        if (!file) {
          return new Response(null, { status: 404 });
        }
        return new Response(null, {
          status: 200,
          headers: {
            ...baseFileHeaders(file),
            "Content-Length": String(file.bytes),
          },
        });
      },
      GET: async ({ request, params }) => {
        const segments = splitFilePathSegments(request.url);
        if (segments.length === 0) {
          return handleListFiles(request, params.id);
        }
        if (!segments.every(isValidPercentEncoded)) {
          return Response.json({ error: "invalid_path" }, { status: 400 });
        }
        const submissionId = parseSubmissionId(params.id);
        const path = decodeFilePath(segments);
        const result =
          submissionId === null || path === null
            ? null
            : await openSubmissionFile(
                submissionId,
                path,
                request.headers.get("range"),
              );
        if (!result) {
          return Response.json({ error: "not_found" }, { status: 404 });
        }

        if (result.status === 416) {
          return new Response(null, {
            status: 416,
            headers: {
              "Accept-Ranges": "bytes",
              "Content-Range": `bytes */${result.file.bytes}`,
            },
          });
        }

        if (result.status === 206) {
          return new Response(result.body, {
            status: 206,
            headers: {
              ...baseFileHeaders(result.file),
              "Content-Length": String(result.length),
              "Content-Range": `bytes ${result.offset}-${result.end}/${result.file.bytes}`,
            },
          });
        }

        return new Response(result.body, {
          status: 200,
          headers: {
            ...baseFileHeaders(result.file),
            "Content-Length": String(result.file.bytes),
          },
        });
      },
    },
  },
});
