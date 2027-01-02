'use strict';
process.env.TZ = process.env.TZ || 'Asia/Baghdad'; // نفس توقيت التطبيق حتى تطابق تواريخ الانتهاء
// مزامنة ساس على السيرفر: كل 5 دقائق يجيب المشتركين من لوحات ساس ويحدّثهم بقاعدة أزو نت
const fs = require('fs'), path = require('path');
const APP = { apiKey: 'AIzaSyAfehiMROCjmBfHdM3BEyjUOl8yzpDkU9o', projectId: 'ahmed-f644f' };
const ROOT = (process.env.FB_DB || 'https://firestore.googleapis.com') + `/v1/projects/${APP.projectId}/databases/(default)/documents`;
const APP_URL = 'https://raw.githubusercontent.com/ahmad22390/Ahmed-Net-Manager/main/index.html';
const EVERY = 2 * 60000; // كل دقيقتين حتى حالة الاتصال و IP الجلسة تبين بسرعة (الكتابة بس للي تغيّر)
const cfg = JSON.parse(fs.readFileSync(process.env.AGENT_CFG || '/root/nano-agent/config.json', 'utf8'));
const SECRETS = path.join(__dirname, 'sas-secrets.json');
const CACHE = path.join(__dirname, 'app-cache.html');
const log = (...a) => console.log(new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Baghdad' }), ...a);
const get = (u, init = {}) => fetch(u, { signal: AbortSignal.timeout(60000), ...init });
const within = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('المزامنة طولت أكثر من اللازم')), ms))]);
const readSecrets = () => { try { return JSON.parse(fs.readFileSync(SECRETS, 'utf8')); } catch { return {}; } };

// نفس كود التطبيق (Logic و Sas) ينسحب من index.html حتى تبقى المزامنة مطابقة للتطبيق
let Logic, Sas, codeAt = 0;
async function loadCode() {
  if (Logic && Date.now() - codeAt < 6 * 3600e3) return;
  let html;
  try { const r = await get(APP_URL); if (!r.ok) throw 0; html = await r.text(); fs.writeFileSync(CACHE, html); }
  catch { html = fs.readFileSync(CACHE, 'utf8'); }
  const block = mark => { const s = html.split('<script>').find(x => x.includes(mark)); if (!s) throw new Error('ما لكيت كود ' + mark); return s.split('</script>')[0]; };
  const load = code => { const m = { exports: {} }; new Function('module', 'require', code)(m, require); return m.exports; };
  Logic = load(block('g.Logic = api')); Sas = load(block('g.Sas = api')); codeAt = Date.now();
}

// ---------- Firebase (نفس حساب قارئ النانو) ----------
let ses = null, TP = '';
async function token() {
  if (ses && ses.exp - 120000 > Date.now()) return ses.token;
  const r = await get(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${APP.apiKey}`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: cfg.email, password: cfg.password, returnSecureToken: true }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('Firebase: ' + (j.error?.message || r.status));
  ses = { token: j.idToken, uid: j.localId, exp: Date.now() + (+j.expiresIn || 3600) * 1000 };
  return ses.token;
}
const auth = async () => ({ Authorization: 'Bearer ' + await token(), 'Content-Type': 'application/json' });
// مساحة البيانات: نفس ما يسوي التطبيق (الموظف يدخل على مساحة صاحب الشغل)
async function tenant() {
  if (TP) return TP;
  await token();
  const r = await get(`${ROOT}/invites/${encodeURIComponent(cfg.email.toLowerCase())}`, { headers: await auth() });
  const j = r.ok ? await r.json() : null;
  return (TP = 'tenants/' + (j?.fields?.tenant?.stringValue || ses.uid));
}
async function readCollection(name) {
  const r = await get(`${ROOT}/${await tenant()}:runQuery`, { method: 'POST', headers: await auth(), body: JSON.stringify({ structuredQuery: {
    from: [{ collectionId: 'docs' }], where: { fieldFilter: { field: { fieldPath: 'collection' }, op: 'EQUAL', value: { stringValue: name } } } } }) });
  const res = await r.json().catch(() => null);
  if (!r.ok || !Array.isArray(res)) throw new Error('Firebase قراءة: ' + (res?.error?.message || r.status));
  return res.filter(x => x.document && !x.document.fields?.deleted?.booleanValue)
    .map(x => { try { return JSON.parse(x.document.fields.data.stringValue); } catch { return null; } }).filter(Boolean);
}
async function writeDocs(col, items) {
  const t = await tenant();
  for (let i = 0; i < items.length; i += 400) {
    const writes = items.slice(i, i + 400).map(it => ({
      update: { name: `projects/${APP.projectId}/databases/(default)/documents/${t}/docs/${(col + '__' + it.id).replace(/\//g, '_')}`, fields: {
        collection: { stringValue: col }, id: { stringValue: it.id }, data: { stringValue: JSON.stringify(it) }, deleted: { booleanValue: false } } },
      updateTransforms: [{ fieldPath: 'updated_at', setToServerValue: 'REQUEST_TIME' }] }));
    const r = await get(`${ROOT}:commit`, { method: 'POST', headers: await auth(), body: JSON.stringify({ writes }) });
    if (!r.ok) throw new Error('Firebase حفظ: ' + r.status);
  }
}

