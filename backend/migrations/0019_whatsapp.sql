-- WhatsApp messages sent from the office through Interakt (approved templates).
CREATE TABLE IF NOT EXISTS wa_sends (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  day TEXT NOT NULL,
  kind TEXT NOT NULL,
  tpl TEXT NOT NULL,
  lang TEXT NOT NULL,
  target TEXT,
  note TEXT,
  image TEXT,
  mime TEXT,
  test INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  sent INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'sending',
  error TEXT,
  made_by TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS wa_sends_co ON wa_sends (company_id, created_at);
CREATE TABLE IF NOT EXISTS wa_msgs (
  send_id TEXT NOT NULL,
  company_id TEXT NOT NULL,
  phone TEXT NOT NULL,
  name TEXT,
  ok INTEGER NOT NULL DEFAULT 0,
  msg_id TEXT,
  error TEXT,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS wa_msgs_send ON wa_msgs (send_id);
-- receipt PDFs sent as the Document header of a receipt template, kept 30 days for WhatsApp to fetch
CREATE TABLE IF NOT EXISTS wa_docs (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  send_id TEXT NOT NULL,
  name TEXT,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS wa_docs_co ON wa_docs (company_id, created_at);
