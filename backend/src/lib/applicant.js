// People who signed up but are not members: sign in with mobile + PIN, sessions like the member app's.
// Also the member sessions made after a WhatsApp code, shared with routes/signup.js.

import { HttpError, nowIso } from './http.js';
import { sha256Hex, verifyPassword } from './auth.js';
import { assertNotBlocked, licenceOf } from './licence.js';

const MAX_DAYS = 30, IDLE_DAYS = 15, MAX_FAILURES = 5, LOCK_MINUTES = 15;
const addMinutes = (iso, m) => new Date(Date.parse(iso) + m * 60e3).toISOString();
const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const newToken = () => b64url(crypto.getRandomValues(new Uint8Array(32)));

// statements that open a session; returns { stmts, out }
export async function memberSession(db, companyId, personId) {
  const token = newToken(), now = nowIso(), expires = addMinutes(now, MAX_DAYS * 24 * 60);
  return {
    stmts: [db.prepare('INSERT INTO member_sessions (token_hash, person_id, company_id, created_at, last_seen, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(await sha256Hex(token), personId, companyId, now, now, expires)],
    out: { kind: 'member', token, expires_at: expires, must_change: false },
  };
}
export async function applicantSession(db, companyId, applicantId) {
  const token = newToken(), now = nowIso(), expires = addMinutes(now, MAX_DAYS * 24 * 60);
  return {
    stmts: [db.prepare('INSERT INTO applicant_sessions (token_hash, applicant_id, company_id, created_at, last_seen, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(await sha256Hex(token), applicantId, companyId, now, now, expires)],
    out: { kind: 'applicant', token, expires_at: expires, must_change: false },
  };
}

// The member (person row) a mobile number signs in as: the one already holding the login, else the lowest member number.
export async function memberForMobile(db, companyId, mobile) {
  return db.prepare(
    `SELECT p.id, p.name, p.member_no, l.person_id AS has_login, l.active FROM persons p LEFT JOIN member_logins l ON l.person_id = p.id
      WHERE p.company_id = ? AND p.app_mobile = ? AND p.member_no > 0 ORDER BY (l.person_id IS NULL), p.member_no LIMIT 1`
  ).bind(companyId, mobile).first();
}

// Mobile + PIN of an applicant. If the office has since made them a member (the mobile is in the member list and has no
// member login yet), their PIN becomes the member login and they are signed in as the member.
// Returns null when this mobile has no applicant (so the caller gives its own "wrong" answer).
export async function applicantLogin(db, companyId, mobile, pin, ip) {
  const a = await db.prepare('SELECT * FROM applicants WHERE company_id = ? AND mobile = ?').bind(companyId, mobile).first();
  if (!a) return null;
  const now = nowIso();
  const note = (ok, detail) => db.prepare('INSERT INTO sign_ins (id, company_id, username, user_id, ok, detail, ip) VALUES (?, ?, ?, NULL, ?, ?, ?)')
    .bind(crypto.randomUUID(), companyId, 'applicant:' + mobile, ok, detail, ip);
  if (a.locked_until && a.locked_until > now) {
    await note(0, 'applicant: locked').run();
    throw new HttpError(423, `Too many wrong PINs. Try again after ${LOCK_MINUTES} minutes, or use "Forgot PIN".`);
  }
  if (!(await verifyPassword(pin, a.pin_hash))) {
    const failures = a.failed_attempts + 1, lock = failures >= MAX_FAILURES ? addMinutes(now, LOCK_MINUTES) : null;
    await db.batch([
      db.prepare('UPDATE applicants SET failed_attempts = ?, locked_until = ? WHERE id = ?').bind(lock ? 0 : failures, lock, a.id),
      note(0, lock ? 'applicant: wrong PIN, locked' : 'applicant: wrong PIN'),
    ]);
    throw new HttpError(401, 'Wrong mobile number or PIN.');
  }
  const company = await db.prepare('SELECT id, status, valid_till, grace_days FROM companies WHERE id = ?').bind(companyId).first();
  assertNotBlocked(licenceOf(company));
  const m = await memberForMobile(db, companyId, mobile);
  if (m && !m.has_login) {
    const s = await memberSession(db, companyId, m.id);
    await db.batch([
      db.prepare(`INSERT INTO member_logins (person_id, company_id, password_hash, must_change, active, failed_attempts, locked_until, issued_at, issued_by, last_sign_in)
        VALUES (?, ?, ?, 0, 1, 0, NULL, ?, NULL, ?)`).bind(m.id, companyId, a.pin_hash, now, now),
      db.prepare('UPDATE applicants SET failed_attempts = 0, locked_until = NULL, last_sign_in = ? WHERE id = ?').bind(now, a.id),
      ...s.stmts,
      note(1, 'applicant now a member: member app'),
    ]);
    return s.out;
  }
  const s = await applicantSession(db, companyId, a.id);
  await db.batch([
    db.prepare('UPDATE applicants SET failed_attempts = 0, locked_until = NULL, last_sign_in = ? WHERE id = ?').bind(now, a.id),
    ...s.stmts,
    note(1, 'applicant'),
  ]);
  return s.out;
}

// The signed-in applicant from "Authorization: Bearer <token>".
export async function authenticateApplicant(db, request) {
  const header = request.headers.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) throw new HttpError(401, 'Please sign in.');
  const hash = await sha256Hex(token);
  const row = await db.prepare(
    `SELECT s.last_seen, s.expires_at, s.company_id, a.id, a.name, a.mobile, a.email, a.city, a.occupation
       FROM applicant_sessions s JOIN applicants a ON a.id = s.applicant_id WHERE s.token_hash = ?`
  ).bind(hash).first();
  const now = nowIso();
  if (!row || row.expires_at <= now || addMinutes(row.last_seen, IDLE_DAYS * 24 * 60) <= now) {
    if (row) await db.prepare('DELETE FROM applicant_sessions WHERE token_hash = ?').bind(hash).run();
    throw new HttpError(401, 'Your session has ended. Please sign in again.');
  }
  if (addMinutes(row.last_seen, 1) <= now) await db.prepare('UPDATE applicant_sessions SET last_seen = ? WHERE token_hash = ?').bind(now, hash).run();
  return { token, companyId: row.company_id, applicant: { id: row.id, name: row.name, mobile: row.mobile, email: row.email, city: row.city, occupation: row.occupation } };
}
