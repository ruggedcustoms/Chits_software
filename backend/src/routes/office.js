// Shared office data: the office software's whole data kept on the server, one copy per company
// (see migrations/0008_office_data.sql). The server never opens the data itself: snapshots are stored
// as the gzip bytes the browser sends, and changes as the JSON text it sends. That keeps every request
// light, however large the company's data grows.

import { HttpError, bad, conflict, forbidden, json, nowIso, readBody } from '../lib/http.js';
import { ownTicketsOnly, requirePerm } from '../lib/auth.js';
import { auditStatement } from '../lib/books.js';
import { licenceMessage } from '../lib/licence.js';

const PART = 1_000_000;            // bytes per snapshot row
const MAX_SNAPSHOT = 40_000_000;   // gzip bytes; far above any chit company's data
const MAX_CHANGE = 1_800_000;      // characters of one save's changes; larger saves send a snapshot instead
const KEEP_DAYS = 14;              // snapshots kept for going back, besides the newest two and the moved copy

const canEdit = (ctx) => !!ctx.perms.all || Object.values(ctx.perms).includes('edit');

function staffOnly(ctx) {
  if (ownTicketsOnly(ctx)) throw forbidden('Collection agents cannot open the shared office data yet.');
  requirePerm(ctx, 'dash');
}

const stateRow = (db, c) => db.prepare(
  `SELECT d.version, d.snap_version, d.updated_at, u.name AS updated_by
     FROM office_data d LEFT JOIN users u ON u.id = d.updated_by WHERE d.company_id = ?`
).bind(c).first();

// Who is signed in, the company, and how far its shared data has got. The office page asks this when it starts,
// and every few seconds afterwards to pick up other computers' changes.
async function state({ env, ctx }) {
  staffOnly(ctx);
  const db = env.DB;
  const [co, st] = await Promise.all([
    db.prepare('SELECT id, code, name, member_prefix, brand_json FROM companies WHERE id = ?').bind(ctx.companyId).first(),
    stateRow(db, ctx.companyId),
  ]);
  let brand = {};
  try { brand = JSON.parse(co.brand_json || '{}'); } catch { /* none */ }
  return json({
    me: { user: ctx.user, role: ctx.role, perms: ctx.perms, can_edit: canEdit(ctx), licence: { ...ctx.licence, message: licenceMessage(ctx.licence) } },
    company: { id: co.id, code: co.code, name: co.name, member_prefix: co.member_prefix, brand },
    version: st ? st.version : 0,
    snap_version: st ? st.snap_version : 0,
    updated_at: st ? st.updated_at : null,
    updated_by: st ? st.updated_by : null,
  });
}

// The newest snapshot, as the gzip bytes it was sent in.
async function snapshot({ env, ctx }) {
  staffOnly(ctx);
  const db = env.DB;
  const st = await stateRow(db, ctx.companyId);
  if (!st || !st.snap_version) throw new HttpError(404, 'This company has no shared office data yet.');
  const { results } = await db.prepare('SELECT part, parts, data, sha FROM office_snapshots WHERE company_id = ? AND version = ? ORDER BY part')
    .bind(ctx.companyId, st.snap_version).all();
  if (!results.length || results.length !== results[0].parts) throw new HttpError(500, 'The saved copy is incomplete. Contact support.');
  const bytes = results.map((r) => new Uint8Array(r.data));
  const out = new Uint8Array(bytes.reduce((t, b) => t + b.length, 0));
  let at = 0;
  for (const b of bytes) { out.set(b, at); at += b.length; }
  return new Response(out, {
    headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store', 'x-version': String(st.snap_version), 'x-sha': results[0].sha || '' },
  });
}

