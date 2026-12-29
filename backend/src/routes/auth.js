// First-time setup, sign in and out, and staff logins.

import { HttpError, bad, conflict, forbidden, json, newId, notFound, readBody, str, todayIst } from '../lib/http.js';
import { checkPasswordRules, checkStaffPassword, hashPassword, login, logout, memberLogin, mobileOf, requirePerm, sha256Hex, verifyPassword } from '../lib/auth.js';
import { auditStatement } from '../lib/books.js';
import { cleanCode, companyStatements } from '../lib/company.js';
import { licenceMessage } from '../lib/licence.js';
import { applicantLogin } from '../lib/applicant.js';
import { codeSender } from './signup.js';

// Creates a company with its roles, chart of accounts and owner login.
// Needs the SETUP_KEY secret (set with `wrangler secret put SETUP_KEY`), so the public cannot create companies.
async function setup({ request, env }) {
  const key = request.headers.get('x-setup-key') || '';
  if (!env.SETUP_KEY || key !== env.SETUP_KEY) throw forbidden('Setup key is missing or wrong.');
  const b = await readBody(request);
  const companyName = str(b, 'company_name', { required: true, label: 'company name' });
  const adminName = str(b, 'admin_name', { required: true, label: "owner's name" });
  const username = str(b, 'username', { required: true, max: 40, label: 'user name' });
  const pwErr = checkPasswordRules(b.password);
  if (pwErr) throw bad(pwErr);

  const db = env.DB;
  const { stmts, companyId, branchId, userId } = await companyStatements(db, {
    name: companyName, owner_name: adminName, username, password: b.password, code: cleanCode(b.code),
    phone: str(b, 'phone'), email: str(b, 'email'), city: str(b, 'city'), state: str(b, 'state'),
  });
  await db.batch(stmts);
  return json({ company_id: companyId, branch_id: branchId, owner_user_id: userId, created_on: todayIst() }, 201);
}

// The company a sign-in is for: its short code (from the link on the company's website) or its id.
// With only one company in the database, neither is needed.
export async function companyIdFrom(db, b) {
  const given = str(b, 'company_code') || str(b, 'company_id');
  if (given) {
    const row = await db.prepare('SELECT id FROM companies WHERE code = ? OR id = ?').bind(given.toLowerCase(), given).first();
    if (!row) throw bad('Company code not found. Use the sign-in link on your company\'s website.');
    return row.id;
  }
  const { results } = await db.prepare('SELECT id FROM companies LIMIT 2').all();
  if (results.length !== 1) throw bad('Enter the company code.');
  return results[0].id;
}

// Name, logo and colours for a company's sign-in page. Public: nothing private is in it.
async function brand({ env, query }) {
  const co = (query.get('co') || '').trim();
  if (!co) throw bad('Give the company code.');
  const row = await env.DB.prepare("SELECT id, code, name, phone, brand_json, json_extract(settings_json, '$.openGroups') AS og FROM companies WHERE code = ? OR id = ?").bind(co.toLowerCase(), co).first();
  if (!row) throw notFound('Company');
  const b = JSON.parse(row.brand_json || '{}');
  // "chits opening shortly" cards, as the office software last sent them; a card goes once its opening date has passed (India time)
  let og = null;
  try { og = row.og ? JSON.parse(row.og) : null; } catch { og = null; }
  const today = new Date(Date.now() + 330 * 6e4).toISOString().slice(0, 10);
  const groups = og && Array.isArray(og.groups) ? og.groups.filter((g) => !g.start || g.start >= today) : [];
  return json({ code: row.code || row.id, name: b.display_name || row.name, logo: b.logo || null, color: b.color || null, accent: b.accent || null, website: b.website || null,
    phone: (og && og.phone) || row.phone || null, groups, codeLogin: !!(await codeSender(env, env.DB, row.id)) });
}

async function signIn({ request, env }) {
  const b = await readBody(request);
  const username = str(b, 'username', { required: true, label: 'user name' });
  if (typeof b.password !== 'string' || !b.password) throw bad('Enter the password.');
  const companyId = await companyIdFrom(env.DB, b);
  const ip = request.headers.get('cf-connecting-ip');
  return json(await login(env.DB, companyId, username, b.password, ip));
}

async function signOut({ env, ctx }) {
  await logout(env.DB, ctx.token);
  return json({ ok: true });
}

async function me({ env, ctx }) {
  const company = await env.DB.prepare('SELECT id, code, name, member_prefix FROM companies WHERE id = ?').bind(ctx.companyId).first();
  return json({ user: ctx.user, role: ctx.role, perms: ctx.perms, company, must_change: ctx.mustChange, licence: { ...ctx.licence, message: licenceMessage(ctx.licence) } });
}

