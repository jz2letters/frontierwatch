import { Link, createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { asc, count, eq, isNotNull } from "drizzle-orm";
import { db } from "~/lib/db/index.server";
import { contributorsTable, submissionsTable } from "~/lib/db/schema";
import { formatDate } from "~/lib/format";

const loadContributors = createServerFn({ method: "GET" }).handler(async () => {
  const rows = await db
    .select({
      handle: contributorsTable.handle,
      suspended: contributorsTable.suspended,
      createdAt: contributorsTable.createdAt,
      submissionCount: count(submissionsTable.id),
    })
    .from(contributorsTable)
    .leftJoin(
      submissionsTable,
      eq(submissionsTable.createdBy, contributorsTable.id),
    )
    .where(isNotNull(contributorsTable.handle))
    .groupBy(contributorsTable.id)
    .orderBy(asc(contributorsTable.handle));

  return rows.flatMap((row) =>
    row.handle === null ? [] : [{ ...row, handle: row.handle }],
  );
});

export const Route = createFileRoute("/contributors")({
  loader: () => loadContributors(),
  head: () => ({ meta: [{ title: "Contributors · Frontierwatch" }] }),
  component: ContributorsPage,
});

function formatSubmissionCount(submissionCount: number): string {
  return submissionCount === 1 ? "1 submission" : `${submissionCount} submissions`;
}

function ContributorsPage() {
  const contributors = Route.useLoaderData();

  return (
    <>
      <h1>Contributors</h1>
      <p className="muted">
        Everyone who has claimed a handle, with the date they joined.
      </p>

      <section>
        {contributors.length === 0 ? (
          <p className="muted">No contributors yet.</p>
        ) : (
          <ul className="rows contributor-rows">
            {contributors.map((contributor) => (
              <li key={contributor.handle}>
                <span>
                  <Link
                    to="/@{$handle}"
                    params={{ handle: contributor.handle }}
                  >
                    @{contributor.handle}
                  </Link>
                  {contributor.suspended && (
                    <span className="muted"> suspended</span>
                  )}
                </span>
                <span className="muted">
                  {formatSubmissionCount(contributor.submissionCount)}
                </span>
                <span className="muted">
                  {formatDate(contributor.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
