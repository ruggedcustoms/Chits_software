-- Files the office shares with the member app, one per company and name. Now: 'logo', the company logo printed
-- on the member account copy, sent by the office (shared office data) so members' downloads match the office's.
CREATE TABLE company_assets (
  company_id  TEXT NOT NULL REFERENCES companies(id),
  name        TEXT NOT NULL,
  h           TEXT,
  data        TEXT,
  updated_at  TEXT,
  PRIMARY KEY (company_id, name)
);
