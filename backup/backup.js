'use strict';
// نسخة احتياطية يومية لكل بيانات التطبيق (مساحة صاحب الشغل) بـ /root/backups — تنحفظ آخر 14 يوم
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const APP = { apiKey: 'AIzaSyAfehiMROCjmBfHdM3BEyjUOl8yzpDkU9o', projectId: 'ahmed-f644f' };
const ROOT = `https://firestore.googleapis.com/v1/projects/${APP.projectId}/databases/(default)/documents`;
const DIR = '/root/backups', KEEP = 14;
const cfg = JSON.parse(fs.readFileSync('/root/nano-agent/config.json', 'utf8'));
(async () => {
  const s = await (await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${APP.apiKey}`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: cfg.email, password: cfg.password, returnSecureToken: true }) })).json();
  if (!s.idToken) throw new Error('دخول Firebase فشل');
  const H = { Authorization: 'Bearer ' + s.idToken };
  const inv = await fetch(`${ROOT}/invites/${encodeURIComponent(cfg.email.toLowerCase())}`, { headers: H });
  const T = 'tenants/' + ((inv.ok ? (await inv.json()).fields?.tenant?.stringValue : '') || s.localId);
  const docs = []; let page = '';
  do {
    const r = await fetch(`${ROOT}/${T}/docs?pageSize=300${page ? '&pageToken=' + encodeURIComponent(page) : ''}`, { headers: H });
    const j = await r.json();
    if (!r.ok) throw new Error('قراءة: ' + (j.error?.message || r.status));
    for (const d of j.documents || []) docs.push({ name: d.name.split('/').pop(), fields: d.fields, updateTime: d.updateTime });
    page = j.nextPageToken || '';
  } while (page);
  fs.mkdirSync(DIR, { recursive: true });
  const day = new Date().toISOString().slice(0, 10), file = path.join(DIR, `azonet-${day}.json.gz`);
  fs.writeFileSync(file, zlib.gzipSync(JSON.stringify({ tenant: T, at: new Date().toISOString(), docs })), { mode: 0o600 });
  const old = fs.readdirSync(DIR).filter(f => /^azonet-.*\.json\.gz$/.test(f)).sort().slice(0, -KEEP);
  for (const f of old) fs.unlinkSync(path.join(DIR, f));
  const n = {}; for (const d of docs) { const c = d.fields?.collection?.stringValue || '?'; n[c] = (n[c] || 0) + 1; }
  console.log(`✓ نسخة ${day}: ${docs.length} سجل (${Object.entries(n).map(([k, v]) => k + ' ' + v).join('، ')}) · ${(fs.statSync(file).size / 1024).toFixed(0)} KB`);
})().catch(e => { console.log('✗ النسخة فشلت:', e.message); process.exit(1); });
