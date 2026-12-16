// Collection agent app (companies with shared office data).
// The office software sends each agent's list (agent_views); the agent signs in with a staff login of the role
// "Collection agent" linked to their person, reads only their own list, and records collections, which wait for
// the office to approve them (agent_collections). Amounts here are in rupees, the shape the app already uses.

import { bad, conflict, forbidden, json, newId, notFound, nowIso, readBody, str, todayIst } from '../lib/http.js';
import { auditStatement } from '../lib/books.js';

export const AGENT_ROLE = 'Collection agent';
const isAgent = (ctx) => !!ctx && ctx.role && ctx.role.name === AGENT_ROLE;
const canEditAny = (ctx) => !!ctx.perms.all || Object.values(ctx.perms).includes('edit');
const shadowId = (companyId, pid) => companyId + ':' + pid;
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const parse = (s, d) => { try { return JSON.parse(s); } catch { return d; } };

// The agent's office person id, from their login.
function agentKey(ctx) {
  if (!isAgent(ctx)) throw forbidden('This is for collection agents.');
  if (ctx.mustChange) throw forbidden('Please set your own password first.');
  const p = ctx.user.person_id || '';
  const pre = ctx.companyId + ':';
  if (!p.startsWith(pre)) throw forbidden('This login is not linked to an agent. Ask the office.');
  return p.slice(pre.length);
}

const colOut = (r) => ({
  id: r.id, no: r.slip_no, pid: r.pid, gid: r.gid, t: r.ticket, name: r.member_name, group: r.group_name, amt: r.amount, pen: r.penalty,
  mode: r.mode, ref: r.ref || '', chq: r.chq_no || '', bank: r.chq_bank || '', insts: parse(r.insts, []), date: r.col_date, time: r.col_time || '',
  status: r.status, receipt: r.receipt_no || '', reason: r.reason || '', at: r.created_at,
});

// The members an agent may collect from: their own list, or, when the office lets every agent see every subscriber,
// the shared list kept in parts '__all0', '__all1'... (page.all = how many parts).
async function membersOf(db, companyId, page) {
  if (!page) return [];
  if (!(page.all > 0)) return page.members || [];
  const keys = Array.from({ length: Math.min(page.all, 50) }, (_, i) => '__all' + i);
  const { results } = await db.prepare(`SELECT agent_key, data FROM agent_views WHERE company_id = ? AND agent_key IN (${keys.map(() => '?').join(',')})`).bind(companyId, ...keys).all();
  const by = new Map(results.map((r) => [r.agent_key, r.data]));
  return keys.flatMap((k) => (parse(by.get(k) || '', {}) || {}).members || []);
}

// ---- the agent ----

async function home({ env, ctx }) {
  const key = agentKey(ctx);
  const db = env.DB;
  const since = new Date(Date.now() - 62 * 864e5).toISOString().slice(0, 10);
  const [view, cols, notes, close, co] = await db.batch([
    db.prepare('SELECT data, updated_at FROM agent_views WHERE company_id = ? AND agent_key = ?').bind(ctx.companyId, key),
    db.prepare('SELECT * FROM agent_collections WHERE company_id = ? AND agent_key = ? AND (col_date >= ? OR status = ?) ORDER BY created_at').bind(ctx.companyId, key, since, 'pending'),
    db.prepare('SELECT pid, promise_date, note, created_at FROM agent_notes WHERE company_id = ? AND agent_key = ? AND created_at >= ? ORDER BY created_at').bind(ctx.companyId, key, since),
    db.prepare('SELECT * FROM agent_day_close WHERE company_id = ? AND agent_key = ? AND day = ?').bind(ctx.companyId, key, todayIst()),
    db.prepare('SELECT name, phone FROM companies WHERE id = ?').bind(ctx.companyId),
  ]);
  const v = view.results[0];
  const page = v ? parse(v.data, null) : null;
  const c = co.results[0] || {};
  return json({
    today: todayIst(),
    sent_at: v ? v.updated_at : null,
    company: (page && page.company) || { name: c.name || '', phone: c.phone || '' },
    agent: Object.assign({ name: ctx.user.name, code: ctx.user.username }, (page && page.agent) || {}),
    members: await membersOf(db, ctx.companyId, page),
    collections: cols.results.map(colOut),
    notes: notes.results.map((n) => ({ pid: n.pid, date: n.promise_date || '', note: n.note || '', at: n.created_at })),
    closed: close.results[0] || null,
  });
}

