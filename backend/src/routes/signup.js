// Sign in with a code sent on WhatsApp, sign-up for people who are not members yet, and applications to join a chit.
//
// 1. POST /api/code/send   { company_code, mobile }        a 6-digit code goes to that WhatsApp number
// 2. POST /api/code/verify { company_code, mobile, code }  right code: a setup ticket, and who the number is (member, applicant, new)
// 3. POST /api/code/finish { company_code, ticket, pin, name, email, city, occupation }
//    member: their member app login gets this PIN; applicant: new PIN; new: signs up. Answers like /api/login.
// After that, every day: /api/login with mobile + PIN (routes/auth.js).
//
// The code goes by the company's WhatsApp number on Meta (worker secret META_WA_<CODE>_TOKEN, number id META_WA_<CODE>_PHONE),
// with an approved Authentication template named in the worker variable META_WA_<CODE>_CODE_TPL. Until all three are there,
// code sign-in and sign-up stay hidden (the sign-in page asks /api/brand). For tests only, CODE_TEST=1 (local wrangler dev)
// sends nothing and returns the code.

import { HttpError, bad, conflict, forbidden, json, newId, notFound, nowIso, readBody, str, todayIst } from '../lib/http.js';
import { checkPin, hashPassword, mobileOf, requirePerm, sha256Hex } from '../lib/auth.js';
import { auditStatement } from '../lib/books.js';
import { applicantSession, authenticateApplicant, memberForMobile, memberSession, newToken } from '../lib/applicant.js';
import { companyIdFrom } from './auth.js';

const GRAPH = 'https://graph.facebook.com/v21.0/';
const META_PHONE = { SHAKAMBARI: '1515070351690683' };
const CODE_MINUTES = 10, TICKET_MINUTES = 15, MAX_TRIES = 5, PER_DAY = 5, PER_IP_HOUR = 15, GAP_SECONDS = 60;
const addMinutes = (iso, m) => new Date(Date.parse(iso) + m * 60e3).toISOString();
const parse = (s) => { try { return JSON.parse(s || '{}') || {}; } catch { return {}; } };
const clean = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, n);

// how codes are sent for this company: { test } or { cm, tpl, lang } (ChatMitra, CHATMITRA_<CODE>_TOKEN) or { token, phone, tpl, lang } (Meta) or null (not ready)
export async function codeSender(env, db, companyId) {
  if (env.CODE_TEST === '1') return { test: true };
  const r = await db.prepare('SELECT code FROM companies WHERE id = ?').bind(companyId).first();
  if (!r || !r.code) return null;
  const C = String(r.code).toUpperCase().replace(/[^A-Z0-9]/g, '_');
  const token = env['META_WA_' + C + '_TOKEN'], phone = env['META_WA_' + C + '_PHONE'] || META_PHONE[C], tpl = env['META_WA_' + C + '_CODE_TPL'];
  const lang = env['META_WA_' + C + '_CODE_LANG'] || 'en', cm = String(env['CHATMITRA_' + C + '_TOKEN'] || '').replace(/^\s*Bearer\s+/i, '').replace(/[^\x21-\x7e]/g, '');
  if (cm && tpl) return { cm, tpl, lang };
  return token && phone && tpl ? { token, phone, tpl, lang } : null;
}

// a WhatsApp Authentication template: the code in the text and in the "Copy code" button
async function sendCode(k, mobile, code) {
  if (k.cm) return cmCode(k, mobile, code);
  let res, j = null;
  try {
    res = await fetch(GRAPH + k.phone + '/messages', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + k.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp', to: '91' + mobile, type: 'template',
        template: { name: k.tpl, language: { code: k.lang }, components: [
          { type: 'body', parameters: [{ type: 'text', text: code }] },
          { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: code }] },
        ] },
      }),
    });
    j = await res.json().catch(() => null);
  } catch (e) { return 'Could not reach WhatsApp. Please try again.'; }
  if (res.ok && j && j.messages && j.messages[0]) return null;
  const er = (j && j.error) || {};
  console.error('WhatsApp code not sent', res.status, er.code, er.message);
  if (Number(er.code) === 131026 || Number(er.code) === 131030) return 'This number is not on WhatsApp. Please contact the office.';
  return 'The code could not be sent on WhatsApp just now. Please try again in a few minutes.';
}

