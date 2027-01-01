// WhatsApp messages to members and collection agents through the official WhatsApp Business API:
// ChatMitra (CHATMITRA_<CODE>_TOKEN secret), else Meta's WhatsApp Cloud API directly (META_WA_<CODE>_TOKEN secret, a permanent System User token),
// else Interakt (INTERAKT_<CODE>_KEY). With ChatMitra, a Meta token if also set is used only to list the approved templates.
// WhatsApp allows only templates approved by Meta for messages the person did not ask for, so the office keeps the
// template name of each kind and sends the values that fill its {{1}}, {{2}}... blanks.
// The office works out who gets what (it has every member's balance, receipts, birthdays and auction dates) and sends in small batches:
// POST /api/wa (start), POST /api/wa/:id/batch (up to BATCH people) until done, POST /api/wa/:id/done.

import { bad, forbidden, json, newId, notFound, nowIso, readBody, todayIst } from '../lib/http.js';

const BATCH = 20, MAX_IMG = 1400000, MAX_DOC = 1000000, DOC_DAYS = 30, KINDS = ['due', 'auction', 'receipt', 'bday', 'festival', 'notice', 'agent'];
const PIC = ['festival', 'notice', 'agent'], ONCE_A_DAY = ['due', 'auction', 'festival'];
const GRAPH = 'https://graph.facebook.com/v21.0/';
export const CHATMITRA_URL = 'https://backend.chatmitra.com/developer/api/send_message';
// the company's WhatsApp number on Meta (not secret; META_WA_<CODE>_PHONE / _WABA worker variables override these)
const META_IDS = { SHAKAMBARI: { phone: '1515070351690683', waba: '2250815492134299' } };
const canSend = (ctx) => !!(ctx.perms.all || ctx.perms.members);
const clean = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]+/g, ' ').replace(/\s{4,}/g, '   ').trim().slice(0, n);

// how this company sends: { via: 'chatmitra', key } (the number is on ChatMitra's account, so Meta's own listing does not apply) or { via: 'meta', token, phone, waba } or { via: 'interakt', key } or null
async function keyOf(env, db, companyId) {
  const r = await db.prepare('SELECT code FROM companies WHERE id = ?').bind(companyId).first();
  if (!r || !r.code) return null;
  const C = String(r.code).toUpperCase().replace(/[^A-Z0-9]/g, '_'), ids = META_IDS[C] || {};
  const token = env['META_WA_' + C + '_TOKEN'], phone = env['META_WA_' + C + '_PHONE'] || ids.phone, waba = env['META_WA_' + C + '_WABA'] || ids.waba;
  const meta = token && phone ? { via: 'meta', token, phone, waba } : null;
  // the key as pasted may carry spaces, a line break or a leading 'Bearer ', which a request header cannot take
  const cm = String(env['CHATMITRA_' + C + '_TOKEN'] || '').replace(/^\s*Bearer\s+/i, '').replace(/[^\x21-\x7e]/g, '');
  if (cm) return { via: 'chatmitra', key: cm };
  if (meta) return meta;
  const key = env['INTERAKT_' + C + '_KEY'];
  return key ? { via: 'interakt', key } : null;
}

// one template message; 'ok', 'retry' (WhatsApp is busy: try again a little later) or the error text
export async function waSend(k, m) { return k.via === 'chatmitra' ? cmSend(k.key, m) : k.via === 'meta' ? metaSend(k, m) : interaktSend(k.key, m); }

// the header and body values of a template, as Meta and ChatMitra both take them; doc = { link, filename } for a Document header (receipt PDF)
const partsOf = (values, image, doc) => {
  const c = [];
  if (doc) c.push({ type: 'header', parameters: [{ type: 'document', document: { link: doc.link, filename: doc.filename } }] });
  else if (image) c.push({ type: 'header', parameters: [{ type: 'image', image: { link: image } }] });
  if (values.length) c.push({ type: 'body', parameters: values.map((text) => ({ type: 'text', text })) });
  return c;
};

// ChatMitra: Meta's template format inside its own envelope. It queues the message and answers at once.
export async function cmPost(key, mobile, template) {
  let res, j = null;
  try {
    res = await fetch(CHATMITRA_URL, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ recipient_mobile_number: '91' + mobile, messages: [{ kind: 'template', template }] }),
    });
    j = await res.json().catch(() => null);
  } catch (e) { return { r: 'Could not reach ChatMitra: ' + String(e.message || e).slice(0, 120) }; }
  if (res.status === 429) return { r: 'retry' };
  const d = (j && typeof j.data === 'object' && j.data) || {};
  const refused = !j || j.success === false || j.status === false || String(j.status || '').toLowerCase() === 'error' || !!j.error;
  if (res.ok && !refused) return { r: 'ok', id: String(j.job_id || j.id || j.message_id || d.job_id || d.id || d.message_id || '').slice(0, 120) };
  const why = (j && (j.message || j.detail || (typeof j.error === 'string' ? j.error : j.error && j.error.message) || d.message)) || ('ChatMitra answered ' + res.status);
  return { r: String(typeof why === 'string' ? why : JSON.stringify(why)).slice(0, 200) };
}

