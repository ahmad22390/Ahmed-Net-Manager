'use strict';
// نسخة احتياطية يومية لكل بيانات التطبيق (مساحة صاحب الشغل) بـ /root/backups، مشفرة (AES-256-GCM). تنحفظ آخر 14 يوم
// المفتاح بـ /root/backup/key (يتسوه أول مرة، بس root يقراه). الحالة بـ /root/backups/status.json حتى ينبهك السيرفر إذا فشلت
const fs = require('fs'), path = require('path'), zlib = require('zlib'), crypto = require('crypto');
const APP = { apiKey: 'AIzaSyAfehiMROCjmBfHdM3BEyjUOl8yzpDkU9o', projectId: 'ahmed-f644f' };
const ROOT = `https://firestore.googleapis.com/v1/projects/${APP.projectId}/databases/(default)/documents`;
const DIR = process.env.B_DIR || '/root/backups', KEYF = process.env.B_KEY || '/root/backup/key', KEEP = 14, STATUS = path.join(DIR, 'status.json');
const status = o => { try { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(STATUS, JSON.stringify({ ...o, at: new Date().toISOString() }), { mode: 0o600 }); } catch {} };
function key() {
  if (!fs.existsSync(KEYF)) { fs.mkdirSync(path.dirname(KEYF), { recursive: true }); fs.writeFileSync(KEYF, crypto.randomBytes(32).toString('hex'), { mode: 0o600 }); }
  const k = Buffer.from(fs.readFileSync(KEYF, 'utf8').trim(), 'hex'); if (k.length !== 32) throw new Error('ملف المفتاح خربان'); return k;
}
// الملف: AZB1 + iv(12) + tag(16) + البيانات المشفرة (gzip داخلها)
const seal = (buf, k) => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', k, iv), body = Buffer.concat([c.update(buf), c.final()]); return Buffer.concat([Buffer.from('AZB1'), iv, c.getAuthTag(), body]); };
// ---------- نسخ كل الوكلاء (بمفتاح خدمة السيرفر /root/push/sa.json): كل وكيل بمجلد /root/backups/agents/<رقمه> ----------
const SA = process.env.B_SA || '/root/push/sa.json';
async function saToken(sa) {
  const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url'), now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'RS256', typ: 'JWT' }), body = b64({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/datastore', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3000 });
  const sig = crypto.createSign('RSA-SHA256').update(head + '.' + body).sign(sa.private_key).toString('base64url');
  const j = await (await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=' + head + '.' + body + '.' + sig })).json();
  if (!j.access_token) throw new Error('مفتاح الخدمة مرفوض'); return j.access_token;
}
async function readAll(H, path) {
  const docs = []; let page = '';
  do {
    const r = await fetch(`${ROOT}/${path}?pageSize=300${page ? '&pageToken=' + encodeURIComponent(page) : ''}`, { headers: H, signal: AbortSignal.timeout(60000) });
    const j = await r.json(); if (!r.ok) throw new Error('قراءة: ' + (j.error?.message || r.status));
    for (const d of j.documents || []) docs.push({ name: d.name.split('/').pop(), fields: d.fields, updateTime: d.updateTime });
    page = j.nextPageToken || '';
  } while (page);
  return docs;
}
function saveTenant(dir, T, docs, k) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const day = new Date().toISOString().slice(0, 10), file = path.join(dir, `azonet-${day}.azb`);
  const out = seal(zlib.gzipSync(JSON.stringify({ tenant: T, at: new Date().toISOString(), docs })), k);
  fs.writeFileSync(file + '.tmp', out, { mode: 0o600 }); fs.renameSync(file + '.tmp', file);
  for (const f of fs.readdirSync(dir).filter(f => /^azonet-.*\.azb$/.test(f)).sort().slice(0, -KEEP)) fs.unlinkSync(path.join(dir, f));
  return out.length;
}
async function agents(k, skip) {
  if (!fs.existsSync(SA)) return null;
  const H = { Authorization: 'Bearer ' + await saToken(JSON.parse(fs.readFileSync(SA, 'utf8'))) };
  const acc = await readAll(H, 'accounts'), res = { ok: 0, fail: 0, docs: 0 };
  for (const a of acc) {
    const T = 'tenants/' + a.name; if (T === skip) continue;
    try { const docs = await readAll(H, T + '/docs'); if (!docs.length) continue; saveTenant(path.join(DIR, 'agents', a.name), T, docs, k); res.ok++; res.docs += docs.length; }
    catch (e) { res.fail++; console.log('✗ وكيل', a.fields?.email?.stringValue || a.name, e.message); }
  }
  return res;
}