// the same through ChatMitra (Meta's template format inside ChatMitra's envelope)
async function cmCode(k, mobile, code) {
  let res, j = null;
  try {
    res = await fetch('https://backend.chatmitra.com/developer/api/send_message', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + k.cm, 'Content-Type': 'application/json' },
      body: JSON.stringify({ recipient_mobile_number: '91' + mobile, messages: [{ kind: 'template', template: { name: k.tpl, language: k.lang, components: [
        { type: 'body', parameters: [{ type: 'text', text: code }] },
        { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: code }] },
      ] } }] }),
    });
    j = await res.json().catch(() => null);
  } catch (e) { return 'Could not reach WhatsApp. Please try again.'; }
  const refused = !j || j.success === false || j.status === false || String(j.status || '').toLowerCase() === 'error' || !!j.error;
  if (res.ok && !refused) return null;
  console.error('WhatsApp code not sent (ChatMitra)', res.status, JSON.stringify(j || {}).slice(0, 300));
  return 'The code could not be sent on WhatsApp just now. Please try again in a few minutes.';
}

const sixDigits = () => { const a = new Uint32Array(1); crypto.getRandomValues(a); return String(100000 + (a[0] % 900000)); };
const mobileIn = (b) => { const m = mobileOf(b.mobile); if (!m) throw bad('Enter your 10-digit mobile number.'); return m; };

