'use strict';
// استعادة نسخة احتياطية. بدون --yes يفحص بس ويگلك شنو راح يرجع (ما يغير شي)
// الاستعمال: node /root/backup/restore.js            ← آخر نسخة، فحص بس
//           node /root/backup/restore.js azonet-2026-12-30.azb --yes   ← يرجّعها فعلاً
// يكتب السجلات الي بالنسخة فوك الموجودة. ما يمسح سجلات جديدة انضافت بعد النسخة
const fs = require('fs'), path = require('path'), zlib = require('zlib'), crypto = require('crypto');
const APP = { apiKey: 'AIzaSyAfehiMROCjmBfHdM3BEyjUOl8yzpDkU9o', projectId: 'ahmed-f644f' };
const BASE = `projects/${APP.projectId}/databases/(default)/documents`, ROOT = 'https://firestore.googleapis.com/v1/' + BASE;
let DIR = process.env.B_DIR || '/root/backups';
const KEYF = process.env.B_KEY || '/root/backup/key';
const stop = m => { console.log('✗ ' + m); process.exit(1); };
function open(file) {
  const b = fs.readFileSync(file);
  if (file.endsWith('.json.gz')) return JSON.parse(zlib.gunzipSync(b));
  if (b.subarray(0, 4).toString() !== 'AZB1') stop('هذا مو ملف نسخة أزو نت');
  const k = Buffer.from(fs.readFileSync(KEYF, 'utf8').trim(), 'hex'), d = crypto.createDecipheriv('aes-256-gcm', k, b.subarray(4, 16));
  d.setAuthTag(b.subarray(16, 32));
  try { return JSON.parse(zlib.gunzipSync(Buffer.concat([d.update(b.subarray(32)), d.final()]))); } catch { stop('ما گدرت أفتح النسخة: المفتاح غلط أو الملف خربان'); }
}
async function main() {
  const args = process.argv.slice(2), yes = args.includes('--yes'), ai = args.indexOf('--agent'), agent = ai >= 0 ? args[ai + 1] : '';
  // الجديدة: node restore.js --sb  (فحص)   |  node restore.js --sb --yes  (يرجّع)
  if (args.includes('--sb')) return sbRestore(args.filter(a => a !== '--sb'), yes);
  // وكيل: node restore.js --agent <رقمه> (القائمة: ls /root/backups/agents)
  if (agent) { if (!/^[\w-]{10,}$/.test(agent)) stop('رقم الوكيل مو صحيح'); DIR = path.join(DIR, 'agents', agent); if (!fs.existsSync(DIR)) stop('ماكو نسخ لهذا الوكيل'); args.splice(ai, 2); }
  const all = fs.readdirSync(DIR).filter(f => /^azonet-.*\.(azb|json\.gz)$/.test(f)).sort();
  if (!all.length) stop('ماكو نسخ بـ ' + DIR);
  const pick = args.find(a => !a.startsWith('--')) || all[all.length - 1], file = path.isAbsolute(pick) ? pick : path.join(DIR, pick);
  if (!fs.existsSync(file)) stop('ما لكيت ' + pick + '\nالنسخ الموجودة:\n' + all.join('\n'));
  const b = open(file), n = {};
  for (const d of b.docs) { const c = d.fields?.collection?.stringValue || '?'; n[c] = (n[c] || 0) + 1; }
  console.log(`النسخة: ${path.basename(file)} · ${b.at} · ${b.docs.length} سجل\n` + Object.entries(n).map(([a, c]) => '  ' + a + ': ' + c).join('\n'));
  if (!yes) { console.log('\nهذا فحص بس، ما تغيّر شي. حتى ترجعها فعلاً أضف --yes بآخر الأمر.\nالنسخ الموجودة: ' + all.join('، ')); return; }
  if (b.docs.length > 15000) stop('النسخة كبيرة على حد فايربيس اليومي (20 ألف كتابة). دزلي صورة.');
  let s;
  if (agent) { s = { idToken: await saToken(JSON.parse(fs.readFileSync(process.env.B_SA || '/root/push/sa.json', 'utf8'))) }; }
  else {
    const cfg = JSON.parse(fs.readFileSync('/root/nano-agent/config.json', 'utf8'));
    s = await (await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${APP.apiKey}`, { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: cfg.email, password: cfg.password, returnSecureToken: true }) })).json();
    if (!s.idToken) stop('دخول Firebase فشل');
  }
  let done = 0;
  for (let i = 0; i < b.docs.length; i += 300) {
    const writes = b.docs.slice(i, i + 300).map(d => ({ update: { name: `${BASE}/${b.tenant}/docs/${d.name}`, fields: d.fields } }));
    const r = await fetch(ROOT + ':commit', { method: 'POST', headers: { Authorization: 'Bearer ' + s.idToken, 'Content-Type': 'application/json' }, body: JSON.stringify({ writes }) });
    if (!r.ok) stop(`وكفت بعد ${done} سجل: ${(await r.json().catch(() => ({}))).error?.message || r.status}`);
    done += writes.length; console.log(`… ${done}/${b.docs.length}`);
  }
  console.log(`✓ رجعت ${done} سجل. افتح التطبيق وسوّي مزامنة.`);
}
async function saToken(sa) {
  const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url'), now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'RS256', typ: 'JWT' }), body = b64({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/datastore', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3000 });
  const sig = crypto.createSign('RSA-SHA256').update(head + '.' + body).sign(sa.private_key).toString('base64url');
  const j = await (await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=' + head + '.' + body + '.' + sig })).json();
  if (!j.access_token) stop('مفتاح الخدمة مرفوض'); return j.access_token;
}
async function sbRestore(args, yes) {
  const D = path.join(DIR, 'sb'), all = fs.existsSync(D) ? fs.readdirSync(D).filter(f => /^azonet-.*\.azb$/.test(f)).sort() : [];
  if (!all.length) stop('ماكو نسخ للجديدة بعد');
  const pick = args.find(a => !a.startsWith('--')) || all[all.length - 1], file = path.join(D, path.basename(pick));
  if (!fs.existsSync(file)) stop('ما لكيت ' + pick + '\nالنسخ: ' + all.join('، '));
  const b = open(file), n = {};
  for (const d of b.docs) n[d.coll] = (n[d.coll] || 0) + 1;
  console.log(`نسخة الجديدة: ${path.basename(file)} · ${b.at} · ${b.docs.length} سجل\n` + Object.entries(n).map(([a, c]) => '  ' + a + ': ' + c).join('\n'));
  if (!yes) { console.log('\nهذا فحص بس. حتى ترجعها فعلاً أضف --yes.\nالنسخ: ' + all.join('، ')); return; }
  const SB = { url: 'https://iqyjuolgfrnwbuvakyqi.supabase.co', key: 'sb_publishable_wzL1OxkBNKV6JaNYcvYVBw_5M4fm_UW' };
  const cfg = JSON.parse(fs.readFileSync('/root/nano-agent/config.json', 'utf8'));
  const a = await (await fetch(`${SB.url}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: SB.key, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: cfg.email, password: cfg.password }) })).json();
  if (!a.access_token) stop('دخول Supabase فشل');
  if ('sb:' + a.user.id !== b.tenant) stop('النسخة مو لهذا الحساب');
  for (let i = 0; i < b.docs.length; i += 500) {
    const body = b.docs.slice(i, i + 500).map(d => ({ tenant: a.user.id, id: d.id, coll: d.coll, data: d.data, deleted: d.deleted }));
    const r = await fetch(`${SB.url}/rest/v1/docs`, { method: 'POST', headers: { apikey: SB.key, Authorization: 'Bearer ' + a.access_token, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(body) });
    if (!r.ok) stop('وكفت: ' + r.status + ' ' + (await r.text()).slice(0, 100));
    console.log(`… ${Math.min(i + 500, b.docs.length)}/${b.docs.length}`);
  }
  console.log('✓ رجعت نسخة الجديدة.');
}
main().catch(e => stop(e.message));
