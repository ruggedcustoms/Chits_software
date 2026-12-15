// Sending email through Brevo (https://api.brevo.com). The API key is a Worker secret: wrangler secret put BREVO_API_KEY.
import { HttpError } from './http.js';

export async function sendMail(env, { from, fromName, to, toName, subject, html, attachments = [] }) {
  if (!env.BREVO_API_KEY) throw new HttpError(503, 'Email is not set up on the server yet.');
  const body = {
    sender: { name: fromName || from, email: from },
    to: [{ email: to, ...(toName ? { name: toName } : {}) }],
    replyTo: { email: from, name: fromName || from },
    subject,
    htmlContent: html,
  };
  if (attachments.length) body.attachment = attachments.map((a) => ({ name: a.name, content: a.content }));
  const r = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': env.BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
  });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw new HttpError(502, 'The email service refused the email: ' + (out.message || r.status));
  return out.messageId || '';
}
