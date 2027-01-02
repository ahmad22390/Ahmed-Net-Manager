'use strict';
// جسر أزو نت: يخلي بيانات صاحب الشغل نفسها بـ Firebase (الأصلية + كل خدمات السيرفر) و Supabase (التجريبية)
// أي تغيير بجهة ينكتب بالثانية. هيچ التطبيقين والسيرفر يشتغلون على نفس البيانات لحد ما نحوّل كلشي.
// node bridge.js          ← يشتغل دائماً (خدمة)
// node bridge.js --login  ← إذا باسورد Supabase غير باسورد Firebase: تكتبه هنا بالكونسول (ما ينطبع)
const fs = require('fs'), path = require('path');
const DIR = process.env.BR_DIR || '/root/bridge', STATE = path.join(DIR, 'state.json'), SBAUTH = path.join(DIR, 'sb-session.json');
const cfg = JSON.parse(fs.readFileSync(process.env.AGENT_CFG || '/root/nano-agent/config.json', 'utf8'));
const FB = { apiKey: 'AIzaSyAfehiMROCjmBfHdM3BEyjUOl8yzpDkU9o', projectId: 'ahmed-f644f' };
const BASE = `projects/${FB.projectId}/databases/(default)/documents`, ROOT = 'https://firestore.googleapis.com/v1/' + BASE;
const SB = { url: 'https://iqyjuolgfrnwbuvakyqi.supabase.co', key: 'sb_publishable_wzL1OxkBNKV6JaNYcvYVBw_5M4fm_UW' };
const FB_EVERY = +process.env.BR_FB || 60000, SB_EVERY = +process.env.BR_SB || 10000; // فايربيس كل دقيقة (قراءة وحدة إذا ماكو تغيير)
const log = (...a) => console.log(new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Baghdad' }), ...a);
const get = (u, init = {}) => fetch(u, { signal: AbortSignal.timeout(60000), ...init });
const sleep = ms => new Promise(r => setTimeout(r, ms));
// بصمة ثابتة (ترتيب المفاتيح ما يأثر) حتى ما يرجع التغيير نفسه رايح جاي
const canon = v => Array.isArray(v) ? '[' + v.map(canon).join(',') + ']' : v && typeof v === 'object' ? '{' + Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}' : JSON.stringify(v ?? null);
const hash = (data, deleted) => require('crypto').createHash('sha1').update((deleted ? 'D' : '') + canon(data)).digest('base64').slice(0, 16);

// ---------- Firebase (نفس حساب قارئ النانو) ----------
let fs_ = null, TP = '';
async function fbTok() {
  if (fs_ && fs_.exp - 120000 > Date.now()) return fs_.token;
  const r = await get(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${FB.apiKey}`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: cfg.email, password: cfg.password, returnSecureToken: true }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('دخول Firebase: ' + (j.error?.message || r.status));
  fs_ = { token: j.idToken, uid: j.localId, exp: Date.now() + (+j.expiresIn || 3600) * 1000 };
  return fs_.token;
}
const fbH = async () => ({ Authorization: 'Bearer ' + await fbTok(), 'Content-Type': 'application/json' });
async function fbTenant() {
  if (TP) return TP;
  await fbTok();
  const r = await get(`${ROOT}/invites/${encodeURIComponent(cfg.email.toLowerCase())}`, { headers: await fbH() });
  const j = r.ok ? await r.json() : null;
  return (TP = 'tenants/' + (j?.fields?.tenant?.stringValue || fs_.uid));
}
const fbRow = d => { const f = d.fields || {}; let data = {}; try { data = JSON.parse(f.data?.stringValue || '{}'); } catch {}
  return { coll: f.collection?.stringValue, id: f.id?.stringValue, data, deleted: !!f.deleted?.booleanValue, at: f.updated_at?.timestampValue || d.updateTime }; };
async function fbQuery(since) {
  const out = [];
  for (let after = since; ;) {
    const q = { from: [{ collectionId: 'docs' }], orderBy: [{ field: { fieldPath: 'updated_at' }, direction: 'ASCENDING' }], limit: 500,
      ...(after && { where: { fieldFilter: { field: { fieldPath: 'updated_at' }, op: 'GREATER_THAN', value: { timestampValue: after } } } }) };
    const r = await get(`${ROOT}/${await fbTenant()}:runQuery`, { method: 'POST', headers: await fbH(), body: JSON.stringify({ structuredQuery: q }) });
    const j = await r.json().catch(() => null);
    if (!r.ok || !Array.isArray(j)) throw new Error('قراءة Firebase: ' + (j?.error?.message || j?.[0]?.error?.message || r.status));
    const rows = j.filter(x => x.document).map(x => fbRow(x.document)).filter(x => x.coll && x.id);
    out.push(...rows);
    if (rows.length < 500) return out;
    after = rows[rows.length - 1].at;
  }
}
async function fbWrite(rows) {
  const t = await fbTenant();
  for (let i = 0; i < rows.length; i += 400) {
    const writes = rows.slice(i, i + 400).map(x => ({
      update: { name: `${BASE}/${t}/docs/${(x.coll + '__' + x.id).replace(/\//g, '_')}`, fields: {
        collection: { stringValue: x.coll }, id: { stringValue: x.id }, data: { stringValue: JSON.stringify(x.data ?? {}) }, deleted: { booleanValue: !!x.deleted } } },
      updateTransforms: [{ fieldPath: 'updated_at', setToServerValue: 'REQUEST_TIME' }] }));
    const r = await get(`https://firestore.googleapis.com/v1/${BASE}:commit`, { method: 'POST', headers: await fbH(), body: JSON.stringify({ writes }) });
    if (!r.ok) throw new Error('كتابة Firebase: ' + ((await r.json().catch(() => null))?.error?.message || r.status));
  }
}

