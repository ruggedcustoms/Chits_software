-- Members sign in to the member app with their mobile number. With shared office data the office sends each
-- member's mobile with their page; it is kept here, 10 digits, for the sign-in. Members who share a mobile
-- number share one login, which shows the chits of all of them.
ALTER TABLE persons ADD COLUMN app_mobile TEXT;
CREATE INDEX persons_app_mobile ON persons (company_id, app_mobile);
