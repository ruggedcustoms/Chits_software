// Push notifications to the member app: phones register here after the member signs in, and the office sends
// notices to all members or to one group's members: a picture with words, a balance payable reminder (each member's
// own amount) or a before-auction notice (their group's date, time and venue).
// The office page sends in batches (POST /api/push, then POST /api/push/:id/next until done), because a Worker
// may make only a limited number of outside calls per request.

import { bad, forbidden, json, newId, notFound, nowIso, readBody, todayIst } from '../lib/http.js';
import { fcmOf, fcmSend } from '../lib/fcm.js';

const BATCH = 40, DAY_LIMIT = 5, MAX_IMG = 1400000;
const KINDS = ['notice', 'due', 'auction'];
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const dmy = (d) => (d ? d.slice(8, 10) + '-' + d.slice(5, 7) + '-' + d.slice(0, 4) : '');
const inr = (n) => '\u20b9' + Math.round(n).toLocaleString('en-IN');
const uniq = (a) => [...new Set(a)];

// The words of a 'due' or 'auction' notice for one member, from the page the office made for them (member_views).
// null: nothing to tell this member (no dues, no coming auction). The member app has the same rules (ntcFill).
export function fillFor(kind, tpl, view, target, today, until, lang) {
  const chits = ((view && view.chits) || []).filter((c) => !c.closed && (!target || c.group === target));
  const v = { name: (view && view.member && view.member.name) || '' };
  if (kind === 'due') {
    const pick = chits.map((c) => ({ c, d: (c.rows || []).filter((r) => !r.paid).reduce((q, r) => q + (r.left != null ? r.left : r.payable || 0) + (r.pen || 0), 0) })).filter((x) => x.d > 0.5);
    if (!pick.length) return null;
    v.amount = inr(pick.reduce((q, x) => q + x.d, 0));
    v.group = uniq(pick.map((x) => x.c.group)).join(', ');
    v.ticket = pick.map((x) => x.c.ticket).join(', ');
  } else if (kind === 'auction') {
    const pick = chits.filter((c) => c.next && c.next >= today && (!until || c.next <= until)).sort((a, b) => a.next.localeCompare(b.next));
    if (!pick.length) return null;
    const c = pick[0];
    v.group = c.group; v.ticket = String(c.ticket); v.adate = dmy(c.next); v.when = dmy(c.next) + (c.time ? ', ' + c.time : '');
    v.venue = c.venue || (lang === 'kn' ? '\u0ca8\u0cae\u0ccd\u0cae \u0c95\u0c9a\u0cc7\u0cb0\u0cbf' : 'our office');
  }
  const f = (t) => String(t || '').replace(/\{(\w+)\}/g, (m, k) => (v[k] != null ? v[k] : m));
  return { title: f(tpl.title).slice(0, 120), body: f(tpl.body).slice(0, 400) };
}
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
  const since = new Date(Date.now() - 45 * 864e5).toISOString(), since2 = new Date(Date.now() - 90 * 864e5).toISOString(), today = todayIst();
  const { results } = await db.prepare(`SELECT id, kind, lang, title, body, target, expires, win, created_at, image IS NOT NULL AS pic FROM push_sends
      WHERE company_id = ? AND sent > 0 AND ((kind = 'notice' AND created_at > ?) OR (kind = 'due' AND created_at > ?) OR (kind = 'auction' AND expires >= ?))
        AND (target IS NULL OR target = '' OR EXISTS (
        SELECT 1 FROM member_views v, json_each(v.data, '$.chits') j WHERE v.company_id = push_sends.company_id AND v.person_id = ? AND json_extract(j.value, '$.group') = push_sends.target))
      ORDER BY created_at DESC LIMIT 20`).bind(companyId, since, since2, today, personId).all();
  return results.map((r) => ({ id: r.id, kind: r.kind || 'notice', lang: r.lang || 'en', t: r.title, x: r.body || '', d: r.created_at.slice(0, 10), target: r.target || '', exp: r.expires || '', win: r.win || 0, img: r.pic ? '/api/push/img/' + r.id : '' }));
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
    db.prepare("SELECT count(*) AS n FROM push_sends WHERE company_id = ? AND day = ? AND kind = 'notice'").bind(ctx.companyId, todayIst()),
    db.prepare('SELECT id, kind, title, target, total, sent, failed, skipped, status, made_by, created_at FROM push_sends WHERE company_id = ? ORDER BY created_at DESC LIMIT 15').bind(ctx.companyId),
  ]);
  return json({ on, phones: ph.results[0].n, members: ph.results[0].m, left: Math.max(0, DAY_LIMIT - used.results[0].n), recent: last.results });
}

