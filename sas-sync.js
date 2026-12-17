'use strict';
process.env.TZ = process.env.TZ || 'Asia/Baghdad'; // نفس توقيت التطبيق حتى تطابق تواريخ الانتهاء
// مزامنة ساس على السيرفر: كل 5 دقائق يجيب المشتركين من لوحات ساس ويحدّثهم بقاعدة أزو نت
const fs = require('fs'), path = require('path');
const APP = { apiKey: 'AIzaSyAfehiMROCjmBfHdM3BEyjUOl8yzpDkU9o', projectId: 'ahmed-f644f' };
const ROOT = `https://firestore.googleapis.com/v1/projects/${APP.projectId}/databases/(default)/documents`;
const APP_URL = 'https://raw.githubusercontent.com/ahmad22390/Ahmed-Net-Manager/main/index.html';
const EVERY = 5 * 60000;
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
async function syncOnce() {
  await loadCode();
  const secrets = readSecrets(), panels = await sasPanels();
  if (!panels.length) return log('ماكو لوحة ساس مربوطة بالتطبيق');
  let subs = await readCollection('subs');
  const before = new Map(subs.map(s => [s.id, JSON.stringify(s)])), done = [];
  for (const p of panels) {
    const sec = secrets[p.id];
    if (!sec?.password) { log('✗', p.name, '— ماكو باسورد. شغّل: azo-sas-setup'); continue; }
    try {
      const rows = (await Sas.fetchUsers({ url: p.url, user: p.user, password: sec.password, aesKey: sec.aesKey }))
        .map(Logic.normalize).map(r => ({ ...r, panel: p.name }));
      const r = Logic.merge(subs, rows, { useDebt: !!p.useDebt, newId });
      subs = r.list; p.lastSync = Date.now(); done.push(p);
      log('✓', p.name, `— ${rows.length} مشترك، ${r.added.length} جديد، ${r.updated} محدّث`);
    } catch (e) { log('✗', p.name, '—', e.message); }
  }
  const changed = subs.filter(s => before.get(s.id) !== JSON.stringify(s));
  if (changed.length) await writeDocs('subs', changed);
  if (done.length) await writeDocs('panels', done);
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
  log('مزامنة ساس — كل 5 دقائق');
  for (;;) {
    try { await within(syncOnce(), 4 * 60000); } catch (e) { log('خطأ:', e.message); }
    await new Promise(r => setTimeout(r, EVERY));
  }
}
main().catch(e => { console.log(e.message); process.exit(1); });
