// Push notifications to the member app: phones register here after the member signs in, and the office sends
// notices (festival posters from the Designing page) to all members or to one group's members.
// The office page sends in batches (POST /api/push, then POST /api/push/:id/next until done), because a Worker
// may make only a limited number of outside calls per request.

import { bad, forbidden, json, newId, notFound, nowIso, readBody, todayIst } from '../lib/http.js';
import { fcmOf, fcmSend } from '../lib/fcm.js';

const BATCH = 40, DAY_LIMIT = 5, MAX_IMG = 1400000;
const canSend = (ctx) => !!(ctx.perms.all || ctx.perms.members);
const clean = (v, n) => String(v || '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, n);

async function codeOf(db, id) {
  const r = await db.prepare('SELECT code FROM companies WHERE id = ?').bind(id).first();
  return r && r.code;
}

// the phones of a send's target: everyone, or members with a chit in one group (from their member page)
function targetSql(target) {
  if (!target) return ['', []];
  return [` AND t.person_id IN (SELECT v.person_id FROM member_views v, json_each(v.data, '$.chits') j
             WHERE v.company_id = t.company_id AND json_extract(j.value, '$.group') = ?)`, [target]];
}

// ---- member app ----
async function register({ request, env, ctx }) {
  const b = await readBody(request);
  const token = String(b.token || '').trim();
  if (token.length < 20 || token.length > 4096) throw bad('Not a notification token.');
  const now = nowIso();
  await env.DB.prepare(`INSERT INTO push_tokens (token, company_id, person_id, app, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (token) DO UPDATE SET company_id = excluded.company_id, person_id = excluded.person_id, app = excluded.app, updated_at = excluded.updated_at`)
    .bind(token, ctx.companyId, ctx.member.id, clean(b.app, 40) || null, now, now).run();
  return json({ ok: true });
}
async function unregister({ request, env, ctx }) {
  const b = await readBody(request);
  await env.DB.prepare('DELETE FROM push_tokens WHERE token = ? AND company_id = ?').bind(String(b.token || ''), ctx.companyId).run();
  return json({ ok: true });
}
// The notices of the last 45 days for this member (shown on the app's Home screen).
export async function noticesFor(db, companyId, personId) {
  const since = new Date(Date.now() - 45 * 864e5).toISOString();
  const { results } = await db.prepare(`SELECT id, title, body, target, created_at, image IS NOT NULL AS pic FROM push_sends
      WHERE company_id = ? AND created_at > ? AND sent > 0 AND (target IS NULL OR target = '' OR EXISTS (
        SELECT 1 FROM member_views v, json_each(v.data, '$.chits') j WHERE v.company_id = push_sends.company_id AND v.person_id = ? AND json_extract(j.value, '$.group') = push_sends.target))
      ORDER BY created_at DESC LIMIT 10`).bind(companyId, since, personId).all();
  return results.map((r) => ({ id: r.id, t: r.title, x: r.body || '', d: r.created_at.slice(0, 10), img: r.pic ? '/api/push/img/' + r.id : '' }));
}

// ---- the picture (public: phones fetch it to show in the notification; the id is a random UUID) ----
async function image({ env, params }) {
  const r = await env.DB.prepare('SELECT image, mime FROM push_sends WHERE id = ?').bind(params.id).first();
  if (!r || !r.image) throw notFound('Picture');
  const bin = Uint8Array.from(atob(r.image), (c) => c.charCodeAt(0));
  return new Response(bin, { headers: { 'content-type': r.mime || 'image/jpeg', 'cache-control': 'public, max-age=2592000', 'access-control-allow-origin': '*' } });
}

// ---- office ----
async function status({ env, ctx }) {
  if (!canSend(ctx)) throw forbidden();
  const db = env.DB;
  const on = !!fcmOf(env, await codeOf(db, ctx.companyId));
  const [ph, used, last] = await db.batch([
    db.prepare('SELECT count(*) AS n, count(DISTINCT person_id) AS m FROM push_tokens WHERE company_id = ?').bind(ctx.companyId),
    db.prepare('SELECT count(*) AS n FROM push_sends WHERE company_id = ? AND day = ?').bind(ctx.companyId, todayIst()),
    db.prepare('SELECT id, title, target, total, sent, failed, status, made_by, created_at FROM push_sends WHERE company_id = ? ORDER BY created_at DESC LIMIT 8').bind(ctx.companyId),
  ]);
  return json({ on, phones: ph.results[0].n, members: ph.results[0].m, left: Math.max(0, DAY_LIMIT - used.results[0].n), recent: last.results });
}

async function create({ request, env, ctx }) {
  if (!canSend(ctx)) throw forbidden();
  const db = env.DB, c = ctx.companyId;
  if (!fcmOf(env, await codeOf(db, c))) throw bad('Notifications are not switched on yet: the Firebase key is not set on the server.');
  const b = await readBody(request);
  const title = clean(b.title, 80), body = clean(b.body, 240), target = clean(b.group, 80);
  if (!title) throw bad('Write a title for the notification.');
  let img = null, mime = null;
  if (b.image) {
    const m = /^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/=]+)$/.exec(String(b.image));
    if (!m) throw bad('The picture is not in the right form.');
    if (m[2].length > MAX_IMG) throw bad('The picture is too large.');
    mime = m[1]; img = m[2];
  }
  const day = todayIst();
  const used = await db.prepare('SELECT count(*) AS n FROM push_sends WHERE company_id = ? AND day = ?').bind(c, day).first();
  if ((used?.n || 0) >= DAY_LIMIT) throw bad(`Only ${DAY_LIMIT} notices a day may be sent. Please send again tomorrow.`);
  const [w, args] = targetSql(target);
  const n = await db.prepare('SELECT count(*) AS n FROM push_tokens t WHERE t.company_id = ?' + w).bind(c, ...args).first();
  if (!n.n) throw bad(target ? 'No member of this group has the app with notifications on yet.' : 'No member has the app with notifications on yet.');
  const id = newId();
  await db.prepare('INSERT INTO push_sends (id, company_id, day, title, body, image, mime, target, total, cursor, made_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, c, day, title, body || null, img, mime, target || null, n.n, '', ctx.user?.username || ctx.user?.name || null, nowIso()).run();
  return json({ id, total: n.n });
}

