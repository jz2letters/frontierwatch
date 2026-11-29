import { Link, createFileRoute, notFound } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { SubmissionMarkdown } from "~/components/submission-markdown";
import { SubmissionRows } from "~/components/submission-rows";
import { formatBytes, formatDateTime } from "~/lib/format";
import {
  getSubmissionView,
  parseSubmissionId,
} from "~/lib/submissions/index.server";

const loadSubmission = createServerFn({ method: "GET" })
  .validator((rawId: string) => rawId)
  .handler(async ({ data: rawId }) => {
    const submissionId = parseSubmissionId(rawId);
    if (submissionId === null) {
      return null;
    }
    return getSubmissionView(submissionId);
  });

export const Route = createFileRoute("/submissions_/$id")({
  loader: async ({ params }) => {
    const submission = await loadSubmission({ data: params.id });
    if (submission === null) {
      throw notFound();
    }
    return submission;
  },
  head: ({ loaderData, params }) => ({
    meta: [
      {
        title: `${loaderData?.title ?? `Submission #${params.id}`} · Frontierwatch`,
      },
    ],
  }),
  component: SubmissionDetailPage,
});

function SubmissionDetailPage() {
  const submission = Route.useLoaderData();

  return (
    <>
      <p className="crumbs">
        <Link to="/submissions">Submissions</Link> / #{submission.id}
      </p>

      <h1>{submission.title ?? "Untitled submission"}</h1>

      <dl className="meta">
        <dt>Submission</dt>
        <dd>#{submission.id}</dd>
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
      </dl>

      {submission.readme !== null && (
        <section>
          <h2>README.md</h2>
          <SubmissionMarkdown
            submissionId={submission.id}
            currentPath="README.md"
            files={submission.files}
            content={submission.readme}
          />
        </section>
      )}

      <section>
        <h2>Files</h2>
        <ul className="rows file-rows">
          {submission.files.map((file) => (
            <li key={file.path}>
              <span>
                <Link
                  to="/submissions/$id/files/$"
                  params={{ id: String(submission.id), _splat: file.path }}
                >
                  {file.path}
                </Link>
              </span>
              <span className="muted">{formatBytes(file.bytes)}</span>
              <span className="muted" title={file.sha256}>
                sha256 {file.sha256.slice(0, 8)}
              </span>
              <span>
                <a href={file.url}>download</a>
              </span>
            </li>
          ))}
        </ul>
      </section>

      {submission.references.length > 0 && (
        <section>
          <h2 className="section-heading">
            <span>References</span>
            <ExploreReferencesLink submissionId={submission.id} />
          </h2>
          <SubmissionRows submissions={submission.references} />
        </section>
      )}

      {submission.referencedBy.length > 0 && (
        <section>
          <h2 className="section-heading">
            <span>Referenced by</span>
            {submission.references.length === 0 && (
              <ExploreReferencesLink submissionId={submission.id} />
            )}
          </h2>
          <SubmissionRows submissions={submission.referencedBy} />
        </section>
      )}
    </>
  );
}

function ExploreReferencesLink({ submissionId }: { submissionId: number }) {
  return (
    <Link
      to="/submissions/$id/references"
      params={{ id: String(submissionId) }}
      className="btn btn-secondary btn-small"
    >
      Explore
    </Link>
  );
}
