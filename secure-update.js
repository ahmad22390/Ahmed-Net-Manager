'use strict';
// تحديث السيرفر: يخلي قارئ النانو وقارئ السكترات ياخذون الباسوردات من مستند الأسرار. إذا أي فحص فشل ما يتغير شي
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const NANO = process.env.T_NANO || '/root/nano-agent/nano-agent.js', SECT = process.env.T_SECT || '/root/sas-sync/sectors.js';
const CFG = process.env.AGENT_CFG || '/root/nano-agent/config.json', SHA = process.argv[2] || '';
if (!/^[0-9a-f]{40}$/.test(SHA)) { console.log('✗ لازم تكتب رقم النسخة الكامل (40 حرف) بعد الأمر. ما تغيّر شي.'); process.exit(1); }
const RAW = 'https://raw.githubusercontent.com/ahmad22390/Ahmed-Net-Manager/' + SHA + '/sectors.js';
const stop = m => { console.log('✗ ' + m + '\nما تغيّر شي. دزلي صورة هذا.'); process.exit(1); };
const check = (file, code) => { const tmp = file + '.new.js'; fs.writeFileSync(tmp, code); try { execFileSync(process.execPath, ['--check', tmp], { stdio: 'pipe' }); } catch { stop('فحص الكود فشل: ' + path.basename(file)); } finally { fs.unlinkSync(tmp); } };
const HELPER = `
// --- secrets v1: الباسوردات والتوكن من مستند الأسرار (صاحب الشغل بس) ---
let SEC = null, secRaw = null, secLast = {}, secTimer = null;
const withSec = s => {
  secRaw = s = s || {}; const p = secLast;
  secLast = { ...s, ...(SEC || (s.secAt ? { tgToken: p.tgToken, tgRelay: p.tgRelay, devCreds: p.devCreds } : {})) };
  return secLast;
};
async function loadSec() {
  if (!secTimer) { secTimer = setInterval(() => loadSec(), 60000); secTimer.unref(); }
  try {
    const r = await fetch(DB + '/' + TP() + '/secrets/main', { headers: { Authorization: 'Bearer ' + await token() }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) return;
    const next = JSON.parse((await r.json()).fields.data.stringValue);
    if (JSON.stringify(next) === JSON.stringify(SEC)) return;
    SEC = next;
    if (secRaw) { const s = withSec(secRaw); devCreds = s.devCreds || {}; applyChannels(s); }
  } catch {}
}
`;
function patchNano(c) {
  if (c.includes('secrets v1')) return c;
  const rep = (name, re, to) => { const n = (c.match(new RegExp(re.source, 'g' + re.flags)) || []).length; if (n !== 1) stop(`ما لكيت مكان التعديل (${name}: ${n})`); c = c.replace(re, to); };
  rep('creds', /^let devCreds = \{\};.*$/m, m => m + HELPER);
  rep('devices', /user: d\.user \|\| '', pass: d\.pass \|\| ''/, () => "user: SEC?.dev?.[d.id]?.user || d.user || '', pass: SEC?.dev?.[d.id]?.pass || d.pass || ''");
  rep('start', /let settings = await getDoc\('settings__main'\)\.catch\(\(\) => null\) \|\| \{\};/, () => "await loadSec(); let settings = withSec(await getDoc('settings__main').catch(() => null));");
  rep('change', /settings = r\.data; applyChannels\(settings\);/, () => 'settings = withSec(r.data); applyChannels(settings);');
  rep('cycle', /devCreds = \(await getDoc\('settings__main'\)\)\?\.devCreds \|\| \{\};/, () => "await loadSec(); devCreds = withSec(await getDoc('settings__main')).devCreds || {};");
  return c;
}
async function access() {
  const APP = { apiKey: 'AIzaSyAfehiMROCjmBfHdM3BEyjUOl8yzpDkU9o', projectId: 'ahmed-f644f' }, cfg = JSON.parse(fs.readFileSync(CFG, 'utf8'));
  const l = await (await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${APP.apiKey}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: cfg.email, password: cfg.password, returnSecureToken: true }) })).json();
  if (!l.idToken) stop('تسجيل دخول Firebase فشل');
  const R = `https://firestore.googleapis.com/v1/projects/${APP.projectId}/databases/(default)/documents`, h = { Authorization: 'Bearer ' + l.idToken };
  const inv = await fetch(`${R}/invites/${encodeURIComponent(cfg.email.toLowerCase())}`, { headers: h }), j = inv.ok ? await inv.json() : null;
  const t = j?.fields?.tenant?.stringValue || l.localId;
  const r = await fetch(`${R}/tenants/${t}/secrets/main`, { headers: h });
  if (r.status !== 200 && r.status !== 404) stop(t === l.localId ? 'القواعد ما تسمح بقراءة الأسرار: ' + r.status : 'السيرفر داخل بحساب موظف، لازم حساب صاحب الشغل');
}
async function main() {
  for (const f of [NANO, SECT, CFG]) if (!fs.existsSync(f)) stop('ملف مو موجود: ' + f);
  const oldN = fs.readFileSync(NANO, 'utf8'), oldS = fs.readFileSync(SECT, 'utf8'), newN = patchNano(oldN);
  const g = await fetch(RAW + '?t=' + Date.now()); if (!g.ok) stop('تعذر تنزيل sectors.js'); const newS = await g.text();
  if (!newS.includes('/secrets/main')) stop('sectors.js على GitHub بعده قديم. ارفعه وانتظر 5 دقائق');
  check(NANO, newN); check(SECT, newS); await access();
  const tag = '.bak-' + Date.now();
  fs.copyFileSync(NANO, NANO + tag); fs.copyFileSync(SECT, SECT + tag);
  fs.writeFileSync(NANO, newN); fs.writeFileSync(SECT, newS);
  const sys = (...a) => { try { return execFileSync('systemctl', a, { stdio: 'pipe' }).toString().trim(); } catch (e) { return String(e.stdout || 'خطأ').trim(); } };
  sys('restart', 'nano-agent', 'sectors'); console.log('⏳ ننتظر 20 ثانية…'); await new Promise(r => setTimeout(r, 20000));
  const a = sys('is-active', 'nano-agent'), b = sys('is-active', 'sectors');
  if (a === 'active' && b === 'active') return console.log('✓ تم: القارئ والسكترات شغالين ومحدّثين');
  fs.copyFileSync(NANO + tag, NANO); fs.copyFileSync(SECT + tag, SECT); sys('restart', 'nano-agent', 'sectors');
  console.log(`✗ خدمة ما اشتغلت (${a} / ${b})، ورجّعت القديم. دزلي صورة هذا.`);
}
if (require.main === module) main().catch(e => stop(e.message)); else module.exports = { patchNano };
