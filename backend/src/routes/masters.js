// Members (persons), chit groups and enrollment.

import { bad, bool, clientId, conflict, date, extra, forbidden, int, json, notFound, oneOf, paise, photoData, readBody, str, todayIst } from '../lib/http.js';
import { can, ownTicketsOnly, requirePerm } from '../lib/auth.js';
import { auditStatement } from '../lib/books.js';
import { commissionOf, installmentOf } from '../lib/calc.js';
import { ledgerFor, loadGroup, loadGroupState } from '../lib/state.js';

const PERSON_ROLES = ['Member', 'Collection agent', 'Business agent', 'Agent', 'Guarantor', 'Staff', 'Marketer'];
const PAN_RE = /^[A-Z]{5}\d{4}[A-Z]$/;
const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;

// ---- persons ----

function personFields(b) {
  const pan = str(b, 'pan', { max: 10 });
  if (pan && !PAN_RE.test(pan.toUpperCase())) throw bad('PAN must look like ABCDE1234F.');
  const ifsc = str(b, 'ifsc', { max: 11 });
  if (ifsc && !IFSC_RE.test(ifsc.toUpperCase())) throw bad('IFSC must look like SBIN0001234.');
  const aadhaar = str(b, 'aadhaar_last4', { max: 4 });
  if (aadhaar && !/^\d{4}$/.test(aadhaar)) throw bad('Store only the last 4 digits of Aadhaar.');
  const roles = b.roles == null ? ['Member'] : b.roles;
  if (!Array.isArray(roles) || !roles.length || roles.some((r) => !PERSON_ROLES.includes(r))) throw bad(`Roles must be a list from: ${PERSON_ROLES.join(', ')}.`);
  return {
    title: str(b, 'title', { max: 10 }),
    name: str(b, 'name', { required: true }),
    relation_type: str(b, 'relation_type', { max: 10 }),
    relation_name: str(b, 'relation_name'),
    gender: str(b, 'gender', { max: 10 }),
    dob: date(b, 'dob', { label: 'date of birth' }),
    occupation: str(b, 'occupation'),
    employer: str(b, 'employer'),
    designation: str(b, 'designation'),
    monthly_income: paise(b, 'monthly_income'),
    pan: pan && pan.toUpperCase(),
    aadhaar_last4: aadhaar,
    gst_no: str(b, 'gst_no', { max: 15 }),
    bank_name: str(b, 'bank_name'),
    bank_account_no: str(b, 'bank_account_no', { max: 30 }),
    ifsc: ifsc && ifsc.toUpperCase(),
    roles_json: JSON.stringify(roles),
    entry_date: date(b, 'entry_date') || todayIst(),
    branch_id: str(b, 'branch_id'),
    extra_json: extra(b),
  };
}

const ADDRESS_KINDS = ['residential', 'office', 'correspondence'];
function addressStatements(db, personId, addresses) {
  if (addresses == null) return [];
  if (typeof addresses !== 'object' || Array.isArray(addresses)) throw bad('addresses must be an object keyed by residential, office or correspondence.');
  return Object.entries(addresses).map(([kind, a]) => {
    if (!ADDRESS_KINDS.includes(kind)) throw bad(`Address kind must be one of: ${ADDRESS_KINDS.join(', ')}.`);
    let mobile = str(a, 'mobile', { max: 20 });
    if (mobile) {
      const digits = mobile.replace(/[\s()-]/g, '').replace(/^(\+?91|0)(?=\d{10}$)/, '');
      if (!/^\d{10}$/.test(digits)) throw bad(`Mobile "${mobile}" must be a 10-digit number.`);
      mobile = digits;
    }
    return db.prepare(
      `INSERT INTO person_addresses (person_id, kind, door, street, area, city, district, state, pin, mobile, mobile2, email)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (person_id, kind) DO UPDATE SET door = excluded.door, street = excluded.street, area = excluded.area, city = excluded.city,
         district = excluded.district, state = excluded.state, pin = excluded.pin, mobile = excluded.mobile, mobile2 = excluded.mobile2, email = excluded.email`
    ).bind(personId, kind, str(a, 'door'), str(a, 'street'), str(a, 'area'), str(a, 'city'), str(a, 'district'), str(a, 'state'),
      str(a, 'pin', { max: 6 }), mobile, str(a, 'mobile2', { max: 15 }), str(a, 'email'));
  });
}

