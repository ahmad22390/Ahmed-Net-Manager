'use strict';
// ينشر قواعد Firestore من السيرفر (بدل ما تنسخها وتلصقها بموقع فايربيس). يستعمل مفتاح الخدمة /root/push/sa.json
// الاستعمال: node /root/push/deploy-rules.js <رقم النسخة الكامل 40 حرف>
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const SHA = process.argv[2] || '';
const stop = m => { console.log('✗ القواعد: ' + m); process.exit(1); };
if (!/^[0-9a-f]{40}$/.test(SHA)) stop('لازم رقم النسخة الكامل');
let sa; try { sa = JSON.parse(fs.readFileSync(process.env.SA || path.join(__dirname, 'sa.json'), 'utf8')); } catch { stop('ما لكيت مفتاح الخدمة sa.json'); }
const P = sa.project_id;
async function token() {
  const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url'), now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'RS256', typ: 'JWT' }), body = b64({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/firebase https://www.googleapis.com/auth/cloud-platform', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3000 });
  const sig = crypto.createSign('RSA-SHA256').update(head + '.' + body).sign(sa.private_key).toString('base64url');
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=' + head + '.' + body + '.' + sig });
  const j = await r.json(); if (!j.access_token) stop('گوگل رفض المفتاح: ' + (j.error_description || j.error || r.status)); return j.access_token;
}
(async () => {
  const src = await (await fetch(`https://raw.githubusercontent.com/ahmad22390/Ahmed-Net-Manager/${SHA}/rules/firestore.rules`)).text();
  if (!/^rules_version = '2';/.test(src) || !/service cloud\.firestore/.test(src)) stop('ملف القواعد مو سليم، ما نشرت شي');
  const H = { Authorization: 'Bearer ' + await token(), 'Content-Type': 'application/json' }, API = `https://firebaserules.googleapis.com/v1/projects/${P}`;
  const rs = await fetch(`${API}/rulesets`, { method: 'POST', headers: H, body: JSON.stringify({ source: { files: [{ name: 'firestore.rules', content: src }] } }) });
  const a = await rs.json().catch(() => ({}));
  if (!rs.ok) stop(rs.status === 403 ? 'مفتاح الخدمة ما عنده صلاحية نشر القواعد. انشرها بإيدك من موقع فايربيس' : (a.error?.message || rs.status));
  const rel = await fetch(`${API}/releases/cloud.firestore`, { method: 'PATCH', headers: H, body: JSON.stringify({ release: { name: `projects/${P}/releases/cloud.firestore`, rulesetName: a.name } }) });
  const b = await rel.json().catch(() => ({}));
  if (!rel.ok) stop(rel.status === 403 ? 'مفتاح الخدمة ما عنده صلاحية نشر القواعد. انشرها بإيدك من موقع فايربيس' : (b.error?.message || rel.status));
  console.log('✓ القواعد انتشرت (' + SHA.slice(0, 7) + ')');
})().catch(e => stop(e.message));