async function create({ request, env, ctx }) {
  if (!canSend(ctx)) throw forbidden();
  const db = env.DB, c = ctx.companyId;
  if (!fcmOf(env, await codeOf(db, c))) throw bad('Notifications are not switched on yet: the Firebase key is not set on the server.');
  const b = await readBody(request);
  const kind = KINDS.includes(b.kind) ? b.kind : 'notice';
  const title = clean(b.title, 80), body = clean(b.body, 300), target = clean(b.group, 80), lang = b.lang === 'kn' ? 'kn' : 'en';
  if (!title) throw bad('Write a title for the notification.');
  if (kind !== 'notice' && !body) throw bad('Write the message.');
  const day = todayIst();
  // before an auction: one group (shown until its auction day) or every group with an auction in the next few days
  const win = kind === 'auction' && !target ? Math.min(15, Math.max(1, Number(b.days) || 3)) : null;
  let expires = null;
  if (kind === 'auction') {
    expires = target ? String(b.adate || '') : addDays(day, win);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expires) || expires < day) throw bad('This group has no coming auction date.');
  }
  let img = null, mime = null;
  if (b.image) {
    const m = /^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/=]+)$/.exec(String(b.image));
    if (!m) throw bad('The picture is not in the right form.');
    if (m[2].length > MAX_IMG) throw bad('The picture is too large.');
    mime = m[1]; img = m[2];
  }
  if (kind === 'notice') {
    const used = await db.prepare("SELECT count(*) AS n FROM push_sends WHERE company_id = ? AND day = ? AND kind = 'notice'").bind(c, day).first();
    if ((used?.n || 0) >= DAY_LIMIT) throw bad(`Only ${DAY_LIMIT} picture notices a day may be sent. Please send again tomorrow.`);
  } else {
    const again = await db.prepare("SELECT 1 FROM push_sends WHERE company_id = ? AND day = ? AND kind = ? AND COALESCE(target, '') = ? AND sent > 0").bind(c, day, kind, target).first();
    if (again) throw bad('This reminder was already sent today' + (target ? ' to ' + target : '') + '. It can be sent again tomorrow.');
  }
  const [w, args] = targetSql(target);
  const n = await db.prepare('SELECT count(*) AS n FROM push_tokens t WHERE t.company_id = ?' + w).bind(c, ...args).first();
  if (!n.n) throw bad(target ? 'No member of this group has the app with notifications on yet.' : 'No member has the app with notifications on yet.');
  const id = newId();
  await db.prepare('INSERT INTO push_sends (id, company_id, day, kind, lang, title, body, image, mime, target, expires, win, total, cursor, made_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, c, day, kind, lang, title, body || null, kind === 'notice' ? img : null, kind === 'notice' ? mime : null, target || null, expires, win, n.n, '', ctx.user?.username || ctx.user?.name || null, nowIso()).run();
  return json({ id, total: n.n });
}

async function next({ request, env, ctx, params }) {
  if (!canSend(ctx)) throw forbidden();
  const db = env.DB, c = ctx.companyId;
  const s = await db.prepare('SELECT * FROM push_sends WHERE id = ? AND company_id = ?').bind(params.id, c).first();
  if (!s) throw notFound('Notice');
  if (s.status !== 'sending') return json({ done: true, total: s.total, sent: s.sent, failed: s.failed, skipped: s.skipped });
  const sa = fcmOf(env, await codeOf(db, c));
  if (!sa) throw bad('The Firebase key is not set on the server.');
  const [w, args] = targetSql(s.target);
  const { results } = await db.prepare(`SELECT t.token, t.person_id FROM push_tokens t WHERE t.company_id = ? AND t.token > ?${w} ORDER BY t.token LIMIT ${BATCH}`).bind(c, s.cursor || '', ...args).all();
  const origin = new URL(request.url).origin;
  const msg = { title: s.title, body: s.body || '', image: s.image ? origin + '/api/push/img/' + s.id : '', data: { kind: 'notice', id: s.id } };
  let sent = 0, failed = 0, skipped = 0, err = null;
  const gone = [];
  // reminders: each member's own words, from their member page
  const words = new Map();
  if (s.kind === 'due' || s.kind === 'auction') {
    const ids = uniq(results.map((r) => r.person_id));
    if (ids.length) {
      const { results: vs } = await db.prepare(`SELECT person_id, data FROM member_views WHERE company_id = ? AND person_id IN (${ids.map(() => '?').join(',')})`).bind(c, ...ids).all();
      const today = todayIst(), until = s.kind === 'auction' && !s.target ? s.expires : null;
      for (const v of vs) {
        let d = null;
        try { d = JSON.parse(v.data); } catch { d = null; }
        words.set(v.person_id, d ? fillFor(s.kind, { title: s.title, body: s.body }, d, s.target, today, until, s.lang) : null);
      }
    }
  }
  try {
    const res = await Promise.all(results.map((r) => {
      let m = msg;
      if (s.kind !== 'notice') { const w = words.get(r.person_id); if (!w) return 'skip'; m = { ...msg, title: w.title, body: w.body, data: { ...msg.data, kind: s.kind } }; }
      return fcmSend(sa, r.token, m).catch(() => 'fail');
    }));
    res.forEach((x, i) => { if (x === 'ok') sent++; else if (x === 'skip') skipped++; else { failed++; if (x === 'gone') gone.push(results[i].token); } });
  } catch (e) { err = String(e.message || e).slice(0, 300); }
  const done = !!err || results.length < BATCH;
  const stmts = [db.prepare('UPDATE push_sends SET sent = sent + ?, failed = failed + ?, skipped = skipped + ?, cursor = ?, status = ?, error = COALESCE(?, error) WHERE id = ?')
    .bind(sent, failed, skipped, results.length ? results[results.length - 1].token : s.cursor, done ? (err ? 'failed' : 'done') : 'sending', err, s.id)];
  for (const t of gone) stmts.push(db.prepare('DELETE FROM push_tokens WHERE token = ?').bind(t));
  await db.batch(stmts);
  if (err) throw bad('Sending stopped: ' + err);
  return json({ done, total: s.total, sent: s.sent + sent, failed: s.failed + failed, skipped: s.skipped + skipped });
}

export const pushRoutes = [
  ['POST', '/api/member/push', register, { member: true }],
  ['POST', '/api/member/push/off', unregister, { member: true }],
  ['GET', '/api/push/img/:id', image, { public: true }],
  ['GET', '/api/push/status', status],
  ['POST', '/api/push', create],
  ['POST', '/api/push/:id/next', next],
];
