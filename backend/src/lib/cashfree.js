// Cashfree Payment Gateway: creating an order, asking its status, and checking its webhook messages.
// Each company has its own Cashfree account. Its keys are Worker secrets named by the company code
// (upper case, other characters as _), set by the owner with wrangler, for example for code "shakambari":
//   CF_SHAKAMBARI_APP_ID   the App ID (x-client-id)
//   CF_SHAKAMBARI_SECRET   the Secret Key (x-client-secret); also signs the webhook messages
//   CF_SHAKAMBARI_MODE     "sandbox" for test keys, "production" for live keys (production if not set)
//   CF_SHAKAMBARI_TESTERS  with test keys, the mobile numbers that may pay (nobody else sees paying online)
// The secret is never sent to a browser.

import { HttpError } from './http.js';

const API_VERSION = '2023-08-01';
const BASE = { sandbox: 'https://sandbox.cashfree.com/pg', production: 'https://api.cashfree.com/pg' };

const keyOf = (code) => 'CF_' + String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '_');

// The company's Cashfree keys, or null when it has none.
export function cashfreeOf(env, code) {
  const k = keyOf(code);
  const appId = env[k + '_APP_ID'], secret = env[k + '_SECRET'];
  if (!appId || !secret) return null;
  const mode = String(env[k + '_MODE'] || 'production').toLowerCase() === 'sandbox' ? 'sandbox' : 'production';
  // CF_TEST_BASE: only for testing on a developer's computer (a fake Cashfree); never set on the live server.
  return { appId, secret, mode, base: env.CF_TEST_BASE || BASE[mode] };
}

// With test keys only these members may pay: CF_<CODE>_TESTERS, their 10-digit mobile numbers, comma separated.
export const testersOf = (env, code) => String(env[keyOf(code) + '_TESTERS'] || '').split(',').map((x) => x.replace(/\D/g, '').slice(-10)).filter(Boolean);

async function call(cf, method, path, body) {
  let r;
  try {
    r = await fetch(cf.base + path, {
      method,
      headers: { 'content-type': 'application/json', accept: 'application/json', 'x-api-version': API_VERSION, 'x-client-id': cf.appId, 'x-client-secret': cf.secret },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new HttpError(502, 'The payment gateway could not be reached. Please try again.');
  }
  let d = null;
  try { d = await r.json(); } catch { d = null; }
  if (!r.ok) {
    console.error('cashfree', method, path, r.status, d && (d.code || d.type), d && d.message);
    if (r.status === 401) throw new HttpError(502, 'The payment gateway did not accept the company\'s keys. Please contact the office.');
    throw new HttpError(502, 'The payment gateway refused this: ' + ((d && d.message) || r.status));
  }
  return d;
}

export const createOrder = (cf, order) => call(cf, 'POST', '/orders', order);
export const getOrder = (cf, id) => call(cf, 'GET', '/orders/' + encodeURIComponent(id));
export const getPayments = (cf, id) => call(cf, 'GET', '/orders/' + encodeURIComponent(id) + '/payments');

// A webhook message is genuine when x-webhook-signature is Base64(HMAC-SHA256(secret, timestamp + raw body)).
export async function webhookOk(cf, timestamp, raw, signature) {
  if (!timestamp || !signature) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(cf.secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(timestamp + raw)));
  let s = '';
  for (const b of mac) s += String.fromCharCode(b);
  const want = btoa(s);
  if (want.length !== signature.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ signature.charCodeAt(i);
  return diff === 0;
}
