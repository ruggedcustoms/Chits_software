-- The office software's data kept on the server as one shared copy per company ("shared office data").
-- The office page keeps all its data in one object; here it is stored as
--   * snapshots: the whole object, gzip-compressed, split into parts of at most 1 MB (a D1 row holds up to 2 MB), and
--   * changes: what each save changed (records added, changed or removed), numbered one after another.
-- A computer loads the newest snapshot and then the changes after it. Every save must name the version it
-- started from, so two computers saving at the same moment cannot overwrite each other: the second is told
-- to fetch the first one's change and try again.

CREATE TABLE office_data (
  company_id    TEXT PRIMARY KEY REFERENCES companies(id),
  version       INTEGER NOT NULL DEFAULT 0,     -- the newest change saved
  snap_version  INTEGER NOT NULL DEFAULT 0,     -- the version the newest snapshot holds
  updated_at    TEXT,
  updated_by    TEXT REFERENCES users(id)
);

CREATE TABLE office_snapshots (
  company_id  TEXT NOT NULL REFERENCES companies(id),
  version     INTEGER NOT NULL,
  part        INTEGER NOT NULL,                 -- 0, 1, 2 ... in order
  parts       INTEGER NOT NULL,
  data        BLOB NOT NULL,                    -- gzip bytes of the data (this part)
  size        INTEGER NOT NULL,                 -- gzip bytes of the whole snapshot
  sha         TEXT,                             -- SHA-256 of the data before compression, to check a move
  kind        TEXT NOT NULL CHECK (kind IN ('import', 'full', 'compact')),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_by  TEXT REFERENCES users(id),
  PRIMARY KEY (company_id, version, part)
);

CREATE TABLE office_changes (
  company_id  TEXT NOT NULL REFERENCES companies(id),
  version     INTEGER NOT NULL,
  user_id     TEXT REFERENCES users(id),
  at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ops         TEXT NOT NULL,                    -- JSON list of what changed
  PRIMARY KEY (company_id, version)
);