// The changes saved after a version. If some of them were already folded into a newer snapshot and
// cleared away, the page is told to load the snapshot again.
async function changes({ env, ctx, query }) {
  staffOnly(ctx);
  const db = env.DB;
  const after = Number(query.get('after'));
  if (!Number.isSafeInteger(after) || after < 0) throw bad('after must be a version number.');
  const st = await stateRow(db, ctx.companyId);
  const version = st ? st.version : 0;
  if (after >= version) return json({ version, changes: [] });
  const { results } = await db.prepare(
    `SELECT c.version, c.at, c.ops, u.name AS by_name FROM office_changes c LEFT JOIN users u ON u.id = c.user_id
      WHERE c.company_id = ? AND c.version > ? ORDER BY c.version LIMIT 2000`
  ).bind(ctx.companyId, after).all();
  if (!results.length || results[0].version !== after + 1) return json({ version, reload: true, changes: [] });
  // Built as text, so the stored changes are passed on without being read.
  const body = '{"version":' + version + ',"changes":[' + results.map((r) => '{"v":' + r.version + ',"at":' + JSON.stringify(r.at) + ',"by":' + JSON.stringify(r.by_name || '') + ',"ops":' + r.ops + '}').join(',') + ']}';
  return new Response(body, { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
}

// One save: the changes made since the version the page last had. Refused (409) when another computer
// saved in between; the page then fetches that change, puts its own on top and sends it again.
async function saveChanges({ request, env, ctx, query }) {
  staffOnly(ctx);
  if (!canEdit(ctx)) throw forbidden('Your role can only look at the data.');
  const base = Number(query.get('base'));
  if (!Number.isSafeInteger(base) || base < 1) throw bad('base must be the version the changes start from.');
  const text = await request.text();
  if (text.length > MAX_CHANGE) throw bad('This change is too large to send at once.');
  const t = text.trim();
  if (t[0] !== '[' || t[t.length - 1] !== ']' || t.length < 3) throw bad('Send the changes as a JSON list.');
  const db = env.DB;
  const c = ctx.companyId, now = nowIso();
  const [ins] = await db.batch([
    db.prepare('INSERT OR IGNORE INTO office_changes (company_id, version, user_id, at, ops) SELECT ?, ? + 1, ?, ?, ? FROM office_data WHERE company_id = ? AND version = ?')
      .bind(c, base, ctx.user.id, now, t, c, base),
    db.prepare('UPDATE office_data SET version = version + 1, updated_at = ?, updated_by = ? WHERE company_id = ? AND version = ?')
      .bind(now, ctx.user.id, c, base),
  ]);
  if (!ins.meta.changes) {
    const st = await stateRow(db, c);
    if (!st) throw conflict('This company has no shared office data yet.');
    return json({ error: 'Another computer saved a change first.', version: st.version }, 409);
  }
  return json({ ok: true, version: base + 1 });
}

// A whole copy of the data:
//   import  - the owner moves a company's data from a browser to the server (the first time, or again with replace=1)
//   full    - a save too large to send as changes (for example a restored backup); it becomes the next version
//   compact - the data as it stands at the current version, so pages can load it without replaying many changes
async function putSnapshot({ request, env, ctx, query }) {
  staffOnly(ctx);
  const kind = query.get('kind');
  if (!['import', 'full', 'compact'].includes(kind)) throw bad('kind must be import, full or compact.');
  if (kind === 'import' ? !ctx.perms.all : !canEdit(ctx)) throw forbidden(kind === 'import' ? 'Only the owner can move data to the server.' : 'Your role can only look at the data.');
  const db = env.DB;
  const c = ctx.companyId, now = nowIso();
  const st = await stateRow(db, c);
  const cur = st ? st.version : 0;
  const base = Number(query.get('base') || 0);
  if (kind === 'import') {
    if (cur && query.get('replace') !== '1') throw conflict('This company already has shared office data.');
  } else if (!st || base !== cur) {
    return json({ error: 'Another computer saved a change first.', version: cur }, 409);
  }
  const sha = (query.get('sha') || '').slice(0, 64);
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length < 20 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) throw bad('Send the data gzip-compressed.');
  if (bytes.length > MAX_SNAPSHOT) throw bad('The data is too large.');
  const version = kind === 'compact' ? cur : cur + 1;
  const parts = Math.ceil(bytes.length / PART);
  // Every statement checks the version is still the one this copy was made from; if another save got in first, none of them do anything.
  const g = 'EXISTS (SELECT 1 FROM office_data WHERE company_id = ? AND version = ?)';
  const stmts = [];
  if (!cur) stmts.push(db.prepare('INSERT OR IGNORE INTO office_data (company_id, version, snap_version) VALUES (?, 0, 0)').bind(c));
  for (let i = 0; i < parts; i++) {
    stmts.push(db.prepare(`INSERT INTO office_snapshots (company_id, version, part, parts, data, size, sha, kind, created_at, created_by) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${g}`)
      .bind(c, version, i, parts, bytes.subarray(i * PART, (i + 1) * PART), bytes.length, sha, kind, now, ctx.user.id, c, cur));
  }
  if (kind !== 'compact') {
    // Pages that are open load the new copy when they see this.
    stmts.push(db.prepare(`INSERT INTO office_changes (company_id, version, user_id, at, ops) SELECT ?, ?, ?, ?, '[{"o":"reload"}]' WHERE ${g}`).bind(c, version, ctx.user.id, now, c, cur));
  }
  stmts.push(db.prepare('UPDATE office_data SET version = ?, snap_version = ?, updated_at = ?, updated_by = ? WHERE company_id = ? AND version = ?')
    .bind(version, version, now, ctx.user.id, c, cur));
  if (kind === 'import') stmts.push(auditStatement(db, ctx, 'create', 'office_data', c, `Office data moved to the server (version ${version}, ${bytes.length} bytes compressed)`));
  let res;
  try {
    res = await db.batch(stmts);
  } catch (e) {
    if (String(e && e.message).includes('UNIQUE')) return json({ error: 'Another computer saved a change first.', version: cur }, 409);
    throw e;
  }
  const upd = res[res.length - (kind === 'import' ? 2 : 1)];
  if (!upd.meta.changes) return json({ error: 'Another computer saved a change first.', version: cur }, 409);
  if (kind === 'compact') await prune(db, c);
  return json({ ok: true, version, snap_version: version, size: bytes.length });
}

// Old copies: keep the moved copy, the newest two and those of the last two weeks; clear the changes they already hold.
async function prune(db, c) {
  const since = new Date(Date.now() - KEEP_DAYS * 864e5).toISOString();
  const { results } = await db.prepare("SELECT DISTINCT version, created_at, kind FROM office_snapshots WHERE company_id = ? AND part = 0 ORDER BY version DESC").bind(c).all();
  const keep = results.filter((r, i) => i < 2 || r.created_at >= since || r.kind === 'import');
  const oldestKept = Math.min(...keep.filter((r) => r.kind !== 'import').map((r) => r.version));
  if (!Number.isFinite(oldestKept)) return;
  await db.batch([
    db.prepare("DELETE FROM office_snapshots WHERE company_id = ? AND version < ? AND kind != 'import'").bind(c, oldestKept),
    db.prepare('DELETE FROM office_changes WHERE company_id = ? AND version <= ?').bind(c, oldestKept),
  ]);
}

// "Chits opening shortly" cards for the company's sign-in page (shown to anyone who opens it, through /api/brand).
// Typed in by the owner or staff in the office software, which sends them when they change: { h, phone, groups: [...] }.
const day = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : '';
const amt = (v) => { const n = Number(v); return Number.isFinite(n) && n >= 0 && n < 1e10 ? Math.round(n * 100) / 100 : 0; };
async function openGroups({ request, env, ctx }) {
  if (!canEdit(ctx)) throw forbidden('Your role can only look at the data.');
  const b = await readBody(request);
  const list = Array.isArray(b.groups) ? b.groups : [];
  if (list.length > 30) throw bad('Send at most 30 cards.');
  const groups = list.map((g) => ({
    amount: amt(g.amount), inst: amt(g.inst), n: Math.min(1000, Math.max(0, Math.round(Number(g.n) || 0))),
    start: day(g.start), note: String(g.note || '').slice(0, 80),
  })).filter((g) => g.amount);
  const v = JSON.stringify({ h: String(b.h || '').slice(0, 32), phone: String(b.phone || '').replace(/[^\d+ ]/g, '').slice(0, 20), at: nowIso(), groups });
  await env.DB.prepare("UPDATE companies SET settings_json = json_set(COALESCE(settings_json, '{}'), '$.openGroups', json(?)) WHERE id = ?").bind(v, ctx.companyId).run();
  return json({ ok: true, saved: groups.length });
}

export const officeRoutes = [
  ['GET', '/api/office-data/state', state],
  ['GET', '/api/office-data/snapshot', snapshot],
  ['GET', '/api/office-data/changes', changes],
  ['POST', '/api/office-data/changes', saveChanges],
  ['PUT', '/api/office-data/snapshot', putSnapshot],
  ['POST', '/api/open-groups', openGroups],
];
