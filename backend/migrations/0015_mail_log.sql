-- Emails sent to members (receipts, account copies) through Brevo; also counts the day's sends.
CREATE TABLE mail_log (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  day TEXT NOT NULL,
  kind TEXT NOT NULL,
  ref TEXT,
  to_email TEXT NOT NULL,
  subject TEXT,
  status TEXT NOT NULL,
  error TEXT,
  message_id TEXT,
  sent_by TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX mail_log_day ON mail_log (day, status);
CREATE INDEX mail_log_company ON mail_log (company_id, created_at);
