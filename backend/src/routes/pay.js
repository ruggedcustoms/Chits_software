// Online payments from the member app through the company's Cashfree account (see lib/cashfree.js and
// migrations/0011_online_payments.sql).
//   member: POST /api/member/pay           start a payment for one or more of their tickets
//           POST /api/member/pay/:id/check  after the gateway's page, ask whether it was paid
//   gateway: POST /api/pay/cashfree/:code   Cashfree's webhook message
//   office: GET  /api/online-payments                 the list (todo=1: paid, receipts not made yet)
//           POST /api/online-payments/:id/claim       this computer makes the receipts
//           POST /api/online-payments/:id/posted      the receipts are made
//           POST /api/online-payments/:id/check       ask the gateway again
// A payment is marked paid only after the server itself asks Cashfree for the order; the webhook and the
// app's check only say when to ask.

import { bad, forbidden, json, notFound, nowIso, readBody } from '../lib/http.js';
import { auditStatement } from '../lib/books.js';
import { requirePerm } from '../lib/auth.js';
import { cashfreeOf, testersOf, createOrder, getOrder, getPayments, webhookOk } from '../lib/cashfree.js';

const FEE_PCT = 2;                       // internet charges / convenience fee, % of the subscription paid
const MAX_TOTAL = 1_00_00_000 * 100;     // one crore, in paise
const CLAIM_MINUTES = 10;

const parse = (s, d = {}) => { try { return JSON.parse(s || ''); } catch { return d; } };
const paiseOf = (v) => Math.round(Number(v) * 100);
const rup = (p) => Math.round(p) / 100;
const canEdit = (ctx) => !!ctx.perms.all || Object.values(ctx.perms).includes('edit');

async function companyOf(db, id) {
  const co = await db.prepare('SELECT id, code, name, settings_json FROM companies WHERE id = ?').bind(id).first();
  if (!co) throw notFound('Company');
  const set = parse(co.settings_json);
  const pct = Number(set.payFeePct);
  const rate = Number.isFinite(pct) && pct >= 0 && pct <= 10 ? pct : FEE_PCT;
  // payFeeOff: the owner switched the fee off for a while (an offer); the % is kept for when it is switched on again
  return { ...co, feeRate: rate, feeOff: set.payFeeOff === true, feePct: set.payFeeOff === true ? 0 : rate };
}

// What the member app shows: whether paying online is on, the fee, and the member's recent online payments.
export async function payInfo(env, db, companyId, personId) {
  const co = await companyOf(db, companyId);
  const cf = await payable(env, db, co, personId);
  const { results } = await db.prepare(
    `SELECT id, items_json, amount, fee, total, status, paid_at, created_at, posted_at, receipts, bank_ref, cf_payment_id FROM online_payments
      WHERE company_id = ? AND person_id = ? AND (status = 'paid' OR created_at > ?) ORDER BY created_at DESC LIMIT 20`
  ).bind(companyId, personId, new Date(Date.now() - 864e5).toISOString()).all();
  return {
    pay: cf ? { on: true, gateway: 'cashfree', mode: cf.mode, feePct: co.feePct } : { on: false },
    online: results.map(viewOf),
  };
}

// The keys, when this member may pay online. With test (sandbox) keys only the testers may: their mobile numbers
// are in CF_<CODE>_TESTERS (comma separated), so real members never pay with test money.
async function payable(env, db, co, personId) {
  const cf = cashfreeOf(env, co.code);
  if (!cf || cf.mode !== 'sandbox') return cf;
  const p = await db.prepare('SELECT app_mobile FROM persons WHERE company_id = ? AND id = ?').bind(co.id, personId).first();
  const mob = String((p && p.app_mobile) || '');
  return mob && testersOf(env, co.code).includes(mob) ? cf : null;
}

const viewOf = (r) => ({
  id: r.id, status: r.status, amount: rup(r.amount), fee: rup(r.fee), total: rup(r.total), at: r.paid_at || r.created_at,
  posted: !!r.posted_at, receipts: r.receipts || '', ref: r.bank_ref || r.cf_payment_id || '',
  items: parse(r.items_json, []).map((i) => ({ chit: i.chit, group: i.group, ticket: i.ticket, amount: rup(i.amount), fee: rup(i.fee) })),
});

// ---- member ----