// A staff member changes their own password (also how a temporary password is replaced).
async function changePassword({ request, env, ctx }) {
  const b = await readBody(request);
  const db = env.DB;
  const user = await db.prepare('SELECT u.password_hash, r.is_system FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?').bind(ctx.user.id).first();
  if (typeof b.current_password !== 'string' || !(await verifyPassword(b.current_password, user.password_hash))) throw bad('Your current password is wrong.');
  const pwErr = checkStaffPassword(b.new_password, !!user.is_system);
  if (pwErr) throw bad(pwErr);
  if (b.new_password === b.current_password) throw bad('Choose a new password, different from the current one.');
  await db.batch([
    db.prepare('UPDATE users SET password_hash = ?, must_change = 0 WHERE id = ?').bind(await hashPassword(b.new_password), ctx.user.id),
    // Other computers signed in with the old password are signed out.
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').bind(ctx.user.id, await sha256Hex(ctx.token)),
    auditStatement(db, ctx, 'update', 'users', ctx.user.id, `Login ${ctx.user.username}: password changed by the user`),
  ]);
  return json({ ok: true });
}

// ---- staff ----

async function listUsers({ env, ctx }) {
  requirePerm(ctx, 'staff');
  const { results } = await env.DB.prepare(
    `SELECT u.id, u.name, u.username, u.mobile, u.email, u.active, u.person_id, u.branch_id, u.locked_until, r.name AS role
       FROM users u JOIN roles r ON r.id = u.role_id WHERE u.company_id = ? ORDER BY u.name`
  ).bind(ctx.companyId).all();
  return json(results);
}

async function listRoles({ env, ctx }) {
  requirePerm(ctx, 'staff');
  const { results } = await env.DB.prepare('SELECT id, name, is_system, perms_json FROM roles WHERE company_id = ? ORDER BY name').bind(ctx.companyId).all();
  return json(results.map((r) => ({ ...r, perms: JSON.parse(r.perms_json), perms_json: undefined })));
}

async function findRole(db, companyId, b) {
  const roleId = str(b, 'role_id');
  const roleName = str(b, 'role');
  const role = roleId
    ? await db.prepare('SELECT id, name, is_system FROM roles WHERE company_id = ? AND id = ?').bind(companyId, roleId).first()
    : roleName
      ? await db.prepare('SELECT id, name, is_system FROM roles WHERE company_id = ? AND name = ?').bind(companyId, roleName).first()
      : null;
  if (!role) throw bad('Choose a role.');
  return role;
}

async function createUser({ request, env, ctx }) {
  requirePerm(ctx, 'staff', 'edit');
  const b = await readBody(request);
  const db = env.DB;
  const name = str(b, 'name', { required: true });
  const username = str(b, 'username', { required: true, max: 40, label: 'user name' });
  if (looksLikeMemberNo(username)) throw bad('A staff username cannot look like a member number. Use a name, for example "dakshayani".');
  const role = await findRole(db, ctx.companyId, b);
  const pwErr = checkStaffPassword(b.password, !!role.is_system);
  if (pwErr) throw bad(pwErr);
  const personId = str(b, 'person_id');
  if (personId && !(await db.prepare('SELECT 1 FROM persons WHERE company_id = ? AND id = ?').bind(ctx.companyId, personId).first())) throw notFound('Person');
  if (role.name === 'Collection agent' && !personId) throw bad('A collection agent login must be linked to the agent (person_id).');
  const id = newId();
  await db.batch([
    // temporary: the new staff member must choose their own password at the first sign-in (the office screen always asks for this).
    db.prepare('INSERT INTO users (id, company_id, role_id, person_id, name, username, password_hash, mobile, email, must_change) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, ctx.companyId, role.id, personId, name, username, await hashPassword(b.password), str(b, 'mobile'), str(b, 'email'), b.temporary ? 1 : 0),
    auditStatement(db, ctx, 'create', 'users', id, `Login ${username} (${role.name}) created for ${name}`),
  ]);
  return json({ id, username, role: role.name }, 201);
}

async function updateUser({ request, env, ctx, params }) {
  requirePerm(ctx, 'staff', 'edit');
  const db = env.DB;
  const user = await db.prepare('SELECT u.*, r.is_system FROM users u JOIN roles r ON r.id = u.role_id WHERE u.company_id = ? AND u.id = ?').bind(ctx.companyId, params.id).first();
  if (!user) throw notFound('User');
  const b = await readBody(request);
  const sets = [];
  const vals = [];
  const changes = [];
  if (b.active != null) {
    if (!b.active && user.id === ctx.user.id) throw conflict('You cannot switch off your own login.');
    sets.push('active = ?'); vals.push(b.active ? 1 : 0); changes.push(b.active ? 'switched on' : 'switched off');
  }
  if (b.role_id || b.role) {
    const role = await findRole(db, ctx.companyId, b);
    if (user.id === ctx.user.id && role.id !== user.role_id) throw conflict('You cannot change your own role.');
    sets.push('role_id = ?'); vals.push(role.id); changes.push(`role ${role.name}`);
  }
  if (b.password != null) {
    const newRole = b.role_id || b.role ? await findRole(db, ctx.companyId, b) : null;
    const pwErr = checkStaffPassword(b.password, !!(newRole ? newRole.is_system : user.is_system));
    if (pwErr) throw bad(pwErr);
    // A password set by someone else is temporary: the user must choose their own at the next sign-in.
    sets.push('password_hash = ?', 'must_change = ?'); vals.push(await hashPassword(b.password), user.id === ctx.user.id ? 0 : 1); changes.push('password reset');
  }
  if (b.unlock) { sets.push('failed_attempts = 0', 'locked_until = NULL'); changes.push('unlocked'); }
  if (!sets.length) throw bad('Nothing to change.');
  const stmts = [
    db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, user.id),
    auditStatement(db, ctx, 'update', 'users', user.id, `Login ${user.username}: ${changes.join(', ')}`),
  ];
  // A switched-off login or a new password ends the user's open sessions.
  if (b.active === false || b.active === 0 || b.password != null) stmts.push(db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(user.id));
  await db.batch(stmts);
  return json({ ok: true, changes });
}

