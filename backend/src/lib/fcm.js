// Firebase Cloud Messaging (HTTP v1) for member app notifications.
// Each company's Firebase service account (the JSON file from Firebase > Project settings > Service accounts)
// is a Worker secret named FCM_<COMPANY CODE>, e.g. FCM_SHAKAMBARI. Set it with:
//   npx wrangler secret put FCM_SHAKAMBARI < the-downloaded-file.json

const keyOf = (code) => 'FCM_' + String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '_');

export function fcmOf(env, code) {
  const raw = env[keyOf(code)];
  if (!raw) return null;
  try {
    const sa = JSON.parse(raw);
    return sa.project_id && sa.client_email && sa.private_key ? sa : null;
  } catch { return null; }
}

const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64uStr = (s) => b64u(new TextEncoder().encode(s));
const cache = new Map(); // client_email -> { token, exp }

async function accessToken(sa) {
  const c = cache.get(sa.client_email);
  if (c && c.exp > Date.now() + 60e3) return c.token;
  const pem = sa.private_key.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const der = Uint8Array.from(atob(pem), (ch) => ch.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const now = Math.floor(Date.now() / 1000);
  const head = b64uStr(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64uStr(JSON.stringify({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }));
  const sig = b64u(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(head + '.' + claim)));
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=' + head + '.' + claim + '.' + sig,
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.access_token) throw new Error('Firebase sign-in failed: ' + (d.error_description || d.error || r.status));
  cache.set(sa.client_email, { token: d.access_token, exp: Date.now() + (d.expires_in || 3600) * 1000 });
  return d.access_token;
}

// Sends one notification. Returns 'ok', 'gone' (the phone uninstalled the app or the token expired) or 'fail'.
export async function fcmSend(sa, token, { title, body, image, data }) {
  const at = await accessToken(sa);
  const message = {
    token,
    notification: { title, body: body || '', ...(image ? { image } : {}) },
    data: Object.fromEntries(Object.entries(data || {}).map(([k, v]) => [k, String(v)])),
    android: { priority: 'high', notification: { channel_id: 'news', ...(image ? { image } : {}) } },
  };
  const r = await fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
    method: 'POST', headers: { authorization: 'Bearer ' + at, 'content-type': 'application/json' }, body: JSON.stringify({ message }),
  });
  if (r.ok) return 'ok';
  const e = await r.json().catch(() => ({}));
  const code = JSON.stringify(e);
  if (r.status === 404 || /UNREGISTERED|registration-token-not-registered/.test(code) || (r.status === 400 && /INVALID_ARGUMENT/.test(code) && /token/i.test(code))) return 'gone';
  return 'fail';
}