async function send({ request, env }) {
  const b = await readBody(request);
  const db = env.DB, companyId = await companyIdFrom(db, b), mobile = mobileIn(b);
  const k = await codeSender(env, db, companyId);
  if (!k) throw new HttpError(503, 'Sign-in with a WhatsApp code is not ready yet. Please contact the office.');
  const ip = request.headers.get('cf-connecting-ip') || '';
  const now = nowIso();
  const [last, day, perIp] = await db.batch([
    db.prepare('SELECT created_at FROM login_codes WHERE company_id = ? AND mobile = ? ORDER BY created_at DESC LIMIT 1').bind(companyId, mobile),
    db.prepare('SELECT count(*) AS n FROM login_codes WHERE company_id = ? AND mobile = ? AND created_at > ?').bind(companyId, mobile, addMinutes(now, -24 * 60)),
    db.prepare('SELECT count(*) AS n FROM login_codes WHERE ip = ? AND created_at > ?').bind(ip, addMinutes(now, -60)),
  ]);
  const l = last.results[0];
  if (l && Date.parse(now) - Date.parse(l.created_at) < GAP_SECONDS * 1000) throw new HttpError(429, 'A code was just sent. Please wait a minute before asking again.');
  if (day.results[0].n >= PER_DAY) throw new HttpError(429, 'Too many codes for this number today. Please try tomorrow, or contact the office.');
  if (ip && perIp.results[0].n >= PER_IP_HOUR) throw new HttpError(429, 'Too many codes asked from here. Please try again later.');
  const id = newId(), code = sixDigits();
  await db.prepare('INSERT INTO login_codes (id, company_id, mobile, code_hash, ip, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(id, companyId, mobile, await sha256Hex(id + ':' + code), ip, now, addMinutes(now, CODE_MINUTES)).run();
  if (k.test) return json({ sent: true, minutes: CODE_MINUTES, test_code: code });
  const err = await sendCode(k, mobile, code);
  if (err) {
    await db.prepare('DELETE FROM login_codes WHERE id = ?').bind(id).run();
    throw new HttpError(502, err);
  }
  return json({ sent: true, minutes: CODE_MINUTES });
}

// who a verified number is
async function whoIs(db, companyId, mobile) {
  const m = await memberForMobile(db, companyId, mobile);
  if (m) return { who: 'member', name: m.name, off: m.has_login && !m.active };
  const a = await db.prepare('SELECT name FROM applicants WHERE company_id = ? AND mobile = ?').bind(companyId, mobile).first();
  return a ? { who: 'applicant', name: a.name } : { who: 'new', name: '' };
}

async function verify({ request, env }) {
  const b = await readBody(request);
  const db = env.DB, companyId = await companyIdFrom(db, b), mobile = mobileIn(b);
  const code = String(b.code || '').replace(/\D/g, '');
  if (code.length !== 6) throw bad('Enter the 6-digit code from WhatsApp.');
  const now = nowIso();
  const row = await db.prepare('SELECT * FROM login_codes WHERE company_id = ? AND mobile = ? AND verified_at IS NULL ORDER BY created_at DESC LIMIT 1').bind(companyId, mobile).first();
  if (!row || row.expires_at <= now) throw bad('This code has expired. Ask for a new code.');
  if (row.tries >= MAX_TRIES) throw bad('Too many wrong codes. Ask for a new code.');
  if ((await sha256Hex(row.id + ':' + code)) !== row.code_hash) {
    await db.prepare('UPDATE login_codes SET tries = tries + 1 WHERE id = ?').bind(row.id).run();
    throw bad(row.tries + 1 >= MAX_TRIES ? 'Wrong code. Ask for a new code.' : 'Wrong code. Please check the WhatsApp message and try again.');
  }
  const who = await whoIs(db, companyId, mobile);
  if (who.off) throw forbidden('Your app login is switched off. Please contact the office.');
  const ticket = newToken();
  await db.prepare('UPDATE login_codes SET verified_at = ?, ticket_hash = ? WHERE id = ?').bind(now, await sha256Hex(ticket), row.id).run();
  return json({ ticket, who: who.who, name: who.name, minutes: TICKET_MINUTES });
}

const profileOf = (b) => ({
  name: clean(b.name, 120), email: clean(b.email, 120).toLowerCase(), city: clean(b.city, 80), occupation: clean(b.occupation, 80),
});
function checkProfile(p) {
  if (p.name.length < 2) throw bad('Enter your full name.');
  if (p.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email)) throw bad('The email address does not look right.');
  if (!p.city) throw bad('Enter your city or area.');
}

