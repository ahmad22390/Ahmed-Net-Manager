'use strict';
// بوابة أزو نت: خدمات السيرفر تحچي ويا «Firebase» على 127.0.0.1، والبوابة تخدم بيانات صاحب الشغل من Supabase
// وأي شي ثاني (الوكلاء، الحسابات، البطاقات، الأسرار...) يروح لـ Firebase الحقيقي مثل ما هو.
// هيچ الخدمات ما تتغيّر، وبياناتك ما تصرف حصة Firebase.
const http = require('http'), fs = require('fs');
const PORT = +process.env.GATE_PORT || 8790;
const cfg = JSON.parse(fs.readFileSync(process.env.AGENT_CFG || '/root/nano-agent/config.json', 'utf8'));
const FB = { apiKey: 'AIzaSyAfehiMROCjmBfHdM3BEyjUOl8yzpDkU9o', projectId: 'ahmed-f644f' };
const UP = process.env.GATE_UP || 'https://firestore.googleapis.com';
const DOCS = `/v1/projects/${FB.projectId}/databases/(default)/documents`, NAMEBASE = `projects/${FB.projectId}/databases/(default)/documents`;
const SB = { url: process.env.GATE_SB || 'https://iqyjuolgfrnwbuvakyqi.supabase.co', key: 'sb_publishable_wzL1OxkBNKV6JaNYcvYVBw_5M4fm_UW' };
const log = (...a) => console.log(new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Baghdad' }), ...a);
const get = (u, init = {}) => fetch(u, { signal: AbortSignal.timeout(60000), ...init });

// ---------- مين صاحب الشغل (نفس طريقة التطبيق) ----------
let TP = '';
async function owner() {
  if (TP) return TP;
  const r = await get(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${FB.apiKey}`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: cfg.email, password: cfg.password, returnSecureToken: true }) });
  const j = await r.json(); if (!j.idToken) throw new Error('دخول Firebase: ' + (j.error?.message || r.status));
  const inv = await get(`${UP}${DOCS}/invites/${encodeURIComponent(cfg.email.toLowerCase())}`, { headers: { Authorization: 'Bearer ' + j.idToken } });
  const t = inv.ok ? (await inv.json()).fields?.tenant?.stringValue : '';
  return (TP = 'tenants/' + (t || j.localId));
}

// ---------- Supabase ----------
let ss = null;
const sbH = (t, more = {}) => ({ apikey: SB.key, Authorization: 'Bearer ' + t, 'Content-Type': 'application/json', ...more });
async function sbTok() {
  if (ss && ss.exp - 120000 > Date.now()) return ss.token;
  for (const body of [ss?.refresh && { grant: 'refresh_token', b: { refresh_token: ss.refresh } }, { grant: 'password', b: { email: cfg.email, password: cfg.password } }].filter(Boolean)) {
    const r = await get(`${SB.url}/auth/v1/token?grant_type=${body.grant}`, { method: 'POST', headers: { apikey: SB.key, 'Content-Type': 'application/json' }, body: JSON.stringify(body.b) });
    const j = await r.json().catch(() => ({}));
    if (j.access_token) { ss = { token: j.access_token, refresh: j.refresh_token, uid: j.user.id, exp: Date.now() + (+j.expires_in || 3600) * 1000 }; return ss.token; }
  }
  throw new Error('دخول Supabase فشل (باسورد التجريبية لازم نفس باسورد التطبيق)');
}
const rest = async (q, init = {}) => {
  const r = await get(`${SB.url}/rest/v1/${q}`, { ...init, headers: sbH(await sbTok(), init.headers) });
  if (!r.ok) throw new Error('Supabase ' + r.status + ' ' + (await r.text()).slice(0, 150));
  return init.method && init.method !== 'GET' ? null : r.json();
};

// ---------- تحويل سجل ⇄ مستند فايربيس ----------
const iso = t => String(t).replace(' ', 'T').replace(/\+00(:00)?$/, 'Z');
const docName = (coll, id) => `${NAMEBASE}/${TP}/docs/${(coll + '__' + id).replace(/\//g, '_')}`;
const toDoc = x => { const at = iso(x.updated_at), k = x.id.indexOf('/'), id = x.id.slice(k + 1);
  return { name: docName(x.id.slice(0, k), id), fields: { collection: { stringValue: x.coll }, id: { stringValue: id }, data: { stringValue: JSON.stringify(x.data ?? {}) },
    deleted: { booleanValue: !!x.deleted }, updated_at: { timestampValue: at } }, createTime: at, updateTime: at }; };
const val = v => v == null ? null : 'stringValue' in v ? v.stringValue : 'booleanValue' in v ? v.booleanValue : 'timestampValue' in v ? v.timestampValue
  : 'integerValue' in v ? +v.integerValue : 'doubleValue' in v ? v.doubleValue : 'arrayValue' in v ? (v.arrayValue.values || []).map(val) : 'nullValue' in v ? null : undefined;
// اسم المستند subs__123 → subs/123
const split = name => { const n = name.split('/docs/')[1] || name, i = n.indexOf('__'); return i < 0 ? null : [n.slice(0, i), n.slice(i + 2)]; };
const mine = name => TP && (name.startsWith(NAMEBASE + '/' + TP + '/docs/') || name.startsWith(DOCS.slice(1) + '/' + TP + '/docs/'));
const SEL = 'select=id,coll,data,deleted,updated_at';
const q = s => '"' + String(s).replace(/"/g, '\\"') + '"';

async function getRows(pairs) { // [[coll,id]] → Map
  const out = new Map();
  for (let i = 0; i < pairs.length; i += 80) {
    const ids = pairs.slice(i, i + 80).map(([c, id]) => q(c + '/' + id)).join(',');
    for (const x of await rest(`docs?${SEL}&tenant=eq.${ss.uid}&id=in.(${encodeURIComponent(ids)})`)) out.set(x.id, x);
  }
  return out;
}

// where فايربيس → فلتر Supabase
function filt(w, out) {
  if (!w) return;
  if (w.compositeFilter) { if (w.compositeFilter.op !== 'AND') throw new Error('OR مو مدعوم'); for (const f of w.compositeFilter.filters) filt(f, out); return; }
  const f = w.fieldFilter; if (!f) throw new Error('فلتر مو مدعوم');
  const p = f.field.fieldPath, v = val(f.value), OPS = { EQUAL: 'eq', GREATER_THAN: 'gt', GREATER_THAN_OR_EQUAL: 'gte', LESS_THAN: 'lt', LESS_THAN_OR_EQUAL: 'lte', NOT_EQUAL: 'neq' };
  if (p === 'collection') out.push(f.op === 'IN' ? `coll=in.(${encodeURIComponent(v.map(q).join(','))})` : `coll=${OPS[f.op]}.${encodeURIComponent(v)}`);
  else if (p === 'updated_at') out.push(`updated_at=${OPS[f.op]}.${encodeURIComponent(v)}`);
  else if (p === 'deleted') out.push(`deleted=${f.op === 'EQUAL' ? 'is' : 'not.is'}.${!!v}`);
  else if (p === 'id' && f.op === 'EQUAL') out.push(`id=like.${encodeURIComponent('*/' + v)}`);
  else throw new Error('حقل مو مدعوم: ' + p);
}
async function runQuery(sq) {
  if ((sq.from || []).some(x => x.collectionId !== 'docs' || x.allDescendants)) throw new Error('مجموعة مو مدعومة');
  const w = []; filt(sq.where, w);
  const ob = (sq.orderBy || []).map(o => (o.field.fieldPath === '__name__' ? 'id' : o.field.fieldPath === 'updated_at' ? 'updated_at' : null) + '.' + (o.direction === 'DESCENDING' ? 'desc' : 'asc'));
  if (ob.some(o => o.startsWith('null'))) throw new Error('ترتيب مو مدعوم');
  const lim = +sq.limit || Infinity, rows = [];
  for (let off = +sq.offset || 0; rows.length < lim;) {
    const n = Math.min(1000, lim - rows.length);
    const j = await rest(`docs?${SEL}&tenant=eq.${ss.uid}${w.map(x => '&' + x).join('')}&order=${(ob.length ? ob : ['updated_at.asc']).join(',')},id.asc&limit=${n}&offset=${off}`);
    rows.push(...j); off += j.length; if (j.length < n) break;
  }
  const now = new Date().toISOString();
  return rows.length ? rows.map(x => ({ document: toDoc(x), readTime: now })) : [{ readTime: now }];
}

// كتابات: update (ويا updateMask) / delete
async function writeMine(ws) {
  const need = ws.filter(w => w.update && w.updateMask).map(w => split(w.update.name)), cur = need.length ? await getRows(need) : new Map();
  const up = [], del = [];
  for (const w of ws) {
    // مسح = علامة deleted (مثل التطبيق) حتى التطبيقات تعرف إنه انمسح
    if (w.delete) { const [c, id] = split(w.delete); up.push({ tenant: ss.uid, id: c + '/' + id, coll: c, data: {}, deleted: true }); continue; }
    const [c0, id0] = split(w.update.name), f = w.update.fields || {}, mask = w.updateMask?.fieldPaths;
    const old = cur.get(c0 + '/' + id0), has = k => !mask || mask.includes(k);
    const data = has('data') && f.data ? (() => { try { return JSON.parse(val(f.data)); } catch { return {}; } })() : old?.data ?? {};
    // اسم المستند (reboots__x) هو المفتاح، وحقل collection (rebootq) هو الي ينبحث بي
    const coll = has('collection') && f.collection ? val(f.collection) : old?.coll || c0;
    up.push({ tenant: ss.uid, id: c0 + '/' + id0, coll, data, deleted: has('deleted') && f.deleted ? !!val(f.deleted) : !!old?.deleted });
  }
  // نفس السجل أكثر من مرة بنفس الطلب: الأخير يغلب
  const last = [...new Map(up.map(x => [x.id, x])).values()];
  for (let i = 0; i < last.length; i += 500) await rest('docs', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(last.slice(i, i + 500)) });
  for (let i = 0; i < del.length; i += 80) await rest(`docs?tenant=eq.${ss.uid}&id=in.(${encodeURIComponent(del.slice(i, i + 80).map(q).join(','))})`, { method: 'DELETE' });
}

// ---------- الطلب ----------
async function pass(req, body, path) {
  const h = { 'Content-Type': req.headers['content-type'] || 'application/json' }; if (req.headers.authorization) h.Authorization = req.headers.authorization;
  const r = await get(UP + path, { method: req.method, headers: h, ...(body.length && req.method !== 'GET' && { body }) });
  return { status: r.status, text: await r.text() };
}
async function handle(req, body) {
  await owner(); await sbTok();
  const u = new URL(req.url, 'http://x'), path = u.pathname, json = () => JSON.parse(body.toString() || '{}');
  // الخدمات تسأل: منو صاحب الشغل الي بياناته بالجديد؟
  if (path === '/azo/owner') return { json: { tp: TP } };
  const own = DOCS + '/' + TP;
  // استعلام على مستندات صاحب الشغل
  if (req.method === 'POST' && path === own + ':runQuery') { const b = json(); if (b.structuredQuery?.from?.[0]?.collectionId === 'docs') return { json: await runQuery(b.structuredQuery) }; }
  // مستند واحد
  if (path.startsWith(own + '/docs/') && (req.method === 'GET' || req.method === 'PATCH')) {
    const name = decodeURIComponent(path.slice(1)), [c, id] = split(name) || [];
    if (c) {
      if (req.method === 'GET') { const x = (await getRows([[c, id]])).get(c + '/' + id); return x ? { json: toDoc(x) } : { status: 404, json: { error: { code: 404, message: 'Document not found', status: 'NOT_FOUND' } } }; }
      const b = json(), mask = u.searchParams.getAll('updateMask.fieldPaths');
      await writeMine([{ update: { name, fields: b.fields }, ...(mask.length && { updateMask: { fieldPaths: mask } }) }]);
      const x = (await getRows([[c, id]])).get(c + '/' + id); return { json: x ? toDoc(x) : {} };
    }
  }
  // باسوردات صاحب الشغل: من جدول secrets بالجديد (إذا ما موجودة بعد، من Firebase)
  if (req.method === 'GET' && path === own + '/secrets/main') {
    const j = await rest(`secrets?select=data,updated_at&tenant=eq.${ss.uid}`);
    if (j[0]?.data) return { json: { name: `${NAMEBASE}/${TP}/secrets/main`, fields: { data: { stringValue: JSON.stringify(j[0].data) } }, updateTime: iso(j[0].updated_at) } };
  }
  // قائمة مستنداته
  if (req.method === 'GET' && path === own + '/docs') {
    const size = Math.min(+u.searchParams.get('pageSize') || 300, 1000), off = +(u.searchParams.get('pageToken') || 0);
    const j = await rest(`docs?${SEL}&tenant=eq.${ss.uid}&order=id.asc&limit=${size}&offset=${off}`);
    return { json: { documents: j.map(toDoc), ...(j.length === size && { nextPageToken: String(off + size) }) } };
  }
  if (req.method === 'POST' && path === DOCS + ':commit') {
    const b = json(), all = b.writes || [];
    // استهلاك بوابة المشترك (cards/K): بطاقات صاحب الشغل صارت بالجديد
    const cw = all.filter(w => w.update && /\/documents\/cards\/[^/]+$/.test(w.update.name));
    let myCards = new Set();
    if (cw.length) { const ks = cw.map(w => w.update.name.split('/cards/')[1]);
      for (let i = 0; i < ks.length; i += 80) for (const x of await rest(`cards?select=key&key=in.(${encodeURIComponent(ks.slice(i, i + 80).map(q).join(','))})`)) myCards.add(x.key); }
    for (const w of cw) { const k = w.update.name.split('/cards/')[1]; if (!myCards.has(k)) continue;
      const u = Object.fromEntries(Object.entries(w.update.fields || {}).map(([x, v]) => [x, val(v)]));
      await rest(`cards?key=eq.${encodeURIComponent(k)}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ u }) }); }
    const ws = all.filter(w => !(w.update && myCards.has(w.update.name.split('/cards/')[1]))), isMine = w => mine(w.update?.name || w.delete || '');
    if (!ws.length) { const now = new Date().toISOString(); return { json: { writeResults: all.map(() => ({ updateTime: now })), commitTime: now } }; }
    const a = ws.filter(isMine), rest_ = ws.filter(w => !isMine(w));
    const now = new Date().toISOString();
    let other = { writeResults: [] };
    if (rest_.length) { const r = await pass(req, Buffer.from(JSON.stringify({ ...b, writes: rest_ })), path); if (r.status >= 300) return { status: r.status, text: r.text }; other = JSON.parse(r.text); }
    if (a.length) await writeMine(a);
    let k = 0; const res = ws.map(w => isMine(w) ? { updateTime: now } : other.writeResults?.[k++] || { updateTime: now });
    return { json: { writeResults: res, commitTime: other.commitTime || now } };
  }
  if (req.method === 'POST' && path === DOCS + ':batchGet') {
    const b = json(), names = b.documents || [], my = names.filter(mine), rest_ = names.filter(n => !mine(n));
    const rows = my.length ? await getRows(my.map(split)) : new Map(), now = new Date().toISOString();
    let other = [];
    if (rest_.length) { const r = await pass(req, Buffer.from(JSON.stringify({ ...b, documents: rest_ })), path); if (r.status >= 300) return { status: r.status, text: r.text }; other = JSON.parse(r.text); }
    const om = new Map(other.map(x => [x.found?.name || x.missing, x]));
    return { json: names.map(n => { if (!mine(n)) return om.get(n) || { missing: n, readTime: now }; const [c, id] = split(n), x = rows.get(c + '/' + id); return x ? { found: toDoc(x), readTime: now } : { missing: n, readTime: now }; }) };
  }
  // أي شي ثاني: Firebase الحقيقي
  return pass(req, body, req.url);
}

let served = 0, passed = 0, errs = 0;
const server = http.createServer((req, res) => {
  const chunks = []; req.on('data', c => chunks.push(c));
  req.on('end', async () => {
    let out;
    try { out = await handle(req, Buffer.concat(chunks)); }
    catch (e) { errs++; log('✗', req.method, req.url.split('?')[0].replace(DOCS, ''), e.message); out = { status: 500, json: { error: { code: 500, message: 'gate: ' + e.message, status: 'INTERNAL' } } }; }
    if (out.text !== undefined) passed++; else served++;
    res.writeHead(out.status || 200, { 'Content-Type': 'application/json' });
    res.end(out.text !== undefined ? out.text : JSON.stringify(out.json));
  });
});
if (require.main === module) {
  server.listen(PORT, '127.0.0.1', () => log('بوابة أزو نت على 127.0.0.1:' + PORT + ' — بياناتك من Supabase'));
  setInterval(() => { if (served || passed || errs) log(`آخر ساعة: ${served} من Supabase · ${passed} لـ Firebase · ${errs} خطأ`); served = passed = errs = 0; }, 3600e3);
}
module.exports = { server, runQuery, filt, split, toDoc };
