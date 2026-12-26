#!/usr/bin/env node
// يطلّع لكل وكيل: إيميله، وهل تليفونه مسجّل بإشعارات السيرفر، وبأي نسخة APK، وآخر مرة فتح التطبيق.
// الوكيل اللي ما عنده تسجيل = بعده على نسخة قديمة (أو ما فتح التطبيق بعد التحديث).
// يشتغل بمفتاح الخدمة /root/push/sa.json، يقرا بس حسابات الوكلاء وصفوف push.
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const sa = JSON.parse(fs.readFileSync(path.join(__dirname, 'sa.json'), 'utf8'));
const DB = `https://firestore.googleapis.com/v1/projects/${sa.project_id}/databases/(default)/documents`;
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');

(async () => {
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'RS256', typ: 'JWT' }), body = b64({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/datastore', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 });
  const sig = crypto.createSign('RSA-SHA256').update(head + '.' + body).sign(sa.private_key).toString('base64url');
  const t = await (await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=' + head + '.' + body + '.' + sig })).json();
  if (!t.access_token) throw new Error('المفتاح مرفوض: ' + (t.error_description || t.error));
  const q = async (parent, sq) => (await (await fetch(`${DB}${parent}:runQuery`, { method: 'POST', headers: { Authorization: 'Bearer ' + t.access_token, 'Content-Type': 'application/json' }, body: JSON.stringify({ structuredQuery: sq }) })).json()).filter(x => x.document);

  const accts = await q('', { from: [{ collectionId: 'accounts' }] });
  const rows = [];
  for (const a of accts) {
    const uid = a.document.name.split('/').pop(), email = a.document.fields?.email?.stringValue || '(بدون إيميل)';
    const push = await q('/tenants/' + uid, { from: [{ collectionId: 'docs' }], where: { fieldFilter: { field: { fieldPath: 'collection' }, op: 'EQUAL', value: { stringValue: 'push' } } } });
    let best = null;
    for (const p of push) {
      if (p.document.fields?.deleted?.booleanValue) continue;
      try { const d = JSON.parse(p.document.fields.data.stringValue); if (!best || (d.at || 0) > (best.at || 0)) best = d; } catch { }
    }
    rows.push({ email, best });
  }
  rows.sort((x, y) => (x.best ? 1 : 0) - (y.best ? 1 : 0));
  const day = ms => ms ? new Date(ms + 3 * 3600e3).toISOString().slice(0, 16).replace('T', ' ') : '';
  console.log('\n❌ = بعده على نسخة قديمة (لازم يحدّث ويفتح التطبيق)\n');
  for (const r of rows) console.log(r.best ? `✅ ${r.email}  · نسخة ${r.best.apk || '?'}  · ${day(r.best.at)}` : `❌ ${r.email}`);
  console.log(`\nالمجموع ${rows.length} · محدّثين ${rows.filter(r => r.best).length} · قدام ${rows.filter(r => !r.best).length}\n`);
})().catch(e => console.log('✗', e.message));
