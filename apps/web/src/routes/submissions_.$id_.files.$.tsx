import { Link, createFileRoute, notFound } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { SubmissionMarkdown } from "~/components/submission-markdown";
import { formatBytes, formatDateTime } from "~/lib/format";
import {
  decodePreviewFilePath,
  getSubmissionFileView,
  parseSubmissionId,
  type SubmissionFileView,
} from "~/lib/submissions/index.server";

const FILE_PATH_SEGMENT_OFFSET =
  "/submissions/:id/files/".split("/").length - 1;

function extractEncodedSegments(href: string): string[] {
  const queryIndex = href.indexOf("?");
  const hashIndex = href.indexOf("#");
  const end =
    queryIndex === -1
      ? hashIndex
      : hashIndex === -1
        ? queryIndex
        : Math.min(queryIndex, hashIndex);
  const rawPathname = end === -1 ? href : href.slice(0, end);
  return rawPathname.split("/").slice(FILE_PATH_SEGMENT_OFFSET);
}

const loadSubmissionFile = createServerFn({ method: "GET" })
  .validator(
    (input: { rawId: string; encodedSegments: string[] }) => input,
  )
  .handler(async ({ data }) => {
    const submissionId = parseSubmissionId(data.rawId);
    const path = decodePreviewFilePath(data.encodedSegments);
    if (submissionId === null || path === null) {
      return null;
    }
    return getSubmissionFileView(submissionId, path);
  });

export const Route = createFileRoute("/submissions_/$id_/files/$")({
  loader: async ({ params, location }) => {
    const view = await loadSubmissionFile({
      data: {
        rawId: params.id,
        encodedSegments: extractEncodedSegments(location.href),
      },
    });
    if (view === null) {
      throw notFound();
    }
    return view;
  },
  head: ({ loaderData, params }) => ({
    meta: [
      {
        title: `${loaderData?.file.path ?? "File"} · #${params.id} · Frontierwatch`,
      },
    ],
  }),
  component: SubmissionFilePage,
});

type PdfState =
  | { kind: "loading" }
  | { kind: "ready"; url: string }
  | { kind: "error" };

function PdfPreview({ src, title }: { src: string; title: string }) {
  const [state, setState] = useState<PdfState>({ kind: "loading" });

  useEffect(() => {
    let objectUrl: string | null = null;
    const controller = new AbortController();

    void fetch(src, { signal: controller.signal })
      .then((response) => (response.ok ? response.arrayBuffer() : null))
      .then(
        (buffer) => {
          if (controller.signal.aborted) {
            return;
          }
          if (buffer === null) {
            setState({ kind: "error" });
            return;
          }
          objectUrl = URL.createObjectURL(
            new Blob([buffer], { type: "application/pdf" }),
          );
          setState({ kind: "ready", url: objectUrl });
        },
        () => {
          if (!controller.signal.aborted) {
            setState({ kind: "error" });
          }
        },
      );

    return () => {
      controller.abort();
      if (objectUrl !== null) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [src]);

  switch (state.kind) {
    case "loading":
      return (
        <div className="preview-box">
          <p className="muted">Loading PDF preview…</p>
        </div>
      );
    case "error":
      return (
        <div className="preview-box">
          <p className="muted">
            Could not load PDF preview. Download the file to view it locally.
          </p>
        </div>
      );
    case "ready":
      return (
        <>
          <p className="note">
            <a href={state.url} target="_blank" rel="noopener">
              Open the PDF in a new tab
            </a>{" "}
            if the preview below is blank or shows only the first page.
          </p>
          <iframe className="preview-pdf" src={state.url} title={title} />
        </>
      );
  }
}

function FilePreviewBody({ view }: { view: SubmissionFileView }) {
  const { submission, file, files, preview } = view;

  switch (preview.kind) {
    case "empty":
      return <p className="muted">Empty file.</p>;
    case "too_large":
      return (
        <p className="muted">
          {`File is too large to preview (${formatBytes(file.bytes)}, limit ${formatBytes(preview.maxBytes)}). Download it to view locally.`}
        </p>
      );
    case "unsupported":
      return (
        <p className="muted">
          {`Preview is not available for this file (${file.mediaType}). Download it to view locally.`}
        </p>
      );
    case "markdown":
      return (
        <SubmissionMarkdown
          submissionId={submission.id}
          currentPath={file.path}
          files={files}
          content={preview.content}
        />
      );
    case "table":
      return (
        <>
          <div className="preview-table-wrap">
            <table className="preview-table">
              <thead>
                <tr>
                  {preview.headers.map((header, index) => (
                    <th key={index}>{header}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((cells, rowIndex) => (
                  <tr key={rowIndex}>
                    {cells.map((cell, cellIndex) => (
                      <td key={cellIndex}>{cell}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {preview.truncated && (
            <p className="note">
              {`Showing first ${preview.rows.length} of ${preview.totalRows} rows. Download the file for the complete table.`}
            </p>
          )}
        </>
      );
    case "text":
      return (
        <pre className="preview-code">
          <code>{preview.content}</code>
        </pre>
      );
    case "image":
      return (
        <div className="preview-media">
          <img src={preview.src} alt={file.path} />
        </div>
      );
    case "pdf":
      return <PdfPreview key={preview.src} src={preview.src} title={file.path} />;
  }
}

function SubmissionFilePage() {
  const view = Route.useLoaderData();
  const { submission, file } = view;

  return (
    <>
      <p className="crumbs">
        <Link to="/submissions">Submissions</Link> /{" "}
        <Link
          to="/submissions/$id"
          params={{ id: String(submission.id) }}
        >
          #{submission.id}
        </Link>{" "}
        / {file.path}
      </p>

      <h1>{file.path}</h1>

      <dl className="meta">
        <dt>Submission</dt>
        <dd>
          <Link
            to="/submissions/$id"
            params={{ id: String(submission.id) }}
          >
            #{submission.id}
            {submission.title ? ` · ${submission.title}` : ""}
          </Link>
        </dd>
        <dt>Contributor</dt>
        <dd>
          <Link to="/@{$handle}" params={{ handle: submission.createdBy }}>
            @{submission.createdBy}
          </Link>
          {submission.createdBySuspended && (
            <span className="muted"> suspended</span>
          )}
        </dd>
        <dt>Published</dt>
        <dd>{formatDateTime(submission.createdAt)}</dd>
        <dt>Type</dt>
        <dd>{file.mediaType}</dd>
        <dt>Size</dt>
        <dd>{formatBytes(file.bytes)}</dd>
        <dt>SHA-256</dt>
        <dd>{file.sha256}</dd>
      </dl>

      <div className="button-row">
        <a className="btn" href={file.url}>
          Download
        </a>
        <Link
          className="btn btn-secondary"
          to="/submissions/$id"
          params={{ id: String(submission.id) }}
        >
          Back to submission
        </Link>
      </div>

      <section>
        <h2>Preview</h2>
        <FilePreviewBody view={view} />
      </section>
    </>
  );
}
