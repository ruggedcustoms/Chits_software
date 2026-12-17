-- Push notifications to the member app (Firebase Cloud Messaging).
-- push_tokens: one row per phone that allowed notifications, tied to the member signed in on it.
CREATE TABLE push_tokens (
  token       TEXT PRIMARY KEY,
  company_id  TEXT NOT NULL REFERENCES companies(id),
  person_id   TEXT NOT NULL,
  app         TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX push_tokens_company ON push_tokens (company_id, token);
CREATE INDEX push_tokens_person ON push_tokens (person_id);
-- push_sends: each notice the office sends (a festival poster and its words). The picture is kept here and
-- served at /api/push/img/<id> so phones can show it. The office sends to the phones in batches (cursor).
CREATE TABLE push_sends (
  id          TEXT PRIMARY KEY,
  company_id  TEXT NOT NULL REFERENCES companies(id),
  day         TEXT NOT NULL,
  title       TEXT NOT NULL,
  body        TEXT,
  image       TEXT,
  mime        TEXT,
  target      TEXT,
  total       INTEGER NOT NULL DEFAULT 0,
  sent        INTEGER NOT NULL DEFAULT 0,
  failed      INTEGER NOT NULL DEFAULT 0,
  cursor      TEXT,
  status      TEXT NOT NULL DEFAULT 'sending',
  error       TEXT,
  made_by     TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX push_sends_company ON push_sends (company_id, day);