// One sign-in for everyone in a company (the /login page): a staff username opens the office software,
// a member number opens the member app. Staff usernames never look like member numbers (see createUser).
async function signInAny({ request, env }) {
  const b = await readBody(request);
  const username = str(b, 'username', { required: true, label: 'username' });
  if (typeof b.password !== 'string' || !b.password) throw bad('Enter the password.');
  const db = env.DB;
  const companyId = await companyIdFrom(db, b);
  const ip = request.headers.get('cf-connecting-ip');
  const plain = (e) => (e instanceof HttpError && e.status === 401 ? new HttpError(401, 'Wrong username or password.') : e);
  const staff = await db.prepare('SELECT 1 FROM users WHERE company_id = ? AND username = ?').bind(companyId, username).first();
  try {
    if (staff) {
      const out = await login(db, companyId, username, b.password, ip);
      // a collection agent's login opens the agent app
      const r = await db.prepare('SELECT r.name FROM users u JOIN roles r ON r.id = u.role_id WHERE u.company_id = ? AND u.username = ?').bind(companyId, username).first();
      return json({ kind: r && r.name === 'Collection agent' ? 'agent' : 'staff', ...out });
    }
    try {
      return json({ kind: 'member', ...(await memberLogin(db, companyId, username, b.password, ip)) });
    } catch (e) {
      // not a member login (or a wrong one): someone who signed up, by mobile + PIN
      const mob = mobileOf(username);
      if (!mob || !(e instanceof HttpError) || e.status !== 401) throw e;
      const out = await applicantLogin(db, companyId, mob, b.password, ip);
      if (!out) throw e;
      return json(out);
    }
  } catch (e) { throw plain(e); }
}

// A member number: up to five letters, then five or more digits (SSCP01113, M00084), or digits only.
const looksLikeMemberNo = (u) => /^[A-Za-z]{0,5}\d{5,}$/.test(u) || /^\d+$/.test(u);

async function signIns({ env, ctx, query }) {
  requirePerm(ctx, 'staff');
  const limit = Math.min(Number(query.get('limit')) || 100, 500);
  const { results } = await env.DB.prepare('SELECT username, ok, detail, ip, at FROM sign_ins WHERE company_id = ? ORDER BY at DESC LIMIT ?').bind(ctx.companyId, limit).all();
  return json(results);
}

export const authRoutes = [
  ['POST', '/api/setup', setup, { public: true }],
  ['POST', '/api/auth/login', signIn, { public: true }],
  ['POST', '/api/login', signInAny, { public: true }],
  ['POST', '/api/auth/logout', signOut],
  ['GET', '/api/auth/me', me],
  ['POST', '/api/auth/password', changePassword],
  ['GET', '/api/brand', brand, { public: true }],
  ['GET', '/api/users', listUsers],
  ['POST', '/api/users', createUser],
  ['PATCH', '/api/users/:id', updateUser],
  ['GET', '/api/roles', listRoles],
  ['GET', '/api/sign-ins', signIns],
];