async function next({ request, env, ctx, params }) {
  if (!canSend(ctx)) throw forbidden();
  const db = env.DB, c = ctx.companyId;
  const s = await db.prepare('SELECT * FROM push_sends WHERE id = ? AND company_id = ?').bind(params.id, c).first();
  if (!s) throw notFound('Notice');
  if (s.status !== 'sending') return json({ done: true, total: s.total, sent: s.sent, failed: s.failed });
  const sa = fcmOf(env, await codeOf(db, c));
  if (!sa) throw bad('The Firebase key is not set on the server.');
  const [w, args] = targetSql(s.target);
  const { results } = await db.prepare(`SELECT t.token FROM push_tokens t WHERE t.company_id = ? AND t.token > ?${w} ORDER BY t.token LIMIT ${BATCH}`).bind(c, s.cursor || '', ...args).all();
  const origin = new URL(request.url).origin;
  const msg = { title: s.title, body: s.body || '', image: s.image ? origin + '/api/push/img/' + s.id : '', data: { kind: 'notice', id: s.id } };
  let sent = 0, failed = 0, err = null;
  const gone = [];
  try {
    const res = await Promise.all(results.map((r) => fcmSend(sa, r.token, msg).catch(() => 'fail')));
    res.forEach((x, i) => { if (x === 'ok') sent++; else { failed++; if (x === 'gone') gone.push(results[i].token); } });
  } catch (e) { err = String(e.message || e).slice(0, 300); }
  const done = !!err || results.length < BATCH;
  const stmts = [db.prepare('UPDATE push_sends SET sent = sent + ?, failed = failed + ?, cursor = ?, status = ?, error = COALESCE(?, error) WHERE id = ?')
    .bind(sent, failed, results.length ? results[results.length - 1].token : s.cursor, done ? (err ? 'failed' : 'done') : 'sending', err, s.id)];
  for (const t of gone) stmts.push(db.prepare('DELETE FROM push_tokens WHERE token = ?').bind(t));
  await db.batch(stmts);
  if (err) throw bad('Sending stopped: ' + err);
  return json({ done, total: s.total, sent: s.sent + sent, failed: s.failed + failed });
}

export const pushRoutes = [
  ['POST', '/api/member/push', register, { member: true }],
  ['POST', '/api/member/push/off', unregister, { member: true }],
  ['GET', '/api/push/img/:id', image, { public: true }],
  ['GET', '/api/push/status', status],
  ['POST', '/api/push', create],
  ['POST', '/api/push/:id/next', next],
];
