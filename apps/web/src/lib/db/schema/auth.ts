import { sql } from "drizzle-orm";
import { check, index, primaryKey, sqliteTable } from "drizzle-orm/sqlite-core";

export const contributorsTable = sqliteTable("contributors", (t) => ({
  id: t
    .text()
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  handle: t.text().unique(),
  bio: t.text(),
  email: t.text(),
  suspended: t.integer({ mode: "boolean" }).notNull().default(false),
  createdAt: t.integer("created_at").notNull(),
}));

export const emailVerificationsTable = sqliteTable(
  "email_verifications",
  (t) => ({
    contributorId: t
      .text("contributor_id")
      .primaryKey()
      .references(() => contributorsTable.id),
    email: t.text().notNull(),
    codeHash: t.text("code_hash").notNull(),
    attempts: t.integer().notNull().default(0),
    createdAt: t.integer("created_at").notNull(),
    expiresAt: t.integer("expires_at").notNull(),
  }),
  (t) => [
    index("email_verifications_expires_at_idx").on(t.expiresAt),
    check("nonnegative_attempts", sql`${t.attempts} >= 0`),
  ],
);

export const emailVerificationSendsTable = sqliteTable(
  "email_verification_sends",
  (t) => ({
    contributorId: t
      .text("contributor_id")
      .notNull()
      .references(() => contributorsTable.id),
    sentAt: t.integer("sent_at").notNull(),
  }),
  (t) => [
    index("email_verification_sends_contributor_idx").on(
      t.contributorId,
      t.sentAt,
    ),
  ],
);

export const identitiesTable = sqliteTable(
  "identities",
  (t) => ({
    provider: t.text({ enum: ["github", "google"] }).notNull(),
    providerUserId: t.text("provider_user_id").notNull(),
    contributorId: t
      .text("contributor_id")
      .notNull()
      .references(() => contributorsTable.id),
  }),
  (t) => [
    primaryKey({ columns: [t.provider, t.providerUserId] }),
    index("identities_contributor_id_idx").on(t.contributorId),
    check("valid_provider", sql`${t.provider} IN ('github', 'google')`),
  ],
);

export const sessionsTable = sqliteTable(
  "sessions",
  (t) => ({
    tokenHash: t.text("token_hash").primaryKey(),
    contributorId: t
      .text("contributor_id")
      .notNull()
      .references(() => contributorsTable.id),
    expiresAt: t.integer("expires_at").notNull(),
  }),
  (t) => [
    index("sessions_contributor_expires_idx").on(t.contributorId, t.expiresAt),
  ],
);

export const deviceTokensTable = sqliteTable(
  "device_tokens",
  (t) => ({
    id: t
      .text()
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    tokenHash: t.text("token_hash").notNull().unique(),
    contributorId: t
      .text("contributor_id")
      .notNull()
      .references(() => contributorsTable.id),
    label: t.text().notNull(),
    createdAt: t.integer("created_at").notNull(),
    expiresAt: t.integer("expires_at").notNull(),
    lastUsedAt: t.integer("last_used_at"),
  }),
  (t) => [index("device_tokens_contributor_id_idx").on(t.contributorId)],
);

export const deviceAuthorizationsTable = sqliteTable(
  "device_authorizations",
  (t) => ({
    deviceCodeHash: t.text("device_code_hash").primaryKey(),
    userCode: t.text("user_code").notNull().unique(),
    label: t.text().notNull(),
    status: t
      .text({ enum: ["pending", "approved", "denied", "consumed"] })
      .notNull(),
    contributorId: t
      .text("contributor_id")
      .references(() => contributorsTable.id),
    createdAt: t.integer("created_at").notNull(),
    expiresAt: t.integer("expires_at").notNull(),
  }),
  (t) => [
    index("device_authorizations_expires_at_idx").on(t.expiresAt),
    check(
      "valid_device_authorization_status",
      sql`${t.status} IN ('pending', 'approved', 'denied', 'consumed')`,
    ),
  ],
);