// ---------- النسخة الجديدة (Supabase): نسخة منفصلة بـ /root/backups/sb ----------
const SBC = { url: 'https://iqyjuolgfrnwbuvakyqi.supabase.co', key: 'sb_publishable_wzL1OxkBNKV6JaNYcvYVBw_5M4fm_UW' };
async function sbBackup(k, cfg) {
  const a = await (await fetch(`${SBC.url}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: SBC.key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: cfg.email, password: cfg.password }) })).json().catch(() => ({}));
  if (!a.access_token) return null; // ما مربوطة بعد
  const H = { apikey: SBC.key, Authorization: 'Bearer ' + a.access_token }, rows = [];
  for (let from = 0; ; from += 1000) {
    const r = await fetch(`${SBC.url}/rest/v1/docs?select=id,coll,data,deleted,updated_at&tenant=eq.${a.user.id}&order=id.asc`, { headers: { ...H, Range: `${from}-${from + 999}` }, signal: AbortSignal.timeout(60000) });
    if (!r.ok) throw new Error('قراءة Supabase: ' + r.status);
    const j = await r.json(); rows.push(...j); if (j.length < 1000) break;
  }
  if (!rows.length) throw new Error('Supabase فارغة');
  saveTenant(path.join(DIR, 'sb'), 'sb:' + a.user.id, rows, k);
  return rows.length;
}

async function main() {
  const cfg = JSON.parse(fs.readFileSync('/root/nano-agent/config.json', 'utf8')), k = key();
  const s = await (await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${APP.apiKey}`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: cfg.email, password: cfg.password, returnSecureToken: true }) })).json();
  if (!s.idToken) throw new Error('دخول Firebase فشل');
  const H = { Authorization: 'Bearer ' + s.idToken };
  const inv = await fetch(`${ROOT}/invites/${encodeURIComponent(cfg.email.toLowerCase())}`, { headers: H });
  const T = 'tenants/' + ((inv.ok ? (await inv.json()).fields?.tenant?.stringValue : '') || s.localId);
  const docs = []; let page = '';
  do {
    const r = await fetch(`${ROOT}/${T}/docs?pageSize=300${page ? '&pageToken=' + encodeURIComponent(page) : ''}`, { headers: H, signal: AbortSignal.timeout(60000) });
    const j = await r.json();
    if (!r.ok) throw new Error('قراءة: ' + (j.error?.message || r.status));
    for (const d of j.documents || []) docs.push({ name: d.name.split('/').pop(), fields: d.fields, updateTime: d.updateTime });
    page = j.nextPageToken || '';
  } while (page);
  if (!docs.length) throw new Error('ماكو بيانات (0 سجل) — ما بدلت النسخ القديمة');
  fs.mkdirSync(DIR, { recursive: true });
  const day = new Date().toISOString().slice(0, 10), file = path.join(DIR, `azonet-${day}.azb`);
  const out = seal(zlib.gzipSync(JSON.stringify({ tenant: T, at: new Date().toISOString(), docs })), k);
  fs.writeFileSync(file + '.tmp', out, { mode: 0o600 }); fs.renameSync(file + '.tmp', file);
  const old = fs.readdirSync(DIR).filter(f => /^azonet-.*\.(azb|json\.gz)$/.test(f)).sort().slice(0, -KEEP);
  for (const f of old) fs.unlinkSync(path.join(DIR, f));
  const n = {}; for (const d of docs) { const c = d.fields?.collection?.stringValue || '?'; n[c] = (n[c] || 0) + 1; }
  console.log(`✓ نسخة ${day}: ${docs.length} سجل (${Object.entries(n).map(([a, b]) => a + ' ' + b).join('، ')}) · ${(out.length / 1024).toFixed(0)} KB مشفرة`);
  let ag = null; try { ag = await agents(k, T); } catch (e) { console.log('✗ نسخ الوكلاء:', e.message); ag = { ok: 0, fail: 1, docs: 0 }; }
  if (ag) console.log(`✓ الوكلاء: ${ag.ok} وكيل انحفظ (${ag.docs} سجل)${ag.fail ? ` · ✗ ${ag.fail} فشل` : ''}`);
  let sb = null; try { sb = await sbBackup(k, cfg); if (sb) console.log(`✓ الجديدة (Supabase): ${sb} سجل`); } catch (e) { console.log('✗ نسخ الجديدة:', e.message); sb = -1; }
  if (sb === -1) ag = { ...(ag || { ok: 0, docs: 0 }), fail: (ag?.fail || 0) + 1 };
  status({ ok: !ag?.fail, sb, tenant: T, docs: docs.length, kb: Math.round(out.length / 1024), file: path.basename(file), agents: ag, err: ag?.fail ? `${ag.fail} وكيل ما انحفظ` : '' });
}
if (require.main === module) main().catch(e => { let T = ''; try { T = JSON.parse(fs.readFileSync(STATUS, 'utf8')).tenant || ''; } catch {} status({ ok: false, tenant: T, err: String(e.message).slice(0, 200) }); console.log('✗ النسخة فشلت:', e.message); process.exit(1); });
module.exports = { seal };
