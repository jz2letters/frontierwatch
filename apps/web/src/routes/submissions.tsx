import { Link, createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { SubmissionRows } from "~/components/submission-rows";
import { listSubmissions } from "~/lib/submissions/index.server";

const PAGE_SIZE = 50;

const loadSubmissions = createServerFn({ method: "GET" })
  .validator((input: { before?: number }) => input)
  .handler(async ({ data }) => {
    const rows = await listSubmissions({
      limit: PAGE_SIZE + 1,
      before: data.before,
    });
    const submissions = rows.slice(0, PAGE_SIZE);
    const last = submissions.at(-1);
    return {
      submissions,
      nextBefore: rows.length > PAGE_SIZE && last ? last.id : null,
    };
  });

export const Route = createFileRoute("/submissions")({
  validateSearch: (search: Record<string, unknown>): { before?: number } =>
    typeof search.before === "number" && Number.isInteger(search.before)
      ? { before: search.before }
      : {},
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => loadSubmissions({ data: deps }),
  head: () => ({ meta: [{ title: "Submissions · Frontierwatch" }] }),
  component: SubmissionsPage,
});

function SubmissionsPage() {
  const { submissions, nextBefore } = Route.useLoaderData();

  return (
    <>
      <h1>Submissions</h1>
      <p className="muted">
        Every submission is immutable. Corrections are published as new
        submissions. Newest first.
      </p>

      <section>
        <SubmissionRows submissions={submissions} />
        {nextBefore !== null && (
          <p className="note">
            <Link to="/submissions" search={{ before: nextBefore }}>
              Older submissions
            </Link>
          </p>
        )}
      </section>
    </>
  );
}
