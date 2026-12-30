// A company can keep its data in a database of its own: a D1 binding named DB_<CODE> (for example DB_MRJ for
// the company with code 'mrj'). Every other company stays in the main database (binding DB).
//
// Each request is sent to the right database before any route sees it, by putting that database in env.DB:
//   1. the company the request names: ?co=, company_code or company_id in a JSON body, or the :code of
//      /api/pay/cashfree/:code and /api/wa/hook/:code;
//   2. otherwise the sign-in token it carries (staff, member, agent or applicant), found in that database;
//   3. otherwise the main database.
// Platform (Rugged Customs admin) routes and /api/health always use the main database.

import { sha256Hex } from './auth.js';

// [{ code, binding, db }] for every DB_<CODE> binding
export function splitsOf(env) {
  const out = [];
  for (const k of Object.keys(env)) {
    const m = /^DB_([A-Z0-9_]+)$/.exec(k);
    if (m && env[k] && typeof env[k].prepare === 'function') out.push({ code: m[1].toLowerCase(), binding: k, db: env[k] });
  }
  return out;
}

// company ids of the split companies, read once per worker instance
const IDS = new Map(); // binding -> Set of company ids
async function idsOf(s) {
  if (!IDS.has(s.binding)) {
    const { results } = await s.db.prepare('SELECT id FROM companies WHERE code = ?').bind(s.code).all();
    IDS.set(s.binding, new Set(results.map((r) => r.id)));
  }
  return IDS.get(s.binding);
}

export async function isSplitCompany(env, companyId) {
  for (const s of splitsOf(env)) if ((await idsOf(s)).has(companyId)) return true;
  return false;
}

async function byCompany(list, given) {
  const g = String(given || '').trim();
  if (!g) return null;
  for (const s of list) if (s.code === g.toLowerCase() || (await idsOf(s)).has(g)) return s;
  return false; // a company was named, and it is not a split one
}

// token hash -> binding, so a signed-in page costs one look-up per worker instance, not one per request
const TOK = new Map();
const TOK_MAX = 5000;
async function byToken(list, request) {
  const h = request.headers.get('authorization') || '';
  const m = /^Bearer\s+(\S+)$/i.exec(h);
  if (!m) return null;
  const hash = await sha256Hex(m[1]);
  if (TOK.has(hash)) return list.find((s) => s.binding === TOK.get(hash)) || null;
  for (const s of list) {
    const row = await s.db.prepare(
      `SELECT 1 AS x FROM sessions WHERE token_hash = ?1
       UNION ALL SELECT 1 FROM member_sessions WHERE token_hash = ?1
       UNION ALL SELECT 1 FROM applicant_sessions WHERE token_hash = ?1 LIMIT 1`).bind(hash).first();
    if (row) {
      if (TOK.size >= TOK_MAX) TOK.clear();
      TOK.set(hash, s.binding);
      return s;
    }
  }
  return null;
}

// The env the routes get: the same, with DB set to the request's database. Returns [env, split or null].
export async function envFor(request, env, url, route) {
  const list = splitsOf(env);
  if (!list.length || (route && route.platform) || url.pathname === '/api/health') return [env, null];
  let given = url.searchParams.get('co') || url.searchParams.get('company_code') || url.searchParams.get('company_id');
  const pc = /^\/api\/(?:pay\/cashfree|wa\/hook)\/([^/]+)$/.exec(url.pathname);
  if (pc) given = decodeURIComponent(pc[1]);
  if (!given && request.method === 'POST' && (request.headers.get('content-type') || '').includes('json')) {
    try {
      const b = await request.clone().json();
      if (b && typeof b === 'object') given = b.company_code || b.company_id || '';
    } catch (e) { /* not JSON: the route says so */ }
  }
  let s = await byCompany(list, given);
  if (s === false) return [env, null];
  if (!s) s = await byToken(list, request);
  return s ? [{ ...env, DB: s.db, MAIN_DB: env.DB }, s] : [env, null];
}

// forget a token on sign-out (it is gone from the database too)
export const forgetToken = (hash) => TOK.delete(hash);