const cmSend = (key, { phone, tpl, lang, values, image, doc }) => cmPost(key, phone, { name: tpl, language: lang, components: partsOf(values, image, doc) });

async function metaSend(k, { phone, tpl, lang, values, image, doc }) {
  const components = partsOf(values, image, doc);
  let res, j = null;
  try {
    res = await fetch(GRAPH + k.phone + '/messages', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + k.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to: '91' + phone, type: 'template', template: { name: tpl, language: { code: lang }, components } }),
    });
    j = await res.json().catch(() => null);
  } catch (e) { return { r: 'Could not reach WhatsApp: ' + String(e.message || e).slice(0, 120) }; }
  const id = j && j.messages && j.messages[0] && j.messages[0].id;
  if (res.ok && id) return { r: 'ok', id };
  const er = (j && j.error) || {}, code = Number(er.code) || 0;
  // too many messages too fast (to everyone, or to this one number)
  if (res.status === 429 || [4, 80007, 130429, 131056].includes(code)) return { r: 'retry' };
  const why = (er.error_data && er.error_data.details) || er.message || ('WhatsApp answered ' + res.status);
  return { r: String(why + (code ? ' (' + code + ')' : '')).slice(0, 200) };
}

async function interaktSend(key, { phone, tpl, lang, values, image, doc, ref }) {
  const template = { name: tpl, languageCode: lang, bodyValues: values };
  if (doc) { template.headerValues = [doc.link]; template.fileName = doc.filename; } else if (image) template.headerValues = [image];
  let res, j = null;
  try {
    res = await fetch('https://api.interakt.ai/v1/public/message/', {
      method: 'POST',
      headers: { Authorization: 'Basic ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ countryCode: '+91', phoneNumber: phone, callbackData: ref || '', type: 'Template', template }),
    });
    j = await res.json().catch(() => null);
  } catch (e) { return { r: 'Could not reach Interakt: ' + String(e.message || e).slice(0, 120) }; }
  if (res.status === 429) return { r: 'retry' };
  if (res.ok && j && j.result !== false) return { r: 'ok', id: j.id || '' };
  return { r: String((j && (j.message || j.error)) || ('Interakt answered ' + res.status)).slice(0, 200) };
}

// Meta: the number's state and the approved templates, so the office can pick a template instead of typing its name
async function metaInfo(k) {
  const get = async (path, q) => {
    const u = new URL(GRAPH + path); Object.entries(q).forEach(([a, b]) => u.searchParams.set(a, b));
    const r = await fetch(u, { headers: { Authorization: 'Bearer ' + k.token } }); const j = await r.json().catch(() => null);
    if (!r.ok) throw new Error((j && j.error && j.error.message) || 'WhatsApp answered ' + r.status);
    return j;
  };
  const out = { number: null, tpls: [], err: '' };
  try {
    const n = await get(k.phone, { fields: 'display_phone_number,verified_name,quality_rating,status,messaging_limit_tier' });
    out.number = { phone: n.display_phone_number, name: n.verified_name, quality: n.quality_rating, status: n.status, tier: n.messaging_limit_tier || '' };
    if (k.waba) {
      const t = await get(k.waba + '/message_templates', { fields: 'name,language,status,category,components', limit: '200' });
      out.tpls = (t.data || []).map((x) => {
        const body = (x.components || []).find((c) => c.type === 'BODY'), head = (x.components || []).find((c) => c.type === 'HEADER');
        const text = (body && body.text) || '', blanks = new Set((text.match(/\{\{\s*\d+\s*\}\}/g) || []).map((b) => b.replace(/\D/g, ''))).size;
        return { name: x.name, lang: x.language, status: x.status, category: x.category, text: text.slice(0, 600), blanks, head: head ? head.format : '' };
      });
    }
  } catch (e) { out.err = String(e.message || e).slice(0, 200); }
  return out;
}

const phoneOf = (p) => { const d = String(p || '').replace(/\D/g, '').replace(/^(91|0)(?=[6-9]\d{9}$)/, ''); return /^[6-9]\d{9}$/.test(d) ? d : ''; };

async function status({ env, ctx }) {
  if (!canSend(ctx)) throw forbidden();
  const db = env.DB;
  const k = await keyOf(env, db, ctx.companyId), mk = k && k.via === 'meta' ? k : null, info = mk ? await metaInfo(mk) : {};
  const { results } = await db.prepare('SELECT id, kind, tpl, target, note, test, total, sent, failed, status, made_by, created_at FROM wa_sends WHERE company_id = ? ORDER BY created_at DESC LIMIT 15').bind(ctx.companyId).all();
  return json({ on: !!k, via: k ? k.via : '', batch: BATCH, recent: results, ...info });
}

async function create({ request, env, ctx }) {
  if (!canSend(ctx)) throw forbidden();
  const db = env.DB, c = ctx.companyId;
  if (!(await keyOf(env, db, c))) throw bad('WhatsApp is not switched on yet: the WhatsApp key is not set on the server.');
  const b = await readBody(request);
  const kind = KINDS.includes(b.kind) ? b.kind : '';
  if (!kind) throw bad('Choose what to send.');
  const tpl = clean(b.tpl, 120), lang = clean(b.lang, 12) || 'en', target = clean(b.target, 80), note = clean(b.note, 900), test = b.test ? 1 : 0;
  if (!/^[a-z0-9_]+$/.test(tpl)) throw bad('Choose the WhatsApp template (small letters, numbers and _ only), exactly as it is in WhatsApp Manager.');
  const total = Math.max(0, Math.min(20000, Number(b.total) || 0));
  if (!total) throw bad('Nobody to send to.');
  const day = todayIst();
  if (!test && ONCE_A_DAY.includes(kind)) {
    const again = await db.prepare("SELECT 1 FROM wa_sends WHERE company_id = ? AND day = ? AND kind = ? AND COALESCE(target, '') = ? AND test = 0 AND sent > 0").bind(c, day, kind, target).first();
    if (again) throw bad('This was already sent on WhatsApp today' + (target ? ' to ' + target : '') + '. It can be sent again tomorrow.');
  }
  let img = null, mime = null;
  if (b.image && PIC.includes(kind)) {
    const m = /^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/=]+)$/.exec(String(b.image));
    if (!m) throw bad('The picture is not in the right form.');
    if (m[2].length > MAX_IMG) throw bad('The picture is too large.');
    mime = m[1]; img = m[2];
  }
  // receipt PDFs are kept for WhatsApp to fetch, then removed
  await db.prepare('DELETE FROM wa_docs WHERE company_id = ? AND created_at < ?').bind(c, new Date(Date.now() - DOC_DAYS * 864e5).toISOString()).run();
  const id = newId(), by = ctx.user?.username || ctx.user?.name || null;
  // the daily birthday wishes the office app sends by itself: once for each day, even when two people open the app together
  if (b.auto && kind === 'bday' && !test) {
    const r = await db.prepare(`INSERT INTO wa_sends (id, company_id, day, kind, tpl, lang, target, note, image, mime, test, total, made_by, created_at)
      SELECT ?, ?, ?, 'bday', ?, ?, 'Automatic', ?, NULL, NULL, 0, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM wa_sends WHERE company_id = ? AND kind = 'bday' AND target = 'Automatic' AND note = ? AND test = 0)`)
      .bind(id, c, day, tpl, lang, note || null, total, by, nowIso(), c, note || '').run();
    if (!r.meta || !r.meta.changes) return json({ skip: true });
    return json({ id, batch: BATCH });
  }
  await db.prepare('INSERT INTO wa_sends (id, company_id, day, kind, tpl, lang, target, note, image, mime, test, total, made_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, c, day, kind, tpl, lang, target || null, note || null, img, mime, test, total, by, nowIso()).run();
  return json({ id, batch: BATCH });
}

