'use strict';
// تحديث السيرفر التلقائي: كل 10 دقائق يشوف آخر نسخة بـ GitHub. إذا الفحص (CI) نجح وتغيّرت ملفات السيرفر، يطبّق update-all.sh وحده
const fs = require('fs'), { execFileSync } = require('child_process');
const REPO = 'ahmad22390/Ahmed-Net-Manager', DIR = '/root/azo-auto', LAST = DIR + '/last', LOG = DIR + '/auto.log';
const SERVER = /^(sas-sync\.js|sectors\.js|wa-hub\.js|nano-percreds\.js|ubnt-probe\.js|sector-read\.js|update-server\.js|update-all\.sh|secure-update\.js|push\/|backup\/|bridge\/|sbgate\/|earthlink\/|rules\/|autoupdate\/)/;
const log = m => fs.appendFileSync(LOG, new Date().toLocaleString('en-GB', { timeZone: 'Asia/Baghdad' }) + ' ' + m + '\n');
const api = async p => { const r = await fetch('https://api.github.com/repos/' + REPO + p, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'azonet-auto' }, signal: AbortSignal.timeout(30000) }); if (!r.ok) throw new Error('GitHub ' + r.status); return r.json(); };
(async () => {
  fs.mkdirSync(DIR, { recursive: true });
  const sha = (await api('/commits/main')).sha, last = fs.existsSync(LAST) ? fs.readFileSync(LAST, 'utf8').trim() : '';
  if (!/^[0-9a-f]{40}$/.test(sha) || sha === last) return;
  // الفحص لازم يكون خالص وناجح، وإلا ننتظر الدورة الجاية
  const runs = (await api('/commits/' + sha + '/check-runs')).check_runs || [], check = runs.find(r => r.name === 'check');
  if (!check || check.status !== 'completed') return;
  if (check.conclusion !== 'success') { log('✗ ' + sha.slice(0, 7) + ' الفحص فشل، ما طبقته'); fs.writeFileSync(LAST, sha); return; }
  let need = !last;
  if (last) { const c = await api('/compare/' + last + '...' + sha); need = (c.files || []).some(f => SERVER.test(f.filename)) || (c.files || []).length >= 300; }
  if (!need) { fs.writeFileSync(LAST, sha); return; } // تغيير بالتطبيق بس: ما نعيد تشغيل الخدمات
  log('⏳ تحديث ' + sha.slice(0, 7));
  try {
    const sh = execFileSync('bash', ['-c', `curl -fsSL https://raw.githubusercontent.com/${REPO}/${sha}/update-all.sh | bash -s ${sha}`], { encoding: 'utf8', timeout: 15 * 60000, stdio: ['ignore', 'pipe', 'pipe'] });
    fs.writeFileSync(DIR + '/last-run.txt', sh); fs.writeFileSync(LAST, sha);
    log(/✗ ما اشتغلت/.test(sh) ? '✗ ' + sha.slice(0, 7) + ' خدمة ما اشتغلت، رجعت القديم' : '✓ ' + sha.slice(0, 7));
  } catch (e) { log('✗ ' + sha.slice(0, 7) + ' ' + String(e.message).slice(0, 200)); fs.writeFileSync(LAST, sha); }
})().catch(e => log('✗ ' + e.message));
