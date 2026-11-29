import { Link } from "@tanstack/react-router";
import { formatDate } from "~/lib/format";

export interface SubmissionRowItem {
  id: number;
  title: string | null;
  createdBy: string;
  createdAt: number;
  snippet?: string | null;
}

function SubmissionSnippet({ snippet }: { snippet: string }) {
  return (
    <span className="snippet muted">
      {snippet
        .split(/\[\[(.*?)\]\]/)
        .map((part, index) =>
          index % 2 === 1 ? <mark key={index}>{part}</mark> : part,
        )}
    </span>
  );
}

export function SubmissionRows({
  submissions,
}: {
  submissions: SubmissionRowItem[];
}) {
  if (submissions.length === 0) {
    return <p className="muted">No submissions yet.</p>;
  }
  return (
    <ul className="rows submission-rows">
      {submissions.map((submission) => (
        <li key={submission.id}>
          <span className="muted">#{submission.id}</span>
          <span>
            <Link to="/submissions/$id" params={{ id: String(submission.id) }}>
              {submission.title ?? "Untitled submission"}
            </Link>
            {submission.snippet && (
              <SubmissionSnippet snippet={submission.snippet} />
            )}
          </span>
          <Link to="/@{$handle}" params={{ handle: submission.createdBy }}>
            @{submission.createdBy}
          </Link>
          <span className="muted">{formatDate(submission.createdAt)}</span>
        </li>
      ))}
    </ul>
  );
}
