// MRJ's own site (mrjchits.co.in) has its /api on another server without WhatsApp: its WhatsApp requests go to the main server,
// which serves the same MRJ database and sign-ins.
function apiBase(path) { return /^\/wa(\/|$|\?)/.test(path) && /(^|\.)mrjchits\.co\.in$/.test(location.hostname) ? 'https://chit-master-api.chit-master-api.workers.dev/api' : '/api'; }
/* Online mode for the office software.
 *
 * The office page keeps all its data in one object, S, and calls save() after every change.
 * In online mode this file:
 *   - signs in against the API instead of the browser's own staff list,
 *   - fills S from the server (GET /api/sync) instead of the browser's storage,
 *   - on every save(), works out what changed in S since the last load and sends those
 *     changes to the API, then reloads S from the server, which is always the master copy.
 * The browser's own data is never touched, so "This browser only" mode still has it.
 *
 * A company whose data has been moved to the server as one shared copy (see "Shared office data" below)
 * works differently: S is loaded whole from the server and each save sends only what changed, so every
 * page works as in the browser version.
 *
 * Money in S is in rupees; the API uses whole paise. Percentages in S are plain numbers;
 * the API uses basis points (1% = 100).
 */
(function () {
  'use strict';
  if (location.protocol === 'file:') return;

  const MODE_KEY = 'cm-mode', TOKEN_KEY = 'cm-token', CO_KEY = 'cm-company';
  const store = {
    get: (k) => { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } },
    set: (k, v) => { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch (e) { /* storage blocked */ } },
  };
  const setMode = (m) => { store.set(MODE_KEY, m); location.reload(); };
  window.cmSetMode = setMode;

  // The sign-in link on a company's website carries its code (?co=mrj). It always opens the online version.
  const qco = (() => { try { return (new URLSearchParams(location.search).get('co') || '').trim(); } catch (e) { return ''; } })();
  if (qco) { store.set(CO_KEY, qco); if (store.get(MODE_KEY) === 'local') store.set(MODE_KEY, 'online'); }
  // A session belongs to the company it signed in to. A link for another company must not open it.
  const TOKEN_CO_KEY = 'cm-token-co';
  if (qco && store.get(TOKEN_CO_KEY).toLowerCase() !== qco.toLowerCase()) { store.set(TOKEN_KEY, ''); store.set(TOKEN_CO_KEY, ''); }

  // ---- browser-only mode: leave everything as it is, plus a way back to online ----
  if (store.get(MODE_KEY) === 'local') {
    const tag = document.createElement('div');
    tag.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:9999;background:#fff;border:1px solid #ccc;border-radius:16px;padding:6px 12px;font:13px sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.12)';
    tag.innerHTML = 'This browser\'s own data · <a href="#" onclick="cmSetMode(\'online\');return false">Switch to online</a>';
    document.body.appendChild(tag);
    // A company whose data was moved to the server must not go on changing here, or the two copies would differ.
    let moved = [];
    try { moved = JSON.parse(store.get('cm-moved') || '[]'); } catch (e) { /* none */ }
    const mv = moved.find((m) => m.key === KEY);
    if (mv) {
      // Everything is online now: go straight to the shared data.
      store.set(MODE_KEY, 'online');
      location.replace(location.pathname + (mv.co ? '?co=' + encodeURIComponent(mv.co) : ''));
      storeStale = true;
      storeBar('The data of ' + esc(mv.name || 'this company') + ' was moved to the server on ' + new Date(mv.at).toLocaleDateString('en-IN') + '. Changes made here are NOT saved. <button class="btn sm" onclick="cmSetMode(\'online\')">Go to the shared data</button>');
    }
    return;
  }

  // ---- conversions ----
  const n = (v) => +v || 0;
  const rup = (p) => (p == null ? '' : p / 100);
  const pai = (r) => Math.round(n(r) * 100);
  const pct = (bp) => (bp == null ? '' : bp / 100);
  const bp = (x) => Math.round(n(x) * 100);
  const nul = (v) => (v === '' || v == null ? null : v);
  const pick = (o, keys) => { const r = {}; for (const k in o) if (!keys.includes(k)) r[k] = o[k]; return r; };

  const METHOD = { both: 'both', bid: 'bidding', lottery: 'lottery', none: 'company' };
  const METHOD_BACK = { both: 'both', bidding: 'bid', lottery: 'lottery', company: 'none' };
  const KIND = { 'Open bid': 'bidding', 'Bid offer': 'bid offer', Proxy: 'proxy', Lottery: 'lottery', 'Company decided': 'company' };
  const KIND_BACK = { bidding: 'Open bid', 'bid offer': 'Bid offer', proxy: 'Proxy', lottery: 'Lottery', company: 'Company decided' };
  const ROLE = { member: 'Member', agent: 'Agent', guarantor: 'Guarantor', staff: 'Staff', marketer: 'Marketer' };
  const ROLE_BACK = { Member: 'member', Agent: 'agent', 'Collection agent': 'agent', 'Business agent': 'agent', Guarantor: 'guarantor', Staff: 'staff', Marketer: 'marketer' };
  const ADDR = { res: 'residential', off: 'office', cor: 'correspondence' };
  const ADDR_FIELDS = { door: 'door', street: 'street', addr: 'area', city: 'city', district: 'district', state: 'state', pin: 'pin', mobile: 'mobile', phone: 'mobile2', email: 'email' };

  // groups
  const G_KEYS = ['id', 'name', 'amount', 'n', 'instAmt', 'atype', 'start', 'term', 'pso', 'psoDate', 'bylaw', 'bylawDate', 'regAt', 'series', 'enrolFee', 'commPct', 'maxPct', 'gstPct', 'penNPS', 'penPS', 'divMode', 'psPays', 'roundDiv', 'noAuc', 'aMethod', 'lotPct', 'aDay', 'aTimeFrom', 'aTimeTo', 'closed'];
  const fromGroup = (g) => Object.assign({}, g.extra, {
    id: g.id, name: g.name, amount: rup(g.chit_amount), n: g.installments, instAmt: g.installment_amount ? rup(g.installment_amount) : '', atype: g.auction_type,
    start: g.start_date, term: g.termination_date || '', pso: g.pso_no || '', psoDate: g.pso_date || '', bylaw: g.bylaw_no || '', bylawDate: g.bylaw_date || '',
    regAt: g.registered_at || '', series: g.series || '', enrolFee: rup(g.enrolment_fee), commPct: pct(g.commission_bp), maxPct: pct(g.max_bid_bp), gstPct: pct(g.gst_bp),
    penNPS: pct(g.late_fee_nps_bp), penPS: pct(g.late_fee_ps_bp), divMode: g.dividend_timing, psPays: g.prized_pays, roundDiv: !!g.round_dividend_down,
    noAuc: String(g.no_auction_installments), aMethod: METHOD_BACK[g.auction_method] || 'both', lotPct: pct(g.lottery_discount_bp), aDay: g.auction_day || '',
    aTimeFrom: g.auction_time_from || '', aTimeTo: g.auction_time_to || '', closed: g.status === 'Closed',
  });
  const toGroup = (g) => ({
    id: g.id, name: g.name, chit_amount: pai(g.amount), installments: n(g.n), installment_amount: n(g.instAmt) > 0 ? pai(g.instAmt) : null, auction_type: g.atype || 'Monthly',
    start_date: g.start, termination_date: nul(g.term), pso_no: g.pso, pso_date: nul(g.psoDate), bylaw_no: g.bylaw, bylaw_date: nul(g.bylawDate), registered_at: g.regAt, series: g.series,
    enrolment_fee: pai(g.enrolFee), commission_bp: bp(g.commPct), max_bid_bp: bp(g.maxPct), gst_bp: bp(g.gstPct),
    // The office screens charge late fee per month at the company's rates (Settings), so new groups take those.
    late_fee_nps_bp: bp(g.penNPS !== '' && g.penNPS != null ? g.penNPS : S.penNPS == null ? 1.2 : S.penNPS),
    late_fee_ps_bp: bp(g.penPS !== '' && g.penPS != null ? g.penPS : S.penPS == null ? 1.5 : S.penPS), late_fee_basis: 'month',
    dividend_timing: g.divMode || 'same', prized_pays: g.psPays || 'reduced', round_dividend_down: !!g.roundDiv, no_auction_installments: n(g.noAuc),
    auction_method: METHOD[g.aMethod] || 'both', lottery_discount_bp: bp(g.lotPct), auction_day: n(g.aDay) || null, auction_time_from: nul(g.aTimeFrom), auction_time_to: nul(g.aTimeTo),
    status: g.closed ? 'Closed' : 'Running', extra: pick(g, G_KEYS),
  });

  // persons
  const P_KEYS = ['id', 'photo', 'photoOn', 'mno', 'oldCode', 'title', 'name', 'relType', 'relName', 'gender', 'dob', 'occupation', 'pan', 'aadhaar4', 'gstNo', 'bankName', 'bankAcc', 'ifsc', 'entryDate', 'roles',
    ...Object.keys(ADDR).flatMap((p) => Object.keys(ADDR_FIELDS).map((f) => p + '_' + f))];
  const fromPerson = (p) => {
    const o = Object.assign({}, p.extra, {
      id: p.id, mno: p.member_no, oldCode: p.old_code || '', title: p.title || '', name: p.name, relType: p.relation_type || '', relName: p.relation_name || '', gender: p.gender || '',
      dob: p.dob || '', occupation: p.occupation || '', pan: p.pan || '', aadhaar4: p.aadhaar_last4 || '', gstNo: p.gst_no || '', bankName: p.bank_name || '', bankAcc: p.bank_account_no || '',
      ifsc: p.ifsc || '', entryDate: p.entry_date || '', roles: [...new Set((p.roles || []).map((r) => ROLE_BACK[r]).filter(Boolean))],
      // The photo is kept apart on the server and fetched only when shown (cmPhotoNow / cmPhotoGet). An older photo kept in extra is moved there on the next save.
      photoOn: !!p.has_photo,
    });
    if (p.has_photo) o.photo = '';
    for (const a of p.addresses || []) {
      const pre = Object.keys(ADDR).find((k) => ADDR[k] === a.kind);
      for (const [f, col] of Object.entries(ADDR_FIELDS)) o[pre + '_' + f] = a[col] || '';
    }
    return o;
  };
  const toPerson = (p) => {
    const addresses = {};
    for (const [pre, kind] of Object.entries(ADDR)) {
      const a = {};
      let any = false;
      for (const [f, col] of Object.entries(ADDR_FIELDS)) { const v = p[pre + '_' + f]; if (v) { a[col] = String(v); any = true; } }
      if (any) addresses[kind] = a;
    }
    const roles = (p.roles || []).map((r) => ROLE[r]).filter(Boolean);
    return {
      id: p.id, old_code: p.oldCode, title: p.title, name: p.name, relation_type: p.relType, relation_name: p.relName, gender: p.gender, dob: nul(p.dob), occupation: p.occupation,
      pan: p.pan, aadhaar_last4: p.aadhaar4, gst_no: p.gstNo, bank_name: p.bankName, bank_account_no: p.bankAcc, ifsc: p.ifsc, entry_date: nul(p.entryDate),
      roles: roles.length ? roles : ['Member'], addresses, extra: pick(p, P_KEYS),
    };
  };

  // tickets
  const E_KEYS = ['id', 'gid', 'ticket', 'pid', 'date', 'bagent', 'cagent', 'g1', 'g2', 'nomName', 'nomRel', 'zone', 'area', 'director', 'payMode', 'agreement', 'introInc'];
  const fromEnroll = (e) => Object.assign({}, e.extra, {
    id: e.id, gid: e.group_id, ticket: e.ticket_no, pid: e.is_company ? 'CO' : e.person_id, date: e.enrolment_date || '', bagent: e.business_agent_id || '', cagent: e.collection_agent_id || '',
    g1: e.guarantor1_id || '', g2: e.guarantor2_id || '', nomName: e.nominee_name || '', nomRel: e.nominee_relation || '', zone: e.zone || '', area: e.area || '', director: e.director || '',
    payMode: e.payment_mode || '', agreement: !!e.agreement_done, introInc: e.introducer_incentive ? rup(e.introducer_incentive) : '',
  });
  const toEnroll = (e) => ({
    id: e.id, group_id: e.gid, ticket_no: n(e.ticket), is_company: e.pid === 'CO', person_id: e.pid === 'CO' ? null : e.pid, enrolment_date: nul(e.date),
    business_agent_id: nul(e.bagent), collection_agent_id: nul(e.cagent), guarantor1_id: nul(e.g1), guarantor2_id: nul(e.g2), nominee_name: e.nomName, nominee_relation: e.nomRel,
    zone: e.zone, area: e.area, director: e.director, payment_mode: e.payMode, agreement_done: !!e.agreement, introducer_incentive: n(e.introInc) > 0 ? pai(e.introInc) : null, extra: pick(e, E_KEYS),
  });

  // auctions (the server works out every figure, so only what was decided is sent)
  const A_KEYS = ['id', 'gid', 'no', 'date', 'dueDate', 'nextDate', 'ticket', 'kind', 'bid', 'gstPct', 'comm', 'gst', 'prize', 'netPrize', 'pool', 'div', 'net', 'minutes', 'coWin'];
  const fromAuction = (a) => Object.assign({}, a.extra, {
    id: a.id, gid: a.group_id, no: a.auction_no, date: a.auction_date, dueDate: a.due_date || a.auction_date, nextDate: a.next_auction_date || '', ticket: a.winner_ticket_no,
    kind: KIND_BACK[a.decided_by] || a.decided_by, bid: rup(a.bid), gstPct: pct(a.gst_bp), comm: rup(a.commission), gst: rup(a.gst), prize: rup(a.bid_payable), netPrize: rup(a.net_prize),
    pool: rup(a.dividend_pool), div: rup(a.dividend_per_ticket), net: rup(a.net_payable_per_ticket), minutes: a.minutes_filed_on || '', coWin: !!a.company_won,
  });
  const toAuction = (a) => ({
    id: a.id, group_id: a.gid, auction_date: a.date, due_date: nul(a.dueDate), next_auction_date: nul(a.nextDate), winner_ticket_no: n(a.ticket), decided_by: KIND[a.kind] || 'bidding',
    bid: a.kind === 'Company decided' ? null : pai(a.bid), gst_bp: bp(a.gstPct), minutes_filed_on: /^\d{4}-\d{2}-\d{2}$/.test(a.minutes || '') ? a.minutes : null, extra: pick(a, A_KEYS),
  });

  // receipts: in S the amount is the total received; the API keeps the subscription part on its own
  const R_KEYS = ['id', 'no', 'date', 'mode', 'gid', 'ticket', 'pid', 'tr', 'trDate', 'agent', 'amount', 'penalty', 'enrolFee', 'bankCharge', 'otherCharge', 'incCharge', 'reason', 'chq', 'cancel', 'insts'];
  const fromReceipt = (r) => {
    const x = r.extra || {};
    const inc = n(x.incCharge);
    return Object.assign({}, pick(x, ['chqExtra']), {
      id: r.id, no: r.receipt_no, date: r.receipt_date, mode: r.mode, gid: r.group_id, ticket: r.ticket_no, pid: r.person_id || 'CO', tr: r.tr_book_no || '', trDate: r.tr_date || '',
      agent: r.collection_agent_id || '', amount: rup(r.amount + r.penalty + r.enrolment_fee + r.bank_charge + r.other_charge + r.handling_charge), penalty: rup(r.penalty),
      enrolFee: rup(r.enrolment_fee), bankCharge: rup(r.bank_charge), otherCharge: rup(r.other_charge) - inc, incCharge: inc, reason: r.reason || '',
      chq: Object.assign({}, x.chqExtra, { no: r.cheque_no || '', bank: r.cheque_bank || '', date: r.cheque_date || '', place: r.cheque_place || '' }),
      cancel: !!r.cancelled, insts: r.insts || [], by: USERS[r.created_by] || '',
    });
  };
  const toReceipt = (r) => {
    const charges = n(r.penalty) + n(r.enrolFee) + n(r.bankCharge) + n(r.otherCharge) + n(r.incCharge);
    const chq = r.chq || {};
    return {
      id: r.id, group_id: r.gid, ticket_no: n(r.ticket), receipt_date: r.date, mode: r.mode, amount: pai(n(r.amount) - charges), penalty: pai(r.penalty), enrolment_fee: pai(r.enrolFee),
      bank_charge: pai(r.bankCharge), other_charge: pai(n(r.otherCharge) + n(r.incCharge)), insts: (r.insts || []).map(Number), tr_book_no: r.tr, tr_date: nul(r.trDate),
      collection_agent_id: nul(r.agent), cheque_no: chq.no, cheque_bank: chq.bank, cheque_date: nul(chq.date), cheque_place: chq.place, reason: r.reason,
      extra: Object.assign(pick(r, R_KEYS.concat(['by'])), { incCharge: n(r.incCharge), chqExtra: pick(chq, ['no', 'bank', 'date', 'place']) }),
    };
  };
  const receiptExtra = (r) => toReceipt(r).extra;

  // prize payments
  const X_KEYS = ['id', 'aid', 'date', 'mode', 'amount', 'adjBP', 'adjAdv', 'advUse', 'ref', 'chqDate', 'paidTo', 'narration', 'series', 'vno', 'dis'];
  const fromPay = (x) => Object.assign({}, x.extra, {
    id: x.id, aid: x.auction_id, date: x.payment_date, mode: x.mode, amount: rup(x.amount), adjBP: rup(x.adjusted_to_dues), adjAdv: rup(x.adjusted_advance), advUse: [],
    ref: x.reference || '', chqDate: x.cheque_date || '', paidTo: x.paid_to || '', narration: x.narration || '', series: x.voucher_series, vno: x.voucher_no, dis: !!x.cancelled,
  });
  const toPay = (x) => ({
    id: x.id, auction_id: x.aid, payment_date: x.date, mode: x.mode, amount: pai(x.amount), adjusted_to_dues: pai(x.adjBP), reference: x.ref, cheque_date: nul(x.chqDate),
    paid_to: x.paidTo, narration: x.narration, extra: pick(x, X_KEYS),
  });

  // ---- which parts of S go where ----
  const CORE = ['groups', 'persons', 'enrolls', 'auctions', 'receipts', 'payouts'];
  // Company settings and day-to-day lists, kept as shared settings on the server.
  const SHARED = ['company', 'coLogo', 'coAddr', 'coHead', 'coGstin', 'coPhone', 'coMobile', 'coWeb', 'coState', 'coEmail', 'coSac', 'masters', 'mPrefix', 'defCo', 'penPS', 'penNPS',
    'lockDate', 'upi', 'upiName', 'smsTpl', 'bpSeries', 'bvSeries', 'invPrefix', 'tdsPct', 'useLot', 'useBid', 'secSet', 'ntTpl', 'ntTplK', 'callMonths', 'acNet', 'targets',
    'bankAccts', 'modeBank', 'cgNotes', 'ocV', 'accts', 'calls', 'enq', 'notices', 'smsLog', 'hist', 'coColor', 'coColor2', 'callGrace'];
  // Money records the online version cannot keep yet. Changing them is refused, so nothing is half-saved.
  const NOT_YET = { future: 'Future receipts', cancels: 'Member removal', bidAdv: 'Bid advances', pdcs: 'Post-dated cheques', transfers: 'Ticket transfers', reauctions: 'Reauction',
    denoms: 'Denomination entry', vouchers: 'Vouchers', loans: 'Loans on chits', fds: 'FD register', agentComm: 'Agent commission', agPays: 'Agent payments',
    closings: 'Year closing', advPosted: 'Advance subscription', docs: 'KYC documents' };
  const NOT_YET_PAGES = {
    future: 'Future receipts', denom: 'Denomination entry', reauc: 'Reauction', transfer: 'Ticket transfer', rmpay: 'Removal payments', subref: 'Subscriber refund', bidadv: 'Bid advances',
    pdc: 'Post-dated cheques', cancel: 'Member removal', loans: 'Loans on chits', fdreg: 'FD register', advsub: 'Advance subscription', vouch: 'Vouchers', cashrc: 'Cash receipts',
    cashpay: 'Cash payments', petty: 'Petty cash', bankdep: 'Bank deposits', bankpay: 'Bank payments', banktr: 'Bank transfers', agpay: 'Agent payments', agcomm: 'Agent commission',
    import: 'Import data', backup: 'Backup and restore', clearrc: 'Clear receipts', clearauc: 'Clear auctions', readj: 'Readjust receipts', yearclose: 'Year closing',
    kyc: 'KYC documents', dupm: 'Merge duplicate members', super: 'Software provider', chqupd: 'Cheque update', bstmt: 'Bank statement matching',
  };

  // ---- talking to the API ----
  let token = store.get(TOKEN_KEY);
  let BRAND = null; // the company's name, logo and colour for its sign-in page
  let MUST = null;  // { cur } while a temporary password must be replaced
  let LIC = null;   // the company's licence, from the server
  let USERS = {};
  let BASE = null; // what S looked like at the last load, by collection and id
  let busy = false;
  let COID = ''; // this company's id, for the member app link

  async function api(method, path, body) {
    const res = await fetch(apiBase(path) + path, {
      method, headers: Object.assign({ 'content-type': 'application/json' }, token ? { authorization: 'Bearer ' + token } : {}),
      body: body ? JSON.stringify(body) : undefined,
    });
    let data = {};
    try { data = await res.json(); } catch (e) { /* empty reply */ }
    if (res.status === 401 && path !== '/auth/login') { signedOut(data.error || 'Please sign in again.'); throw new Error(data.error || 'Please sign in again.'); }
    if (!res.ok) { const e = new Error(data.error || 'The server could not do this (' + res.status + ').'); e.status = res.status; throw e; }
    return data;
  }

  // ---- member photos: one at a time, only when a screen shows one ----
  const PH = new Map(), PHW = new Set();
  window.cmPhotoNow = (id) => {
    if (PH.get(id)) return PH.get(id);
    if (!PHW.has(id)) {
      PHW.add(id);
      api('GET', '/persons/' + id + '/photo').then((r) => { PH.set(id, r.photo || ''); if (r.photo && window.phArrived) window.phArrived(id, r.photo); }, () => {});
    }
    return '';
  };
  window.cmPhotoGet = async (id) => {
    if (PH.get(id)) return PH.get(id);
    try { const r = await api('GET', '/persons/' + id + '/photo'); PH.set(id, r.photo || ''); return r.photo || ''; } catch (e) { return ''; }
  };
  // A photo set in the office (or an older one kept in extra) goes to the photo store.
  const photoChanged = (p) => !!p.photo && /^data:image\//.test(p.photo) && (!p.photoOn || p.photo !== PH.get(p.id));
  const sendPhoto = async (p) => { await api('PUT', '/persons/' + p.id + '/photo', { photo: p.photo }); PH.set(p.id, p.photo); };

  // pages that talk to the server directly (Surety documents)
  window.cmApi = api;

  const snapshot = () => {
    const b = {};
    for (const k of CORE) b[k] = new Map((S[k] || []).map((x) => [x.id, JSON.stringify(x)]));
    b.shared = new Map(SHARED.map((k) => [k, JSON.stringify(S[k])]));
    b.notYet = new Map(Object.keys(NOT_YET).map((k) => [k, JSON.stringify(S[k] || [])]));
    return b;
  };

  function permsFor(api) {
    const has = (k) => !!(api.all || api[k]);
    const keys = ['dash', 'groups', 'members', 'enroll', 'accounts', 'agcomm', 'masters', 'import', 'auctions', 'payable', 'cancel', 'receipts', 'reports', 'settings', 'staff', 'del', 'cancelRc'];
    const p = {};
    for (const k of keys) p[k] = has(k);
    p.masters = has('settings') || (api.groups === 'edit');
    return p;
  }

  async function loadAll() {
    BASE = null; // so a save() made while loading is not sent
    const d = await api('GET', '/sync');
    USERS = Object.fromEntries(d.users.map((u) => [u.id, u.name]));
    LIC = d.me.licence || null;
    // The colours and logo the software provider set for this company.
    const brand = d.company.brand || {};
    window.cmBrand = brand;
    COID = d.company.id;
    const set = d.company.settings || {};
    const fresh = norm(Object.assign({}, set, {
      company: set.company || d.company.name,
      mPrefix: set.mPrefix != null ? set.mPrefix : d.company.member_prefix,
      groups: d.groups.map(fromGroup),
      persons: d.persons.map(fromPerson),
      enrolls: d.enrollments.map(fromEnroll),
      auctions: d.auctions.map(fromAuction),
      receipts: d.receipts.map(fromReceipt),
      payouts: d.prize_payments.map(fromPay),
    }));
    if (!fresh.coLogo && brand.logo) fresh.coLogo = brand.logo;
    fresh.seq = { r: Math.max(0, ...fresh.receipts.map((r) => r.no)), m: Math.max(0, ...fresh.persons.map((p) => p.mno || 0)), b: Math.max(0, ...fresh.payouts.map((x) => x.vno || 0)) };
    fresh.roles = [{ id: 'r_online', name: d.me.role.name, sys: !!d.me.perms.all, perms: permsFor(d.me.perms) }];
    ST.user = { id: d.me.user.id, name: d.me.user.name, user: d.me.user.username, roleId: 'r_online', active: true };
    showLicence();
    fresh.staff = [ST.user];
    fresh.lock = {};
    // Member app logins live on the server; their buttons call it directly (see below), so they are not part of save().
    fresh.appLogins = {};
    if (d.me.perms.all || d.me.perms.members) {
      for (const l of await api('GET', '/member-logins')) {
        fresh.appLogins[l.person_id] = { must: !!l.must_change, active: !!l.active, locked: !!l.locked, issued: (l.issued_at || '').slice(0, 10), by: l.issued_by || '', last: l.last_sign_in || '' };
      }
    }
    S = fresh;
    // The same account list the browser version builds when it starts.
    if (S.accts.length) AX.forEach((a) => { if (!S.accts.some((x) => x.id === a.id)) S.accts.push(Object.assign({}, a)); });
    ocApply();
    BASE = snapshot();
    // a member may have added a photo since it was last looked for
    for (const [k, v] of PH) if (!v) PH.delete(k);
    PHW.clear();
  }

  // ---- working out and sending what changed ----
  function changes() {
    const out = { add: {}, change: {}, remove: {}, shared: {}, notYet: [] };
    for (const k of CORE) {
      const base = BASE[k], now = new Map((S[k] || []).map((x) => [x.id, x]));
      out.add[k] = [...now.values()].filter((x) => !base.has(x.id));
      out.change[k] = [...now.values()].filter((x) => base.has(x.id) && base.get(x.id) !== JSON.stringify(x));
      out.remove[k] = [...base.keys()].filter((id) => !now.has(id)).map((id) => JSON.parse(base.get(id)));
    }
    for (const k of SHARED) if (BASE.shared.get(k) !== JSON.stringify(S[k])) out.shared[k] = S[k];
    for (const k of Object.keys(NOT_YET)) if (BASE.notYet.get(k) !== JSON.stringify(S[k] || [])) out.notYet.push(NOT_YET[k]);
    return out;
  }

  const before = (k, id) => JSON.parse(BASE[k].get(id));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  async function push(c) {
    // Order matters: people and groups before tickets, tickets before auctions and receipts.
    for (const p of c.add.persons) { await api('POST', '/persons', toPerson(p)); if (photoChanged(p)) await sendPhoto(p); }
    for (const p of c.change.persons) { if (photoChanged(p)) await sendPhoto(p); await api('PATCH', '/persons/' + p.id, toPerson(p)); }
    for (const g of c.add.groups) await api('POST', '/groups', toGroup(g));
    for (const g of c.change.groups) await api('PATCH', '/groups/' + g.id, toGroup(g));
    for (const e of c.add.enrolls) await api('POST', '/enrollments', toEnroll(e));
    for (const e of c.change.enrolls) { const b = toEnroll(e); delete b.group_id; delete b.ticket_no; delete b.is_company; await api('PATCH', '/enrollments/' + e.id, b); }
    for (const a of c.add.auctions) await api('POST', '/auctions', toAuction(a));
    for (const a of c.change.auctions) {
      const was = toAuction(before('auctions', a.id)), now = toAuction(a);
      if (!same(pick(was, ['extra']), pick(now, ['extra']))) throw new Error('An auction cannot be changed after it is recorded. Undo is not available online yet.');
      await api('PATCH', '/auctions/' + a.id, { extra: now.extra });
    }
    for (const r of c.add.receipts) {
      if (typeof isAdjMode === 'function' && isAdjMode(r.mode)) throw new Error('Adjustment receipts (' + r.mode + ') are not available online yet.');
      await api('POST', '/receipts', toReceipt(r));
    }
    for (const r of c.change.receipts) {
      const was = before('receipts', r.id);
      if (r.cancel && !was.cancel) { await api('POST', '/receipts/' + r.id + '/cancel', { reason: r.cancelReason || 'Cancelled in the office software' }); continue; }
      const a = toReceipt(was), b = toReceipt(r);
      if (!same(pick(a, ['extra']), pick(b, ['extra']))) throw new Error('A saved receipt cannot be changed. Cancel it and enter it again.');
      await api('PATCH', '/receipts/' + r.id, { extra: receiptExtra(r) });
    }
    for (const x of c.add.payouts) {
      if (n(x.adjAdv) > 0) throw new Error('Using a bid advance in a prize payment is not available online yet.');
      await api('POST', '/prize-payments', toPay(x));
    }
    for (const x of c.change.payouts) {
      const was = toPay(before('payouts', x.id)), now = toPay(x);
      if (!same(pick(was, ['extra']), pick(now, ['extra']))) throw new Error('A saved prize payment cannot be changed. Delete it and enter it again.');
      await api('PATCH', '/prize-payments/' + x.id, { extra: now.extra });
    }
    // Removals. Money records are cancelled, never erased.
    for (const x of c.remove.payouts) if (!x.dis) await api('POST', '/prize-payments/' + x.id + '/cancel', { reason: 'Deleted in the office software' });
    for (const r of c.remove.receipts) if (!r.cancel) await api('POST', '/receipts/' + r.id + '/cancel', { reason: 'Deleted in the office software' });
    if (c.remove.auctions.length) throw new Error('Undoing an auction is not available online yet.');
    for (const e of c.remove.enrolls) await api('DELETE', '/enrollments/' + e.id);
    for (const g of c.remove.groups) await api('DELETE', '/groups/' + g.id);
    for (const p of c.remove.persons) await api('DELETE', '/persons/' + p.id);
  }

  function showBusy(on, text) {
    let el = document.getElementById('cm-busy');
    if (!el) {
      el = document.createElement('div');
      el.id = 'cm-busy';
      el.setAttribute('role', 'status');
      el.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(255,255,255,.45);display:flex;align-items:flex-start;justify-content:center;padding-top:18px;cursor:progress';
      el.innerHTML = '<span style="background:#12766b;color:#fff;padding:8px 16px;border-radius:20px;font:600 14px sans-serif">Saving to the server…</span>';
      document.body.appendChild(el);
    }
    el.firstChild.textContent = text || 'Saving to the server…';
    el.hidden = !on;
  }

  async function onlineSave() {
    if (!BASE || !ST.user || busy) return;
    const c = changes();
    const any = c.notYet.length || Object.keys(c.shared).length || CORE.some((k) => c.add[k].length || c.change[k].length || c.remove[k].length);
    if (!any) return;
    busy = true;
    showBusy(true);
    let error = null;
    try {
      if (c.notYet.length) throw new Error(c.notYet.join(', ') + ' cannot be saved in the online version yet. Nothing was saved.');
      await push(c);
      if (Object.keys(c.shared).length) {
        try { await api('PATCH', '/settings', { values: c.shared }); }
        catch (e) { error = 'The entry was saved, but the settings change was not: ' + e.message; }
      }
    } catch (e) {
      error = e.message + (e.message.includes('Nothing was saved') ? '' : ' Your screen has been refreshed from the server.');
    }
    try { await loadAll(); } catch (e) { error = error || e.message; }
    busy = false;
    showBusy(false);
    if (error) { flash = { t: error, k: 'bad' }; ask_ = null; }
    render();
  }

  // ---- member app logins: each button is one request, then the screen reloads from the server ----
  async function appCall(fn) {
    if (busy) return { error: 'Please wait, the last change is still being saved.' };
    busy = true;
    showBusy(true);
    let out, error = null;
    try { out = await fn(); } catch (e) { error = e.message; }
    try { await (SH.on ? shApLoad() : loadAll()); } catch (e) { error = error || e.message; }
    busy = false;
    showBusy(false);
    if (error) flash = { t: error, k: 'bad' };
    return { out, error };
  }
  // With shared office data the member's page goes to the server first; the login belongs to that page's person.
  const mid = (pid) => (SH.on ? COID + ':' + pid : pid);
  const unmid = (id) => (SH.on && String(id).startsWith(COID + ':') ? String(id).slice(COID.length + 1) : id);
  window.apIssue = async (pid) => {
    const { out, error } = await appCall(async () => { if (SH.on) await mvPublish([pid], true); return api('POST', '/member-logins', { person_id: mid(pid) }); });
    if (!error) F.apNew = { pid, pw: out.password, list: null };
    render();
  };
  // The member app link carries the company, so members never type a company code.
  const appLink = () => location.origin + '/login?co=' + encodeURIComponent(store.get(CO_KEY) || COID);
  const localApMsg = window.apMsg, localApList = window.apListText;
  window.apMsg = (pid, pw) => { const l = localApMsg(pid, pw).split('\n'); l.splice(2, 0, 'Open the app: ' + appLink()); return l.join('\n'); };
  window.apListText = (l) => 'Member app: ' + appLink() + '\n' + localApList(l);
  window.apReset = (pid) => askConfirm('Make a new temporary password for ' + pnn(pid) + '? The old password stops working and the member is signed out of the app.', () => window.apIssue(pid));
  window.apToggle = async (pid) => {
    const l = appL()[pid];
    if (!l) return;
    const { error } = await appCall(() => api('PATCH', '/member-logins/' + encodeURIComponent(mid(pid)), l.locked && l.active ? { unlock: true } : { active: !l.active }));
    if (error) return render();
    note(l.locked && l.active ? 'Login unlocked.' : l.active ? 'Login switched off. The member cannot sign in to the app.' : 'Login switched on.');
  };
  window.apRemove = (pid) => askConfirm('Remove the app login of ' + pnn(pid) + '? You can issue a new one later.', async () => {
    const { error } = await appCall(() => api('DELETE', '/member-logins/' + encodeURIComponent(mid(pid))));
    F.apNew = null;
    if (error) return render();
    note('Login removed.');
  });
  window.apBulk = () => {
    // one login per mobile number
    const cov = apCovers(), seen = new Set();
    const todo = apPids().filter((id) => { if (appL()[id] || apCover(id, cov)) return false; const k = apMob(P(id)); if (k) { if (seen.has(k)) return false; seen.add(k); } return true; });
    if (!todo.length) return note('Every member already has a login.');
    askConfirm('Issue logins to ' + todo.length + ' member' + (todo.length > 1 ? 's' : '') + '? The temporary passwords are shown once, on the next screen.', async () => {
      const list = [];
      // The server issues a batch at a time. Passwords already issued stay in the list even if a later batch fails.
      await appCall(async () => {
        if (SH.on) await mvPublish(todo, true);
        let r;
        do {
          r = await api('POST', '/member-logins/bulk');
          for (const x of r.issued) list.push({ pid: unmid(x.person_id), user: x.username, pw: x.password });
        } while (r.remaining > 0 && r.issued.length);
      });
      F.apNew = { pid: '', pw: '', list };
      render();
    });
  };

  // ---- licence: a banner while the company can only look (expired, within the grace days) ----
  function showLicence() {
    let el = document.getElementById('cm-lic');
    if (!LIC || LIC.state !== 'read-only' || !ST.user) { if (el) el.remove(); return; }
    if (!el) {
      el = document.createElement('div');
      el.id = 'cm-lic';
      el.setAttribute('role', 'status');
      el.style.cssText = 'position:sticky;top:0;z-index:9998;background:#fdf0db;color:#7a4500;padding:8px 16px;font:600 14px sans-serif;text-align:center;border-bottom:1px solid #f0c98a';
      document.body.prepend(el);
    }
    el.textContent = LIC.message;
  }

  async function loadBrand() {
    const co = store.get(CO_KEY);
    if (!co) return;
    try {
      const r = await fetch('/api/brand?co=' + encodeURIComponent(co));
      if (r.ok) { BRAND = await r.json(); if (!ST.user) { window.cmBrand = BRAND; render(); } }
    } catch (e) { /* the page works without it */ }
  }

  // ---- sign in and out ----
  function signedOut(msg) {
    MV.hashes = null;
    MV.off = false;
    SH.on = false;
    SH.base = null;
    SH.st = null;
    SF.list = null;
    SF.give = null;
    const chip = document.getElementById('cm-sync');
    if (chip) chip.hidden = true;
    LIC = null;
    window.cmBrand = BRAND;
    showLicence();
    token = '';
    store.set(TOKEN_KEY, '');
    snapForget();
    ST.user = null;
    BASE = null;
    S = norm({});
    S.staff = [{ id: '_', active: true, user: '', name: '' }];
    ui = { page: 'dash', sub: null, id: null };
    if (msg) flash = { t: msg, k: 'bad' };
    render();
  }

  function onlineLoginPage() {
    if (MUST) return changePwPage();
    const lastCo = store.get(CO_KEY), b = BRAND;
    // When the company is known, everyone signs in on the one sign-in page (/login?co=…), which carries the
    // company's branding and its "chits opening shortly" cards. This screen stays only for a browser that has
    // never signed in to a company (it can still open the browser's own data).
    let urlCo = '';
    try { urlCo = (new URLSearchParams(location.search).get('co') || '').trim(); } catch (e) { /* no URL */ }
    const goCo = urlCo || lastCo;
    // Signed in and the company's data is still loading: a plain "opening" screen, not a sign-in form.
    if (token) return '<div style="min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;background:var(--bg);color:var(--mute)"><div style="width:34px;height:34px;border:3px solid var(--line);border-top-color:var(--accent);border-radius:50%;animation:cmspin .8s linear infinite"></div><div>Opening ' + esc((b && b.name) || 'Chit Master Pro') + '…</div><style>@keyframes cmspin{to{transform:rotate(360deg)}}</style></div>';
    // A browser with no company yet also goes to the sign-in page (it asks for the company code there once and
    // remembers it), unless it holds the earlier prototype's own data, which only this screen can open.
    if ((goCo || !hasLocalData()) && !token && !store.get(TOKEN_KEY)) {
      const to = '/apps/login.html' + (goCo ? '?co=' + encodeURIComponent(goCo) : '');
      setTimeout(() => { if (!token && !store.get(TOKEN_KEY)) location.replace(to); }, 0);
      return '<div style="min-height:100vh;display:flex;align-items:center;justify-content:center;color:#5d6e72">Opening the sign-in page…</div>';
    }
    const color = b && b.color ? b.color : '#12766b';
    const head = b
      ? (b.logo ? '<div style="text-align:center;margin-bottom:8px"><img src="' + esc(b.logo) + '" alt="" style="max-width:100%;max-height:110px"></div>' : '')
        + '<div style="font:800 1.25rem/1.2 sans-serif;color:' + esc(color) + ';text-align:center">' + esc(b.name) + '</div>'
      : '<div style="font:800 1.5rem/1 sans-serif;color:#12766b;margin-bottom:6px">CHIT MASTER PRO</div>';
    return '<div style="min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px 16px;background:linear-gradient(160deg,' + esc(color) + ',#0b1f24)">'
      + '<div class="card" style="width:100%;max-width:400px;padding:24px">' + head
      + '<h1 style="margin:14px 0 4px">Staff sign in</h1><div id="err" class="err" hidden></div>'
      + '<label class="f">Username<input id="ol_u" autocomplete="username" autofocus onkeydown="if(event.key===\'Enter\')$(\'ol_p\').focus()"></label>'
      + '<label class="f">Password<input id="ol_p" type="password" autocomplete="current-password" onkeydown="if(event.key===\'Enter\')doLogin()"></label>'
      + (lastCo && b ? '' : '<label class="f">Company code <small>(in the sign-in link from your company\'s website)</small><input id="ol_c" value="' + esc(lastCo) + '" autocomplete="off"></label>')
      + '<div class="row" style="margin-top:12px"><button class="btn" id="ol_go" onclick="doLogin()" style="width:100%;justify-content:center">Sign in</button></div>'
      + '<p class="muted" style="margin:14px 0 0">Forgot your password? Ask your owner to reset it.</p>'
      + (!b || hasLocalData() ? '<p class="muted" style="margin:8px 0 0"><a href="#" onclick="cmSetMode(\'local\');return false">Use this browser\'s own data instead</a> (the earlier prototype, not shared)</p>' : '')
      + '<p class="muted" style="margin:10px 0 0;font-size:12px">Software by Rugged Customs</p>'
      + '</div></div>';
  }

  // Data typed in "this browser only" mode stays reachable from any sign-in page of this browser.
  function hasLocalData() {
    try { for (let i = 0; i < localStorage.length; i++) if (/^chit-manager-/.test(localStorage.key(i))) return true; } catch (e) { /* storage blocked */ }
    return false;
  }

  // A temporary password (from the owner or the software provider) must be replaced before anything else.
  function changePwPage() {
    return '<div style="min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px 16px;background:linear-gradient(160deg,' + esc((BRAND && BRAND.color) || '#12766b') + ',#0b1f24)">'
      + '<div class="card" style="width:100%;max-width:400px;padding:24px"><h1 style="margin:0 0 4px">Set your own password</h1>'
      + '<p class="sub">You signed in with a temporary password. Choose your own to continue.</p><div id="err" class="err" hidden></div>'
      + '<label class="f">New password<input id="ol_n1" type="password" autocomplete="new-password" autofocus></label>'
      + '<label class="f">New password again<input id="ol_n2" type="password" autocomplete="new-password" onkeydown="if(event.key===\'Enter\')cmSetPw()"></label>'
      + '<p class="muted" style="margin:6px 0 0">Staff: 6 digits. The owner: at least 10 characters, with letters and numbers.</p>'
      + '<div class="row" style="margin-top:12px"><button class="btn" id="ol_go" onclick="cmSetPw()" style="width:100%;justify-content:center">Save and continue</button></div>'
      + '<p class="muted" style="margin:12px 0 0"><a href="#" onclick="logout();return false">Sign out</a></p></div></div>';
  }
  window.cmSetPw = async function () {
    const a = $('ol_n1').value, b2 = $('ol_n2').value;
    if (a !== b2) return err('The two passwords do not match.');
    $('ol_go').disabled = true;
    try {
      await api('POST', '/auth/password', { current_password: MUST.cur, new_password: a });
      MUST = null;
      await startAll();
      flash = null;
      go(firstPage());
    } catch (e) {
      if ($('ol_go')) $('ol_go').disabled = false;
      err(e.message);
    }
  };

  async function onlineLogin() {
    const u = $('ol_u').value.trim(), p = $('ol_p').value, co = $('ol_c') ? $('ol_c').value.trim() : store.get(CO_KEY);
    if (!u || !p) return err('Enter your username and password.');
    $('ol_go').disabled = true;
    try {
      const r = await api('POST', '/auth/login', Object.assign({ username: u, password: p }, co ? { company_code: co } : {}));
      token = r.token;
      store.set(TOKEN_KEY, token);
      store.set(CO_KEY, co);
      store.set(TOKEN_CO_KEY, co || '');
      if (r.must_change) { MUST = { cur: p }; render(); return; }
      await startAll();
      flash = null;
      go(firstPage());
    } catch (e) {
      if ($('ol_go')) $('ol_go').disabled = false;
      err(e.message);
    }
  }

  async function onlineLogout() {
    MUST = null;
    try { await api('POST', '/auth/logout'); } catch (e) { /* already signed out */ }
    signedOut();
  }

  // ======================================================================================
  // Shared office data (routes/office.js on the server).
  // The company's whole office data is kept on the server as one shared copy, so every page works exactly
  // as in the browser version, from any computer. Each save sends only what changed (records added,
  // changed or removed). Every save names the version it started from; if another computer saved first,
  // this page fetches that change, puts its own on top and sends it again. Other computers' changes are
  // picked up every few seconds.
  // ======================================================================================
  const SH = { on: false, st: null, ver: 0, snap: 0, base: null, kept: {}, canEdit: false, busy: false, offline: false, retry: 0, local: null };
  // Logins and roles come from the server in this mode, so the browser version's own lists are kept aside.
  const EXCL = ['staff', 'roles', 'lock', 'appLogins'];
  const COMPACT_AFTER = 300;   // changes after which a fresh whole copy is saved, so pages load quickly
  const BIG = 1500000;         // a save larger than this goes up as a whole copy
  const MOVED_KEY = 'cm-moved';

  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  function kindOf(v) {
    if (Array.isArray(v)) {
      if (!v.length) return 'list';
      const seen = new Set();
      for (const x of v) {
        if (!isObj(x) || x.id == null) return 'list';
        const k = String(x.id);
        if (seen.has(k)) return 'list';
        seen.add(k);
      }
      return 'ids';
    }
    return isObj(v) ? 'obj' : 'val';
  }
  // How each part of the data looked at the last version this page has, as text, to find what changed.
  function entryOf(v) {
    const t = kindOf(v);
    if (t === 'ids') return { t, m: new Map(v.map((x) => [String(x.id), JSON.stringify(x)])) };
    if (t === 'list') return { t, a: v.map((x) => JSON.stringify(x)) };
    if (t === 'obj') return { t, m: new Map(Object.keys(v).filter((s) => v[s] !== undefined).map((s) => [s, JSON.stringify(v[s])])) };
    return { t, j: JSON.stringify(v) };
  }
  function valueOf(e) {
    if (e.t === 'ids') return [...e.m.values()].map((j) => JSON.parse(j));
    if (e.t === 'list') return e.a.map((j) => JSON.parse(j));
    if (e.t === 'obj') { const o = {}; for (const [s, j] of e.m) o[s] = JSON.parse(j); return o; }
    return JSON.parse(e.j);
  }
  const entryText = (e) => (e.t === 'ids' ? '[' + [...e.m.values()].join(',') + ']' : e.t === 'list' ? '[' + e.a.join(',') + ']'
    : e.t === 'obj' ? '{' + [...e.m].map(([s, j]) => JSON.stringify(s) + ':' + j).join(',') + '}' : e.j);
  const emptyEntry = (e) => (e.t === 'ids' && !e.m.size) || (e.t === 'list' && !e.a.length);
  function baseOf(obj) {
    const b = new Map();
    for (const k of Object.keys(obj)) if (!EXCL.includes(k) && obj[k] !== undefined) b.set(k, entryOf(obj[k]));
    return b;
  }

  // What changed between the last version and the data on screen, as a list of steps.
  function diff(base, obj) {
    const ops = [];
    for (const k of new Set([...base.keys(), ...Object.keys(obj)])) {
      if (EXCL.includes(k)) continue;
      const v = obj[k], b = base.get(k);
      if (v === undefined) { if (b) ops.push({ k, o: 'unset' }); continue; }
      const t = kindOf(v);
      let bt = b && b.t;
      if (b && bt !== t && emptyEntry(b) && (t === 'ids' || t === 'list')) bt = t;
      if (!b || bt !== t) { ops.push({ k, o: 'set', v }); continue; }
      if (t === 'ids') {
        const seen = new Set();
        for (const x of v) { const id = String(x.id); seen.add(id); if (!b.m || b.m.get(id) !== JSON.stringify(x)) ops.push({ k, o: 'put', v: x }); }
        if (b.m) for (const id of b.m.keys()) if (!seen.has(id)) ops.push({ k, o: 'del', id });
      } else if (t === 'list') {
        const cnt = new Map();
        for (const j of b.a || []) cnt.set(j, (cnt.get(j) || 0) + 1);
        for (const x of v) { const j = JSON.stringify(x), c = cnt.get(j); if (c) cnt.set(j, c - 1); else ops.push({ k, o: 'add', v: x }); }
        for (const [j, c] of cnt) for (let i = 0; i < c; i++) ops.push({ k, o: 'rm', v: JSON.parse(j) });
      } else if (t === 'obj') {
        const subs = new Set(Object.keys(v).filter((s) => v[s] !== undefined));
        for (const s of subs) if (b.m.get(s) !== JSON.stringify(v[s])) ops.push({ k, o: 'sub', s, v: v[s] });
        for (const s of b.m.keys()) if (!subs.has(s)) ops.push({ k, o: 'unsub', s });
      } else if (b.j !== JSON.stringify(v)) ops.push({ k, o: 'set', v });
    }
    return ops;
  }

  // Apply steps to the data. Every computer applies the same steps in the same order, so all end with the same data.
  function applyOps(obj, ops) {
    const idx = new Map();
    const posOf = (k) => {
      let m = idx.get(k);
      if (!m) { m = new Map(); obj[k].forEach((x, i) => { if (isObj(x) && x.id != null && !m.has(String(x.id))) m.set(String(x.id), i); }); idx.set(k, m); }
      return m;
    };
    for (const op of ops) {
      const k = op.k;
      if (op.o === 'reload') continue;
      if (op.o === 'set') { obj[k] = op.v; idx.delete(k); continue; }
      if (op.o === 'unset') { delete obj[k]; idx.delete(k); continue; }
      if (op.o === 'sub' || op.o === 'unsub') {
        if (!isObj(obj[k])) obj[k] = {};
        if (op.o === 'sub') obj[k][op.s] = op.v; else delete obj[k][op.s];
        continue;
      }
      if (!Array.isArray(obj[k])) { obj[k] = []; idx.delete(k); }
      const a = obj[k];
      if (op.o === 'put') {
        const m = posOf(k), id = String(op.v.id), i = m.get(id);
        if (i != null && isObj(a[i]) && String(a[i].id) === id) a[i] = op.v; else { m.set(id, a.length); a.push(op.v); }
      } else if (op.o === 'del') {
        const id = String(op.id);
        obj[k] = a.filter((x) => !(isObj(x) && String(x.id) === id));
        idx.delete(k);
      } else if (op.o === 'add') {
        a.push(op.v);
      } else if (op.o === 'rm') {
        const j = JSON.stringify(op.v), i = a.findIndex((x) => JSON.stringify(x) === j);
        if (i >= 0) { a.splice(i, 1); idx.delete(k); }
      }
    }
  }
  // The same steps applied to the text copy of the last version.
  function applyBase(base, ops) {
    for (const op of ops) {
      const k = op.k;
      if (op.o === 'reload') continue;
      if (op.o === 'set') { base.set(k, entryOf(op.v)); continue; }
      if (op.o === 'unset') { base.delete(k); continue; }
      const want = op.o === 'put' || op.o === 'del' ? 'ids' : op.o === 'add' || op.o === 'rm' ? 'list' : 'obj';
      let e = base.get(k);
      if (want !== 'obj' && (!e || (e.t !== want && emptyEntry(e)))) { e = want === 'ids' ? { t: 'ids', m: new Map() } : { t: 'list', a: [] }; base.set(k, e); }
      if (!e || e.t !== want) {
        const o = { [k]: e ? valueOf(e) : undefined };
        applyOps(o, [op]);
        base.set(k, entryOf(o[k]));
        continue;
      }
      if (op.o === 'put') e.m.set(String(op.v.id), JSON.stringify(op.v));
      else if (op.o === 'del') e.m.delete(String(op.id));
      else if (op.o === 'add') e.a.push(JSON.stringify(op.v));
      else if (op.o === 'rm') { const i = e.a.indexOf(JSON.stringify(op.v)); if (i >= 0) e.a.splice(i, 1); }
      else if (op.o === 'sub') e.m.set(op.s, JSON.stringify(op.v));
      else if (op.o === 'unsub') e.m.delete(op.s);
    }
  }

  // ---- talking to the server ----
  async function gzipBytes(text) { return new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()); }
  async function gunzipText(buf) { return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).text(); }
  async function sha256(text) { const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)); return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join(''); }

  async function shSend(method, path, body, type) {
    let res;
    try {
      res = await fetch(apiBase(path) + path, { method, headers: Object.assign({ authorization: 'Bearer ' + token }, type ? { 'content-type': type } : {}), body });
    } catch (e) { const x = new Error('No internet connection.'); x.offline = true; throw x; }
    if (path.startsWith('/office-data/snapshot') && method === 'GET' && res.ok) return res;
    let d = {};
    try { d = await res.json(); } catch (e) { /* empty reply */ }
    if (res.status === 401) { const m = d.error || 'Please sign in again.'; signedOut(m); const x = new Error(m); x.out = true; throw x; }
    if (res.status === 409) return { conflict: true, version: d.version };
    if (res.status >= 500) { const x = new Error(d.error || 'The server did not answer.'); x.offline = true; throw x; }
    if (!res.ok) { const x = new Error(d.error || 'The server refused this (' + res.status + ').'); x.status = res.status; throw x; }
    return d;
  }
  // The whole copy (several MB) changes only every few hundred saves, so this browser keeps the last one it had
  // (Cache Storage, per company) and downloads it again only when the server has a newer one. Cleared on sign-out.
  const SNAP_CACHE = 'cm-snap-v1';
  const snapKey = () => '/__cm_snap/' + encodeURIComponent(COID || 'x');
  async function snapCache() { try { return 'caches' in window ? await caches.open(SNAP_CACHE) : null; } catch (e) { return null; } }
  async function snapKeep(buf, ver, sha) {
    const c = await snapCache();
    if (c) try { await c.put(snapKey(), new Response(buf, { headers: { 'content-type': 'application/octet-stream', 'x-version': String(ver), 'x-sha': sha || '' } })); } catch (e) { /* storage full or blocked */ }
  }
  function snapForget() { try { if ('caches' in window) caches.delete(SNAP_CACHE); } catch (e) { /* blocked */ } }
  async function fetchSnap(want) {
    if (want) {
      const c = await snapCache();
      if (c) try {
        const hit = await c.match(snapKey());
        if (hit && +hit.headers.get('x-version') === +want) return { ver: +want, sha: hit.headers.get('x-sha') || '', text: await gunzipText(await hit.arrayBuffer()), cached: true };
      } catch (e) { /* unreadable: download it */ }
    }
    const res = await shSend('GET', '/office-data/snapshot');
    const ver = +res.headers.get('x-version'), sha = res.headers.get('x-sha') || '';
    const buf = await res.arrayBuffer();
    await snapKeep(buf, ver, sha);
    return { ver, sha, text: await gunzipText(buf) };
  }
  const fetchChanges = (after) => shSend('GET', '/office-data/changes?after=' + after);

  // The newest copy plus the changes after it.
  async function loadLatest(want) {
    for (let i = 0; i < 3; i++) {
      const sn = await fetchSnap(i === 0 ? want : 0);
      let data;
      try { data = JSON.parse(sn.text); } catch (e) { if (sn.cached) { snapForget(); continue; } throw e; }
      let ver = sn.ver;
      const ch = await fetchChanges(ver);
      if (ch.reload || ch.changes.some((c) => c.ops.some((o) => o.o === 'reload'))) continue;
      for (const c of ch.changes) { applyOps(data, c.ops); ver = c.v; }
      return { data, ver, snap: sn.ver };
    }
    throw new Error('The data kept changing while it loaded. Please reload the page.');
  }

  const resetCaches = () => { JC = null; BPL = null; RIX = null; RFY = null; };
  function adopt(data, me) {
    const fresh = norm(data);
    fresh.roles = [{ id: 'r_online', name: me.role.name, sys: !!me.perms.all, perms: permsFor(me.perms) }];
    ST.user = { id: me.user.id, name: me.user.name, user: me.user.username, roleId: 'r_online', active: true };
    fresh.staff = [ST.user];
    fresh.lock = {};
    fresh.appLogins = {};
    S = fresh;
    resetCaches();
  }
  function keepAside(data) { SH.kept = {}; for (const k of EXCL) SH.kept[k] = data[k]; }

  async function shStart(st) {
    showBusy(true, 'Loading the company data…');
    try {
      const L = await loadLatest(st.snap_version);
      keepAside(L.data);
      SH.base = baseOf(L.data);
      SH.ver = L.ver;
      SH.snap = L.snap;
      SH.on = true;
      SH.canEdit = !!st.me.can_edit && !(LIC && LIC.state === 'read-only');
      adopt(L.data, st.me);
    } finally { showBusy(false); }
    // The same steps the browser version takes when it opens, then any one-time corrections.
    initS(null);
    try { await loadFixFiles(); } catch (e) { console.warn('Fix data not loaded', e); }
    dataFixes();
    if (FIXMSG) { flash = { t: FIXMSG, k: '' }; FIXMSG = ''; }
    shChip(SH.canEdit ? '' : 'view');
    if (st.me.perms.all || st.me.perms.members) { try { await shApLoad(); } catch (e) { console.warn('Member app logins not loaded', e); } }
    await sdLoad();
    mvSoon(8000);
    setTimeout(opTick, 5000);
    // the office's automatic WhatsApp messages of the day (birthday wishes), the first time the app is opened that day
    if (SH.canEdit && (st.me.perms.all || st.me.perms.members) && typeof waAutoRun === 'function') setTimeout(() => { waAutoRun().catch((e) => console.warn('WhatsApp automatic', e)); }, 15000);
  }

  // ---- saving ----
  function shSave() {
    resetCaches();
    if (!SH.on || !SH.base || !ST.user || !SH.canEdit) return;
    setTimeout(shPush, 0);
  }

  async function shPush() {
    if (!SH.on || !SH.canEdit) return;
    if (SH.busy) { SH.again = true; return; }
    SH.busy = true;
    SH.again = false;
    let done = false, conflicts = 0, msg = '';
    try {
      for (let round = 0; round < 8; round++) {
        const ops = diff(SH.base, S);
        if (!ops.length) { done = true; break; }
        shChip('saving');
        const text = JSON.stringify(ops);
        let r;
        if (text.length > BIG) {
          const full = shText(S);
          r = await shSend('PUT', '/office-data/snapshot?kind=full&base=' + SH.ver + '&sha=' + (await sha256(full)), await gzipBytes(full), 'application/octet-stream');
          if (!r.conflict) { SH.base = baseOf(JSON.parse(full)); SH.ver = r.version; SH.snap = r.version; }
        } else {
          r = await shSend('POST', '/office-data/changes?base=' + SH.ver, text, 'application/json');
          if (!r.conflict) { applyBase(SH.base, JSON.parse(text)); SH.ver = r.version; }
        }
        if (r.conflict) {
          if (++conflicts > 5) throw new Error('Other computers are saving very often. Your change is kept on this screen and will be sent again shortly.');
          const m = await shPull();
          if (m && m.msgs.length) msg = m.msgs.join(' ');
        }
      }
      SH.offline = false;
      SH.retry = 0;
    } catch (e) {
      if (e.out) { SH.busy = false; return; }
      if (e.offline) {
        SH.offline = true;
        SH.busy = false;
        shChip('offline');
        clearTimeout(SH.retryT);
        SH.retryT = setTimeout(shPush, Math.min(60000, 5000 * ++SH.retry));
        return;
      }
      // The server refused the change: show why and go back to the server's copy, so nothing is half-saved.
      msg = 'This change could not be saved: ' + e.message + ' The screen now shows the data as saved on the server.';
      S = Object.assign(norm(fromBase()), pickExcl(S));
      resetCaches();
      done = true;
    }
    SH.busy = false;
    if (msg) { flash = { t: msg, k: 'bad' }; render(); }
    if (SH.again) { SH.again = false; return shPush(); }
    if (done) { shChip('saved'); mvSoon(); }
    if (SH.ver - SH.snap >= COMPACT_AFTER) shCompact();
  }

  const pickExcl = (o) => { const r = {}; for (const k of EXCL) r[k] = o[k]; return r; };
  function fromBase() { const o = {}; for (const [k, e] of SH.base) o[k] = valueOf(e); return o; }
  // The whole data as text, with the browser version's own lists put back.
  function shText(obj) { const o = Object.assign({}, obj, SH.kept); for (const k of EXCL) if (SH.kept[k] === undefined) delete o[k]; return JSON.stringify(o); }

  // Fetch other computers' changes. Changes made on this screen and not yet saved are put back on top.
  async function shPull() {
    const ch = await fetchChanges(SH.ver);
    const reload = ch.reload || ch.changes.some((c) => c.ops.some((o) => o.o === 'reload'));
    if (!reload && !ch.changes.length) return null;
    const mine = SH.canEdit ? diff(SH.base, S) : [];
    let obj;
    if (reload) {
      const L = await loadLatest();
      keepAside(L.data);
      SH.base = baseOf(L.data);
      SH.ver = L.ver;
      SH.snap = L.snap;
      obj = L.data;
    } else if (!mine.length) {
      for (const c of ch.changes) { applyOps(S, c.ops); applyBase(SH.base, c.ops); SH.ver = c.v; }
      resetCaches();
      return { msgs: [], who: whoOf(ch.changes) };
    } else {
      for (const c of ch.changes) { applyBase(SH.base, c.ops); SH.ver = c.v; }
      obj = fromBase();
    }
    const theirSeq = JSON.parse(JSON.stringify(obj.seq || {}));
    const isNew = (k, id) => { const e = SH.base.get(k); return !(e && e.t === 'ids' && e.m.has(String(id))); };
    applyOps(obj, mine);
    obj.seq = seqMax(theirSeq, obj.seq || {});
    const msgs = renumber(obj, mine, isNew);
    const keep = pickExcl(S);
    S = Object.assign(norm(obj), keep);
    resetCaches();
    return { msgs, who: reload ? [] : whoOf(ch.changes) };
  }
  const whoOf = (cs) => [...new Set(cs.map((c) => c.by).filter(Boolean))];
  function seqMax(a, b) {
    const o = Object.assign({}, a, b);
    for (const k of Object.keys(o)) {
      if (typeof a[k] === 'number' && typeof b[k] === 'number') o[k] = Math.max(a[k], b[k]);
      else if (isObj(a[k]) && isObj(b[k])) o[k] = seqMax(a[k], b[k]);
    }
    return o;
  }
  // Numbers given on this screen that another computer gave at the same moment get the next free number.
  function renumber(obj, mine, isNew) {
    const msgs = [];
    const fresh = (k) => new Set(mine.filter((o) => o.k === k && o.o === 'put' && isNew(k, o.v.id)).map((o) => String(o.v.id)));
    const rs = fresh('receipts');
    if (rs.size && Array.isArray(obj.receipts)) {
      const used = new Set(), max = {};
      let maxNo = 0;
      for (const r of obj.receipts) {
        maxNo = Math.max(maxNo, +r.no || 0);
        const x = rcFyOf(r);
        if (!x) continue;
        max[x.fy] = Math.max(max[x.fy] || 0, x.n);
        if (!rs.has(String(r.id))) used.add(x.fy + '/' + x.n);
      }
      const nos = new Set(obj.receipts.filter((r) => !rs.has(String(r.id))).map((r) => +r.no));
      for (const r of obj.receipts) {
        if (!rs.has(String(r.id))) continue;
        const x = rcFyOf(r);
        if (x && r.fyNo && used.has(x.fy + '/' + x.n)) {
          r.fyY = x.fy;
          r.fyNo = ++max[x.fy];
          msgs.push('Receipt ' + x.fy + '/' + x.n + ' was also used on another computer, so this one is now ' + x.fy + '/' + r.fyNo + '.');
        }
        if (x) used.add(r.fyY ? r.fyY + '/' + r.fyNo : x.fy + '/' + x.n);
        if (r.no && nos.has(+r.no)) r.no = ++maxNo;
        nos.add(+r.no);
      }
      if (obj.seq) obj.seq.r = Math.max(obj.seq.r || 0, maxNo);
    }
    const vs = fresh('vouchers');
    if (vs.size && Array.isArray(obj.vouchers)) {
      const max = {}, used = new Set();
      for (const v of obj.vouchers) { max[v.kind] = Math.max(max[v.kind] || 0, +v.n || 0); if (!vs.has(String(v.id))) used.add(v.kind + '|' + v.n); }
      for (const v of obj.vouchers) {
        if (!vs.has(String(v.id)) || !used.has(v.kind + '|' + v.n)) { used.add(v.kind + '|' + v.n); continue; }
        const was = v.no;
        v.n = ++max[v.kind];
        v.no = String(v.no || '').replace(/\d+\s*$/, String(v.n));
        used.add(v.kind + '|' + v.n);
        msgs.push('Voucher ' + was + ' was also used on another computer, so this one is now ' + v.no + '.');
      }
      if (obj.seq) { obj.seq.vch = obj.seq.vch || {}; for (const k of Object.keys(max)) obj.seq.vch[k] = Math.max(obj.seq.vch[k] || 0, max[k]); }
    }
    const ps = fresh('persons');
    if (ps.size && Array.isArray(obj.persons)) {
      let max = 0;
      const used = new Set();
      for (const p of obj.persons) { max = Math.max(max, +p.mno || 0); if (!ps.has(String(p.id))) used.add(+p.mno); }
      for (const p of obj.persons) {
        if (!ps.has(String(p.id)) || !p.mno || !used.has(+p.mno)) { used.add(+p.mno); continue; }
        const was = p.mno;
        p.mno = ++max;
        used.add(p.mno);
        msgs.push('Member number ' + was + ' was also given on another computer, so ' + (p.name || 'the new member') + ' is now member ' + p.mno + '.');
      }
      if (obj.seq) obj.seq.m = Math.max(obj.seq.m || 0, max);
    }
    const xs = fresh('payouts');
    if (xs.size && Array.isArray(obj.payouts)) {
      const max = {}, used = new Set();
      const key = (x) => (x.series || '') + '|' + x.vno;
      for (const x of obj.payouts) { max[x.series || ''] = Math.max(max[x.series || ''] || 0, +x.vno || 0); if (!xs.has(String(x.id))) used.add(key(x)); }
      for (const x of obj.payouts) {
        if (!xs.has(String(x.id)) || !x.vno || !used.has(key(x))) { used.add(key(x)); continue; }
        const was = x.vno;
        x.vno = ++max[x.series || ''];
        used.add(key(x));
        msgs.push('Payment voucher ' + was + ' was also used on another computer, so this one is now ' + x.vno + '.');
      }
      if (obj.seq) obj.seq.b = Math.max(obj.seq.b || 0, ...Object.values(max));
    }
    return msgs;
  }

  // A fresh whole copy now and then, so pages open without replaying hundreds of changes.
  async function shCompact() {
    if (SH.busy || !SH.canEdit) return;
    SH.busy = true;
    try {
      const parts = [];
      for (const [k, e] of SH.base) parts.push(JSON.stringify(k) + ':' + entryText(e));
      for (const k of EXCL) if (SH.kept[k] !== undefined) parts.push(JSON.stringify(k) + ':' + JSON.stringify(SH.kept[k]));
      const text = '{' + parts.join(',') + '}';
      const ver = SH.ver;
      const sha = await sha256(text), gz = await gzipBytes(text);
      const r = await shSend('PUT', '/office-data/snapshot?kind=compact&base=' + ver + '&sha=' + sha, gz, 'application/octet-stream');
      if (!r.conflict) { SH.snap = r.snap_version; await snapKeep(gz, r.snap_version, sha); }
    } catch (e) { console.warn('Could not save a fresh copy', e); }
    SH.busy = false;
    if (SH.again) { SH.again = false; shPush(); }
  }


  // ---- member app pages (shared office data) ----
  // For every member with an app login, the office works out their page (tickets, installments, receipts, auctions,
  // prize money) from the shared data and sends it to the server when it changes; the member app shows only that page.
  const MV = { hashes: null, off: false, busy: false, again: false, timer: 0 };
  const MONS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  const fnv = (t) => { let h = 0x811c9dc5; for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(16); };
  const monthsLateOf = (a, b) => { if (b <= a) return 0; const x = a.split('-').map(Number), y = b.split('-').map(Number); return Math.max(0, (y[0] - x[0]) * 12 + (y[1] - x[1]) + (y[2] > x[2] ? 1 : 0)); };
  // Members who share a mobile number share one app login: the page shows the chits of all of them.
  const MG = { at: 0, map: null };
  function mobGroup(pid) {
    const p = P(pid), k = p && apMob(p);
    if (!k) return new Set([pid]);
    if (!MG.map || Date.now() - MG.at > 3000) {
      MG.map = new Map();
      S.persons.forEach((q) => { const m = apMob(q); if (m) { if (!MG.map.has(m)) MG.map.set(m, []); MG.map.get(m).push(q.id); } });
      MG.at = Date.now();
    }
    return new Set(MG.map.get(k) || [pid]);
  }
  // The office's member account copy for one chit, as plain data: the member app makes the same PDF and Excel from it (acdoc.js).
  const acLite = (g, t) => { try { const m = typeof acModel === 'function' ? acModel(g, t, { lite: 1 }) : null; if (m) delete m.t; return m || null; } catch (x) { return null; } };
  function memberView(pid) {
    const p = P(pid);
    if (!p) return null;
    const td0 = today(), chits = [], receipts = [], grp = mobGroup(pid);
    S.enrolls.filter((e) => grp.has(e.pid)).forEach((e) => {
      const g = G(e.gid);
      if (!g) return;
      const L = ledger(g, e.ticket);
      if (!L) return;
      const dueBy = dueByFn(g), inst = chitInst(g), as = auctionsOf(g.id).slice().sort((a, b) => a.no - b.no), pen = {};
      (L.penRows || []).forEach((x) => { if (!x.on) pen[x.no] = (pen[x.no] || 0) + x.pen; });
      const rows = L.rows.map((r) => {
        const by = dueBy(r.date), paid = r.due - r.paid <= 0.005, pays = r.pays || [];
        return { no: r.no, month: r.date ? MONS[+r.date.slice(5, 7) - 1] + ' ' + r.date.slice(0, 4) : '', due: by || '', inst, div: r2(r.div), payable: r2(r.due), paid,
          paidOn: paid && pays.length ? pays[pays.length - 1].date : '', left: r2(Math.max(0, r.due - r.paid)), late: !paid && by && by < td0 ? monthsLateOf(by, td0) : 0, pen: r2(pen[r.no] || 0), ps: !!r.ps };
      });
      const wa = wonAuction(g.id, e.ticket);
      let prize = null;
      if (wa) {
        const pays = S.payouts.filter((x) => x.aid === wa.id && !x.dis);
        prize = { company: !!coWon(wa), bid: num(wa.bid), bidPayable: num(wa.prize), comm: num(wa.comm), gst: num(wa.gst), netPrize: num(netOf(wa)),
          paid: r2(pays.reduce((t, x) => t + num(x.amount), 0)), adjusted: r2(pays.reduce((t, x) => t + num(x.adjBP) + num(x.adjAdv), 0)),
          payments: pays.map((x) => ({ date: x.date, amount: num(x.amount), adjusted: r2(num(x.adjBP) + num(x.adjAdv)), mode: x.mode || '', ref: x.ref || '' })) };
        prize.balance = prize.company ? 0 : Math.max(0, r2(prize.netPrize - prize.paid - prize.adjusted));
      }
      const k = as.length, last = as[k - 1];
      let next = '';
      if (k < num(g.n) && !gIsClosed(g)) { if (last && last.nextDate && last.nextDate >= td0) next = last.nextDate; else { try { next = iso(schedDate(g, k + 1)); } catch (x) { next = ''; } } if (next && next < td0) next = ''; }
      chits.push({ id: e.id, holder: e.pid !== pid ? (P(e.pid) || {}).name || '' : '', group: g.name, ticket: e.ticket, amount: num(g.amount), inst, n: num(g.n), have: rows.length, won: L.wonNo || 0, branch: g.branch || '', bylaw: g.bylaw || '',
        next, time: g.aTimeFrom || '', venue: g.venue || '', closed: gIsClosed(g), ac: acLite(g, e.ticket), rateNps: S.penNPS == null ? 1.2 : num(S.penNPS), ratePs: S.penPS == null ? 1.5 : num(S.penPS), perYear: false,
        advance: r2(L.advance), penaltyDue: r2(L.penDue), rows, auc: as.map((a) => ({ no: a.no, date: a.date, bid: num(a.bid), div: num(a.div), ticket: a.ticket })), prize, docs: null });
      rcsOf(g.id, e.ticket).filter((r) => !r.cancel && !r.dis).forEach((r) => receipts.push({ id: r.id, no: rcNo(r), seq: r.no, date: r.date, chit: e.id, group: g.name, ticket: e.ticket,
        // installments it paid: the ones written on the receipt, else (online payments, receipts applied automatically) the ones the ledger applied it to
        mode: r.mode, insts: (r.insts && r.insts.length) ? r.insts : L.rows.filter((x) => (x.pays || []).some((q) => q.rid === r.id)).map((x) => x.no), amount: r2(subOf(r)), penalty: num(r.penalty), other: r2(num(r.enrolFee) + num(r.bankCharge) + num(r.otherCharge) + num(r.incCharge) + num(r.conv)), total: num(r.amount) }));
    });
    chits.sort((a, b) => a.group.localeCompare(b.group) || a.ticket - b.ticket);
    receipts.sort((a, b) => b.date.localeCompare(a.date) || b.seq - a.seq);
    return { as_of: td0, company: { name: S.company || '', phone: S.coPhone || S.coMobile || '', upi: S.upi || '', upiName: S.upiName || '' },
      // payment score (300 to 900) from how the member paid chit installments: the same score as the office's account copy
      member: { score: (() => { try { const x = scPerson(pid, ''); return { v: x.score == null ? null : x.score, n: x.n, early: x.early, ontime: x.ontime, late: x.late, over: x.over, bounced: x.bounced || 0 }; } catch (e) { return null; } })(), name: p.name || '', mno: mno(p), mobile: pmob(p) || '', others: [...grp].filter((x) => x !== pid && P(x) && S.enrolls.some((e) => e.pid === x)).map((x) => P(x).name || ''), since: p.entryDate || '', address: [p.res_door, p.res_street, p.res_addr, p.res_city, p.res_pin].filter(Boolean).join(', ') },
      chits, receipts };
  }
  async function mvLoad() {
    if (MV.hashes || MV.off) return;
    try { MV.hashes = new Map((await api('GET', '/member-views/hashes')).map((x) => [x.pid, x.h])); }
    catch (e) { if (e.status === 403) MV.off = true; throw e; }
  }
  // Sends the pages of these members (default: everyone with a page already) that changed since they were last sent.
  async function mvPublish(pids, force) {
    if (!SH.on || !SH.canEdit) return;
    await mvLoad();
    if (MV.off) return;
    const out = [];
    let k = 0;
    for (const pid of pids || [...MV.hashes.keys()]) {
      // pages with account copies take time: let the screen breathe every few members
      if (++k % 15 === 0) await new Promise((r) => setTimeout(r, 0));
      const v = memberView(pid);
      if (!v || !num(P(pid).mno)) continue;
      const mob = apMob(P(pid)), data = JSON.stringify(v), h = fnv(data + '|' + mob);
      if (!force && MV.hashes.get(pid) === h) continue;
      out.push({ pid, mno: num(P(pid).mno), name: P(pid).name || '', mobile: mob, h, data });
    }
    // the company logo printed on the member account copy, sent once when it changes
    if (MV.hashes.size || out.length) {
      const lg = /^data:image\/(png|jpeg);base64,/.test(S.coLogo || '') && (S.coLogo || '').length <= 400000 ? S.coLogo : '', lh = fnv(lg);
      if (MV.logo !== lh) {
        try { const cur = await api('GET', '/member-views/logo'); if (cur.h !== lh) await api('POST', '/member-views/logo', { h: lh, logo: lg }); MV.logo = lh; }
        catch (e) { if (e.status === 404) MV.logo = lh; else console.warn('Logo for the member app not sent', e); }
      }
    }
    // batches of up to 40 pages and about 1.5 MB
    for (let i = 0; i < out.length;) {
      const part = [];
      let size = 0;
      while (i < out.length && part.length < 40 && (!part.length || size + out[i].data.length < 1500000)) { size += out[i].data.length; part.push(out[i++]); }
      await api('POST', '/member-views', { prefix: S.mPrefix == null ? undefined : String(S.mPrefix), views: part });
      part.forEach((x) => MV.hashes.set(x.pid, x.h));
    }
    return out.length;
  }
  // ---- collection agent app: each agent's list (members whose enrolment names them as collection agent) ----
  const AV = { hashes: null, off: false };
  // S.agOwn: each agent sees only the tickets naming them as collection agent. Otherwise (the default) every agent sees every
  // subscriber: the full list is sent once, in parts '__all0', '__all1'..., and each agent's own list only says how many parts to read.
  // Running groups, and groups that ended (last installment date passed) in the last 6 months, for tickets that still owe.
  // A group the office closed by hand (settled) is left out.
  const AG_ENDED_MONTHS = 6;
  function agentMembers(apid) {
    const td0 = today(), members = [];
    const since = (() => { const d = new Date(td0 + 'T00:00:00'); d.setMonth(d.getMonth() - AG_ENDED_MONTHS); return d.toISOString().slice(0, 10); })();
    S.enrolls.filter((e) => (apid == null || e.cagent === apid) && e.pid && e.pid !== 'CO').forEach((e) => {
      const g = G(e.gid), p = P(e.pid);
      if (!g || !p || g.closed) return;
      const ended = gIsClosed(g);
      if (ended && !(gTerm(g) >= since)) return;
      const L = ledger(g, e.ticket);
      if (!L) return;
      const dueBy = dueByFn(g), pen = {};
      (L.penRows || []).forEach((x) => { if (!x.on) pen[x.no] = (pen[x.no] || 0) + x.pen; });
      const dues = L.rows.filter((r) => r.due - r.paid > 0.005 && (dueBy(r.date) || r.date || '9') <= td0)
        .map((r) => ({ no: r.no, date: dueBy(r.date) || r.date, amt: r2(r.due - r.paid), pen: r2(pen[r.no] || 0) }));
      if (ended && !dues.length) return;
      const rs = rcsOf(g.id, e.ticket).filter((r) => !r.cancel && !r.dis).map((r) => r.date).sort();
      members.push({ ended: ended ? gTerm(g) : undefined, pid: e.pid, gid: g.id, t: e.ticket, name: p.name || '', mob: pmob(p) || '', group: g.name, inst: chitInst(g), ps: !!wonAuction(g.id, e.ticket),
        area: e.area || p.area || '', addr: [p.res_door, p.res_street, p.res_addr, p.res_city].filter(Boolean).join(', '), lastPaid: rs[rs.length - 1] || '', dues });
    });
    members.sort((x, y) => x.group.localeCompare(y.group) || x.t - y.t);
    return members;
  }
  function agentView(apid, parts) {
    const a = P(apid);
    if (!a) return null;
    return { as_of: today(), company: { name: S.company || '', phone: S.coPhone || S.coMobile || '' },
      agent: { name: a.name || '', mobile: pmob(a) || '', area: a.area || '' }, members: parts ? [] : agentMembers(apid), all: parts || undefined };
  }
  // the full list in parts of about 700 KB each
  function agentAllParts() {
    const ms = agentMembers(null), parts = [];
    let cur = [], size = 0;
    ms.forEach((m) => { const n = JSON.stringify(m).length + 1; if (cur.length && size + n > 700000) { parts.push(cur); cur = []; size = 0; } cur.push(m); size += n; });
    parts.push(cur);
    return parts.map((members, i) => ({ pid: '__all' + i, name: '', data: JSON.stringify({ as_of: today(), members }) }));
  }
  // Sends the lists of these agents (default: every agent) that changed since they were last sent.
  async function avPublish(pids, force) {
    if (!SH.on || !SH.canEdit || AV.off) return;
    if (!AV.hashes) {
      try { AV.hashes = new Map((await api('GET', '/agent-views/hashes')).map((x) => [x.pid, x.h])); }
      catch (e) { if (e.status === 403 || e.status === 404) { AV.off = true; return; } throw e; }
    }
    const ids = pids || S.persons.filter((p) => (p.roles || []).includes('agent')).map((p) => p.id);
    const out = [];
    let nParts = 0;
    if (!S.agOwn && ids.length) {
      const parts = agentAllParts();
      nParts = parts.length;
      parts.forEach((x) => { x.h = fnv(x.data); if (force || AV.hashes.get(x.pid) !== x.h) out.push(x); });
    }
    for (const pid of ids) {
      const v = agentView(pid, nParts);
      if (!v) continue;
      const data = JSON.stringify(v), h = fnv(data);
      if (!force && AV.hashes.get(pid) === h) continue;
      out.push({ pid, name: P(pid).name || '', h, data });
    }
    // the big shared parts one by one, the small per-agent lists 20 at a time
    const big = out.filter((x) => x.pid.startsWith('__all')), small = out.filter((x) => !x.pid.startsWith('__all'));
    for (const x of big) { await api('POST', '/agent-views', { views: [x] }); AV.hashes.set(x.pid, x.h); }
    for (let i = 0; i < small.length; i += 20) {
      const part = small.slice(i, i + 20);
      await api('POST', '/agent-views', { views: part });
      part.forEach((x) => AV.hashes.set(x.pid, x.h));
    }
    return out.length;
  }
  window.cmAvPublish = avPublish;
  window.cmMvPublish = mvPublish;
  window.cmAgAll = async (on) => {
    if (on) delete S.agOwn; else S.agOwn = true;
    log(on ? 'Collection agent app: every agent sees all the subscribers' : 'Collection agent app: each agent sees only their own tickets');
    save(); render();
    try { await avPublish(null, true); note('Saved. The agent app shows the new list when it is opened again.'); } catch (e) { note('Saved here, but the agent lists could not be sent now: ' + e.message, 'bad'); }
  };

  // ---- agent collections waiting for the office: each becomes an ordinary receipt when approved ----
  const AGC = { list: null, loading: false, cur: null };
  async function agcLoad() {
    if (AGC.loading) return;
    AGC.loading = true;
    try { AGC.list = await api('GET', '/agent-collections'); } catch (e) { AGC.list = []; AGC.err = e.message; }
    AGC.loading = false;
    if (ui.page === 'agcol') render();
  }
  window.cmAgCol = () => {
    if (!SH.on) return '<h1>Agent collections</h1><div class="card empty">Collections from the agent app come in when the company works on the shared data.</div>';
    if (!AGC.list) { agcLoad(); return '<h1>Agent collections</h1><p class="sub">Loading…</p>'; }
    const L = AGC.list, tot = L.reduce((t, x) => t + num(x.amt) + num(x.pen), 0);
    const rows = L.map((x) => '<tr>' + td(dmy(x.date) + (x.time ? ' <span class="muted">' + esc(x.time) + '</span>' : '')) + td(esc(x.agent)) + td('<b>' + esc(x.name) + '</b>') + td(esc(x.group) + ' / ' + x.t)
      + td(esc((x.insts || []).join(', '))) + td(inr(num(x.amt) + num(x.pen)) + (num(x.pen) ? '<div class="muted">late fee ' + inr(x.pen) + '</div>' : ''), 1)
      + td(esc(x.mode) + (x.ref ? '<div class="muted">' + esc(x.ref) + '</div>' : '') + (x.chq ? '<div class="muted">chq ' + esc(x.chq) + (x.bank ? ', ' + esc(x.bank) : '') + '</div>' : '')) + td(esc(x.no))
      + '<td style="white-space:nowrap"><button class="btn sm" onclick="cmAgcMake(\'' + x.id + '\')">Make receipt</button> <button class="btn d sm" onclick="cmAgcReject(\'' + x.id + '\')">Not accepted</button></td></tr>');
    return '<h1>Agent collections</h1><p class="sub">Collections the agents recorded in the agent app. Check each one and make the receipt; the agent then sees the receipt number. Cash and cheques must reach the office first.</p>'
      + (AGC.err ? '<div class="err">' + esc(AGC.err) + '</div>' : '')
      + '<div class="card"><div class="row" style="justify-content:space-between;align-items:center"><h2 style="margin:0">Waiting (' + L.length + ')' + (L.length ? ' · ' + inr(tot) : '') + '</h2><button class="btn g sm" onclick="cmAgc.list=null;render()">Refresh</button></div>'
      + (L.length ? tbl(['Date', 'Agent', 'Member', 'Group / ticket', 'Inst.', 'Amount', 'Mode', 'Slip', ''], rows, [5]) : '<div class="empty">Nothing is waiting.</div>') + '</div>';
  };
  window.cmAgc = AGC;
  // Opens the receipt form filled from the collection; saving it approves the collection with that receipt number.
  window.cmAgcMake = (id) => {
    const x = (AGC.list || []).find((y) => y.id === id);
    if (!x) return;
    if (!G(x.gid) || !enrollOf(x.gid, x.t)) return note('Group ' + x.group + ' ticket ' + x.t + ' is not in the office data any more.', 'bad');
    AGC.cur = x;
    F.rcpGroup = x.gid; F.rcpTicket = String(x.t);
    go('receipts');
    note('Agent collection ' + x.no + ' from ' + x.agent + ': ' + inr(num(x.amt) + num(x.pen)) + ' (' + x.mode + '). Check the receipt and save it; the collection is then marked approved.');
    setTimeout(() => {
      const set = (k, v) => { const el = $(k); if (el && v != null) { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); } };
      set('r_date', x.date);
      set('r_mode', x.mode); if (window.rMode) rMode();
      const ins = (x.insts || []).map(Number).sort((a, b) => a - b);
      if (ins.length) { set('r_if', ins[0]); set('r_it', ins[ins.length - 1]); }
      set('r_pen', num(x.pen) || '');
      set('r_amt', r2(num(x.amt) + num(x.pen)));
      if (x.mode === 'UPI') set('r_cno', x.ref); else if (x.mode === 'Cheque') { set('r_cno', x.chq); set('r_cbank', x.bank); }
      set('r_agent', x.agent_key);
    }, 60);
  };
  window.cmAgcReject = (id) => {
    const x = (AGC.list || []).find((y) => y.id === id);
    if (!x) return;
    const reason = prompt('Why is collection ' + x.no + ' from ' + x.name + ' not accepted? The agent sees this.');
    if (!reason || !reason.trim()) return;
    api('PATCH', '/agent-collections/' + id, { status: 'rejected', reason: reason.trim() }).then(() => { AGC.list = null; note('Marked as not accepted.'); }, (e) => note(e.message, 'bad'));
  };
  // A receipt saved while an agent collection is open approves that collection with the receipt number.
  if (typeof window.saveReceipt === 'function') {
    const orig = window.saveReceipt;
    window.saveReceipt = function (mode) {
      const n = S.receipts.length, x = AGC.cur;
      const out = orig.apply(this, arguments);
      const r = S.receipts.length > n ? S.receipts[S.receipts.length - 1] : null;
      if (x && r && r.gid === x.gid && String(r.ticket) === String(x.t)) {
        AGC.cur = null;
        api('PATCH', '/agent-collections/' + x.id, { status: 'approved', receipt_no: rcNo(r) })
          .then(() => { AGC.list = null; }, (e) => alert('The receipt is saved, but agent collection ' + x.no + ' could not be marked approved: ' + e.message + '. Open Agent collections and try again.'));
      }
      return out;
    };
  }

  // ---- chit applications: people who signed up on the sign-in page (and members in the member app) asking to join a chit ----
  // The office accepts (the person is registered with the details given and the enrolment form opens; staff pick the ticket)
  // or rejects with a reason, which the applicant sees.
  const APP = { list: null, loading: false, tab: 'Pending', open: '' };
  async function appsLoad() {
    if (APP.loading) return;
    APP.loading = true; APP.err = '';
    try { APP.list = await api('GET', '/applications' + (APP.tab === 'all' ? '' : '?status=' + APP.tab)); } catch (e) { APP.list = []; APP.err = e.status === 404 ? 'The server does not take applications yet.' : e.message; }
    APP.loading = false;
    if (ui.page === 'apps') render();
  }
  const APD = [['rel_type', 'Relation'], ['rel_name', 'Father / husband'], ['dob', 'Date of birth'], ['gender', 'Gender'], ['address', 'Address'], ['pincode', 'PIN code'],
    ['occupation', 'Occupation'], ['employer', 'Employer'], ['income', 'Monthly income'], ['aadhaar', 'Aadhaar (last 4)'], ['pan', 'PAN'], ['alt_mobile', 'Other mobile'],
    ['nominee', 'Nominee'], ['nominee_rel', 'Nominee relation'], ['nominee_age', 'Nominee age'], ['note', 'Note']];
  window.cmApps = () => {
    const head = '<h1>Chit applications</h1><p class="sub">People who signed up on the sign-in page, and members in the member app, asking to join a chit. '
      + 'Accept registers the person with the details they gave (or uses the member already registered with that mobile) and opens the enrolment form, where you pick the ticket. '
      + 'Reject asks for the reason, which the applicant sees. The chits they can choose are the groups ticked "Show to new applicants" (group form) and the sign-in page cards.</p>';
    if (!SH.on) return head + '<div class="card empty">Applications come in when the company works on the shared data.</div>';
    if (!APP.list) { appsLoad(); return head + '<p class="sub">Loading…</p>'; }
    const tabs = [['Pending', 'Waiting'], ['Accepted', 'Accepted'], ['Rejected', 'Rejected'], ['Withdrawn', 'Withdrawn'], ['all', 'All']]
      .map(([k, t]) => '<button class="btn ' + (APP.tab === k ? '' : 'g') + '" onclick="cmApp.tab=\'' + k + '\';cmApp.list=null;render()">' + t + '</button>').join(' ');
    const rows = APP.list.map((x) => {
      const d = x.details || {}, who = x.member_pid ? '<span class="pill good">member</span>' : '<span class="pill nps">new</span>';
      const det = APD.filter(([k]) => d[k]).map(([k, t]) => '<b>' + t + ':</b> ' + esc(k === 'dob' ? dmy(d[k]) : d[k])).join(' · ');
      const more = [x.email && 'Email: ' + esc(x.email), x.city && 'City: ' + esc(x.city), x.a_occupation && 'Occupation: ' + esc(x.a_occupation)].filter(Boolean).join(' · ');
      const st = x.status === 'Pending' ? '<button class="btn sm" onclick="cmAppAccept(\'' + x.id + '\')">Accept</button> <button class="btn d sm" onclick="cmAppReject(\'' + x.id + '\')">Reject</button>'
        : pill(x.status, x.status === 'Accepted' ? 'good' : 'mute') + (x.reason ? '<div class="muted">' + esc(x.reason) + '</div>' : '') + (x.decided_by_name ? '<div class="muted">' + esc(x.decided_by_name) + (x.decided_at ? ', ' + dmy(x.decided_at.slice(0, 10)) : '') + '</div>' : '')
          + (x.status === 'Accepted' && x.office_pid && P(x.office_pid) ? ' <button class="btn g sm" onclick="cmAppEnrol(\'' + x.id + '\')">Enrol</button>' : '');
      return '<tr>' + td(dmy(String(x.created_at).slice(0, 10))) + td('<b>' + esc(x.name) + '</b> ' + who + '<div class="muted">' + esc(x.mobile) + '</div>')
        + td(esc(x.group_label)) + td(x.tickets, 1) + td('<div style="max-width:520px;font-size:12px">' + det + (more ? '<div class="muted">' + more + '</div>' : '') + '</div>')
        + '<td style="white-space:nowrap">' + st + '</td></tr>';
    });
    return head + (APP.err ? '<div class="err">' + esc(APP.err) + '</div>' : '')
      + '<div class="row" style="margin-bottom:10px">' + tabs + ' <button class="btn g sm" onclick="cmApp.list=null;render()">Refresh</button></div>'
      + '<div class="card">' + (rows.length ? tbl(['Applied on', 'Applicant', 'Chit', 'Tickets', 'Details', ''], rows, [3]) : '<div class="empty">' + (APP.tab === 'Pending' ? 'No application is waiting.' : 'None.') + '</div>') + '</div>';
  };
  window.cmApp = APP;
  // the member for an application: the one named (member app), else one registered with the same mobile, else a new member from the details
  function appPerson(x) {
    if (x.member_pid && P(x.member_pid)) return { pid: x.member_pid, made: false };
    const same = S.persons.filter((p) => apMob(p) === x.mobile && num(p.mno) > 0);
    if (same.length) return { pid: same[0].id, made: false, same };
    const d = x.details || {}, fe = d.gender === 'Female' || /W\/O|D\/O/i.test(d.rel_type || '');
    S.seq.m = Math.max(S.seq.m || 0, ...S.persons.map((y) => y.mno || 0)) + 1;
    const p = { id: uid(), mno: S.seq.m, name: x.name, title: fe ? (/D\/O/i.test(d.rel_type || '') ? 'Ms.' : 'Mrs.') : 'Mr.', relType: (d.rel_type || 'S/O').toUpperCase(), relName: d.rel_name || '',
      gender: d.gender || (fe ? 'Female' : 'Male'), dob: d.dob || '', occupation: d.occupation || x.a_occupation || '', occDetail: d.employer || '', income: num(d.income) || '',
      pan: d.pan || '', aadhaar4: /^\d{4}$/.test(d.aadhaar || '') ? d.aadhaar : '', res_addr: d.address || '', res_city: x.city || '', res_pin: d.pincode || '', res_mobile: x.mobile,
      res_phone: d.alt_mobile || '', res_email: x.email || '', roles: ['member'], entryDate: today(), appNote: 'Applied online ' + dmy(String(x.created_at).slice(0, 10)) };
    S.persons.push(p);
    log('Registered member ' + mno(p) + ' ' + p.name + ' from an online application (' + x.group_label + ')');
    save();
    return { pid: p.id, made: true };
  }
  window.cmAppAccept = (id) => {
    const x = (APP.list || []).find((y) => y.id === id);
    if (!x) return;
    const same = !x.member_pid && S.persons.filter((p) => apMob(p) === x.mobile && num(p.mno) > 0);
    askConfirm('Accept the application of ' + x.name + ' for ' + x.group_label + (x.tickets > 1 ? ' (' + x.tickets + ' tickets)' : '') + '? '
      + (x.member_pid ? 'They are already a member.' : same.length ? 'Member ' + mno(same[0]) + ' ' + same[0].name + ' has the same mobile and will be used.' : 'They will be registered as a new member with the details they gave.')
      + ' Then the enrolment form opens, to pick the ticket.', async () => {
      const r = appPerson(x);
      try { await api('PATCH', '/applications/' + id, { status: 'Accepted', office_pid: r.pid }); }
      catch (e) { return note('The member is ' + (r.made ? 'registered' : 'chosen') + ', but the application could not be marked accepted: ' + e.message, 'bad'); }
      x.status = 'Accepted'; x.office_pid = r.pid;
      APP.list = null;
      appEnrol(x);
    });
  };
  function appEnrol(x) {
    const d = x.details || {}, g = /^g:/.test(x.group_key || '') ? G(x.group_key.slice(2)) : null;
    F.enrGroup = g ? g.id : '';
    go('enroll', 'form');
    note((g ? '' : 'Choose the group (they applied for: ' + x.group_label + '). ') + 'Pick the ticket for ' + x.name + (x.tickets > 1 ? '. They asked for ' + x.tickets + ' tickets: save this one, then enrol the next.' : '') + '. Nominee details are filled in from the application.');
    setTimeout(() => {
      const set = (k, v) => { const el = $(k); if (el && v) { el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); } };
      if (g && window.eFillTickets) eFillTickets();
      set('e_pid', x.office_pid);
      set('f_nomName', d.nominee); set('f_nomRel', d.nominee_rel); set('f_nomAge', d.nominee_age);
      set('f_date', today());
    }, 80);
  }
  window.cmAppEnrol = (id) => { const x = (APP.list || []).find((y) => y.id === id); if (x) appEnrol(x); };
  window.cmAppReject = (id) => {
    const x = (APP.list || []).find((y) => y.id === id);
    if (!x) return;
    const reason = prompt('Why is the application of ' + x.name + ' for ' + x.group_label + ' rejected? The applicant sees this.');
    if (!reason || !reason.trim()) return;
    api('PATCH', '/applications/' + id, { status: 'Rejected', reason: reason.trim() }).then(() => { APP.list = null; note('Rejected. The applicant sees the reason.'); render(); }, (e) => note(e.message, 'bad'));
  };

  // the groups ticked "Show to new applicants" that still have a vacant ticket, with the company's contact details
  const AP = { h: null, off: false };
  async function apGroupsPublish() {
    if (!SH.on || !SH.canEdit || AP.off) return;
    const groups = S.groups.filter((g) => g.showApply && !gIsClosed(g) && vacantTickets(g).length > 0 && auctionsOf(g.id).length < num(g.n))
      .sort((a, b) => num(a.amount) - num(b.amount)).slice(0, 40)
      .map((g) => ({ id: g.id, name: g.name, amount: num(g.amount), n: num(g.n), inst: chitInst(g), start: g.start || '', vacant: vacantTickets(g).length }));
    const company = { name: S.company || '', addr: S.coAddr || '', phone: S.coPhone || '', mobile: S.coMobile || '', email: S.coEmail || '', web: S.coWeb || '' };
    const body = { company, groups }, h = fnv(JSON.stringify(body));
    if (h === AP.h) return;
    try {
      const cur = await api('GET', '/apply-groups');
      if (cur.h !== h) await api('POST', '/apply-groups', Object.assign({ h }, body));
      AP.h = h;
    } catch (e) { if (e.status === 404 || e.status === 403) AP.off = true; else throw e; }
  }
  // Members who may sign in with a WhatsApp code: everyone with a mobile who holds a ticket in a running group (or one that
  // ended in the last 6 months), and everyone whose page is already sent. Then the pages of members who signed in that way.
  const MD = { h: null, off: false, on: null };
  async function dirPublish() {
    if (!SH.on || !SH.canEdit || MD.off) return;
    if (MD.on == null) {
      try { MD.on = !!(await api('GET', '/code/status')).on; } catch (e) { MD.off = true; return; }
    }
    if (!MD.on) return;
    const since = (() => { const d = new Date(today() + 'T00:00:00'); d.setMonth(d.getMonth() - 6); return d.toISOString().slice(0, 10); })();
    const ids = new Set(MV.hashes ? MV.hashes.keys() : []);
    S.enrolls.forEach((e) => { const g = G(e.gid); if (g && e.pid && e.pid !== 'CO' && !g.closed && (!gIsClosed(g) || gTerm(g) >= since)) ids.add(e.pid); });
    const list = [...ids].map((pid) => P(pid)).filter((p) => p && num(p.mno) > 0 && apMob(p)).map((p) => ({ pid: p.id, mno: num(p.mno), name: p.name || '', mobile: apMob(p) }))
      .sort((a, b) => a.mno - b.mno);
    const h = fnv(JSON.stringify(list));
    if (h !== MD.h) {
      const cur = await api('GET', '/member-directory');
      if (cur.h !== h) for (let i = 0; i < list.length; i += 200) await api('POST', '/member-directory', { list: list.slice(i, i + 200), h, last: i + 200 >= list.length });
      MD.h = h;
    }
    const st = await api('GET', '/member-directory');
    const want = (st.want || []).filter((pid) => P(pid) && !(MV.hashes && MV.hashes.has(pid)));
    if (want.length) await mvPublish(want, true);
  }
  window.cmDirPublish = dirPublish;

  // "Chits opening shortly" cards for the company's sign-in page, typed in on the Sign-in page cards page (S.promos):
  // chit value, number of months, monthly subscription.
  const OG = { h: null };
  function openGroupList() {
    return (S.promos || []).filter((x) => x.show && num(x.amount) > 0).sort((a, b) => num(a.amount) - num(b.amount)).slice(0, 30)
      .map((x) => ({ amount: num(x.amount), n: num(x.n), inst: num(x.inst) }));
  }
  async function ogPublish() {
    if (!SH.on || !SH.canEdit) return;
    const body = { phone: S.coMobile || S.coPhone || '', groups: openGroupList() };
    const h = fnv(JSON.stringify(body));
    if (h === OG.h) return;
    await api('POST', '/open-groups', Object.assign({ h }, body));
    OG.h = h;
  }
  // After saves (and once when the page opens, so dates move on each day), quietly bring the members' pages up to date.
  function mvSoon(ms) {
    clearTimeout(MV.timer);
    MV.timer = setTimeout(async () => {
      if (MV.busy) { MV.again = true; return; }
      MV.busy = true;
      try { await mvPublish(); } catch (e) { console.warn('Member app pages not sent', e); }
      try { await avPublish(); } catch (e) { console.warn('Agent app lists not sent', e); }
      try { await ogPublish(); } catch (e) { console.warn('New groups for the sign-in page not sent', e); }
      try { await apGroupsPublish(); } catch (e) { console.warn('Groups for new applicants not sent', e); }
      try { await dirPublish(); } catch (e) { console.warn('Member list for code sign-in not sent', e); }
      MV.busy = false;
      if (MV.again) { MV.again = false; mvSoon(2000); }
    }, ms == null ? 5000 : ms);
  }
  // Selfies members took in the member app: shown in the office (member pages, account copy) when the office has no photo of its own.
  const MPH = { has: new Set(), cache: new Map(), wait: new Set() };
  const mphUrl = (pid) => '/persons/' + encodeURIComponent(COID + ':' + pid) + '/photo';
  window.cmMemberPhoto = (pid) => {
    if (!SH.on || !MPH.has.has(pid)) return '';
    if (MPH.cache.has(pid)) return MPH.cache.get(pid);
    if (!MPH.wait.has(pid)) {
      MPH.wait.add(pid);
      api('GET', mphUrl(pid)).then((r) => { MPH.cache.set(pid, r.photo || ''); if (r.photo && window.phArrived) window.phArrived(pid, r.photo); }, () => {});
    }
    return '';
  };
  window.cmMemberPhotoGet = async (pid) => {
    if (!SH.on || !MPH.has.has(pid)) return '';
    if (MPH.cache.has(pid)) return MPH.cache.get(pid);
    try { const r = await api('GET', mphUrl(pid)); MPH.cache.set(pid, r.photo || ''); return r.photo || ''; } catch (e) { return ''; }
  };
  // Surety documents members sent: the Dashboard counts those waiting, and Bid payable shows them for the winner.
  let SDOCS = null;
  async function sdLoad() {
    if (!SH.on || !SH.st || !(SH.st.me.perms.all || SH.st.me.perms.members || SH.st.me.perms.payable)) return;
    try { SDOCS = await api('GET', '/member-docs'); } catch (e) { SDOCS = null; }
  }
  window.cmDocsPending = () => (SH.on && SDOCS ? SDOCS.filter((d) => d.status === 'Pending') : []);
  // Online payments members made in the member app (Cashfree). Each paid one becomes receipts here, one per ticket
  // (window.opPost in office.html), and is marked done on the server only after those receipts are saved there.
  // One computer at a time: the server hands each payment to the computer that claims it first.
  let OPAY = null, opBusy = false;
  const opCan = () => SH.on && SH.st && (SH.st.me.perms.all || SH.st.me.perms.receipts);
  async function opLoad() { if (!opCan()) return; try { OPAY = await api('GET', '/online-payments?days=90'); } catch (e) { OPAY = null; } if (!OPFEE) await opFeeLoad(); }
  window.cmOnlinePays = () => (SH.on ? OPAY : null);
  // the convenience fee members pay on top: { pct, off, charged }, and who may change it
  let OPFEE = null;
  async function opFeeLoad() { if (!opCan()) return; try { OPFEE = await api('GET', '/online-payments/fee'); } catch (e) { OPFEE = null; } }
  window.cmPayFee = () => (SH.on ? OPFEE : null);
  window.cmPayFeeCan = () => !!(SH.on && SH.st && (SH.st.me.perms.all || SH.st.me.perms.settings === 'edit'));
  window.cmPayFeeSet = async (pct, off) => {
    try { OPFEE = await api('POST', '/online-payments/fee', { pct, off }); note(off ? 'Convenience fee switched off. Members pay no fee until you switch it on.' : 'Convenience fee on: members pay ' + pct + '% on top.', 'ok'); }
    catch (e) { note(e.message, 'bad'); }
    render();
  };
  window.cmOnlineReload = () => opLoad().then(() => render());
  window.cmOnlineCheck = async (id) => { try { await api('POST', '/online-payments/' + encodeURIComponent(id) + '/check'); } catch (e) { note(e.message, 'bad'); } await opLoad(); render(); };
  async function opSaved() {
    for (let i = 0; i < 60; i++) {
      if (!SH.busy && !SH.offline && SH.base && !diff(SH.base, S).length) return true;
      if (!SH.busy) shPush();
      await new Promise((r) => setTimeout(r, 1000));
    }
    return false;
  }
  async function opTick() {
    if (!opCan() || !SH.canEdit || opBusy || typeof window.opPost !== 'function') return;
    opBusy = true;
    let made = 0;
    try {
      const todo = await api('GET', '/online-payments?todo=1');
      for (const p of todo) {
        const c = await api('POST', '/online-payments/' + encodeURIComponent(p.id) + '/claim');
        if (!c.ok) continue;
        const res = window.opPost(p);
        if (!res || !res.ok) { console.warn('Online payment not posted', p.id, res && res.why); continue; }
        if (!(await opSaved())) break;
        await api('POST', '/online-payments/' + encodeURIComponent(p.id) + '/posted', { receipts: window.opRnos(p.id) });
        made++;
      }
    } catch (e) { console.warn('Online payments', e); }
    opBusy = false;
    if (made || OPAY == null) { await opLoad(); if (made) { flash = { t: made + ' online payment' + (made > 1 ? 's' : '') + ' from the member app made into receipts.', k: 'ok' }; safeRender(); } }
  }
  setInterval(opTick, 60000);
  window.cmDocsFor = (eid) => (SH.on && SDOCS ? SDOCS.filter((d) => d.enrollment_id === eid) : null);
  // Member app logins as the office's Customer app logins page shows them.
  async function shApLoad() {
    const out = {};
    const pre = COID + ':';
    MPH.has.clear();
    for (const l of await api('GET', '/member-logins')) {
      const pid = String(l.person_id).startsWith(pre) ? String(l.person_id).slice(pre.length) : l.person_id;
      if (l.has_photo) { if (!MPH.has.has(pid)) MPH.cache.delete(pid); MPH.has.add(pid); }
      out[pid] = { must: !!l.must_change, active: !!l.active, locked: !!l.locked, issued: (l.issued_at || '').slice(0, 10), by: l.issued_by || '', last: l.last_sign_in || '' };
    }
    S.appLogins = out;
  }

  // ---- picking up other computers' changes ----
  async function shPoll() {
    if (!SH.on || SH.busy || !token || document.visibilityState === 'hidden') return;
    let st;
    try { st = await shSend('GET', '/office-data/state'); } catch (e) { if (e.offline) shChip('offline'); return; }
    if (SH.offline && !SH.busy) shPush();
    if (!st || st.version <= SH.ver || SH.busy) return;
    SH.busy = true;
    let r = null;
    try { r = await shPull(); } catch (e) { console.warn('Could not fetch changes', e); }
    SH.busy = false;
    if (r) {
      if (r.msgs.length) flash = { t: r.msgs.join(' '), k: 'bad' };
      safeRender(r.who);
      if (SH.canEdit && diff(SH.base, S).length) shPush();
    }
    if (SH.again) { SH.again = false; shPush(); }
  }
  // Show other computers' changes at once, unless something is being typed on this screen.
  function safeRender(who) {
    const el = document.activeElement;
    const typing = el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
    const edited = [...document.querySelectorAll('#app input, #app textarea, #app select')].some((x) => {
      if (x.type === 'checkbox' || x.type === 'radio') return x.checked !== x.defaultChecked;
      if (x.tagName === 'SELECT') { const d = [...x.options].findIndex((o) => o.defaultSelected); return x.selectedIndex !== (d < 0 ? 0 : d); }
      return x.value !== x.defaultValue;
    });
    if (!typing && !edited && !ask_) { render(); shChip('saved'); return; }
    shChip('newer', who);
  }

  // ---- the small status tag at the bottom of the screen ----
  function shChip(state, who) {
    let el = document.getElementById('cm-sync');
    if (!el) {
      el = document.createElement('div');
      el.id = 'cm-sync';
      el.setAttribute('role', 'status');
      el.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:9997;border-radius:16px;padding:6px 12px;font:600 13px sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.15);border:1px solid #ccc;background:#fff;color:#333';
      document.body.appendChild(el);
    }
    el.hidden = !SH.on;
    const set = (bg, fg, html) => { el.style.background = bg; el.style.color = fg; el.innerHTML = html; };
    if (state === 'saving') set('#fff', '#12766b', 'Saving…');
    else if (state === 'offline') set('#b42318', '#fff', 'Not saved yet: no connection to the server. Trying again… Do not close this page.');
    else if (state === 'view') set('#fff', '#555', 'Shared data · you can look, not change');
    else if (state === 'newer') set('#fdf0db', '#7a4500', 'New changes' + (who && who.length ? ' by ' + esc(who.join(', ')) : '') + ' · <a href="#" onclick="render();cmShChip(\'saved\');return false">Show them</a>');
    else set('#fff', '#1f7a3d', 'Shared data · all changes saved');
  }
  window.cmShChip = shChip;

  window.addEventListener('beforeunload', (e) => {
    if (!SH.on || !SH.canEdit || !SH.base) return;
    if (SH.busy || SH.offline || diff(SH.base, S).length) { e.preventDefault(); e.returnValue = ''; }
  });
  setInterval(shPoll, 15000);
  // new member selfies and login changes show up without reloading
  setInterval(() => { if (SH.on && document.visibilityState === 'visible' && SH.st && (SH.st.me.perms.all || SH.st.me.perms.members)) shApLoad().catch(() => {}); }, 600000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') shPoll(); });

  // ---- moving a company's data from this browser to the server (once, by the owner) ----
  function localCos() {
    if (SH.local) return SH.local;
    let reg = null;
    try { reg = JSON.parse(localStorage.getItem('chit-registry-v1')); } catch (e) { /* none */ }
    const cos = reg && Array.isArray(reg.companies) ? reg.companies : [{ id: 'c1', name: '', key: 'chit-manager-v2' }];
    SH.local = cos.map((c) => {
      try {
        const raw = localStorage.getItem(c.key);
        if (!raw) return null;
        const d = JSON.parse(raw[0] === '\u0001' ? lzUnpack(raw.slice(1)) : raw);
        if (!d || !Array.isArray(d.groups)) return null;
        return { key: c.key, name: d.company || c.name || '(no name)', groups: d.groups.length, persons: (d.persons || []).length, receipts: (d.receipts || []).length, last: ((d.log || [])[(d.log || []).length - 1] || {}).t || '' };
      } catch (e) { return null; }
    }).filter(Boolean);
    return SH.local;
  }
  // Only this browser's copies that can be this company's: not already moved to another company, and with the same name.
  // (A new company must never be offered another company's data, for example Shakambari's copy when MRJ signs in.)
  const nameKey = (n) => String(n || '').toLowerCase().replace(/[^a-z]/g, '').slice(0, 6);
  function myLocalCos() {
    if (!SH.st) return [];
    let moved = [];
    try { moved = JSON.parse(store.get(MOVED_KEY) || '[]'); } catch (e) { /* none */ }
    const me = nameKey(SH.st.company.name), co = store.get(CO_KEY);
    return localCos().filter((c) => !moved.some((m) => m.key === c.key && m.co !== co) && nameKey(c.name) === me);
  }
  function moveCard() {
    if (SH.on || !SH.st || SH.st.version > 0 || !SH.st.me.perms.all) return '';
    const cos = myLocalCos();
    const onName = SH.st.company.name;
    const intro = '<h2 style="margin-top:0">Move the office data to the server</h2><p><b>' + esc(onName) + '</b> has no shared data on the server yet. '
      + 'Once its data is moved, every staff member works on the same data from any computer, with their own login (Masters, Staff and roles).</p>';
    if (!cos.length) return '<div class="card" style="border-left:4px solid var(--warn)">' + intro + '<p class="muted">This browser has no company data to move. Open this page on the computer where the data was entered.</p></div>';
    return '<div class="card" style="border-left:4px solid var(--warn)">' + intro
      + '<p class="muted">Data kept in this browser:</p>'
      + tbl(['Company', 'Groups', 'Members', 'Receipts', 'Last change', ''], cos.map((c) => '<tr>' + td('<b>' + esc(c.name) + '</b>') + td(c.groups, 1) + td(c.persons, 1) + td(c.receipts, 1)
        + td(c.last ? new Date(c.last).toLocaleString('en-IN') : '') + '<td><button class="btn sm" onclick="cmMoveAsk(\'' + esc(c.key) + '\')">Move to the server</button></td></tr>'), [1, 2, 3])
      + '<p class="muted">This browser keeps its own copy as a backup, but changes made in it afterwards are not saved. Copy a backup first (Utilities, Backup and restore) to be extra safe.</p></div>';
  }
  window.cmMoveAsk = (key) => {
    const c = myLocalCos().find((x) => x.key === key);
    if (!c) return;
    const same = c.name.toLowerCase().replace(/[^a-z]/g, '').slice(0, 6) === SH.st.company.name.toLowerCase().replace(/[^a-z]/g, '').slice(0, 6);
    askConfirm((same ? '' : 'CHECK THE NAMES: ') + 'Move "' + c.name + '" (' + c.groups + ' groups, ' + c.persons + ' members, ' + c.receipts + ' receipts) from this browser to the server as the data of "' + SH.st.company.name + '"?', () => shMove(key));
  };
  async function shStartEmpty(st) {
    const text = JSON.stringify(norm({ company: st.company.name }));
    const r = await shSend('PUT', '/office-data/snapshot?kind=import&sha=' + (await sha256(text)), await gzipBytes(text), 'application/octet-stream');
    if (r && r.conflict) return; // another computer started it first: fine
  }
  async function shMove(key) {
    showBusy(true, 'Moving the data to the server…');
    let error = null, done = null;
    try {
      const raw = localStorage.getItem(key);
      const text = raw[0] === '\u0001' ? lzUnpack(raw.slice(1)) : raw;
      const d = JSON.parse(text);
      const sha = await sha256(text);
      const gz = await gzipBytes(text);
      const r = await shSend('PUT', '/office-data/snapshot?kind=import&sha=' + sha, gz, 'application/octet-stream');
      if (r.conflict) throw new Error('Another computer moved data at the same time. Reload the page.');
      // Check: fetch it back and compare it with this browser's copy, character for character.
      const back = await fetchSnap();
      if (back.sha !== sha || (await sha256(back.text)) !== sha) throw new Error('The copy on the server does not match this browser\'s data. This browser still has all its data. Contact support before going on.');
      let moved = [];
      try { moved = JSON.parse(store.get(MOVED_KEY) || '[]'); } catch (e) { /* none */ }
      moved = moved.filter((m) => m.key !== key).concat([{ key, co: store.get(CO_KEY), name: SH.st.company.name, at: new Date().toISOString() }]);
      store.set(MOVED_KEY, JSON.stringify(moved));
      done = 'Moved: ' + d.groups.length + ' groups, ' + (d.persons || []).length + ' members, ' + (d.receipts || []).length + ' receipts. The copy on the server was checked and matches this browser exactly. Staff can now sign in from any computer.';
    } catch (e) { error = e.message; }
    showBusy(false);
    if (error) { flash = { t: 'The data was not moved: ' + error, k: 'bad' }; render(); return; }
    try { await startAll(); } catch (e) { done += ' Reload the page to open it (' + e.message + ').'; }
    go('dash');
    flash = { t: done, k: 'ok' };
    render();
  }

  // ---- staff logins (kept on the server) ----
  const SF = { list: null, roles: null, give: null, loading: false };
  async function sfLoad() {
    if (SF.loading) return;
    SF.loading = true;
    try { [SF.list, SF.roles] = await Promise.all([api('GET', '/users'), api('GET', '/roles')]); } catch (e) { flash = { t: e.message, k: 'bad' }; SF.list = SF.list || []; SF.roles = SF.roles || []; }
    SF.loading = false;
    if (ui.page === 'staff') render();
  }
  // A temporary password: 6 digits for staff, letters and digits for an owner.
  function tempPw(owner) {
    const a = new Uint32Array(10);
    for (;;) {
      crypto.getRandomValues(a);
      if (owner) return [...a].map((x, i) => (i < 4 ? 'abcdefghjkmnpqrstuvwxyz'[x % 23] : String(x % 10))).join('');
      const p = String(100000 + (a[0] % 900000));
      if (!/^(\d)\1+$/.test(p) && !'0123456789012345'.includes(p) && !'9876543210987654'.includes(p)) return p;
    }
  }
  const isOwnerRole = (roleId) => { const r = (SF.roles || []).find((x) => x.id === roleId || x.name === roleId); return !!(r && (r.is_system || (r.perms && r.perms.all))); };
  // The one sign-in page for owner, staff and members of the company.
  const signLink = () => location.origin + '/login?co=' + encodeURIComponent(store.get(CO_KEY) || (SH.st && SH.st.company.code) || '');
  function pageStaffOnline() {
    if (!SF.list) { sfLoad(); return '<h1>Staff and roles</h1><p class="sub">Loading the logins…</p>'; }
    const roles = SF.roles, agl = S.persons.filter((p) => (p.roles || []).includes('agent')).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    const give = SF.give ? '<div class="card" style="border-left:4px solid var(--warn)"><h2 style="margin-top:0">' + esc(SF.give.title) + '</h2><div class="calc"><table><tr><td>Sign-in page</td><td><b>' + esc(signLink()) + '</b></td></tr><tr><td>Username</td><td><b>' + esc(SF.give.user) + '</b></td></tr><tr><td>Temporary password</td><td><b style="font-size:1.2rem">' + esc(SF.give.pw) + '</b></td></tr></table></div>'
      + '<p class="muted">Shown only now. At the first sign-in they choose their own password.</p><div class="row"><button class="btn" onclick="copyText(cmSfText(),\'Copied.\')">Copy</button><button class="btn g" onclick="cmSf.give=null;render()">Done</button></div></div>' : '';
    const st = (u) => (!u.active ? pill('Switched off', 'bad') : u.locked_until && new Date(u.locked_until) > new Date() ? pill('Locked (wrong passwords)', 'bad') : pill('Active', 'good'));
    const rows = SF.list.map((u) => '<tr>' + td('<b>' + esc(u.name) + '</b>' + (u.id === ST.user.id ? ' <span class="muted">(you)</span>' : '')) + td(esc(u.username))
      + '<td>' + (u.id === ST.user.id || u.role === 'Owner' ? esc(u.role) : '<select onchange="cmSfRole(\'' + u.id + '\',this.value)">' + SF.roles.map((r) => '<option value="' + r.id + '"' + (r.name === u.role ? ' selected' : '') + '>' + esc(r.name) + '</option>').join('') + '</select>') + '</td>'
      + td(st(u)) + '<td style="min-width:240px">' + (u.id === ST.user.id ? '' : '<button class="btn g sm" onclick="cmSfReset(\'' + u.id + '\')">New password</button> '
      + (u.locked_until && new Date(u.locked_until) > new Date() ? '<button class="btn g sm" onclick="cmSfPatch(\'' + u.id + '\',{unlock:true},\'Unlocked.\')">Unlock</button> ' : '')
      + '<button class="btn ' + (u.active ? 'd' : 'g') + ' sm" onclick="cmSfPatch(\'' + u.id + '\',{active:' + (u.active ? 'false' : 'true') + '},\'' + (u.active ? 'Login switched off.' : 'Login switched on.') + '\')">' + (u.active ? 'Switch off' : 'Switch on') + '</button>') + '</td></tr>');
    const perms = (r) => r.perms.all ? 'Everything' : Object.entries(r.perms).filter(([k, v]) => k !== 'scope' && v).map(([k, v]) => ({ dash: 'Dashboard', groups: 'Chit groups', members: 'Members', enroll: 'Enrollment', auctions: 'Auctions', payable: 'Bid payable', receipts: 'Receipts', accounts: 'Accounts', reports: 'Reports', staff: 'Staff', settings: 'Settings', cancelRc: 'Cancel receipts', del: 'Delete records' }[k] || k) + (v === 'view' ? ' (look only)' : '')).join(', ');
    return '<h1>Staff and roles</h1><p class="sub">Collection agents get a login with the role <b>Collection agent</b>: it opens the agent app. Each staff member signs in with their own username at <b>' + esc(signLink()) + '</b>. The logins are kept on the server, so they work on any computer.</p>' + give
      + '<div class="card"><h2>Collection agent app</h2><label class="chk"><input type="checkbox" style="width:auto"' + (S.agOwn ? '' : ' checked') + ' onchange="cmAgAll(this.checked)"> Every collection agent sees all the subscribers</label><p class="muted" style="margin:6px 0 0">' + (S.agOwn ? 'Now: each agent sees only the tickets where they are named as the collection agent (in the enrolment).' : 'Now: every agent can collect from every subscriber. Untick to give each agent only the tickets where they are named as the collection agent.') + ' The login still needs the agent\'s name below, so the office knows who collected.</p></div>'
      + '<div class="card"><h2>New staff login</h2><div id="err" class="err" hidden></div><div class="fg">'
      + '<label class="f">Name *<input id="sf_n"></label><label class="f">Username * <small>(no spaces)</small><input id="sf_u" autocomplete="off"></label>'
      + '<label class="f">Role *<select id="sf_r">' + roles.map((r) => '<option value="' + r.id + '"' + (r.name === 'Manager' ? ' selected' : '') + '>' + esc(r.name) + '</option>').join('') + '</select></label>'
      + '<label class="f">Mobile<input id="sf_m" type="tel"></label>'
      + '<label class="f">Agent <small>(only for the Collection agent role)</small><select id="sf_a"><option value=""></option>' + agl.map((p) => '<option value="' + esc(p.id) + '">' + esc(p.name) + '</option>').join('') + '</select></label></div>'
      + '<div class="row" style="margin-top:10px"><button class="btn" onclick="cmSfAdd()">Create login</button></div><p class="muted">A temporary password is made for them and shown once.</p></div>'
      + '<div class="card"><h2>Logins</h2>' + (rows.length ? tbl(['Name', 'Username', 'Role', 'Status', ''], rows) : '<div class="empty">No logins yet.</div>') + '</div>'
      + '<div class="card"><h2>What each role can do</h2>' + tbl(['Role', 'Can open'], SF.roles.filter((r) => r.name !== 'Collection agent').map((r) => '<tr>' + td('<b>' + esc(r.name) + '</b>') + td(esc(perms(r))) + '</tr>')) + '</div>';
  }
  window.cmSf = SF;
  window.cmSfText = () => 'Your ' + (S.company || '') + ' office login\nOpen: ' + signLink() + '\nUsername: ' + SF.give.user + '\nTemporary password: ' + SF.give.pw + '\nYou will be asked to choose your own password.';
  window.cmSfAdd = async () => {
    const name = $('sf_n').value.trim(), user = $('sf_u').value.trim(), role = $('sf_r').value;
    if (!name) return err('Enter the name.');
    if (!user || /\s/.test(user)) return err('Enter a username without spaces.');
    const pw = tempPw(isOwnerRole(role)), isAg = ((SF.roles || []).find((r) => r.id === role) || {}).name === 'Collection agent', apid = ($('sf_a') || {}).value || '';
    if (isAg && !apid) return err('Choose the agent this login is for. Mark the person as an Agent in Members first.');
    try {
      if (isAg) await avPublish([apid], true);
      await api('POST', '/users', { name, username: user, password: pw, role_id: role, mobile: $('sf_m').value.trim(), temporary: true, person_id: isAg ? COID + ':' + apid : undefined });
      SF.give = { title: 'Login for ' + name, user, pw };
      SF.list = null;
      render();
    } catch (e) { err(e.message); }
  };
  window.cmSfPatch = async (id, body, msg) => {
    try { await api('PATCH', '/users/' + id, body); SF.list = null; note(msg); } catch (e) { note(e.message, 'bad'); }
  };
  window.cmSfRole = (id, roleId) => window.cmSfPatch(id, { role_id: roleId }, 'Role changed.');
  window.cmSfReset = (id) => {
    const u = SF.list.find((x) => x.id === id);
    askConfirm('Make a new temporary password for ' + u.name + '? The old password stops working and they are signed out.', async () => {
      const pw = tempPw(isOwnerRole(u.role));
      try { await api('PATCH', '/users/' + id, { password: pw }); SF.give = { title: 'New password for ' + u.name, user: u.username, pw }; SF.list = null; render(); } catch (e) { note(e.message, 'bad'); }
    });
  };

  // ---- starting: shared data if the company has it, otherwise the earlier online version ----
  async function startAll() {
    let st = null;
    try { st = await api('GET', '/office-data/state'); } catch (e) { if (e.status !== 404 && e.status !== 403) throw e; }
    SH.st = st;
    SH.local = null;
    // A new company (no shared data yet, and no copy of its own in this browser): the owner starts it with empty shared data.
    if (st && !st.version && st.me.perms.all && !myLocalCos().length) {
      try { await shStartEmpty(st); st = await api('GET', '/office-data/state'); SH.st = st; } catch (e) { console.warn('Could not start empty shared data', e); }
    }
    if (st && st.version > 0) {
      LIC = st.me.licence || null;
      COID = st.company.id;
      window.cmBrand = st.company.brand || {};
      await shStart(st);
      showLicence();
    } else {
      SH.on = false;
      await loadAll();
    }
  }

  // ---- switch the page over to online mode ----
  window.save = () => (SH.on ? shSave() : onlineSave());
  window.loginPage = onlineLoginPage;
  window.doLogin = onlineLogin;
  window.logout = onlineLogout;
  const localGo = window.go;
  window.go = function (page) {
    if (SH.on) {
      if (page === 'super') return note('The software provider\'s console is a separate page: /apps/admin.html', 'bad');
    } else if (NOT_YET_PAGES[page]) return note(NOT_YET_PAGES[page] + ' is not available in the online version yet. It will be added in a later step.', 'bad');
    if (page === 'staff') { SF.list = null; SF.give = null; }
    // fresh surety documents for the Dashboard and Bid payable
    if (SH.on && (page === 'payable' || page === 'dash' || page === 'surety')) sdLoad().then(() => { if (ui.page === page && page !== 'surety') render(); });
    return localGo.apply(this, arguments);
  };
  // Staff logins are kept on the server in both online versions.
  window.pageStaff = pageStaffOnline;
  // The owner sees the "move the data" card on the dashboard until the company's data is on the server.
  const localDash = window.pageDash;
  window.pageDash = function () { return moveCard() + localDash.apply(this, arguments); };

  S = norm({});
  S.staff = [{ id: '_', active: true, user: '', name: '' }];
  ST.user = null;
  loadBrand();
  if (token) {
    startAll().then(render, (e) => signedOut(e.message === 'Please sign in again.' ? '' : e.message));
  } else {
    render();
  }
})();