const sasPanels = async () => (await readCollection('panels')).filter(p => p.type === 'sas' && p.enabled !== false && p.url && p.user);
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

// دورة وحدة: يجيب من كل لوحة، يدمج بنفس طريقة التطبيق، ويحفظ المشتركين اللي تغيّروا بس
// نسخة المشتركين تبقى بالذاكرة: ما نقرا من القاعدة إلا المشترك اللي تغيّر بساس، وقراءة كاملة مرة بالساعة
const FULL = 6 * 3600e3, STAMP = 14 * 60000;
let cache = null, cacheAt = 0;
async function readSubs(ids) { // null إذا واحد منهم انحذف
  const t = await tenant(), base = `projects/${APP.projectId}/databases/(default)/documents/${t}/docs/`, out = new Map();
  for (let i = 0; i < ids.length; i += 100) {
    const r = await get(`${ROOT}:batchGet`, { method: 'POST', headers: await auth(), body: JSON.stringify({ documents: ids.slice(i, i + 100).map(id => base + ('subs__' + id).replace(/\//g, '_')) }) });
    const res = await r.json().catch(() => null);
    if (!r.ok || !Array.isArray(res)) throw new Error('Firebase قراءة: ' + (res?.error?.message || r.status));
    for (const x of res) {
      if (x.missing || x.found?.fields?.deleted?.booleanValue) return null;
      if (x.found) { const s = JSON.parse(x.found.fields.data.stringValue); out.set(s.id, s); }
    }
  }
  return ids.every(id => out.has(id)) ? out : null;
}
// لوحة إيرثلنك: الحساب محفوظ على السيرفر بس (/root/earthlink-panel.json)، واللوحة تنضاف للتطبيق وحدها أول مرة
const EL_CFG = process.env.EL_CFG || '/root/earthlink-panel.json';
async function earthlinkPanels() {
  let c = null; try { c = JSON.parse(fs.readFileSync(EL_CFG, 'utf8')); if (!c.user || !c.password) c = null; } catch {}
  const all = (await readCollection('panels')).filter(x => x.type === 'earthlink');
  if (!all.length && c) { const p = { id: 'earthlink', name: 'إيرثلنك', type: 'earthlink', url: 'https://admin.earthlink.iq', user: c.user, useDebt: false, enabled: true, lastSync: null, via: 'server' }; await writeDocs('panels', [p]); all.push(p); log('انضافت لوحة إيرثلنك للتطبيق'); }
  const { credsOf } = require('./agents');
  return all.filter(p => p.enabled !== false).map(p => { try { return { p, c: credsOf(p, c) }; } catch (e) { log('✗', p.name, '— الباسورد ما ينفتح'); return null; } }).filter(x => x && x.c);
}
let agentsAt = 0;
// التحميل والرفع لبوابة المشترك: بصفحته (cards) مرة بالساعة لكل متصل، مو ويه المشترك نفسه حتى ما تنكتب القاعدة كل دقيقتين
const usage = new Map(), useAt = new Map();
async function cardUsage(subs) {
  const writes = [];
  for (const s of subs) {
    const u = s.card && s.card.length >= 20 && usage.get(String(s.username || '').toLowerCase());
    if (!u || Date.now() - (useAt.get(s.card) || 0) < 3600e3) continue;
    useAt.set(s.card, Date.now());
    writes.push({ update: { name: `projects/${APP.projectId}/databases/(default)/documents/cards/${s.card}`, fields: { dl: { integerValue: String(Math.round(u.dl)) }, ul: { integerValue: String(Math.round(u.ul)) }, uat: { integerValue: String(Date.now()) } } },
      updateMask: { fieldPaths: ['dl', 'ul', 'uat'] }, currentDocument: { exists: true } });
  }
  for (let i = 0; i < writes.length; i += 300) {
    const r = await get(`${ROOT}:commit`, { method: 'POST', headers: await auth(), body: JSON.stringify({ writes: writes.slice(i, i + 300) }) });
    if (!r.ok) { log('✗ استهلاك البوابة —', r.status); break; }
  }
}
async function syncOnce() {
  usage.clear();
  await loadCode();
  const secrets = readSecrets(), panels = await sasPanels(), els = await earthlinkPanels().catch(e => { log('✗ إيرثلنك —', e.message); return []; });
  // إيرثلنك للوكلاء (مساحاتهم) — ما يوقف مزامنة صاحب التطبيق إذا فشل
  // إيرثلنك الوكلاء كل 10 دقايق بس (مو ويه كل مزامنة) حتى ما تنصرف قراءات Firebase
  if (Date.now() - agentsAt > 10 * 60000) { agentsAt = Date.now(); await require('./agents').syncAgents({ auth, ownUid: (await tenant()).split('/')[1], Logic, newId, log }).catch(e => log('✗ وكلاء إيرثلنك —', e.message)); }
  if (!panels.length && !els.length) return log('ماكو لوحة ساس مربوطة بالتطبيق');
  const got = [];
  for (const el of els) {
    try {
      const EL = require('./earthlink');
      got.push({ p: el.p, rows: (await EL.fetchUsers(el.c)).map(Logic.normalize).map(r => ({ ...r, panel: el.p.name })) });
    } catch (e) { log('✗', el.p.name, '—', e.message); }
  }
  for (const p of panels) {
    const sec = secrets[p.id];
    if (!sec?.password) { log('✗', p.name, '— ماكو باسورد. شغّل: azo-sas-setup'); continue; }
    try {
      const raw = await Sas.fetchUsers({ url: p.url, user: p.user, password: sec.password, aesKey: sec.aesKey });
      if (raw.usage) for (const [k, v] of raw.usage) usage.set(k, v);
      got.push({ p, rows: raw.map(Logic.normalize).map(r => ({ ...r, panel: p.name })) });
    } catch (e) { log('✗', p.name, '—', e.message); }
  }
  if (!got.length) return;
  const apply = base => {
    const before = new Map(base.map(s => [s.id, JSON.stringify(s)])), info = []; let subs = base, added = 0;
    for (const { p, rows } of got) { const r = Logic.merge(subs, rows, { useDebt: !!p.useDebt, newId, panel: p.name }); subs = r.list; added += r.added.length; info.push([p.name, rows.length, r.added.length, r.updated]); }
    return { subs, added, info, changed: subs.filter(s => before.get(s.id) !== JSON.stringify(s)) };
  };
  const full = async () => { const base = await readCollection('subs'); cacheAt = Date.now(); return apply(base); };
  let res;
  if (!cache || Date.now() - cacheAt > FULL) res = await full();
  else {
    res = apply(cache);
    // مشترك جديد أو محذوف، أو تغيّر أغلبهم: قراءة كاملة حتى ما يتكرر أحد ولا يرجع محذوف
    if (res.added || res.changed.length > cache.length / 2) res = await full();
    else if (res.changed.length) {
      const fresh = await readSubs(res.changed.map(s => s.id));
      res = fresh ? apply(cache.map(s => fresh.get(s.id) || s)) : await full();
    }
  }
  cache = null; // إذا فشل الحفظ نقرا من جديد بالدورة الجاية
  if (res.changed.length) await writeDocs('subs', res.changed);
  cache = res.subs;
  await cardUsage(res.subs).catch(e => log('✗ استهلاك البوابة —', e.message));
  for (const [n, all, a, u] of res.info) log('✓', n, `— ${all} مشترك، ${a} جديد، ${u} محدّث`);
  const stamp = got.map(g => g.p).filter(p => Date.now() - (p.lastSync || 0) > STAMP);
  if (stamp.length) await writeDocs('panels', stamp.map(p => ({ ...p, lastSync: Date.now() })));
}

// إعداد مرة وحدة: يطلب باسورد كل لوحة ساس ويجرّبه، وينحفظ على السيرفر بس
function askHidden(q) {
  return new Promise(res => {
    const rl = require('readline').createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    process.stdout.write(q); rl._writeToOutput = () => {};
    rl.question('', a => { rl.close(); process.stdout.write('\n'); res(a.trim()); });
  });
}
async function setup() {
  await loadCode();
  const panels = await sasPanels(), secrets = readSecrets();
  if (!panels.length) return console.log('ماكو لوحة ساس بالتطبيق. ضيفها من التطبيق أول');
  for (const p of panels) {
    for (;;) {
      const pw = await askHidden(`باسورد لوحة ساس «${p.name}» (${p.user}): `);
      if (!pw) break;
      try {
        const n = (await Sas.fetchUsers({ url: p.url, user: p.user, password: pw })).length;
        secrets[p.id] = { password: pw }; fs.writeFileSync(SECRETS, JSON.stringify(secrets), { mode: 0o600 });
        console.log(`✓ اشتغل: ${n} مشترك`); break;
      } catch (e) { console.log('✗', e.message, '— جرّب مرة ثانية'); }
    }
  }
}

async function main() {
  if (process.argv.includes('--setup')) return setup();
  log(`مزامنة ساس — كل ${EVERY / 60000} دقيقة`);
  for (;;) {
    try { await within(syncOnce(), 4 * 60000); } catch (e) { log('خطأ:', e.message); }
    await new Promise(r => setTimeout(r, EVERY));
  }
}
if (require.main === module) main().catch(e => { console.log(e.message); process.exit(1); });
module.exports = { syncOnce };
