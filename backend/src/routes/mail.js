// Office staff email a receipt or a member's account copy (PDF made in the office) to the member, through Brevo.
// The sender must be an address on the company's own website domain, which is verified in Brevo.

import { bad, forbidden, json, newId, nowIso, readBody, str, todayIst } from '../lib/http.js';
import { sendMail } from '../lib/brevo.js';

const DAY_LIMIT = 290; // Brevo's free plan sends 300 a day for the whole account
const EMAIL_RE = /^[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}$/i;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const domainOf = (u) => { try { return new URL(/^https?:/i.test(u) ? u : 'https://' + u).hostname.replace(/^www\./, '').toLowerCase(); } catch { return ''; } };

async function send({ env, ctx, request }) {
  if (!(ctx.perms.all || ctx.perms.receipts || ctx.perms.reports)) throw forbidden();
  const b = await readBody(request);
  const to = String(b.to || '').trim();
  if (!EMAIL_RE.test(to)) throw bad('The member\'s email address is not valid.');
  const kind = b.kind === 'receipt' ? 'receipt' : b.kind === 'account' ? 'account' : null;
  if (!kind) throw bad('Say what is being sent.');
  const subject = String(b.subject || '').trim().slice(0, 200);
  if (!subject) throw bad('The subject is empty.');
  const pdf = String(b.pdf || '');
  if (!pdf) throw bad('The PDF is missing.');
  if (pdf.length > 5_500_000) throw bad('The PDF is too large to email (4 MB at most).');
  if (!pdf.startsWith('JVBERi')) throw bad('The attachment is not a PDF.'); // base64 of "%PDF"
  const file = (String(b.filename || kind + '.pdf').replace(/[^\w.\- ]/g, '_').slice(0, 80) || kind + '.pdf').replace(/(\.pdf)?$/i, '.pdf');

  const db = env.DB;
  const co = await db.prepare('SELECT name, brand_json FROM companies WHERE id = ?').bind(ctx.companyId).first();
  let brand = {}; try { brand = JSON.parse(co.brand_json || '{}'); } catch {}
  const domain = domainOf(brand.website || '');
  if (!domain) throw bad('Add the company website in the branding first; emails go from an address on it.');
  const from = String(b.from || 'info@' + domain).trim().toLowerCase();
  if (!EMAIL_RE.test(from) || from.split('@')[1] !== domain) throw bad('Emails can go only from an address @' + domain + '.');

  const today = todayIst();
  const used = await db.prepare('SELECT count(*) AS n FROM mail_log WHERE day = ? AND status = ?').bind(today, 'sent').first();
  if ((used?.n || 0) >= DAY_LIMIT) throw bad('Today\'s email limit is used up. Please send again tomorrow.');

  const name = str(b, 'name', { max: 120 }) || '';
  const note = String(b.message || '').trim().slice(0, 2000);
  const html = '<div style="font-family:Arial,sans-serif;font-size:14px;color:#222">'
    + (name ? '<p>Dear ' + esc(name) + ',</p>' : '')
    + '<p>' + esc(note || (kind === 'receipt' ? 'Please find your receipt attached.' : 'Please find your account copy attached.')).replace(/\n/g, '<br>') + '</p>'
    + '<p>Regards,<br>' + esc(co.name) + '</p></div>';

  const id = newId();
  const row = (status, err, msgId) => db.prepare('INSERT INTO mail_log (id, company_id, day, kind, ref, to_email, subject, status, error, message_id, sent_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(id, ctx.companyId, today, kind, String(b.ref || '').slice(0, 80), to, subject, status, err || null, msgId || null, ctx.user.id, nowIso()).run();
  try {
    const msgId = await sendMail(env, { from, fromName: co.name, to, toName: name, subject, html, attachments: [{ name: file, content: pdf }] });
    await row('sent', null, msgId);
    return json({ ok: true, id, left: DAY_LIMIT - (used?.n || 0) - 1 });
  } catch (e) {
    await row('failed', String(e.message || e).slice(0, 300));
    throw e;
  }
}

async function log({ env, ctx, query }) {
  if (!(ctx.perms.all || ctx.perms.receipts || ctx.perms.reports)) throw forbidden();
  const r = await env.DB.prepare('SELECT kind, ref, to_email, subject, status, error, created_at FROM mail_log WHERE company_id = ? ORDER BY created_at DESC LIMIT 200').bind(ctx.companyId).all();
  return json({ mails: r.results });
}

export const mailRoutes = [
  ['POST', '/api/mail/send', send],
  ['GET', '/api/mail/log', log],
];
