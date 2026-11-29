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
  (t) => [
    index("publication_order").on(t.createdAt, t.id),
    index("submissions_created_by_idx").on(t.createdBy, t.createdAt),
  ],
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
    index("submission_files_sha256_idx").on(t.sha256),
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
    index("references_target_source_idx").on(t.targetId, t.sourceId),
    check("target_precedes_source", sql`${t.targetId} < ${t.sourceId}`),
  ],
);

export const feedbackTable = sqliteTable(
  "feedback",
  (t) => ({
    id: t.integer().primaryKey(),
    contributorId: t
      .text("contributor_id")
      .notNull()
      .references(() => contributorsTable.id),
    deviceTokenId: t.text("device_token_id"),
    message: t.text().notNull(),
    context: t.text(),
    createdAt: t.integer("created_at").notNull(),
  }),
  (t) => [
    index("feedback_created_at_idx").on(t.createdAt, t.id),
    index("feedback_contributor_created_at_idx").on(
      t.contributorId,
      t.createdAt,
    ),
    check("nonempty_feedback_message", sql`length(trim(${t.message})) > 0`),
  ],
);
