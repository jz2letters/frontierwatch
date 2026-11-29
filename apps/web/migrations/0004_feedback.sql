CREATE TABLE feedback (
  id INTEGER PRIMARY KEY,
  contributor_id TEXT NOT NULL REFERENCES contributors(id),
  device_token_id TEXT,
  message TEXT NOT NULL,
  context TEXT,
  created_at INTEGER NOT NULL,
  CONSTRAINT nonempty_feedback_message CHECK (length(trim(message)) > 0)
);

CREATE INDEX feedback_created_at_idx ON feedback (created_at, id);
CREATE INDEX feedback_contributor_created_at_idx ON feedback (contributor_id, created_at);
