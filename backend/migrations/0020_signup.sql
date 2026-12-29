-- Sign in with a WhatsApp code, sign-up for people who are not members yet, and their applications to join a chit.
-- Safe to run more than once (IF NOT EXISTS): run it by file, e.g.
--   wrangler d1 execute <db> --remote --file migrations/0020_signup.sql

-- One-time codes sent on WhatsApp. Only a hash of the code is kept. After the code is right, a setup ticket
-- (hash kept) lets the person set their PIN within 15 minutes.
CREATE TABLE IF NOT EXISTS login_codes (
  id           TEXT PRIMARY KEY,
  company_id   TEXT NOT NULL REFERENCES companies(id),
  mobile       TEXT NOT NULL,
  code_hash    TEXT NOT NULL,
  ip           TEXT,
  tries        INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL,
  expires_at   TEXT NOT NULL,
  verified_at  TEXT,
  ticket_hash  TEXT,
  used_at      TEXT
);
CREATE INDEX IF NOT EXISTS login_codes_mobile ON login_codes (company_id, mobile, created_at);
CREATE INDEX IF NOT EXISTS login_codes_ip ON login_codes (ip, created_at);

-- People who signed up but are not members (yet).
CREATE TABLE IF NOT EXISTS applicants (
  id              TEXT PRIMARY KEY,
  company_id      TEXT NOT NULL REFERENCES companies(id),
  mobile          TEXT NOT NULL,
  name            TEXT NOT NULL,
  email           TEXT,
  city            TEXT,
  occupation      TEXT,
  pin_hash        TEXT NOT NULL,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until    TEXT,
  created_at      TEXT NOT NULL,
  last_sign_in    TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS applicants_mobile ON applicants (company_id, mobile);

CREATE TABLE IF NOT EXISTS applicant_sessions (
  token_hash   TEXT PRIMARY KEY,
  applicant_id TEXT NOT NULL REFERENCES applicants(id),
  company_id   TEXT NOT NULL REFERENCES companies(id),
  created_at   TEXT NOT NULL,
  last_seen    TEXT NOT NULL,
  expires_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS applicant_sessions_applicant ON applicant_sessions (applicant_id);

-- Applications to join a chit, from applicants or from members. The office accepts (and enrols, picking the ticket) or rejects with a reason.
CREATE TABLE IF NOT EXISTS chit_applications (
  id            TEXT PRIMARY KEY,
  company_id    TEXT NOT NULL REFERENCES companies(id),
  applicant_id  TEXT REFERENCES applicants(id),
  person_id     TEXT,                    -- a member applying from the member app
  mobile        TEXT NOT NULL,
  name          TEXT NOT NULL,
  group_key     TEXT,                    -- the office group id, or a card key
  group_label   TEXT NOT NULL,
  tickets       INTEGER NOT NULL DEFAULT 1,
  details_json  TEXT NOT NULL DEFAULT '{}',
  status        TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Accepted', 'Rejected', 'Withdrawn')),
  reason        TEXT,
  office_pid    TEXT,                    -- the member in the office data, once accepted
  decided_by    TEXT,
  decided_at    TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS chit_applications_company ON chit_applications (company_id, status, created_at);
CREATE INDEX IF NOT EXISTS chit_applications_applicant ON chit_applications (applicant_id);
