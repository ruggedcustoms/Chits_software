-- The member app for a company whose office data is kept as one shared copy (0008).
-- The office software works out each member's own page (their tickets, installments, receipts, auctions, prize
-- money) from the shared data and sends it here; the member app reads only that member's row.
-- Members with an app login also get a light row in persons (id = company id + ':' + the office's member id),
-- so the existing member logins, sessions and photos work unchanged.

CREATE TABLE member_views (
  company_id  TEXT NOT NULL REFERENCES companies(id),
  person_id   TEXT NOT NULL REFERENCES persons(id),
  h           TEXT NOT NULL,                     -- a short fingerprint of data, so unchanged pages are not sent again
  data        TEXT NOT NULL,                     -- the member app's page, as JSON
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (company_id, person_id)
);
