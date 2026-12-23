// WhatsApp (Meta Cloud API) webhook: GET /api/wa/hook/:code answers Meta's check when the Callback URL is saved in the app
// dashboard; POST /api/wa/hook/:code receives Meta's messages (delivery / read statuses, replies). For now they are only
// acknowledged, so Meta does not keep retrying; recording delivery reports can be added later.
// The verify token is the worker secret META_WA_<CODE>_VERIFY, the same text pasted in Meta's "Verify token" box.

import { json } from '../lib/http.js';

const secretOf = (env, code) => env['META_WA_' + String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '_') + '_VERIFY'];

async function verify({ env, params, query }) {
  const want = secretOf(env, params.code);
  if (!want) return json({ error: 'Not found' }, 404);
  if (query.get('hub.mode') !== 'subscribe' || query.get('hub.verify_token') !== want) return json({ error: 'Verify token does not match' }, 403);
  return new Response(String(query.get('hub.challenge') || ''), { headers: { 'content-type': 'text/plain' } });
}

async function receive({ request, env, params }) {
  if (!secretOf(env, params.code)) return json({ error: 'Not found' }, 404);
  await request.text().catch(() => '');
  return json({ ok: true });
}

export const waHookRoutes = [
  ['GET', '/api/wa/hook/:code', verify, { public: true }],
  ['POST', '/api/wa/hook/:code', receive, { public: true }],
];
