'use strict';
// يلغي لوحة إيرثلنك من التطبيق ويمسح المشتركين اللي انضافوا منها بس.
// المشترك اللي كان موجود قبل ما تنربط إيرثلنك (معرّفه أقدم من أول مزامنة) يبقى.
const fs = require('fs');
const APP = { apiKey: 'AIzaSyAfehiMROCjmBfHdM3BEyjUOl8yzpDkU9o', projectId: 'ahmed-f644f' };
const BASE = `projects/${APP.projectId}/databases/(default)/documents`, ROOT = 'https://firestore.googleapis.com/v1/' + BASE;
const cfg = JSON.parse(fs.readFileSync('/root/nano-agent/config.json', 'utf8'));
const SINCE = Date.parse('2026-12-23T18:00:00Z'); // قبل أول مزامنة لإيرثلنك بشوية
const idTime = id => { const t = parseInt(String(id).slice(0, 8), 36); return isFinite(t) ? t : 0; };

(async () => {
  const s = await (await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${APP.apiKey}`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: cfg.email, password: cfg.password, returnSecureToken: true }) })).json();
  if (!s.idToken) throw new Error('دخول Firebase فشل');
  const H = { Authorization: 'Bearer ' + s.idToken, 'Content-Type': 'application/json' };
  const inv = await fetch(`${ROOT}/invites/${encodeURIComponent(cfg.email.toLowerCase())}`, { headers: H });
  const T = 'tenants/' + ((inv.ok ? (await inv.json()).fields?.tenant?.stringValue : '') || s.localId);
  const read = async col => (await (await fetch(`${ROOT}/${T}:runQuery`, { method: 'POST', headers: H, body: JSON.stringify({ structuredQuery: { from: [{ collectionId: 'docs' }],
    where: { fieldFilter: { field: { fieldPath: 'collection' }, op: 'EQUAL', value: { stringValue: col } } } } }) })).json())
    .filter(x => x.document && !x.document.fields?.deleted?.booleanValue).map(x => JSON.parse(x.document.fields.data.stringValue));
  const panels = (await read('panels')).filter(p => p.type === 'earthlink');
  const names = new Set(panels.map(p => p.name).concat('إيرثلنك'));
  const subs = await read('subs');
  const fresh = x => idTime(x.id) >= SINCE && idTime(x.id) <= Date.now() + 864e5;
  const gone = subs.filter(x => names.has(x.panel) && fresh(x));
  const kept = subs.filter(x => names.has(x.panel) && !fresh(x));
  const del = [...gone.map(x => ['subs', x.id]), ...panels.map(p => ['panels', p.id])];
  for (let i = 0; i < del.length; i += 400) {
    const writes = del.slice(i, i + 400).map(([col, id]) => ({ update: { name: `${BASE}/${T}/docs/${(col + '__' + id).replace(/\//g, '_')}`,
      fields: { collection: { stringValue: col }, id: { stringValue: id }, data: { stringValue: '{}' }, deleted: { booleanValue: true } } },
      updateTransforms: [{ fieldPath: 'updated_at', setToServerValue: 'REQUEST_TIME' }] }));
    const r = await fetch(`${ROOT}:commit`, { method: 'POST', headers: H, body: JSON.stringify({ writes }) });
    if (!r.ok) throw new Error('الحذف فشل: ' + r.status);
  }
  console.log(`✓ انمسح ${gone.length} مشترك من إيرثلنك، وانشالت اللوحة (${panels.length}).`);
  if (kept.length) console.log(`بقى ${kept.length} مشترك لأنه كان موجود قبل: ${kept.map(x => x.name || x.username).join('، ')}`);
})().catch(e => console.log('✗', e.message));
