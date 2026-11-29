import { sql } from "drizzle-orm";
import { check, index, primaryKey, sqliteTable } from "drizzle-orm/sqlite-core";

/**
 * Human contributors.
 */
export const contributorsTable = sqliteTable("contributors", (t) => ({
  id: t
    .text()
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  handle: t.text().unique(),
  bio: t.text(),
}));

/**
 * Immutable work submissions. Submissions are encouraged to be complete works.
 */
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
