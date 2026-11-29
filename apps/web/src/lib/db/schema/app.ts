import { sql } from "drizzle-orm";
import { check, index, primaryKey, sqliteTable } from "drizzle-orm/sqlite-core";
import { contributorsTable } from "./auth";

export const submissionsTable = sqliteTable(
  "submissions",
  (t) => ({
    id: t.integer().primaryKey(),
    title: t.text(),
    createdAt: t.integer("created_at").notNull(),
    createdBy: t
      .text()
      .references(() => contributorsTable.id)
      .notNull(),
  }),
  (t) => [index("publication_order").on(t.createdAt, t.id)],
);

export const submissionFilesTable = sqliteTable(
  "submission_files",
  (t) => ({
    submissionId: t
      .integer("submission_id")
      .notNull()
      .references(() => submissionsTable.id),
    path: t.text().notNull(),
    mediaType: t.text("media_type").notNull(),
    bytes: t.integer().notNull(),
    sha256: t.text().notNull(),
  }),
  (t) => [
    primaryKey({ columns: [t.submissionId, t.path] }),
    check("nonnegative_file_size", sql`${t.bytes} >= 0`),
  ],
);

export const referencesTable = sqliteTable(
  "references",
  (t) => ({
    sourceId: t
      .integer()
      .notNull()
      .references(() => submissionsTable.id),
    targetId: t
      .integer()
      .notNull()
      .references(() => submissionsTable.id),
  }),
  (t) => [
    primaryKey({ columns: [t.sourceId, t.targetId] }),
    check("target_precedes_source", sql`${t.targetId} < ${t.sourceId}`),
  ],
);
