-- Collection agent app for a company whose office data is kept as one shared copy (0008).
-- An agent signs in with a staff login whose role is "Collection agent", linked to the agent's light row in persons
-- (id = company id + ':' + the office's person id, as for the member app). The office software works out each agent's
-- list (their members, tickets and unpaid installments) and sends it here. Collections the agent records wait in
-- agent_collections until the office approves them, which makes them ordinary receipts in the office data.

CREATE TABLE agent_views (
  company_id  TEXT NOT NULL REFERENCES companies(id),
  agent_key   TEXT NOT NULL,                     -- the office's person id of the agent
  h           TEXT NOT NULL,                     -- fingerprint of data, so unchanged lists are not sent again
  data        TEXT NOT NULL,                     -- the agent app's list, as JSON
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (company_id, agent_key)
);

CREATE TABLE agent_collections (
  id           TEXT PRIMARY KEY,
  company_id   TEXT NOT NULL REFERENCES companies(id),
  agent_key    TEXT NOT NULL,
  user_id      TEXT NOT NULL REFERENCES users(id),
  slip_no      TEXT NOT NULL,                    -- the agent's own slip number, printed on the paper slip
  pid          TEXT NOT NULL,                    -- the office's person id of the member
  gid          TEXT NOT NULL,                    -- the office's group id
  ticket       INTEGER NOT NULL,
  member_name  TEXT NOT NULL,
  group_name   TEXT NOT NULL,
  amount       REAL NOT NULL,                    -- rupees, towards installments
  penalty      REAL NOT NULL DEFAULT 0,          -- rupees, late fee
  mode         TEXT NOT NULL CHECK (mode IN ('Cash', 'UPI', 'Cheque')),
  ref          TEXT,                             -- UPI reference
  chq_no       TEXT,
  chq_bank     TEXT,
  insts        TEXT NOT NULL DEFAULT '[]',       -- installment numbers, JSON
  col_date     TEXT NOT NULL,
  col_time     TEXT,
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  receipt_no   TEXT,                             -- the office receipt made from it
  reason       TEXT,                             -- why it was rejected
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  decided_at   TEXT,
  decided_by   TEXT,
  UNIQUE (company_id, slip_no)
);
CREATE INDEX agent_collections_status ON agent_collections (company_id, status);
CREATE INDEX agent_collections_agent ON agent_collections (company_id, agent_key, col_date);

-- Promises to pay and "not at home" visits the agent notes.
CREATE TABLE agent_notes (
  id            TEXT PRIMARY KEY,
  company_id    TEXT NOT NULL REFERENCES companies(id),
  agent_key     TEXT NOT NULL,
  pid           TEXT NOT NULL,
  promise_date  TEXT,
  note          TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX agent_notes_agent ON agent_notes (company_id, agent_key, created_at);

-- The agent's day closing: cash counted against the cash collected.
CREATE TABLE agent_day_close (
  company_id     TEXT NOT NULL REFERENCES companies(id),
  agent_key      TEXT NOT NULL,
  day            TEXT NOT NULL,
  cash_expected  REAL NOT NULL,
  cash_counted   REAL NOT NULL,
  upi            REAL NOT NULL DEFAULT 0,
  cheques        REAL NOT NULL DEFAULT 0,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (company_id, agent_key, day)
);