// One or more collections, sent when the phone is online (the slip number makes a repeat send harmless).
async function addCollections({ request, env, ctx }) {
  const key = agentKey(ctx);
  const db = env.DB;
  const b = await readBody(request);
  const list = Array.isArray(b.collections) ? b.collections : [b];
  if (!list.length || list.length > 50) throw bad('Send 1 to 50 collections.');
  const view = await db.prepare('SELECT data FROM agent_views WHERE company_id = ? AND agent_key = ?').bind(ctx.companyId, key).first();
  const mems = await membersOf(db, ctx.companyId, view ? parse(view.data, null) : null);
  const stmts = [];
  const saved = [];
  for (const x of list) {
    const slip = String(x.no || '').trim().slice(0, 40);
    if (!slip) throw bad('A collection has no slip number.');
    const m = mems.find((y) => y.pid === x.pid && y.gid === x.gid && Number(y.t) === Number(x.t));
    if (!m) throw bad(`Slip ${slip}: this ticket is not on your list.`);
    const amt = r2(x.amt), pen = r2(x.pen);
    if (!(amt > 0) || amt > 10000000 || pen < 0 || pen > 1000000) throw bad(`Slip ${slip}: the amount is not right.`);
    if (!['Cash', 'UPI', 'Cheque'].includes(x.mode)) throw bad(`Slip ${slip}: choose Cash, UPI or Cheque.`);
    if (x.mode === 'UPI' && !String(x.ref || '').trim()) throw bad(`Slip ${slip}: enter the UPI reference.`);
    if (x.mode === 'Cheque' && !String(x.chq || '').trim()) throw bad(`Slip ${slip}: enter the cheque number.`);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(x.date || '') ? x.date : todayIst();
    const insts = (Array.isArray(x.insts) ? x.insts : []).map(Number).filter((n) => Number.isInteger(n) && n > 0 && n < 1000).slice(0, 100);
    const id = newId();
    stmts.push(db.prepare(`INSERT INTO agent_collections (id, company_id, agent_key, user_id, slip_no, pid, gid, ticket, member_name, group_name, amount, penalty, mode, ref, chq_no, chq_bank, insts, col_date, col_time)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (company_id, slip_no) DO NOTHING`)
      .bind(id, ctx.companyId, key, ctx.user.id, slip, m.pid, m.gid, Number(m.t), String(m.name || '').slice(0, 200), String(m.group || '').slice(0, 60), amt, pen, x.mode,
        String(x.ref || '').trim().slice(0, 40) || null, String(x.chq || '').trim().slice(0, 20) || null, String(x.bank || '').trim().slice(0, 60) || null,
        JSON.stringify(insts), date, String(x.time || '').slice(0, 5) || null));
    stmts.push(auditStatement(db, ctx, 'create', 'agent_collections', id, `Agent collection ${slip}: Rs ${r2(amt + pen)} (${x.mode}) from ${m.name}, ${m.group} ticket ${m.t}`));
    saved.push(slip);
  }
  await db.batch(stmts);
  return json({ ok: true, saved }, 201);
}

async function addNote({ request, env, ctx }) {
  const key = agentKey(ctx);
  const b = await readBody(request);
  const pid = str(b, 'pid', { required: true, label: 'member' });
  const date = /^\d{4}-\d{2}-\d{2}$/.test(b.date || '') ? b.date : null;
  const note = String(b.note || '').trim().slice(0, 300);
  if (!date && !note) throw bad('Add a date or a note.');
  await env.DB.prepare('INSERT INTO agent_notes (id, company_id, agent_key, pid, promise_date, note) VALUES (?, ?, ?, ?, ?, ?)').bind(newId(), ctx.companyId, key, pid, date, note || null).run();
  return json({ ok: true }, 201);
}

async function closeDay({ request, env, ctx }) {
  const key = agentKey(ctx);
  const b = await readBody(request);
  const n = (k) => r2(b[k]);
  if (!(n('counted') >= 0)) throw bad('Enter the cash you counted.');
  const day = todayIst();
  const r = await env.DB.prepare('INSERT INTO agent_day_close (company_id, agent_key, day, cash_expected, cash_counted, upi, cheques) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING')
    .bind(ctx.companyId, key, day, n('expected'), n('counted'), n('upi'), n('cheques')).run();
  if (!r.meta.changes) throw conflict('Today is already closed.');
  return json({ ok: true }, 201);
}

// ---- the office ----

async function viewHashes({ env, ctx }) {
  if (!canEditAny(ctx) || isAgent(ctx)) throw forbidden();
  const { results } = await env.DB.prepare('SELECT agent_key, h FROM agent_views WHERE company_id = ?').bind(ctx.companyId).all();
  return json(results.map((r) => ({ pid: r.agent_key, h: r.h })));
}

