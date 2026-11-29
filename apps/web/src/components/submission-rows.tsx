import { Link } from "@tanstack/react-router";
import { formatDate } from "~/lib/format";
import type { SubmissionSummary } from "~/lib/submissions/index.server";

export function SubmissionRows({
  submissions,
}: {
  submissions: SubmissionSummary[];
}) {
  if (submissions.length === 0) {
    return <p className="muted">No submissions yet.</p>;
  }
  return (
    <ul className="rows submission-rows">
      {submissions.map((submission) => (
        <li key={submission.id}>
          <span className="muted">#{submission.id}</span>
          <span>{submission.title ?? "Untitled submission"}</span>
          <Link to="/@{$handle}" params={{ handle: submission.handle }}>
            @{submission.handle}
          </Link>
          <span className="muted">{formatDate(submission.createdAt)}</span>
        </li>
      ))}
    </ul>
  );
}
