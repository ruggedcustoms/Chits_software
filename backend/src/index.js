// Chit Master Pro API (Cloudflare Worker + D1).
// Every route except health, setup and login needs "Authorization: Bearer <token>" from /api/auth/login.
// Member app routes (/api/member/...) take a member token from /api/member/login instead.
// Money is in paise and percentages in basis points, both as whole numbers.

import { HttpError, json } from './lib/http.js';
import { authenticate, authenticateMember } from './lib/auth.js';
import { authenticatePlatform } from './lib/platform.js';
import { licenceMessage } from './lib/licence.js';
import { authRoutes } from './routes/auth.js';
import { masterRoutes } from './routes/masters.js';
import { memberRoutes } from './routes/member.js';
import { platformRoutes } from './routes/platform.js';
import { moneyRoutes } from './routes/money.js';
import { reportRoutes } from './routes/reports.js';
import { syncRoutes } from './routes/sync.js';
import { officeRoutes } from './routes/office.js';
import { agentRoutes, AGENT_ROLE } from './routes/agent.js';
import { mailRoutes } from './routes/mail.js';
import { payRoutes } from './routes/pay.js';
import { pushRoutes } from './routes/push.js';
import { signupRoutes } from './routes/signup.js';
import { waHookRoutes } from './routes/wahook.js';
import { envFor, isSplitCompany, splitsOf } from './lib/split.js';
import { waRoutes } from './routes/whatsapp.js';

async function health({ env, request }) {
  const start = Date.now();
  const r = await env.DB.prepare('SELECT count(*) AS companies FROM companies').all();
  const wait = Date.now() - start;
  // Where the code ran, where the database answered, and how long the round trip took.
  return json({ ok: true, database: 'connected', companies: r.results[0].companies, ran_at: request.cf?.colo, db_region: r.meta?.served_by_region, db_ms: wait, db_query_ms: r.meta?.timings?.sql_duration_ms });
}

// '/api/groups/:id' becomes a pattern that captures id.
const compile = ([method, path, handler, opts = {}]) => {
  const names = [];
  const re = new RegExp('^' + path.replace(/:(\w+)/g, (_, n) => (names.push(n), '([^/]+)')) + '$');
  return { method, re, names, handler, public: !!opts.public, member: !!opts.member, platform: !!opts.platform };
};

const routes = [['GET', '/api/health', health, { public: true }], ...authRoutes, ...masterRoutes, ...moneyRoutes, ...reportRoutes, ...syncRoutes, ...officeRoutes, ...agentRoutes, ...mailRoutes, ...payRoutes, ...pushRoutes, ...signupRoutes, ...waHookRoutes, ...waRoutes, ...memberRoutes, ...platformRoutes].map(compile);

// Staff and members who must first set their own password, and companies whose licence has expired
// (read-only during the grace days), may do only these.
const ALWAYS = ['/api/auth/me', '/api/auth/logout', '/api/auth/password', '/api/member/logout', '/api/member/password'];
function gate(ctx, r, method, path) {
  if (ALWAYS.includes(path)) return;
  if (ctx.mustChange && !r.member) throw new HttpError(403, 'Please set your own password first.');
  // a collection agent's login opens only the agent app's routes
  if (ctx.role && ctx.role.name === AGENT_ROLE && !path.startsWith('/api/agent/')) throw new HttpError(403, 'This login is for the collection agent app.');
  if (ctx.licence && ctx.licence.state === 'read-only' && method !== 'GET') throw new HttpError(403, licenceMessage(ctx.licence));
}

function dbError(err) {
  const m = String(err && err.message);
  if (m.includes('UNIQUE constraint failed')) return new HttpError(409, 'This would create a duplicate. ' + m.split('UNIQUE constraint failed:')[1]?.split(':')[0]?.trim());
  if (m.includes('FOREIGN KEY constraint failed')) return new HttpError(400, 'A linked record does not exist.');
  if (m.includes('CHECK constraint failed')) return new HttpError(400, 'A value is not allowed: ' + m.split('CHECK constraint failed:')[1]?.split(':')[0]?.trim());
  return null;
}

// MRJ's own site (mrjchits.co.in) runs on another server that has no WhatsApp part: its office app sends only its
// WhatsApp requests here (the same MRJ database, the same sign-in), so those answers may be read from that site.
const WA_ORIGINS = ['https://mrjchits.co.in', 'https://www.mrjchits.co.in'];
const corsOf = (o) => ({ 'Access-Control-Allow-Origin': o, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Max-Age': '86400', Vary: 'Origin' });

export default {
  async fetch(request, env) {
    const url = new URL(request.url), origin = request.headers.get('origin') || '';
    if (WA_ORIGINS.includes(origin) && url.pathname.startsWith('/api/wa')) {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsOf(origin) });
      const res = await handle(request, env, url), out = new Response(res.body, res);
      for (const [k, v] of Object.entries(corsOf(origin))) out.headers.set(k, v);
      return out;
    }
    return handle(request, env, url);
  },
};

async function handle(request, env, url) {
  {
    let pathMatched = false;
    for (const r of routes) {
      const m = url.pathname.match(r.re);
      if (!m) continue;
      pathMatched = true;
      if (r.method !== request.method) continue;
      const params = Object.fromEntries(r.names.map((n, i) => [n, decodeURIComponent(m[i + 1])]));
      try {
        // a company with a database of its own (binding DB_<CODE>) is served from it: see lib/split.js
        const [e2, split] = await envFor(request, env, url, r);
        const ctx = r.public ? null : r.platform ? await authenticatePlatform(e2.DB, request) : r.member ? await authenticateMember(e2.DB, request) : await authenticate(e2.DB, request);
        // an old sign-in of such a company left in the main database is not used
        if (ctx && !r.platform && !split && ctx.companyId && (await isSplitCompany(env, ctx.companyId))) throw new HttpError(401, 'Please sign in again.');
        if (ctx && !r.public && !r.platform) gate(ctx, r, request.method, url.pathname);
        try {
          return await r.handler({ request, env: e2, ctx, params, query: url.searchParams });
        } catch (err) {
          // pictures of notices have no company in the link: look in the other databases too
          if (!(err instanceof HttpError && err.status === 404 && !split && url.pathname.startsWith('/api/push/img/'))) throw err;
          for (const s of splitsOf(env)) {
            const r2 = await r.handler({ request, env: { ...env, DB: s.db, MAIN_DB: env.DB }, ctx, params, query: url.searchParams }).catch(() => null);
            if (r2) return r2;
          }
          throw err;
        }
      } catch (err) {
        const known = err instanceof HttpError ? err : dbError(err);
        if (known) return json({ error: known.message, details: known.details }, known.status);
        console.error(err);
        return json({ error: 'Something went wrong on the server. Nothing was saved.' }, 500);
      }
    }
    return pathMatched ? json({ error: 'Method not allowed' }, 405) : json({ error: 'Not found' }, 404);
  }
}