// ---------- Supabase (نفس الحساب بالتجريبية) ----------
let ss = (() => { try { return JSON.parse(fs.readFileSync(SBAUTH, 'utf8')); } catch { return null; } })();
const sbH = (t, more = {}) => ({ apikey: SB.key, Authorization: 'Bearer ' + (t || SB.key), 'Content-Type': 'application/json', ...more });
async function sbAuth(body, grant) {
  const r = await get(`${SB.url}/auth/v1/token?grant_type=${grant}`, { method: 'POST', headers: sbH(), body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) return j.error_code || j.msg || j.error_description || String(r.status);
  ss = { token: j.access_token, refresh: j.refresh_token, uid: j.user.id, exp: Date.now() + (+j.expires_in || 3600) * 1000 };
  fs.writeFileSync(SBAUTH, JSON.stringify(ss), { mode: 0o600 }); return '';
}
async function sbTok() {
  if (ss && ss.exp - 120000 > Date.now()) return ss.token;
  if (ss?.refresh && !await sbAuth({ refresh_token: ss.refresh }, 'refresh_token')) return ss.token;
  const e = await sbAuth({ email: cfg.email, password: cfg.password }, 'password');
  if (e) throw new Error('دخول Supabase (' + e + '). إذا باسوردك بالتجريبية غير، شغّل: node /root/bridge/bridge.js --login');
  return ss.token;
}
async function sbQuery(since) {
  const out = []; await sbTok();
  for (let after = since || '1970-01-01T00:00:00Z'; ;) {
    const r = await get(`${SB.url}/rest/v1/docs?select=id,coll,data,deleted,updated_at&tenant=eq.${ss.uid}&updated_at=gt.${encodeURIComponent(after)}&order=updated_at.asc&limit=1000`, { headers: sbH(await sbTok()) });
    if (!r.ok) throw new Error('قراءة Supabase: ' + r.status + ' ' + (await r.text()).slice(0, 120));
    const j = await r.json();
    out.push(...j.map(x => ({ coll: x.coll, id: x.id.slice(x.coll.length + 1), data: x.data, deleted: x.deleted, at: x.updated_at })));
    if (j.length < 1000) return out;
    after = j[j.length - 1].updated_at;
  }
}
async function sbWrite(rows) {
  await sbTok();
  for (let i = 0; i < rows.length; i += 500) {
    const body = rows.slice(i, i + 500).map(x => ({ tenant: ss.uid, id: x.coll + '/' + x.id, coll: x.coll, data: x.data ?? {}, deleted: !!x.deleted }));
    const r = await get(`${SB.url}/rest/v1/docs`, { method: 'POST', headers: sbH(await sbTok(), { Prefer: 'resolution=merge-duplicates,return=minimal' }), body: JSON.stringify(body) });
    if (!r.ok) throw new Error('كتابة Supabase: ' + r.status + ' ' + (await r.text()).slice(0, 120));
  }
}

// ---------- الحالة: آخر وقت شفناه بكل جهة + بصمة كل سجل ----------
let st = (() => { try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return null; } })();
const save = () => { fs.writeFileSync(STATE + '.tmp', JSON.stringify(st)); fs.renameSync(STATE + '.tmp', STATE); };
const key = x => x.coll + '/' + x.id;
const ms = t => Date.parse(t) || 0;