async function startPay({ request, env, ctx }) {
  if (ctx.mustChange) throw forbidden('Please set your own password first.');
  const db = env.DB;
  const co = await companyOf(db, ctx.companyId);
  const cf = await payable(env, db, co, ctx.member.id);
  if (!cf) throw bad('Paying online is not available yet. Please pay at the office.');
  const view = await db.prepare('SELECT data FROM member_views WHERE company_id = ? AND person_id = ?').bind(ctx.companyId, ctx.member.id).first();
  const page = parse(view && view.data);
  const chits = new Map((page.chits || []).map((c) => [c.id, c]));
  const b = await readBody(request);
  const list = Array.isArray(b.items) ? b.items : [];
  if (!list.length || list.length > 20) throw bad('Choose the tickets to pay for.');
  const items = [], seen = new Set();
  for (const x of list) {
    const c = chits.get(String(x && x.chit));
    if (!c) throw bad('A ticket is not one of yours.');
    if (seen.has(c.id)) throw bad('A ticket is listed twice.');
    seen.add(c.id);
    const amount = paiseOf(x.amount);
    if (!Number.isSafeInteger(amount) || amount < 100) throw bad(`Enter the amount for ${c.group} ticket ${c.ticket} (at least ₹1).`);
    items.push({ chit: c.id, group: c.group, ticket: c.ticket, amount, fee: Math.round(amount * co.feePct / 100) });
  }
  const amount = items.reduce((t, i) => t + i.amount, 0), fee = items.reduce((t, i) => t + i.fee, 0), total = amount + fee;
  if (total > MAX_TOTAL) throw bad('This is more than can be paid online at once. Please pay in parts or at the office.');
  const mob = String((page.member && page.member.mobile) || '').replace(/\D/g, '').slice(-10);
  if (!/^[6-9]\d{9}$/.test(mob)) throw bad('Your mobile number is not in the office records. Please ask the office to add it, then pay online.');
  const t = new Date(Date.now() + 5.5 * 3600e3).toISOString();
  const id = 'CM' + t.slice(2, 10).replace(/-/g, '') + t.slice(11, 19).replace(/:/g, '') + crypto.randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase();
  const origin = request.headers.get('origin') || '';
  const appUrl = /^https:\/\/[a-z0-9.-]+$/i.test(origin) || /^http:\/\/localhost(:\d+)?$/.test(origin) ? origin : 'https://chits-software.vercel.app';
  const self = new URL(request.url).origin;
  const name = String(ctx.member.name || page.member?.name || 'Member').replace(/[^A-Za-z0-9 .'-]/g, ' ').trim().slice(0, 100);
  const order = {
    order_id: id,
    order_amount: rup(total),
    order_currency: 'INR',
    customer_details: { customer_id: 'MEM' + String(ctx.member.member_no || 0), customer_name: name.length >= 3 ? name : 'Member ' + name, customer_phone: mob },
    order_meta: Object.assign({ return_url: `${appUrl}/apps/member.html?co=${encodeURIComponent(co.code)}&paid=${id}` }, self.startsWith('https://') ? { notify_url: `${self}/api/pay/cashfree/${encodeURIComponent(co.code)}` } : {}),
    order_note: ('Chit subscription ' + items.map((i) => i.group + '/' + i.ticket).join(', ')).slice(0, 200),
    order_tags: { member: String(page.member?.mno || ctx.member.member_no || '').slice(0, 50) || 'member' },
  };
  await db.prepare(`INSERT INTO online_payments (id, company_id, person_id, member_no, name, items_json, amount, fee, total, mode) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(id, ctx.companyId, ctx.member.id, ctx.member.member_no || null, ctx.member.name || '', JSON.stringify(items), amount, fee, total, cf.mode).run();
  let res;
  try {
    res = await createOrder(cf, order);
  } catch (e) {
    await db.prepare("UPDATE online_payments SET status = 'failed', checked_at = ? WHERE id = ?").bind(nowIso(), id).run();
    throw e;
  }
  await db.prepare('UPDATE online_payments SET cf_order_id = ? WHERE id = ?').bind(String(res.cf_order_id || ''), id).run();
  return json({ id, session: res.payment_session_id, mode: cf.mode, amount: rup(amount), fee: rup(fee), total: rup(total) }, 201);
}

// Asks Cashfree for the order and saves what it says. Returns the row as it now stands.
async function refresh(env, db, row) {
  if (row.status === 'paid') return row;
  const co = await companyOf(db, row.company_id);
  const cf = cashfreeOf(env, co.code);
  if (!cf) return row;
  const o = await getOrder(cf, row.id);
  const now = nowIso();
  if (o.order_status === 'PAID') {
    const pays = await getPayments(cf, row.id);
    const p = (Array.isArray(pays) ? pays : []).find((x) => x.payment_status === 'SUCCESS') || {};
    if (Math.round(Number(o.order_amount) * 100) !== row.total) {
      console.error('cashfree amount differs', row.id, o.order_amount, row.total);
      return row;
    }
    const paidAt = p.payment_completion_time || p.payment_time || now;
    const at = new Date(paidAt);
    const upd = await db.prepare(`UPDATE online_payments SET status = 'paid', cf_payment_id = ?, pay_group = ?, bank_ref = ?, paid_at = ?, checked_at = ? WHERE id = ? AND status != 'paid'`)
      .bind(String(p.cf_payment_id || ''), String(p.payment_group || ''), String(p.bank_reference || ''), isNaN(at) ? now : at.toISOString(), now, row.id).run();
    if (upd.meta.changes) {
      await db.prepare('INSERT INTO audit_log (id, company_id, user_id, action, entity, entity_id, summary) VALUES (?, ?, NULL, ?, ?, ?, ?)')
        .bind(crypto.randomUUID(), row.company_id, 'create', 'online_payments', row.id, `Online payment of ₹${rup(row.total)} by ${row.name || 'member'} (${row.member_no || ''}) received through Cashfree`).run();
    }
  } else if (o.order_status === 'EXPIRED' || o.order_status === 'TERMINATED') {
    await db.prepare("UPDATE online_payments SET status = 'expired', checked_at = ? WHERE id = ? AND status = 'created'").bind(now, row.id).run();
  } else {
    await db.prepare('UPDATE online_payments SET checked_at = ? WHERE id = ?').bind(now, row.id).run();
  }
  return db.prepare('SELECT * FROM online_payments WHERE id = ?').bind(row.id).first();
}

async function memberCheck({ env, ctx, params }) {
  const db = env.DB;
  const row = await db.prepare('SELECT * FROM online_payments WHERE id = ? AND company_id = ? AND person_id = ?').bind(params.id, ctx.companyId, ctx.member.id).first();
  if (!row) throw notFound('Payment');
  return json(viewOf(await refresh(env, db, row)));
}

// ---- Cashfree's webhook ----

async function webhook({ request, env, params }) {
  const db = env.DB;
  const co = await db.prepare('SELECT id, code FROM companies WHERE lower(code) = lower(?)').bind(params.code).first();
  const cf = co && cashfreeOf(env, co.code);
  if (!cf) return json({ ok: false }, 404);
  const raw = await request.text();
  if (!(await webhookOk(cf, request.headers.get('x-webhook-timestamp'), raw, request.headers.get('x-webhook-signature')))) return json({ error: 'bad signature' }, 401);
  const d = parse(raw);
  const id = d && d.data && d.data.order && d.data.order.order_id;
  if (!id) return json({ ok: true });
  const row = await db.prepare('SELECT * FROM online_payments WHERE id = ? AND company_id = ?').bind(String(id), co.id).first();
  if (row) await refresh(env, db, row);
  return json({ ok: true });
}

// ---- office ----

function staff(ctx) {
  if (ctx.perms.scope === 'own') throw forbidden();
  if (!ctx.perms.all && !ctx.perms.receipts) throw forbidden();
}

async function list({ env, ctx, query }) {
  staff(ctx);
  const db = env.DB;
  const todo = query.get('todo') === '1';
  const stale = new Date(Date.now() - CLAIM_MINUTES * 60e3).toISOString();
  const { results } = todo
    ? await db.prepare("SELECT * FROM online_payments WHERE company_id = ? AND status = 'paid' AND mode != 'sandbox' AND posted_at IS NULL AND (claimed_at IS NULL OR claimed_at < ?) ORDER BY paid_at LIMIT 50").bind(ctx.companyId, stale).all()
    : await db.prepare('SELECT * FROM online_payments WHERE company_id = ? AND created_at > ? ORDER BY created_at DESC LIMIT 500').bind(ctx.companyId, new Date(Date.now() - Math.min(366, Math.max(1, Number(query.get('days')) || 60)) * 864e5).toISOString()).all();
  return json(results.map((r) => ({
    ...viewOf(r), pid: String(r.person_id).split(':').slice(1).join(':'), member_no: r.member_no, name: r.name, mode: r.mode,
    pay_group: r.pay_group || '', cf_payment_id: r.cf_payment_id || '', bank_ref: r.bank_ref || '', paid_at: r.paid_at, created_at: r.created_at,
  })));
}

async function claim({ env, ctx, params }) {
  staff(ctx);
  if (!canEdit(ctx)) throw forbidden();
  const stale = new Date(Date.now() - CLAIM_MINUTES * 60e3).toISOString();
  const r = await env.DB.prepare("UPDATE online_payments SET claimed_at = ? WHERE id = ? AND company_id = ? AND status = 'paid' AND mode != 'sandbox' AND posted_at IS NULL AND (claimed_at IS NULL OR claimed_at < ?)")
    .bind(nowIso(), params.id, ctx.companyId, stale).run();
  return json({ ok: !!r.meta.changes });
}

async function posted({ request, env, ctx, params }) {
  staff(ctx);
  if (!canEdit(ctx)) throw forbidden();
  const b = await readBody(request);
  const db = env.DB;
  const rnos = String(b.receipts || '').slice(0, 300);
  const r = await db.prepare("UPDATE online_payments SET posted_at = ?, receipts = ? WHERE id = ? AND company_id = ? AND status = 'paid' AND posted_at IS NULL")
    .bind(nowIso(), rnos, params.id, ctx.companyId).run();
  if (r.meta.changes) await auditStatement(db, ctx, 'update', 'online_payments', params.id, `Receipts ${rnos} made for online payment ${params.id}`).run();
  return json({ ok: true });
}

async function officeCheck({ env, ctx, params }) {
  staff(ctx);
  const db = env.DB;
  const row = await db.prepare('SELECT * FROM online_payments WHERE id = ? AND company_id = ?').bind(params.id, ctx.companyId).first();
  if (!row) throw notFound('Payment');
  return json(viewOf(await refresh(env, db, row)));
}

// The internet charges / convenience fee members pay on top: the owner (or anyone who may change the settings)
// can switch it off for an offer and on again, and change the %.
async function feeGet({ env, ctx }) {
  staff(ctx);
  const co = await companyOf(env.DB, ctx.companyId);
  const cf = cashfreeOf(env, co.code);
  return json({ pct: co.feeRate, off: co.feeOff, charged: co.feePct, gateway: cf ? cf.mode : null });
}

async function feeSet({ request, env, ctx }) {
  requirePerm(ctx, 'settings', 'edit');
  const b = await readBody(request);
  const pct = Math.round(Number(b.pct) * 100) / 100;
  if (!Number.isFinite(pct) || pct < 0 || pct > 10) throw bad('Enter the fee as a % from 0 to 10.');
  const off = b.off === true;
  const db = env.DB;
  await db.batch([
    db.prepare("UPDATE companies SET settings_json = json_set(json_set(COALESCE(settings_json, '{}'), '$.payFeePct', ?), '$.payFeeOff', json(?)) WHERE id = ?").bind(pct, off ? 'true' : 'false', ctx.companyId),
    auditStatement(db, ctx, 'update', 'companies', ctx.companyId, off ? `Online payments: convenience fee switched OFF (members pay no fee; ${pct}% kept for later)` : `Online payments: convenience fee ON at ${pct}%`),
  ]);
  return json({ pct, off, charged: off ? 0 : pct });
}

export const payRoutes = [
  ['GET', '/api/online-payments/fee', feeGet],
  ['POST', '/api/online-payments/fee', feeSet],
  ['POST', '/api/member/pay', startPay, { member: true }],
  ['POST', '/api/member/pay/:id/check', memberCheck, { member: true }],
  ['POST', '/api/pay/cashfree/:code', webhook, { public: true }],
  ['GET', '/api/online-payments', list],
  ['POST', '/api/online-payments/:id/claim', claim],
  ['POST', '/api/online-payments/:id/posted', posted],
  ['POST', '/api/online-payments/:id/check', officeCheck],
];
