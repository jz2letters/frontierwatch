import { and, desc, eq, lt } from "drizzle-orm";
import { db } from "~/lib/db/index.server";
import { contributorsTable, submissionsTable } from "~/lib/db/schema";

export interface SubmissionSummary {
  id: number;
  title: string | null;
  createdAt: number;
  handle: string;
}

export async function listSubmissions(options: {
  limit: number;
  before?: number;
  contributorId?: string;
}): Promise<SubmissionSummary[]> {
  const rows = await db
    .select({
      id: submissionsTable.id,
      title: submissionsTable.title,
      createdAt: submissionsTable.createdAt,
      handle: contributorsTable.handle,
    })
    .from(submissionsTable)
    .innerJoin(
      contributorsTable,
      eq(submissionsTable.createdBy, contributorsTable.id),
    )
    .where(
      and(
        options.before === undefined
          ? undefined
          : lt(submissionsTable.id, options.before),
        options.contributorId === undefined
          ? undefined
          : eq(submissionsTable.createdBy, options.contributorId),
      ),
    )
    .orderBy(desc(submissionsTable.id))
    .limit(options.limit);

  return rows.flatMap((row) =>
    row.handle === null ? [] : [{ ...row, handle: row.handle }],
  );
}
