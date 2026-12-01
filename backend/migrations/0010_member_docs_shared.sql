-- Surety documents for companies with shared office data (0008): the ticket is the office's own ticket, which is
-- not in the enrollments table, so member_docs no longer requires one there. The group and ticket number are kept
-- with each document for the office's list.

PRAGMA defer_foreign_keys = true;

CREATE TABLE member_docs_new (
  id            TEXT PRIMARY KEY,
  company_id    TEXT NOT NULL REFERENCES companies(id),
  person_id     TEXT NOT NULL REFERENCES persons(id),
  enrollment_id TEXT NOT NULL,                     -- enrollments.id, or the office's ticket id (shared office data)
  group_name    TEXT,
  ticket_no     INTEGER,
  doc_type      TEXT NOT NULL,
  other_name    TEXT,
  file_name     TEXT,
  mime          TEXT NOT NULL CHECK (mime IN ('image/jpeg', 'image/png', 'application/pdf')),
  data          TEXT NOT NULL,
  size          INTEGER NOT NULL,
  status        TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Accepted', 'Rejected')),
  reason        TEXT,
  submitted_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  reviewed_at   TEXT,
  reviewed_by   TEXT REFERENCES users(id)
);
INSERT INTO member_docs_new (id, company_id, person_id, enrollment_id, doc_type, other_name, file_name, mime, data, size, status, reason, submitted_at, reviewed_at, reviewed_by)
  SELECT id, company_id, person_id, enrollment_id, doc_type, other_name, file_name, mime, data, size, status, reason, submitted_at, reviewed_at, reviewed_by FROM member_docs;
DROP TABLE member_docs;
ALTER TABLE member_docs_new RENAME TO member_docs;
CREATE INDEX member_docs_company ON member_docs (company_id, status, submitted_at);
CREATE INDEX member_docs_enrollment ON member_docs (enrollment_id);
