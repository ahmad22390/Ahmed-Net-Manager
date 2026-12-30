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
  status({ ok: true, tenant: T, docs: docs.length, kb: Math.round(out.length / 1024), file: path.basename(file) });
  console.log(`✓ نسخة ${day}: ${docs.length} سجل (${Object.entries(n).map(([a, b]) => a + ' ' + b).join('، ')}) · ${(out.length / 1024).toFixed(0)} KB مشفرة`);
}
if (require.main === module) main().catch(e => { let T = ''; try { T = JSON.parse(fs.readFileSync(STATUS, 'utf8')).tenant || ''; } catch {} status({ ok: false, tenant: T, err: String(e.message).slice(0, 200) }); console.log('✗ النسخة فشلت:', e.message); process.exit(1); });
module.exports = { seal };
