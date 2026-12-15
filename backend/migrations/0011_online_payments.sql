-- Members paying from the member app through the company's payment gateway (Cashfree).
-- One row per payment order. The server creates the order, the member pays on the gateway's page, and the
-- gateway's message (webhook) or the app's check marks it paid after asking the gateway itself.
-- The office software then turns each paid order into receipts in the shared office data (one per ticket),
-- so receipt numbers, ledgers and books stay the office's own; posted_at marks that it is done.
-- Amounts are in paise.

CREATE TABLE online_payments (
  id             TEXT PRIMARY KEY,               -- our order id, also sent to the gateway as order_id
  company_id     TEXT NOT NULL REFERENCES companies(id),
  person_id      TEXT NOT NULL,                  -- the member's login person id (company id + ':' + office member id)
  member_no      INTEGER,
  name           TEXT,
  items_json     TEXT NOT NULL,                  -- [{ chit (office enrolment id), group, ticket, amount, fee }] amounts in paise
  amount         INTEGER NOT NULL,               -- subscription paid, all tickets
  fee            INTEGER NOT NULL DEFAULT 0,     -- internet charges / convenience fee paid by the member
  total          INTEGER NOT NULL,               -- amount + fee, charged by the gateway
  gateway        TEXT NOT NULL DEFAULT 'cashfree',
  mode           TEXT NOT NULL DEFAULT 'production',   -- sandbox (test) or production
  status         TEXT NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'paid', 'failed', 'expired')),
  cf_order_id    TEXT,
  cf_payment_id  TEXT,
  pay_group      TEXT,                           -- upi, credit_card, debit_card, net_banking, wallet ...
  bank_ref       TEXT,                           -- the bank's / UPI reference number
  paid_at        TEXT,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  checked_at     TEXT,
  claimed_at     TEXT,                           -- an office computer is making the receipts
  posted_at      TEXT,                           -- receipts made in the office data
  receipts       TEXT                            -- the receipt numbers made, as text
);

CREATE INDEX online_payments_person ON online_payments (company_id, person_id, created_at);
CREATE INDEX online_payments_todo ON online_payments (company_id, status, posted_at);