async function batch({ request, env, ctx, params }) {
  if (!canSend(ctx)) throw forbidden();
  const db = env.DB, c = ctx.companyId;
  const s = await db.prepare('SELECT id, kind, tpl, lang, image IS NOT NULL AS pic, status FROM wa_sends WHERE id = ? AND company_id = ?').bind(params.id, c).first();
  if (!s) throw notFound('WhatsApp send');
  if (s.status !== 'sending') throw bad('This send is already finished.');
  const key = await keyOf(env, db, c);
  if (!key) throw bad('The WhatsApp key is not set on the server.');
  const b = await readBody(request);
  const items = Array.isArray(b.items) ? b.items.slice(0, BATCH) : [];
  // links WhatsApp fetches; ?co= so a company with a database of its own is looked up there
  const origin = new URL(request.url).origin, co = '?co=' + encodeURIComponent(c);
  const image = s.pic ? origin + '/api/wa/img/' + s.id + co : '';
  const out = await Promise.all(items.map(async (it) => {
    const phone = phoneOf(it.phone), name = clean(it.name, 80);
    if (!phone) return { phone: String(it.phone || ''), name, r: 'Not a mobile number' };
    // WhatsApp refuses empty values and line breaks inside a value
    const values = (Array.isArray(it.values) ? it.values : []).slice(0, 10).map((v) => clean(v, 900) || '-');
    // the office's own reference for this person (a receipt or a birthday), so it can mark them as sent
    const ref = clean(it.ref, 80);
    // a receipt can carry its PDF (made by the office), sent as the template's Document header
    let doc = null;
    if (s.kind === 'receipt' && it.doc) {
      const b64 = String(it.doc);
      if (b64.length > MAX_DOC || !/^JVBER[A-Za-z0-9+/=]+$/.test(b64)) return { phone, name, ref, r: 'The receipt PDF is not right or too large' };
      const did = newId(), filename = (clean(it.docName, 80).replace(/[^\w.-]+/g, '-') || 'Receipt') .replace(/(\.pdf)?$/i, '.pdf');
      await db.prepare('INSERT INTO wa_docs (id, company_id, send_id, name, data, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(did, c, s.id, filename, b64, nowIso()).run();
      doc = { link: origin + '/api/wa/doc/' + did + co, filename };
    }
    const x = await waSend(key, { phone, tpl: s.tpl, lang: s.lang, values, image, doc, ref: s.id });
    return { phone, name, ref, r: x.r, id: x.id };
  }));
  const ok = out.filter((x) => x.r === 'ok').length, retry = out.filter((x) => x.r === 'retry');
  const fail = out.filter((x) => x.r !== 'ok' && x.r !== 'retry');
  const now = nowIso();
  const stmts = [db.prepare('UPDATE wa_sends SET sent = sent + ?, failed = failed + ? WHERE id = ?').bind(ok, fail.length, s.id)];
  for (const x of out) if (x.r !== 'retry') stmts.push(db.prepare('INSERT INTO wa_msgs (send_id, company_id, phone, name, ok, msg_id, error, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(s.id, c, x.phone, x.name || null, x.r === 'ok' ? 1 : 0, x.id || null, x.r === 'ok' ? null : x.r, now));
  await db.batch(stmts);
  return json({ sent: ok, okRefs: out.filter((x) => x.r === 'ok' && x.ref).map((x) => x.ref), failed: fail.map((x) => ({ phone: x.phone, name: x.name, error: x.r })), retry: retry.map((x) => x.ref || x.phone) });
}

async function done({ request, env, ctx, params }) {
  if (!canSend(ctx)) throw forbidden();
  const b = await readBody(request);
  await env.DB.prepare("UPDATE wa_sends SET status = ?, error = ? WHERE id = ? AND company_id = ? AND status = 'sending'")
    .bind(b.stopped ? 'stopped' : 'done', clean(b.error, 300) || null, params.id, ctx.companyId).run();
  const s = await env.DB.prepare('SELECT total, sent, failed, status FROM wa_sends WHERE id = ? AND company_id = ?').bind(params.id, ctx.companyId).first();
  if (!s) throw notFound('WhatsApp send');
  return json(s);
}

// who did not get a message (for the office to check the numbers)
async function failures({ env, ctx, params }) {
  if (!canSend(ctx)) throw forbidden();
  const { results } = await env.DB.prepare('SELECT phone, name, error FROM wa_msgs WHERE send_id = ? AND company_id = ? AND ok = 0 ORDER BY name LIMIT 500').bind(params.id, ctx.companyId).all();
  return json(results);
}

// the picture of a message (public, for WhatsApp to fetch; the id is a random UUID)
async function image({ env, params }) {
  const r = await env.DB.prepare('SELECT image, mime FROM wa_sends WHERE id = ?').bind(params.id).first();
  if (!r || !r.image) throw notFound('Picture');
  const bin = Uint8Array.from(atob(r.image), (ch) => ch.charCodeAt(0));
  return new Response(bin, { headers: { 'content-type': r.mime || 'image/jpeg', 'cache-control': 'public, max-age=2592000', 'access-control-allow-origin': '*' } });
}

// a receipt PDF (public, for WhatsApp to fetch; the id is a random UUID)
async function docFile({ env, params }) {
  const r = await env.DB.prepare('SELECT name, data FROM wa_docs WHERE id = ?').bind(params.id).first();
  if (!r || !r.data) throw notFound('Receipt');
  const bin = Uint8Array.from(atob(r.data), (ch) => ch.charCodeAt(0));
  return new Response(bin, { headers: { 'content-type': 'application/pdf', 'content-disposition': 'inline; filename="' + String(r.name || 'Receipt.pdf').replace(/[^\w.-]+/g, '-') + '"', 'cache-control': 'private, max-age=86400' } });
}

export const waRoutes = [
  ['GET', '/api/wa/doc/:id', docFile, { public: true }],
  ['GET', '/api/wa/status', status],
  ['GET', '/api/wa/img/:id', image, { public: true }],
  ['POST', '/api/wa', create],
  ['POST', '/api/wa/:id/batch', batch],
  ['POST', '/api/wa/:id/done', done],
  ['GET', '/api/wa/:id/failed', failures],
];
