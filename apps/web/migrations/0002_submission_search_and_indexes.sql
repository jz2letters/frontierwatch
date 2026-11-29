CREATE INDEX references_target_source_idx ON "references" (targetId, sourceId);

CREATE INDEX submission_files_sha256_idx ON submission_files (sha256);

CREATE INDEX submissions_created_by_idx ON submissions (createdBy, created_at);

CREATE VIRTUAL TABLE submission_search USING fts5(
  title,
  readme,
  createdBy,
  tokenize = 'porter unicode61'
);

CREATE VIRTUAL TABLE submission_search_terms USING fts5(
  terms,
  content = '',
  detail = none,
  tokenize = 'unicode61'
);

CREATE VIRTUAL TABLE submission_search_vocabulary USING fts5vocab(submission_search_terms, 'row');

INSERT INTO submission_search (rowid, title, readme, createdBy)
SELECT s.id, COALESCE(s.title, ''), '', COALESCE(c.handle, '')
FROM submissions s
INNER JOIN contributors c ON c.id = s.createdBy;

INSERT INTO submission_search_terms (rowid, terms)
SELECT s.id, COALESCE(s.title, '') || char(10) || COALESCE(c.handle, '')
FROM submissions s
INNER JOIN contributors c ON c.id = s.createdBy;