async function listPersons({ env, ctx, query }) {
  requirePerm(ctx, 'members');
  const q = (query.get('q') || '').trim();
  const role = query.get('role');
  const where = ['p.company_id = ?'];
  const vals = [ctx.companyId];
  if (q) { where.push('(p.name LIKE ? OR a.mobile LIKE ? OR p.old_code = ? OR CAST(p.member_no AS TEXT) = ?)'); vals.push(`%${q}%`, `%${q}%`, q, q); }
  if (role) { where.push('p.roles_json LIKE ?'); vals.push(`%"${role}"%`); }
  const { results } = await env.DB.prepare(
    `SELECT p.id, p.member_no, p.name, p.relation_type, p.relation_name, p.roles_json, p.active, a.mobile, a.city
       FROM persons p LEFT JOIN person_addresses a ON a.person_id = p.id AND a.kind = 'residential'
      WHERE ${where.join(' AND ')} ORDER BY p.name LIMIT 500`
  ).bind(...vals).all();
  return json(results.map((r) => ({ ...r, roles: JSON.parse(r.roles_json), roles_json: undefined })));
}

async function getPerson({ env, ctx, params }) {
  requirePerm(ctx, 'members');
  const [p, addrs, tickets] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM persons WHERE company_id = ? AND id = ?').bind(ctx.companyId, params.id),
    env.DB.prepare('SELECT * FROM person_addresses WHERE person_id = ?').bind(params.id),
    env.DB.prepare(
      `SELECT e.id, e.ticket_no, e.status, g.id AS group_id, g.name AS group_name FROM enrollments e JOIN chit_groups g ON g.id = e.group_id
        WHERE e.person_id = ? ORDER BY g.name, e.ticket_no`
    ).bind(params.id),
  ]);
  const person = p.results[0];
  if (!person) throw notFound('Person');
  return json({ ...person, roles: JSON.parse(person.roles_json), roles_json: undefined, addresses: addrs.results, tickets: tickets.results });
}

async function createPerson({ request, env, ctx }) {
  requirePerm(ctx, 'members', 'edit');
  const b = await readBody(request);
  const f = personFields(b);
  const db = env.DB;
  const id = clientId(b);
  const cols = Object.keys(f);
  await db.batch([
    db.prepare(
      `INSERT INTO persons (id, company_id, member_no, old_code, ${cols.join(', ')})
       VALUES (?, ?, (SELECT COALESCE(MAX(member_no), 0) + 1 FROM persons WHERE company_id = ?), ?, ${cols.map(() => '?').join(', ')})`
    ).bind(id, ctx.companyId, ctx.companyId, str(b, 'old_code'), ...Object.values(f)),
    ...addressStatements(db, id, b.addresses),
    auditStatement(db, ctx, 'create', 'persons', id, `Person ${f.name} registered`, null, { ...f, addresses: b.addresses }),
  ]);
  const row = await db.prepare('SELECT member_no FROM persons WHERE id = ?').bind(id).first();
  return json({ id, member_no: row.member_no }, 201);
}

