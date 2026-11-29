import { createFileRoute, notFound } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { count, eq } from "drizzle-orm";
import { SubmissionRows } from "~/components/submission-rows";
import { db } from "~/lib/db/index.server";
import { contributorsTable, submissionsTable } from "~/lib/db/schema";
import { formatDate } from "~/lib/format";
import { listSubmissions } from "~/lib/submissions/index.server";

const PROFILE_SUBMISSION_LIMIT = 100;

const loadProfile = createServerFn({ method: "GET" })
  .validator((handle: string) => handle)
  .handler(async ({ data: handle }) => {
    const [contributor] = await db
      .select({
        id: contributorsTable.id,
        handle: contributorsTable.handle,
        bio: contributorsTable.bio,
        email: contributorsTable.email,
        suspended: contributorsTable.suspended,
        createdAt: contributorsTable.createdAt,
      })
      .from(contributorsTable)
      .where(eq(contributorsTable.handle, handle))
      .limit(1);

    if (!contributor || contributor.handle === null) {
      return null;
    }

    const [total] = await db
      .select({ value: count() })
      .from(submissionsTable)
      .where(eq(submissionsTable.createdBy, contributor.id));

    return {
      handle: contributor.handle,
      bio: contributor.bio,
      email: contributor.email,
      suspended: contributor.suspended,
      createdAt: contributor.createdAt,
      submissionCount: total ? total.value : 0,
      submissions: (
        await listSubmissions({
          limit: PROFILE_SUBMISSION_LIMIT,
          createdBy: contributor.handle,
        })
      ).submissions,
    };
  });

export const Route = createFileRoute("/@{$handle}")({
  loader: async ({ params }) => {
    const profile = await loadProfile({ data: params.handle });
    if (profile === null) {
      throw notFound();
    }
    return profile;
  },
  head: ({ params }) => ({
    meta: [{ title: `@${params.handle} · Frontierwatch` }],
  }),
  component: ContributorProfilePage,
});

function ContributorProfilePage() {
  const profile = Route.useLoaderData();

  return (
    <>
      <h1>@{profile.handle}</h1>
      {profile.suspended && (
        <div className="notice-error">This contributor is suspended.</div>
      )}
      {profile.bio && <p className="bio-text">{profile.bio}</p>}
      <dl className="meta">
        {profile.email && (
          <>
            <dt>Contact</dt>
            <dd>
              <a href={`mailto:${profile.email}`}>{profile.email}</a>
            </dd>
          </>
        )}
        <dt>Joined</dt>
        <dd>{formatDate(profile.createdAt)}</dd>
        <dt>Submissions</dt>
        <dd>{profile.submissionCount}</dd>
      </dl>

      <section>
        <h2>Submissions</h2>
        <SubmissionRows submissions={profile.submissions} />
        {profile.submissionCount > profile.submissions.length && (
          <p className="note">
            Showing the latest {profile.submissions.length} of{" "}
            {profile.submissionCount}.
          </p>
        )}
      </section>
    </>
  );
}
