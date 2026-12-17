-- AI pictures made on the Designing page (festival posters); also counts each company's pictures per day.
CREATE TABLE ai_log (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  day TEXT NOT NULL,
  kind TEXT NOT NULL,
  prompt TEXT,
  status TEXT NOT NULL,
  error TEXT,
  made_by TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX ai_log_company_day ON ai_log (company_id, day);