async function updatePerson({ request, env, ctx, params }) {
  requirePerm(ctx, 'members', 'edit');
  const db = env.DB;
  const old = await db.prepare('SELECT * FROM persons WHERE company_id = ? AND id = ?').bind(ctx.companyId, params.id).first();
  if (!old) throw notFound('Person');
  const b = await readBody(request);
  const f = personFields({ ...old, roles: JSON.parse(old.roles_json), extra: JSON.parse(old.extra_json || '{}'), ...b });
  await db.batch([
    db.prepare(`UPDATE persons SET ${Object.keys(f).map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).bind(...Object.values(f), old.id),
    ...addressStatements(db, old.id, b.addresses),
    auditStatement(db, ctx, 'update', 'persons', old.id, `Person ${f.name} changed`, old, { ...f, addresses: b.addresses }),
  ]);
  return json({ ok: true });
}

// ---- groups ----

const FINANCIAL = ['chit_amount', 'installments', 'installment_amount', 'commission_bp', 'gst_bp', 'dividend_timing', 'prized_pays', 'round_dividend_down', 'no_auction_installments', 'start_date'];

function groupFields(b) {
  const f = {
    branch_id: str(b, 'branch_id'),
    name: str(b, 'name', { required: true, max: 40, label: 'group name' }),
    series: str(b, 'series', { max: 20 }),
    chit_amount: paise(b, 'chit_amount', { required: true, min: 100, label: 'chit amount' }),
    installments: int(b, 'installments', { required: true, min: 2, max: 600, label: 'number of installments' }),
    installment_amount: paise(b, 'installment_amount', { min: 1, label: 'installment amount' }),
    auction_type: oneOf(b, 'auction_type', ['Monthly', 'Fortnightly', 'Weekly', 'Daily'], { fallback: 'Monthly' }),
    start_date: date(b, 'start_date', { required: true, label: 'commencement date' }),
    termination_date: date(b, 'termination_date'),
    pso_no: str(b, 'pso_no'),
    pso_date: date(b, 'pso_date'),
    bylaw_no: str(b, 'bylaw_no'),
    bylaw_date: date(b, 'bylaw_date'),
    registered_at: str(b, 'registered_at'),
    enrolment_fee: paise(b, 'enrolment_fee') ?? 0,
    commission_bp: int(b, 'commission_bp', { required: true, max: 10000, label: 'commission %' }),
    max_bid_bp: int(b, 'max_bid_bp', { max: 10000 }) ?? 4000,
    gst_bp: int(b, 'gst_bp', { max: 10000 }) ?? 0,
    late_fee_nps_bp: int(b, 'late_fee_nps_bp', { max: 10000 }) ?? 0,
    late_fee_ps_bp: int(b, 'late_fee_ps_bp', { max: 10000 }) ?? 0,
    late_fee_basis: oneOf(b, 'late_fee_basis', ['month', 'year'], { fallback: 'month' }),
    dividend_timing: oneOf(b, 'dividend_timing', ['same', 'next'], { fallback: 'same' }),
    prized_pays: oneOf(b, 'prized_pays', ['reduced', 'full'], { fallback: 'reduced' }),
    round_dividend_down: bool(b, 'round_dividend_down', 1),
    no_auction_installments: int(b, 'no_auction_installments') ?? 0,
    auction_method: oneOf(b, 'auction_method', ['both', 'bidding', 'lottery', 'company'], { fallback: 'both' }),
    lottery_discount_bp: int(b, 'lottery_discount_bp', { max: 10000 }) ?? 0,
    auction_day: int(b, 'auction_day', { min: 1, max: 31 }),
    auction_time_from: str(b, 'auction_time_from', { max: 5 }),
    auction_time_to: str(b, 'auction_time_to', { max: 5 }),
    status: oneOf(b, 'status', ['Forming', 'Running', 'Closed'], { fallback: 'Running' }),
    extra_json: extra(b),
  };
  if (f.max_bid_bp < f.commission_bp) throw bad('The bid ceiling cannot be lower than the commission.');
  if (f.no_auction_installments >= f.installments) throw bad('No-auction installments must be fewer than the installments.');
  return f;
}

async function listGroups({ env, ctx }) {
  requirePerm(ctx, 'groups');
  const { results } = await env.DB.prepare(
    `SELECT g.id, g.name, g.chit_amount, g.installments, g.installment_amount, g.commission_bp, g.start_date, g.status,
            (SELECT count(*) FROM enrollments e WHERE e.group_id = g.id AND e.status = 'Active') AS tickets_filled,
            (SELECT count(*) FROM auctions a WHERE a.group_id = g.id AND a.status = 'Active') AS auctions_held
       FROM chit_groups g WHERE g.company_id = ? ORDER BY g.name`
  ).bind(ctx.companyId).all();
  return json(results.map((g) => ({ ...g, installment: installmentOf(g), commission: commissionOf(g) })));
}

async function getGroup({ env, ctx, params }) {
  requirePerm(ctx, 'groups');
  const s = await loadGroupState(env.DB, ctx.companyId, params.id);
  const byTicket = new Map(s.enrollments.map((e) => [e.ticket_no, e]));
  const tickets = [];
  for (let t = 1; t <= s.g.installments; t++) {
    const e = byTicket.get(t);
    if (!e) { tickets.push({ ticket_no: t, status: 'Vacant' }); continue; }
    if (e.is_company) { tickets.push({ ticket_no: t, enrollment_id: e.id, status: 'Company' }); continue; }
    const L = ledgerFor(s, e);
    tickets.push({
      ticket_no: t, enrollment_id: e.id, person_id: e.person_id, name: e.person_name, mobile: e.mobile,
      status: L.prized ? 'PS' : 'NPS', won_auction_no: L.won_auction_no, balance: L.balance, arrears: L.arrears, penalty_due: L.penalty_due,
      collection_agent: e.collection_agent_name,
    });
  }
  return json({ ...s.g, installment: installmentOf(s.g), commission: commissionOf(s.g), auctions_held: s.auctions.length, tickets });
}

async function createGroup({ request, env, ctx }) {
  requirePerm(ctx, 'groups', 'edit');
  const b = await readBody(request);
  const f = groupFields(b);
  const db = env.DB;
  const id = clientId(b);
  const cols = Object.keys(f);
  await db.batch([
    db.prepare(`INSERT INTO chit_groups (id, company_id, ${cols.join(', ')}) VALUES (?, ?, ${cols.map(() => '?').join(', ')})`).bind(id, ctx.companyId, ...Object.values(f)),
    auditStatement(db, ctx, 'create', 'chit_groups', id, `Group ${f.name} created`, null, f),
  ]);
  return json({ id }, 201);
}

async function updateGroup({ request, env, ctx, params }) {
  requirePerm(ctx, 'groups', 'edit');
  const db = env.DB;
  const old = await loadGroup(db, ctx.companyId, params.id);
  const b = await readBody(request);
  const f = groupFields({ ...old, extra: JSON.parse(old.extra_json || '{}'), ...b });
  const held = await db.prepare("SELECT count(*) AS n FROM auctions WHERE group_id = ? AND status = 'Active'").bind(old.id).first();
  if (held.n > 0) {
    const changed = FINANCIAL.filter((k) => f[k] !== old[k]);
    if (changed.length) throw conflict(`Auctions have been held, so these can no longer change: ${changed.join(', ')}.`);
  }
  await db.batch([
    db.prepare(`UPDATE chit_groups SET ${Object.keys(f).map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).bind(...Object.values(f), old.id),
    auditStatement(db, ctx, 'update', 'chit_groups', old.id, `Group ${f.name} changed`, old, f),
  ]);
  return json({ ok: true });
}

// ---- enrollment ----

async function enrollFields(db, ctx, b, isCompany) {
  const personId = isCompany ? null : str(b, 'person_id', { required: true, label: 'member' });
  const ids = { person_id: personId, business_agent_id: str(b, 'business_agent_id'), collection_agent_id: str(b, 'collection_agent_id'), guarantor1_id: str(b, 'guarantor1_id'), guarantor2_id: str(b, 'guarantor2_id') };
  for (const [k, v] of Object.entries(ids)) {
    if (v && !(await db.prepare('SELECT 1 FROM persons WHERE company_id = ? AND id = ? AND active = 1').bind(ctx.companyId, v).first())) throw bad(`${k} is not a registered person.`);
  }
  return {
    ...ids,
    is_company: isCompany,
    enrolment_date: date(b, 'enrolment_date') || todayIst(),
    nominee_name: str(b, 'nominee_name'), nominee_relation: str(b, 'nominee_relation'), nominee_address: str(b, 'nominee_address', { max: 400 }),
    zone: str(b, 'zone'), area: str(b, 'area'), director: str(b, 'director'), payment_mode: str(b, 'payment_mode'), pass_book_no: str(b, 'pass_book_no'),
    agreement_done: bool(b, 'agreement_done'), intimation_card_done: bool(b, 'intimation_card_done'), introducer_incentive: paise(b, 'introducer_incentive'),
    extra_json: extra(b),
  };
}

async function enroll({ request, env, ctx }) {
  requirePerm(ctx, 'enroll', 'edit');
  const b = await readBody(request);
  const db = env.DB;
  const g = await loadGroup(db, ctx.companyId, str(b, 'group_id', { required: true, label: 'group' }));
  const ticket = int(b, 'ticket_no', { required: true, min: 1, max: g.installments, label: 'ticket number' });
  const isCompany = bool(b, 'is_company');
  const f = await enrollFields(db, ctx, b, isCompany);
  const taken = await db.prepare("SELECT 1 FROM enrollments WHERE group_id = ? AND ticket_no = ? AND status = 'Active'").bind(g.id, ticket).first();
  if (taken) throw conflict(`Ticket ${ticket} of ${g.name} is already taken.`);

  const id = clientId(b);
  const cols = Object.keys(f);
  await db.batch([
    db.prepare(`INSERT INTO enrollments (id, company_id, group_id, ticket_no, ${cols.join(', ')}) VALUES (?, ?, ?, ?, ${cols.map(() => '?').join(', ')})`)
      .bind(id, ctx.companyId, g.id, ticket, ...Object.values(f)),
    auditStatement(db, ctx, 'create', 'enrollments', id, `Ticket ${ticket} of ${g.name} given to ${isCompany ? 'the company' : f.person_id}`, null, f),
  ]);
  return json({ id, group_id: g.id, ticket_no: ticket }, 201);
}

// Agents, guarantors, nominee and documents can change. The holder changes only through a ticket transfer.
async function updateEnrollment({ request, env, ctx, params }) {
  requirePerm(ctx, 'enroll', 'edit');
  const db = env.DB;
  const old = await db.prepare("SELECT * FROM enrollments WHERE company_id = ? AND id = ? AND status = 'Active'").bind(ctx.companyId, params.id).first();
  if (!old) throw notFound('Ticket');
  const b = await readBody(request);
  const merged = { ...old, extra: JSON.parse(old.extra_json || '{}'), ...b };
  const f = await enrollFields(db, ctx, merged, old.is_company);
  if (f.person_id !== old.person_id) throw conflict('To give this ticket to another member, use a ticket transfer.');
  delete f.person_id;
  delete f.is_company;
  await db.batch([
    db.prepare(`UPDATE enrollments SET ${Object.keys(f).map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).bind(...Object.values(f), old.id),
    auditStatement(db, ctx, 'update', 'enrollments', old.id, `Ticket ${old.ticket_no} details changed`, old, f),
  ]);
  return json({ ok: true });
}

// ---- deleting (only records nothing else depends on) ----

async function deletePerson({ env, ctx, params }) {
  requirePerm(ctx, 'del', 'edit');
  const db = env.DB;
  const p = await db.prepare('SELECT * FROM persons WHERE company_id = ? AND id = ?').bind(ctx.companyId, params.id).first();
  if (!p) throw notFound('Person');
  const used = await db.prepare(
    `SELECT (SELECT count(*) FROM enrollments WHERE ? IN (person_id, business_agent_id, collection_agent_id, guarantor1_id, guarantor2_id))
          + (SELECT count(*) FROM receipts WHERE person_id = ? OR collection_agent_id = ?)
          + (SELECT count(*) FROM users WHERE person_id = ?) AS n`
  ).bind(p.id, p.id, p.id, p.id).first();
  if (used.n) throw conflict(`${p.name} holds tickets, is an agent or guarantor, or has receipts, so cannot be deleted.`);
  await db.batch([
    db.prepare('DELETE FROM person_addresses WHERE person_id = ?').bind(p.id),
    db.prepare('DELETE FROM member_logins WHERE person_id = ?').bind(p.id),
    db.prepare('DELETE FROM person_photos WHERE person_id = ?').bind(p.id),
    db.prepare('DELETE FROM persons WHERE id = ?').bind(p.id),
    auditStatement(db, ctx, 'delete', 'persons', p.id, `Person ${p.name} deleted`, p),
  ]);
  return json({ ok: true });
}

async function deleteGroup({ env, ctx, params }) {
  requirePerm(ctx, 'del', 'edit');
  const db = env.DB;
  const g = await loadGroup(db, ctx.companyId, params.id);
  const used = await db.prepare('SELECT (SELECT count(*) FROM auctions WHERE group_id = ?) + (SELECT count(*) FROM receipts WHERE group_id = ?) AS n').bind(g.id, g.id).first();
  if (used.n) throw conflict(`${g.name} has auctions or receipts, so it cannot be deleted. Close it instead.`);
  await db.batch([
    db.prepare('DELETE FROM enrollments WHERE group_id = ?').bind(g.id),
    db.prepare('DELETE FROM group_deposits WHERE group_id = ?').bind(g.id),
    db.prepare('DELETE FROM chit_groups WHERE id = ?').bind(g.id),
    auditStatement(db, ctx, 'delete', 'chit_groups', g.id, `Group ${g.name} deleted`, g),
  ]);
  return json({ ok: true });
}

async function deleteEnrollment({ env, ctx, params }) {
  requirePerm(ctx, 'del', 'edit');
  const db = env.DB;
  const e = await db.prepare('SELECT * FROM enrollments WHERE company_id = ? AND id = ?').bind(ctx.companyId, params.id).first();
  if (!e) throw notFound('Ticket');
  const used = await db.prepare('SELECT (SELECT count(*) FROM receipts WHERE enrollment_id = ?) + (SELECT count(*) FROM auctions WHERE winner_enrollment_id = ?) AS n').bind(e.id, e.id).first();
  if (used.n) throw conflict(`Ticket ${e.ticket_no} has receipts or has won, so its enrolment cannot be deleted.`);
  await db.batch([
    db.prepare('DELETE FROM enrollments WHERE id = ?').bind(e.id),
    auditStatement(db, ctx, 'delete', 'enrollments', e.id, `Enrolment of ticket ${e.ticket_no} deleted`, e),
  ]);
  return json({ ok: true });
}

// ---- member photos: read one at a time, set or replaced by the office ----

async function getPhoto({ env, ctx, params }) {
  if (!can(ctx, 'members') && !can(ctx, 'reports') && !can(ctx, 'receipts')) throw forbidden();
  const p = await env.DB.prepare('SELECT id FROM persons WHERE company_id = ? AND id = ?').bind(ctx.companyId, params.id).first();
  if (!p) throw notFound('Person');
  const row = await env.DB.prepare('SELECT photo, source, taken_at FROM person_photos WHERE person_id = ?').bind(p.id).first();
  return json(row || { photo: null });
}

async function setPhoto({ request, env, ctx, params }) {
  requirePerm(ctx, 'members', 'edit');
  const db = env.DB;
  const p = await db.prepare('SELECT id, name FROM persons WHERE company_id = ? AND id = ?').bind(ctx.companyId, params.id).first();
  if (!p) throw notFound('Person');
  const b = await readBody(request);
  const had = await db.prepare('SELECT source, taken_at FROM person_photos WHERE person_id = ?').bind(p.id).first();
  if (b.photo === null || b.photo === '') {
    await db.batch([
      db.prepare('DELETE FROM person_photos WHERE person_id = ?').bind(p.id),
      auditStatement(db, ctx, 'update', 'persons', p.id, `Photo of ${p.name} removed`, had),
    ]);
    return json({ ok: true });
  }
  const photo = photoData(b.photo);
  await db.batch([
    db.prepare(
      `INSERT INTO person_photos (person_id, company_id, photo, source, taken_by) VALUES (?, ?, ?, 'office', ?)
       ON CONFLICT (person_id) DO UPDATE SET photo = excluded.photo, source = 'office', taken_by = excluded.taken_by, taken_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
    ).bind(p.id, ctx.companyId, photo, ctx.user?.id || null),
    auditStatement(db, ctx, 'update', 'persons', p.id, `Photo of ${p.name} ${had ? 'replaced' : 'added'} by the office`, had),
  ]);
  return json({ ok: true });
}

// ---- surety documents sent by prized subscribers: list, open, accept or reject ----

async function listDocs({ env, ctx, query }) {
  if (!can(ctx, 'members') && !can(ctx, 'payable')) throw forbidden();
  const st = query.get('status');
  const { results } = await env.DB.prepare(
    `SELECT d.id, d.doc_type, d.other_name, d.file_name, d.mime, d.size, d.status, d.reason, d.submitted_at, d.reviewed_at, d.person_id,
            p.name AS person_name, p.member_no, d.enrollment_id, COALESCE(e.ticket_no, d.ticket_no) AS ticket_no, COALESCE(g.name, d.group_name) AS group_name, u.name AS reviewed_by
       FROM member_docs d JOIN persons p ON p.id = d.person_id LEFT JOIN enrollments e ON e.id = d.enrollment_id LEFT JOIN chit_groups g ON g.id = e.group_id
       LEFT JOIN users u ON u.id = d.reviewed_by
      WHERE d.company_id = ? ${st ? 'AND d.status = ?' : ''} ORDER BY d.submitted_at DESC LIMIT 500`
  ).bind(...(st ? [ctx.companyId, st] : [ctx.companyId])).all();
  return json(results);
}

async function getDoc({ env, ctx, params }) {
  if (!can(ctx, 'members') && !can(ctx, 'payable')) throw forbidden();
  const d = await env.DB.prepare('SELECT id, mime, file_name, data FROM member_docs WHERE company_id = ? AND id = ?').bind(ctx.companyId, params.id).first();
  if (!d) throw notFound('Document');
  return json(d);
}

async function reviewDoc({ request, env, ctx, params }) {
  requirePerm(ctx, 'members', 'edit');
  const db = env.DB;
  const d = await db.prepare(
    `SELECT d.id, d.doc_type, d.other_name, d.status, COALESCE(e.ticket_no, d.ticket_no) AS ticket_no, COALESCE(g.name, d.group_name) AS group_name
       FROM member_docs d LEFT JOIN enrollments e ON e.id = d.enrollment_id LEFT JOIN chit_groups g ON g.id = e.group_id
      WHERE d.company_id = ? AND d.id = ?`
  ).bind(ctx.companyId, params.id).first();
  if (!d) throw notFound('Document');
  const b = await readBody(request);
  const status = oneOf(b, 'status', ['Accepted', 'Rejected'], { required: true, label: 'Accepted or Rejected' });
  const reason = status === 'Rejected' ? str(b, 'reason', { max: 300, label: 'the reason' }) : null;
  if (status === 'Rejected' && !reason) throw bad('Write why the document is rejected, so the subscriber can send the right one.');
  await db.batch([
    db.prepare("UPDATE member_docs SET status = ?, reason = ?, reviewed_by = ?, reviewed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").bind(status, reason, ctx.user?.id || null, d.id),
    auditStatement(db, ctx, 'update', 'member_docs', d.id, `Surety document (${d.doc_type === 'Other' ? d.other_name : d.doc_type}) of ${d.group_name} ticket ${d.ticket_no} ${status.toLowerCase()}${reason ? ': ' + reason : ''}`, { status: d.status }, { status, reason }),
  ]);
  return json({ ok: true });
}

// One ticket's account copy: dues by installment, receipts and penalty.
async function accountCopy({ env, ctx, params, query }) {
  const db = env.DB;
  const e = await db.prepare('SELECT * FROM enrollments WHERE company_id = ? AND id = ?').bind(ctx.companyId, params.id).first();
  if (!e) throw notFound('Ticket');
  const own = ownTicketsOnly(ctx) && e.collection_agent_id === ctx.user.person_id;
  if (!own && !can(ctx, 'reports') && !can(ctx, 'receipts')) throw forbidden();
  if (ownTicketsOnly(ctx) && !own) throw forbidden('This ticket is not assigned to you.');
  const s = await loadGroupState(db, ctx.companyId, e.group_id);
  const asOf = query.get('as_of') || todayIst();
  const L = ledgerFor(s, e, asOf);
  const person = e.person_id ? await db.prepare('SELECT id, member_no, name FROM persons WHERE id = ?').bind(e.person_id).first() : null;
  const receipts = s.receipts.filter((r) => r.enrollment_id === e.id).map((r) => ({
    id: r.id, receipt_no: r.receipt_no, receipt_date: r.receipt_date, mode: r.mode, amount: r.amount, penalty: r.penalty, enrolment_fee: r.enrolment_fee, insts: r.insts,
  }));
  return json({ group: { id: s.g.id, name: s.g.name }, ticket_no: e.ticket_no, person, as_of: asOf, ...L, receipts });
}

export const masterRoutes = [
  ['GET', '/api/persons', listPersons],
  ['POST', '/api/persons', createPerson],
  ['GET', '/api/persons/:id', getPerson],
  ['PATCH', '/api/persons/:id', updatePerson],
  ['DELETE', '/api/persons/:id', deletePerson],
  ['GET', '/api/persons/:id/photo', getPhoto],
  ['GET', '/api/member-docs', listDocs],
  ['GET', '/api/member-docs/:id', getDoc],
  ['PATCH', '/api/member-docs/:id', reviewDoc],
  ['PUT', '/api/persons/:id/photo', setPhoto],
  ['GET', '/api/groups', listGroups],
  ['POST', '/api/groups', createGroup],
  ['GET', '/api/groups/:id', getGroup],
  ['PATCH', '/api/groups/:id', updateGroup],
  ['DELETE', '/api/groups/:id', deleteGroup],
  ['POST', '/api/enrollments', enroll],
  ['PATCH', '/api/enrollments/:id', updateEnrollment],
  ['DELETE', '/api/enrollments/:id', deleteEnrollment],
  ['GET', '/api/enrollments/:id/account', accountCopy],
];