// أول مرة: نقارن الجهتين كامل، والأحدث يغلب
async function first() {
  log('أول تشغيل: نقارن Firebase و Supabase كامل…');
  // Supabase أول (مجاني): إذا الدخول فشل ما نصرف قراءات Firebase على الفاضي
  const b = await sbQuery(''), a = await fbQuery('');
  const A = new Map(a.map(x => [key(x), x])), B = new Map(b.map(x => [key(x), x]));
  const toSb = [], toFb = [], known = {};
  for (const k of new Set([...A.keys(), ...B.keys()])) {
    const x = A.get(k), y = B.get(k);
    if (x && y && hash(x.data, x.deleted) === hash(y.data, y.deleted)) { known[k] = hash(x.data, x.deleted); continue; }
    const win = !y || (x && ms(x.at) >= ms(y.at)) ? x : y;
    (win === x ? toSb : toFb).push(win); known[k] = hash(win.data, win.deleted);
  }
  await sbWrite(toSb); await fbWrite(toFb);
  st = { known, fb: a.reduce((m, x) => x.at > m ? x.at : m, ''), sb: b.reduce((m, x) => x.at > m ? x.at : m, ''), at: Date.now() };
  save();
  log(`✓ الجسر جاهز: Firebase ${a.length} · Supabase ${b.length} · انكتب لـ Supabase ${toSb.length} · لـ Firebase ${toFb.length}`);
}
// بعدها: بس الي تغيّر
async function pass(side) {
  const rows = side === 'fb' ? await fbQuery(st.fb) : await sbQuery(st.sb);
  if (!rows.length) return 0;
  const todo = [];
  for (const x of rows) { const h = hash(x.data, x.deleted), k = key(x); if (st.known[k] !== h) { st.known[k] = h; todo.push(x); } }
  if (todo.length) await (side === 'fb' ? sbWrite(todo) : fbWrite(todo));
  st[side] = rows[rows.length - 1].at; save();
  if (todo.length) log(side === 'fb' ? '→ Supabase' : '→ Firebase', todo.length, [...new Set(todo.map(x => x.coll))].join('،'));
  return todo.length;
}

async function login() {
  const rl = require('readline').createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  rl._writeToOutput = s => { if (!rl.hidden) process.stdout.write(s); };
  const pw = await new Promise(res => { rl.question(`باسورد ${cfg.email} بالتجريبية (ما ينطبع): `, v => { rl.close(); console.log(''); res(v); }); rl.hidden = true; });
  const e = await sbAuth({ email: cfg.email, password: pw }, 'password');
  console.log(e ? '✗ ما دخل: ' + e : '✓ دخل. الجسر يستعمل هذا الدخول بعد (الباسورد نفسه ما انحفظ)');
  process.exit(e ? 1 : 0);
}

async function main() {
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
  if (process.argv.includes('--login')) return login();
  log('جسر أزو نت (Firebase ⇄ Supabase) — Firebase كل', FB_EVERY / 1000, 'ثانية، Supabase كل', SB_EVERY / 1000);
  for (let wait = 60000; ; wait = Math.min(wait * 2, 3600e3)) { try { if (!st) await first(); break; } catch (e) { log('✗', e.message); await sleep(wait); } }
  let fbAt = 0;
  for (;;) {
    try { await pass('sb'); } catch (e) { log('✗ Supabase:', e.message); }
    if (Date.now() - fbAt >= FB_EVERY) { fbAt = Date.now(); try { await pass('fb'); } catch (e) { log('✗ Firebase:', e.message); } }
    await sleep(SB_EVERY);
  }
}
if (require.main === module) main();
module.exports = { canon, hash, main };