async function finish({ request, env }) {
  const b = await readBody(request);
  const db = env.DB, companyId = await companyIdFrom(db, b);
  if (typeof b.ticket !== 'string' || !b.ticket) throw bad('Please start again: ask for a new code.');
  const now = nowIso();
  const row = await db.prepare('SELECT * FROM login_codes WHERE company_id = ? AND ticket_hash = ?').bind(companyId, await sha256Hex(b.ticket)).first();
  if (!row || row.used_at || addMinutes(row.verified_at, TICKET_MINUTES) <= now) throw bad('This took too long. Please ask for a new code.');
  const pin = String(b.pin || '');
  const err = checkPin(pin);
  if (err) throw bad(err.replace('password', 'PIN'));
  const mobile = row.mobile, hash = await hashPassword(pin);
  const used = db.prepare('UPDATE login_codes SET used_at = ? WHERE id = ?').bind(now, row.id);
  const note = (detail) => db.prepare('INSERT INTO sign_ins (id, company_id, username, user_id, ok, detail, ip) VALUES (?, ?, ?, NULL, 1, ?, ?)')
    .bind(crypto.randomUUID(), companyId, 'code:' + mobile, detail, request.headers.get('cf-connecting-ip'));
  const m = await memberForMobile(db, companyId, mobile);
  if (m) {
    if (m.has_login && !m.active) throw forbidden('Your app login is switched off. Please contact the office.');
    const s = await memberSession(db, companyId, m.id);
    await db.batch([
      db.prepare(`INSERT INTO member_logins (person_id, company_id, password_hash, must_change, active, failed_attempts, locked_until, issued_at, issued_by, last_sign_in)
        VALUES (?, ?, ?, 0, 1, 0, NULL, ?, NULL, ?)
        ON CONFLICT (person_id) DO UPDATE SET password_hash = excluded.password_hash, must_change = 0, failed_attempts = 0, locked_until = NULL, last_sign_in = excluded.last_sign_in`)
        .bind(m.id, companyId, hash, now, now),
      // other phones signed in with the old password are signed out
      db.prepare('DELETE FROM member_sessions WHERE person_id = ?').bind(m.id),
      ...s.stmts, used, note(m.has_login ? 'member app: PIN set by WhatsApp code' : 'member app: first sign-in by WhatsApp code'),
    ]);
    return json(s.out);
  }
  const a = await db.prepare('SELECT id FROM applicants WHERE company_id = ? AND mobile = ?').bind(companyId, mobile).first();
  if (a) {
    const s = await applicantSession(db, companyId, a.id);
    await db.batch([
      db.prepare('UPDATE applicants SET pin_hash = ?, failed_attempts = 0, locked_until = NULL, last_sign_in = ? WHERE id = ?').bind(hash, now, a.id),
      db.prepare('DELETE FROM applicant_sessions WHERE applicant_id = ?').bind(a.id),
      ...s.stmts, used, note('applicant: PIN set by WhatsApp code'),
    ]);
    return json(s.out);
  }
  const p = profileOf(b);
  checkProfile(p);
  const id = newId(), s = await applicantSession(db, companyId, id);
  await db.batch([
    db.prepare('INSERT INTO applicants (id, company_id, mobile, name, email, city, occupation, pin_hash, created_at, last_sign_in) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, companyId, mobile, p.name, p.email || null, p.city, p.occupation || null, hash, now, now),
    ...s.stmts, used, note('applicant: signed up'),
  ]);
  return json(s.out, 201);
}

// ---- what applicants (and members) see: the company, chits open to join, contact ----

// office-ticked groups (settings_json.applyGroups) and the sign-in page cards (settings_json.openGroups)
function openChits(set) {
  const today = todayIst();
  const ag = set.applyGroups || {}, og = set.openGroups || {};
  const groups = (Array.isArray(ag.groups) ? ag.groups : []).map((g) => ({ ...g, kind: 'group' }));
  const cards = (Array.isArray(og.groups) ? og.groups : []).filter((g) => !g.start || g.start >= today)
    .map((g) => ({ key: 'card:' + g.amount + ':' + g.n + ':' + (g.start || ''), amount: g.amount, n: g.n, inst: g.inst, start: g.start || '', note: g.note || '', kind: 'card' }));
  return { company: ag.company || null, phone: og.phone || '', chits: [...groups, ...cards] };
}

async function companyInfo(db, companyId) {
  const co = await db.prepare('SELECT name, phone, email, city, brand_json, settings_json FROM companies WHERE id = ?').bind(companyId).first();
  const set = parse(co.settings_json), b = parse(co.brand_json), oc = openChits(set), c = oc.company || {};
  return {
    company: { name: c.name || b.display_name || co.name, addr: c.addr || co.city || '', phone: c.phone || oc.phone || co.phone || '', mobile: c.mobile || '',
      email: c.email || co.email || '', web: c.web || b.website || '', logo: b.logo || null, color: b.color || null, accent: b.accent || null },
    chits: oc.chits,
  };
}

const APP_COLS = 'id, group_key, group_label, tickets, status, reason, created_at, decided_at';
async function myApplications(db, companyId, col, id) {
  const { results } = await db.prepare(`SELECT ${APP_COLS} FROM chit_applications WHERE company_id = ? AND ${col} = ? ORDER BY created_at DESC LIMIT 30`).bind(companyId, id).all();
  return results;
}

async function applicantHome({ request, env }) {
  const db = env.DB, ctx = await authenticateApplicant(db, request);
  // made a member by the office: sign in again to open the member pages
  if (await memberForMobile(db, ctx.companyId, ctx.applicant.mobile)) return json({ member_now: true });
  return json({ me: ctx.applicant, ...(await companyInfo(db, ctx.companyId)), applications: await myApplications(db, ctx.companyId, 'applicant_id', ctx.applicant.id) });
}

async function applicantProfile({ request, env }) {
  const db = env.DB, ctx = await authenticateApplicant(db, request);
  const p = profileOf(await readBody(request));
  checkProfile(p);
  await db.prepare('UPDATE applicants SET name = ?, email = ?, city = ?, occupation = ? WHERE id = ?').bind(p.name, p.email || null, p.city, p.occupation || null, ctx.applicant.id).run();
  return json({ ok: true });
}

async function applicantLogout({ request, env }) {
  const db = env.DB, ctx = await authenticateApplicant(db, request);
  await db.prepare('DELETE FROM applicant_sessions WHERE token_hash = ?').bind(await sha256Hex(ctx.token)).run();
  return json({ ok: true });
}

// the full details asked when applying (the sign-up form is short)
const DETAILS = { rel_type: 10, rel_name: 120, dob: 10, gender: 10, address: 300, pincode: 6, occupation: 80, employer: 120, income: 12,
  aadhaar: 4, pan: 10, alt_mobile: 10, nominee: 120, nominee_rel: 40, nominee_age: 3, note: 300 };
function detailsOf(b, member) {
  const d = {};
  for (const [k, n] of Object.entries(DETAILS)) d[k] = clean(b[k], n);
  d.aadhaar = d.aadhaar.replace(/\D/g, ''); d.pan = d.pan.toUpperCase(); d.pincode = d.pincode.replace(/\D/g, '');
  // a member's details are with the office already: only what they give is checked
  if (!member && !d.rel_name) throw bad("Enter your father's or husband's name.");
  if ((!member || d.dob) && !/^\d{4}-\d{2}-\d{2}$/.test(d.dob)) throw bad('Enter your date of birth.');
  if (!member && !d.address) throw bad('Enter your full address.');
  if ((!member || d.pincode) && !/^\d{6}$/.test(d.pincode)) throw bad('Enter the 6-digit PIN code of your address.');
  if (d.aadhaar && !/^\d{4}$/.test(d.aadhaar)) throw bad('Give only the last 4 digits of your Aadhaar.');
  if (d.pan && !/^[A-Z]{5}\d{4}[A-Z]$/.test(d.pan)) throw bad('The PAN does not look right (like ABCDE1234F).');
  if (d.alt_mobile && !mobileOf(d.alt_mobile)) throw bad('The other mobile number does not look right.');
  if (!member && (!d.nominee || !d.nominee_rel)) throw bad("Enter the nominee's name and relation.");
  return d;
}

async function apply(db, companyId, who, b) {
  const { chits } = await companyInfo(db, companyId);
  const key = clean(b.group_key, 120), chit = chits.find((c) => c.key === key);
  if (!chit) throw bad('Choose one of the chits shown.');
  const tickets = Math.round(Number(b.tickets) || 1);
  if (tickets < 1 || tickets > 5) throw bad('Choose 1 to 5 tickets.');
  if (chit.kind === 'group' && chit.vacant && tickets > chit.vacant) throw bad(`Only ${chit.vacant} ticket${chit.vacant > 1 ? 's are' : ' is'} left in this chit.`);
  const details = detailsOf(b, who.col === 'person_id');
  const pend = await db.prepare(`SELECT count(*) AS n, sum(group_key = ?) AS same FROM chit_applications WHERE company_id = ? AND ${who.col} = ? AND status = 'Pending'`).bind(key, companyId, who.id).first();
  if (pend.same) throw conflict('You have already applied for this chit. The office will contact you.');
  if (pend.n >= 5) throw conflict('You have 5 applications waiting. Please wait for the office to look at them.');
  const label = chit.kind === 'group' ? `${chit.name} (₹${Number(chit.amount).toLocaleString('en-IN')}, ${chit.n} months)` : `₹${Number(chit.amount).toLocaleString('en-IN')} chit, ${chit.n} months${chit.start ? ', from ' + chit.start : ''}`;
  const id = newId();
  await db.prepare(`INSERT INTO chit_applications (id, company_id, applicant_id, person_id, mobile, name, group_key, group_label, tickets, details_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, companyId, who.col === 'applicant_id' ? who.id : null, who.col === 'person_id' ? who.id : null,
    who.mobile, who.name, key, label, tickets, JSON.stringify(details), nowIso()).run();
  return { id, label };
}

async function applicantApply({ request, env }) {
  const db = env.DB, ctx = await authenticateApplicant(db, request);
  const a = ctx.applicant;
  return json(await apply(db, ctx.companyId, { col: 'applicant_id', id: a.id, mobile: a.mobile, name: a.name }, await readBody(request)), 201);
}

async function withdraw(db, companyId, col, id, appId) {
  const r = await db.prepare(`UPDATE chit_applications SET status = 'Withdrawn', decided_at = ? WHERE id = ? AND company_id = ? AND ${col} = ? AND status = 'Pending'`).bind(nowIso(), appId, companyId, id).run();
  if (!r.meta.changes) throw bad('This application is no longer waiting.');
  return json({ ok: true });
}
async function applicantWithdraw({ request, env, params }) {
  const db = env.DB, ctx = await authenticateApplicant(db, request);
  return withdraw(db, ctx.companyId, 'applicant_id', ctx.applicant.id, params.id);
}

// members: join another chit from the member app
async function memberJoin({ env, ctx }) {
  const db = env.DB;
  return json({ ...(await companyInfo(db, ctx.companyId)), applications: await myApplications(db, ctx.companyId, 'person_id', ctx.member.id) });
}
async function memberApply({ request, env, ctx }) {
  const db = env.DB;
  const p = await db.prepare('SELECT name, app_mobile FROM persons WHERE id = ?').bind(ctx.member.id).first();
  return json(await apply(db, ctx.companyId, { col: 'person_id', id: ctx.member.id, mobile: (p && p.app_mobile) || '', name: (p && p.name) || ctx.member.name }, await readBody(request)), 201);
}
async function memberWithdraw({ env, ctx, params }) { return withdraw(env.DB, ctx.companyId, 'person_id', ctx.member.id, params.id); }

// ---- office ----

async function codeStatus({ env, ctx }) {
  requirePerm(ctx, 'members');
  const k = await codeSender(env, env.DB, ctx.companyId);
  return json({ on: !!k, test: !!(k && k.test) });
}

async function listApplications({ env, ctx, query }) {
  requirePerm(ctx, 'members');
  const st = ['Pending', 'Accepted', 'Rejected', 'Withdrawn'].includes(query.get('status')) ? query.get('status') : null;
  const { results } = await env.DB.prepare(
    `SELECT c.*, a.email, a.city, a.occupation AS a_occupation, u.name AS decided_by_name FROM chit_applications c
       LEFT JOIN applicants a ON a.id = c.applicant_id LEFT JOIN users u ON u.id = c.decided_by
      WHERE c.company_id = ? ${st ? 'AND c.status = ?' : ''} ORDER BY c.created_at DESC LIMIT 300`
  ).bind(...(st ? [ctx.companyId, st] : [ctx.companyId])).all();
  const pre = ctx.companyId + ':';
  return json(results.map((r) => ({ ...r, details: parse(r.details_json), details_json: undefined, member_pid: r.person_id && r.person_id.startsWith(pre) ? r.person_id.slice(pre.length) : null })));
}

async function pendingCount({ env, ctx }) {
  requirePerm(ctx, 'members');
  const r = await env.DB.prepare("SELECT count(*) AS n FROM chit_applications WHERE company_id = ? AND status = 'Pending'").bind(ctx.companyId).first();
  return json({ pending: r.n });
}

async function decide({ request, env, ctx, params }) {
  requirePerm(ctx, 'members', 'edit');
  const db = env.DB, b = await readBody(request);
  const row = await db.prepare('SELECT id, name, group_label, status FROM chit_applications WHERE id = ? AND company_id = ?').bind(params.id, ctx.companyId).first();
  if (!row) throw notFound('Application');
  const status = b.status === 'Accepted' ? 'Accepted' : b.status === 'Rejected' ? 'Rejected' : '';
  if (!status) throw bad('Accept or reject.');
  if (row.status !== 'Pending' && !(row.status === 'Accepted' && status === 'Accepted')) throw conflict(`This application is already ${row.status.toLowerCase()}.`);
  const reason = clean(b.reason, 300);
  if (status === 'Rejected' && !reason) throw bad('Give the reason, which the applicant will see.');
  const pid = clean(b.office_pid, 64) || null;
  await db.batch([
    db.prepare('UPDATE chit_applications SET status = ?, reason = ?, office_pid = COALESCE(?, office_pid), decided_by = ?, decided_at = ? WHERE id = ?')
      .bind(status, status === 'Rejected' ? reason : null, pid, ctx.user.id, nowIso(), row.id),
    auditStatement(db, ctx, 'update', 'chit_applications', row.id, `Application to join ${row.group_label} ${status.toLowerCase()}${status === 'Rejected' ? ': ' + reason : ''}`),
  ]);
  return json({ ok: true });
}

// the groups the office ticked "Show to new applicants", with the company's contact details
async function applyGroups({ request, env, ctx }) {
  requirePerm(ctx, 'groups', 'edit');
  const b = await readBody(request);
  const list = Array.isArray(b.groups) ? b.groups.slice(0, 40) : [];
  const amt = (v) => Math.max(0, Math.round(Number(v) || 0));
  const groups = list.map((g) => ({
    key: 'g:' + clean(g.id, 64), name: clean(g.name, 60), amount: amt(g.amount), n: Math.min(1000, amt(g.n)), inst: amt(g.inst),
    start: /^\d{4}-\d{2}-\d{2}$/.test(g.start || '') ? g.start : '', vacant: Math.min(1000, amt(g.vacant)), auction: clean(g.auction, 60), note: clean(g.note, 120),
  })).filter((g) => g.key.length > 2 && g.amount);
  const c = b.company || {};
  const company = { name: clean(c.name, 120), addr: clean(c.addr, 300), phone: clean(c.phone, 40), mobile: clean(c.mobile, 40), email: clean(c.email, 120), web: clean(c.web, 120) };
  const v = JSON.stringify({ h: clean(b.h, 32), at: nowIso(), company, groups });
  await env.DB.prepare("UPDATE companies SET settings_json = json_set(COALESCE(settings_json, '{}'), '$.applyGroups', json(?)) WHERE id = ?").bind(v, ctx.companyId).run();
  return json({ ok: true, saved: groups.length });
}
async function applyGroupsHash({ env, ctx }) {
  requirePerm(ctx, 'groups');
  const r = await env.DB.prepare("SELECT json_extract(settings_json, '$.applyGroups.h') AS h FROM companies WHERE id = ?").bind(ctx.companyId).first();
  return json({ h: (r && r.h) || null });
}

// The members who may sign in with a code: { pid, mno, name, mobile } from the office data, a part at a time.
// Answers with the members who have a login but no page yet, so the office sends their pages.
const shadowId = (companyId, pid) => companyId + ':' + pid;
async function directoryState({ env, ctx }) {
  requirePerm(ctx, 'members');
  const db = env.DB, c = ctx.companyId, pre = c + ':';
  const [h, want] = await db.batch([
    db.prepare("SELECT json_extract(settings_json, '$.mDirH') AS h FROM companies WHERE id = ?").bind(c),
    db.prepare('SELECT l.person_id FROM member_logins l WHERE l.company_id = ? AND NOT EXISTS (SELECT 1 FROM member_views v WHERE v.person_id = l.person_id) LIMIT 500').bind(c),
  ]);
  return json({ h: (h.results[0] && h.results[0].h) || null, want: want.results.map((r) => r.person_id).filter((id) => id.startsWith(pre)).map((id) => id.slice(pre.length)) });
}
async function saveDirectory({ request, env, ctx }) {
  requirePerm(ctx, 'members', 'edit');
  const db = env.DB, c = ctx.companyId, b = await readBody(request);
  const list = Array.isArray(b.list) ? b.list : [];
  if (list.length > 250) throw bad('Send at most 250 members at a time.');
  const stmts = [];
  for (const x of list) {
    const mno = Number(x.mno), mob = mobileOf(x.mobile);
    if (typeof x.pid !== 'string' || !x.pid || x.pid.length > 64 || !Number.isSafeInteger(mno) || mno < 1 || !mob) throw bad('A member in the list is not in the right form.');
    const id = shadowId(c, x.pid), name = clean(x.name, 200) || 'Member';
    stmts.push(db.prepare('UPDATE persons SET member_no = -rowid WHERE company_id = ? AND member_no = ? AND id != ?').bind(c, mno, id));
    stmts.push(db.prepare(`INSERT INTO persons (id, company_id, member_no, name, app_mobile, roles_json) VALUES (?, ?, ?, ?, ?, '["Member"]')
      ON CONFLICT (id) DO UPDATE SET member_no = excluded.member_no, name = excluded.name, app_mobile = excluded.app_mobile
      WHERE persons.member_no != excluded.member_no OR persons.name != excluded.name OR COALESCE(persons.app_mobile, '') != excluded.app_mobile`).bind(id, c, mno, name, mob));
  }
  if (b.last && typeof b.h === 'string') stmts.push(db.prepare("UPDATE companies SET settings_json = json_set(COALESCE(settings_json, '{}'), '$.mDirH', ?) WHERE id = ?").bind(b.h.slice(0, 32), c));
  if (stmts.length) await db.batch(stmts);
  return json({ ok: true, saved: list.length });
}

export const signupRoutes = [
  ['POST', '/api/code/send', send, { public: true }],
  ['POST', '/api/code/verify', verify, { public: true }],
  ['POST', '/api/code/finish', finish, { public: true }],
  ['GET', '/api/applicant/home', applicantHome, { public: true }],
  ['POST', '/api/applicant/profile', applicantProfile, { public: true }],
  ['POST', '/api/applicant/logout', applicantLogout, { public: true }],
  ['POST', '/api/applicant/apply', applicantApply, { public: true }],
  ['POST', '/api/applicant/apply/:id/withdraw', applicantWithdraw, { public: true }],
  ['GET', '/api/member/join', memberJoin, { member: true }],
  ['POST', '/api/member/apply', memberApply, { member: true }],
  ['POST', '/api/member/apply/:id/withdraw', memberWithdraw, { member: true }],
  ['GET', '/api/code/status', codeStatus],
  ['GET', '/api/applications', listApplications],
  ['GET', '/api/applications/count', pendingCount],
  ['PATCH', '/api/applications/:id', decide],
  ['GET', '/api/apply-groups', applyGroupsHash],
  ['POST', '/api/apply-groups', applyGroups],
  ['GET', '/api/member-directory', directoryState],
  ['POST', '/api/member-directory', saveDirectory],
];
