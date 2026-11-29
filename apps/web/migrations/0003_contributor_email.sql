ALTER TABLE contributors ADD COLUMN email TEXT;

CREATE TABLE email_verifications (
  contributor_id TEXT PRIMARY KEY REFERENCES contributors(id),
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  CONSTRAINT nonnegative_attempts CHECK (attempts >= 0)
);

CREATE INDEX email_verifications_expires_at_idx ON email_verifications (expires_at);

CREATE TABLE email_verification_sends (
  contributor_id TEXT NOT NULL REFERENCES contributors(id),
  sent_at INTEGER NOT NULL
);

CREATE INDEX email_verification_sends_contributor_idx ON email_verification_sends (contributor_id, sent_at);
