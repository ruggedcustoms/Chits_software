-- Kinds of member app notices: 'notice' (picture and words), 'due' (balance payable: each member gets their own
-- amount, shown in the app until they pay), 'auction' (before an auction: date, time and venue of their group,
-- shown until the auction day). Title and body of 'due' and 'auction' are templates with {name}, {amount} etc.
ALTER TABLE push_sends ADD COLUMN kind TEXT NOT NULL DEFAULT 'notice';
ALTER TABLE push_sends ADD COLUMN lang TEXT;
ALTER TABLE push_sends ADD COLUMN expires TEXT;
ALTER TABLE push_sends ADD COLUMN win INTEGER;
ALTER TABLE push_sends ADD COLUMN skipped INTEGER NOT NULL DEFAULT 0;