// { views: [{ pid, name, h, data }] }: each agent's list; also makes the agent's light person row, which their login links to.
async function saveViews({ request, env, ctx }) {
  if (!canEditAny(ctx) || isAgent(ctx)) throw forbidden('Your role can only look at the data.');
  const db = env.DB;
  const c = ctx.companyId;
  if (!(await db.prepare('SELECT 1 FROM office_data WHERE company_id = ?').bind(c).first())) throw conflict('This company has no shared office data.');
  const b = await readBody(request);
  const views = Array.isArray(b.views) ? b.views : [];
  if (!views.length || views.length > 40) throw bad('Send 1 to 40 agent lists.');
  const now = nowIso();
  const stmts = [];
  for (const v of views) {
    if (typeof v.pid !== 'string' || !v.pid || v.pid.length > 64 || typeof v.data !== 'string' || v.data.length > 900000) throw bad('An agent list is not in the right form.');
    const id = shadowId(c, v.pid);
    // an agent who is not a member gets a member number below zero, which no member number can clash with
    // (the shared all-subscribers parts '__all0'... are not agents and get no person row)
    if (!v.pid.startsWith('__all')) stmts.push(db.prepare(`INSERT INTO persons (id, company_id, member_no, name, roles_json) VALUES (?, ?, -1000000000 - (SELECT count(*) FROM persons), ?, '["Agent"]')
      ON CONFLICT (id) DO UPDATE SET name = excluded.name`).bind(id, c, String(v.name || '').slice(0, 200) || 'Agent'));
    stmts.push(db.prepare(`INSERT INTO agent_views (company_id, agent_key, h, data, updated_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (company_id, agent_key) DO UPDATE SET h = excluded.h, data = excluded.data, updated_at = excluded.updated_at`).bind(c, v.pid, String(v.h || '').slice(0, 32), v.data, now));
  }
  await db.batch(stmts);
  return json({ ok: true, saved: views.length });
}

// Collections to approve (pending), or recent ones (status=all).
async function listCollections({ env, ctx, query }) {
  if (isAgent(ctx) || !(ctx.perms.all || ctx.perms.receipts)) throw forbidden();
  const all = query.get('status') === 'all';
  const since = new Date(Date.now() - 45 * 864e5).toISOString().slice(0, 10);
  const { results } = await env.DB.prepare(
    `SELECT a.*, u.name AS agent_name FROM agent_collections a LEFT JOIN users u ON u.id = a.user_id
      WHERE a.company_id = ? AND ${all ? 'a.col_date >= ?' : "a.status = 'pending' AND ? = ?"} ORDER BY a.col_date, a.created_at LIMIT 500`
  ).bind(ctx.companyId, since, ...(all ? [] : [since])).all();
  return json(results.map((r) => Object.assign(colOut(r), { agent: r.agent_name || '', agent_key: r.agent_key, decided_at: r.decided_at || '', decided_by: r.decided_by || '' })));
}

// { status: 'approved', receipt_no } once the office has saved the receipt, or { status: 'rejected', reason }.
async function decide({ request, env, ctx, params }) {
  if (isAgent(ctx) || !(ctx.perms.all || ctx.perms.receipts === 'edit')) throw forbidden();
  const db = env.DB;
  const row = await db.prepare('SELECT * FROM agent_collections WHERE company_id = ? AND id = ?').bind(ctx.companyId, params.id).first();
  if (!row) throw notFound('Agent collection');
  if (row.status !== 'pending') throw conflict('This collection was already ' + row.status + '.');
  const b = await readBody(request);
  let set, text;
  if (b.status === 'approved') {
    const no = str(b, 'receipt_no', { required: true, max: 30, label: 'receipt number' });
    set = db.prepare("UPDATE agent_collections SET status = 'approved', receipt_no = ?, decided_at = ?, decided_by = ? WHERE id = ? AND status = 'pending'").bind(no, nowIso(), ctx.user.name, row.id);
    text = `Agent collection ${row.slip_no} approved as receipt ${no}`;
  } else if (b.status === 'rejected') {
    const reason = str(b, 'reason', { required: true, max: 200, label: 'reason' });
    set = db.prepare("UPDATE agent_collections SET status = 'rejected', reason = ?, decided_at = ?, decided_by = ? WHERE id = ? AND status = 'pending'").bind(reason, nowIso(), ctx.user.name, row.id);
    text = `Agent collection ${row.slip_no} rejected: ${reason}`;
  } else throw bad('Approve or reject.');
  await db.batch([set, auditStatement(db, ctx, 'update', 'agent_collections', row.id, text)]);
  return json({ ok: true });
}

// The agents' notes and day closings, for the office.
async function listNotes({ env, ctx }) {
  if (isAgent(ctx) || !(ctx.perms.all || ctx.perms.receipts)) throw forbidden();
  const since = new Date(Date.now() - 45 * 864e5).toISOString();
  const [n, d] = await env.DB.batch([
    env.DB.prepare('SELECT agent_key, pid, promise_date, note, created_at FROM agent_notes WHERE company_id = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 500').bind(ctx.companyId, since),
    env.DB.prepare('SELECT * FROM agent_day_close WHERE company_id = ? AND day >= ? ORDER BY day DESC LIMIT 200').bind(ctx.companyId, since.slice(0, 10)),
  ]);
  return json({ notes: n.results, closings: d.results });
}

export const agentRoutes = [
  ['GET', '/api/agent/home', home],
  ['POST', '/api/agent/collections', addCollections],
  ['POST', '/api/agent/notes', addNote],
  ['POST', '/api/agent/close', closeDay],
  ['GET', '/api/agent-views/hashes', viewHashes],
  ['POST', '/api/agent-views', saveViews],
  ['GET', '/api/agent-collections', listCollections],
  ['PATCH', '/api/agent-collections/:id', decide],
  ['GET', '/api/agent-notes', listNotes],
];
