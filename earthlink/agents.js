'use strict';
// إيرثلنك للوكلاء: كل وكيل يضيف لوحته من التطبيق (الباسورد مقفول بمفتاح السيرفر العام)،
// والسيرفر يسحب مشتركيه من خلال VPN صاحب التطبيق. الوصول لمساحة الوكيل: إيميل السيرفر مضاف كموظف (يضيفه تطبيق الوكيل وحده).
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const EL = require('./earthlink');
const APP = { projectId: 'ahmed-f644f' };
const BASE = `projects/${APP.projectId}/databases/(default)/documents`, ROOT = (process.env.FB_DB || 'https://firestore.googleapis.com') + '/v1/' + BASE;
const KEY = path.join(__dirname, 'el-key.pem');
const get = (u, init = {}) => fetch(u, { signal: AbortSignal.timeout(60000), ...init });

// ---------- المفتاح: الخاص يبقى على السيرفر، والعام ينكتب بـ config/main حتى التطبيق يقفل بيه ----------
function keys() {
  if (!fs.existsSync(KEY)) {
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    fs.writeFileSync(KEY, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  }
  const priv = crypto.createPrivateKey(fs.readFileSync(KEY));
  return { priv, pub: crypto.createPublicKey(priv).export({ type: 'spki', format: 'pem' }) };
}
let published = 0;
async function publishKey(auth) {
  if (Date.now() - published < 6 * 3600e3) return;
  const { pub } = keys();
  const r = await get(`${ROOT}/config/main?updateMask.fieldPaths=elKey`, { method: 'PATCH', headers: await auth(), body: JSON.stringify({ fields: { elKey: { stringValue: pub } } }) });
  if (r.ok) published = Date.now(); else throw new Error('ما انكتب مفتاح إيرثلنك: ' + r.status);
}
const decrypt = enc => crypto.privateDecrypt({ key: keys().priv, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(enc, 'base64')).toString('utf8');

// ---------- قراءة وكتابة مساحة أي وكيل ----------
async function readCol(auth, tp, name) {
  const r = await get(`${ROOT}/${tp}:runQuery`, { method: 'POST', headers: await auth(), body: JSON.stringify({ structuredQuery: {
    from: [{ collectionId: 'docs' }], where: { fieldFilter: { field: { fieldPath: 'collection' }, op: 'EQUAL', value: { stringValue: name } } } } }) });
  if (r.status === 403) return null; // ما معطي إذن
  const res = await r.json().catch(() => null);
  if (!r.ok || !Array.isArray(res)) throw new Error('قراءة: ' + (res?.error?.message || r.status));
  return res.filter(x => x.document && !x.document.fields?.deleted?.booleanValue)
    .map(x => { try { return JSON.parse(x.document.fields.data.stringValue); } catch { return null; } }).filter(Boolean);
}
async function writeCol(auth, tp, col, items) {
  for (let i = 0; i < items.length; i += 400) {
    const writes = items.slice(i, i + 400).map(it => ({ update: { name: `${BASE}/${tp}/docs/${(col + '__' + it.id).replace(/\//g, '_')}`, fields: {
      collection: { stringValue: col }, id: { stringValue: it.id }, data: { stringValue: JSON.stringify(it) }, deleted: { booleanValue: false } } },
      updateTransforms: [{ fieldPath: 'updated_at', setToServerValue: 'REQUEST_TIME' }] }));
    const r = await get(`${ROOT}:commit`, { method: 'POST', headers: await auth(), body: JSON.stringify({ writes }) });
    if (!r.ok) throw new Error('حفظ: ' + r.status);
  }
}
async function listAccounts(auth) {
  const out = []; let page = '';
  do {
    const r = await get(`${ROOT}/accounts?pageSize=300${page ? '&pageToken=' + encodeURIComponent(page) : ''}`, { headers: await auth() });
    const j = await r.json().catch(() => null);
    if (!r.ok) throw new Error('قائمة الوكلاء: ' + r.status);
    for (const d of j.documents || []) out.push({ uid: d.name.split('/').pop(), email: d.fields?.email?.stringValue || '' });
    page = j.nextPageToken || '';
  } while (page);
  return out;
}

// ---------- لوحة وحدة: يسحب ويدمج ويحفظ اللي تغيّر ----------
async function syncPanel({ auth, tp, p, creds, Logic, newId }) {
  const rows = (await EL.fetchUsers(creds)).map(Logic.normalize).map(r => ({ ...r, panel: p.name }));
  const base = await readCol(auth, tp, 'subs') || [];
  const before = new Map(base.map(s => [s.id, JSON.stringify(s)]));
  const r = Logic.merge(base, rows, { useDebt: !!p.useDebt, newId });
  const changed = r.list.filter(s => before.get(s.id) !== JSON.stringify(s));
  if (changed.length) await writeCol(auth, tp, 'subs', changed);
  return { all: rows.length, added: r.added.length, updated: r.updated };
}
// الباسورد: من التطبيق (مقفول) أو من ملف السيرفر (لوحة صاحب التطبيق القديمة)
const credsOf = (p, fileCfg) => p.enc ? { user: p.user, password: decrypt(p.enc) } : fileCfg && fileCfg.user === p.user ? fileCfg : null;

// قائمة الحسابات تنقرا كل ساعة، والوكيل اللي ما معطي إذن ما نرجع نسأله 6 ساعات (كل سؤال مرفوض ينحسب على Firebase)
let accounts = null, accountsAt = 0;
const denied = new Map();
async function syncAgents({ auth, ownUid, Logic, newId, log }) {
  await publishKey(auth).catch(e => log('✗', e.message));
  if (!accounts || Date.now() - accountsAt > 3600e3) { accounts = await listAccounts(auth); accountsAt = Date.now(); }
  for (const a of accounts) {
    if (a.uid === ownUid) continue;
    if (Date.now() < (denied.get(a.uid) || 0)) continue;
    const tp = 'tenants/' + a.uid;
    let panels;
    try { panels = await readCol(auth, tp, 'panels'); } catch (e) { log('✗', a.email, '—', e.message); continue; }
    if (panels === null) { denied.set(a.uid, Date.now() + 6 * 3600e3); continue; } // ما معطي إذن
    if (!panels.some(p => p.type === 'earthlink')) { denied.set(a.uid, Date.now() + 3600e3); continue; } // ماكو إيرثلنك: نشيّك كل ساعة
    for (const p of (panels || []).filter(p => p.type === 'earthlink' && p.enabled !== false && p.enc)) {
      try {
        const res = await syncPanel({ auth, tp, p, creds: credsOf(p), Logic, newId });
        log('✓', a.email, '·', p.name, `— ${res.all} مشترك، ${res.added} جديد، ${res.updated} محدّث`);
        if (p.err || Date.now() - (p.lastSync || 0) > 14 * 60000) await writeCol(auth, tp, 'panels', [{ ...p, lastSync: Date.now(), err: '' }]);
      } catch (e) {
        log('✗', a.email, '·', p.name, '—', e.message);
        if (p.err !== e.message) await writeCol(auth, tp, 'panels', [{ ...p, err: e.message }]).catch(() => {});
      }
    }
  }
}
module.exports = { syncAgents, syncPanel, credsOf, publishKey, decrypt };
