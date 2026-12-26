#!/usr/bin/env node
// حذف حساب وكيل انمسح من Firebase (Authentication) بس بعده يطلع بصفحة الوكلاء.
//   node agent-del.js email          ← يعرض كل الحسابات بهذا الإيميل، وأي واحد بعده موجود بـ Firebase
//   node agent-del.js email --del    ← يمسح بس الحسابات اللي ما موجودة بـ Firebase (هي وبياناتها)
// الحساب اللي بعده موجود بـ Firebase ما ينمسح أبداً من هنا.
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const sa = JSON.parse(fs.readFileSync(path.join(__dirname, 'sa.json'), 'utf8')), P = sa.project_id;
const ROOT = `projects/${P}/databases/(default)/documents`, DB = 'https://firestore.googleapis.com/v1/' + ROOT;
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const email = (process.argv[2] || '').trim().toLowerCase(), DEL = process.argv.includes('--del');

(async () => {
  if (!email.includes('@')) return console.log('اكتب الإيميل: node agent-del.js name@gmail.com');
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'RS256', typ: 'JWT' }), body = b64({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/identitytoolkit', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 });
  const sig = crypto.createSign('RSA-SHA256').update(head + '.' + body).sign(sa.private_key).toString('base64url');
  const t = await (await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=' + head + '.' + body + '.' + sig })).json();
  if (!t.access_token) throw new Error('المفتاح مرفوض: ' + (t.error_description || t.error));
  const H = { Authorization: 'Bearer ' + t.access_token, 'Content-Type': 'application/json' };
  const post = async (url, b) => { const r = await fetch(url, { method: 'POST', headers: H, body: JSON.stringify(b) }); const j = await r.json(); if (!r.ok) throw new Error(j.error?.message || r.status); return j; };

  const accts = (await post(`${DB}:runQuery`, { structuredQuery: { from: [{ collectionId: 'accounts' }] } })).filter(x => x.document && (x.document.fields?.email?.stringValue || '').toLowerCase() === email);
  if (!accts.length) return console.log('ما لگيت حساب بهذا الإيميل.');
  const uids = accts.map(a => a.document.name.split('/').pop());
  const look = await post(`https://identitytoolkit.googleapis.com/v1/projects/${P}/accounts:lookup`, { localId: uids });
  const alive = new Set((look.users || []).map(u => u.localId));

  const gone = [];
  for (const a of accts) {
    const uid = a.document.name.split('/').pop(), f = a.document.fields || {};
    const subs = f.subs?.integerValue ?? '?', created = (f.created?.timestampValue || '').slice(0, 16).replace('T', ' ');
    const ok = alive.has(uid);
    console.log(`${ok ? '✅ موجود بـ Firebase' : '❌ ممسوح من Firebase'}  · ${uid.slice(0, 8)}…  · ${subs} مشترك  · فتح ${created}`);
    if (!ok) gone.push(uid);
  }
  if (!gone.length) return console.log('\nكل الحسابات موجودة بـ Firebase، ما أمسح شي. امسح الحساب من Firebase أول.');
  if (!DEL) return console.log(`\n${gone.length} حساب ممسوح من Firebase. حتى تمسحه من الوكلاء كمان، شغّل نفس الأمر وزيد بآخره --del`);

  for (const uid of gone) {
    const docs = (await post(`${DB}/tenants/${uid}:runQuery`, { structuredQuery: { from: [{ allDescendants: true }], select: { fields: [] } } })).filter(x => x.document).map(x => x.document.name);
    const names = [...docs, `${ROOT}/accounts/${uid}`, `${ROOT}/licenses/${uid}`];
    for (let i = 0; i < names.length; i += 400) await post(`${DB}:commit`, { writes: names.slice(i, i + 400).map(n => ({ delete: n })) });
    console.log(`🗑️ انمسح ${uid.slice(0, 8)}… (${docs.length} ملف بيانات)`);
  }
  console.log('\n✓ خلص. حدّث صفحة الوكلاء بالتطبيق.');
})().catch(e => console.log('✗', e.message));
