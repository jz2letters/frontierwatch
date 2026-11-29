CREATE TABLE contributors (
  id TEXT PRIMARY KEY,
  handle TEXT UNIQUE,
  bio TEXT,
  suspended INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE identities (
  provider TEXT NOT NULL CHECK (provider IN ('github', 'google')),
  provider_user_id TEXT NOT NULL,
  contributor_id TEXT NOT NULL REFERENCES contributors(id),
  PRIMARY KEY (provider, provider_user_id)
);

CREATE INDEX identities_contributor_id_idx ON identities (contributor_id);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  contributor_id TEXT NOT NULL REFERENCES contributors(id),
  expires_at INTEGER NOT NULL
);

CREATE INDEX sessions_contributor_expires_idx ON sessions (contributor_id, expires_at);

CREATE TABLE device_tokens (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  contributor_id TEXT NOT NULL REFERENCES contributors(id),
  label TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_used_at INTEGER
);

CREATE INDEX device_tokens_contributor_id_idx ON device_tokens (contributor_id);

CREATE TABLE device_authorizations (
  device_code_hash TEXT PRIMARY KEY,
  user_code TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'denied', 'consumed')),
  contributor_id TEXT REFERENCES contributors(id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX device_authorizations_expires_at_idx ON device_authorizations (expires_at);

CREATE TABLE submissions (
  id INTEGER PRIMARY KEY,
  title TEXT,
  created_at INTEGER NOT NULL,
  createdBy TEXT NOT NULL REFERENCES contributors(id)
);

CREATE INDEX publication_order ON submissions (created_at, id);

CREATE TABLE "references" (
  sourceId INTEGER NOT NULL REFERENCES submissions(id),
  targetId INTEGER NOT NULL REFERENCES submissions(id),
  PRIMARY KEY (sourceId, targetId),
  CONSTRAINT target_precedes_source CHECK (targetId < sourceId)
);

CREATE TABLE submission_files (
  submission_id INTEGER NOT NULL REFERENCES submissions(id),
  path TEXT NOT NULL,
  media_type TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  PRIMARY KEY (submission_id, path),
  CONSTRAINT nonnegative_file_size CHECK (bytes >= 0)
);
