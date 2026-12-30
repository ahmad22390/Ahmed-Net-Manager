'use strict';
// تحديث السيرفر: ينزّل مزامنة ساس وقارئ السكترات، يفحصهم، ويبدّلهم. إذا أي خدمة ما اشتغلت يرجّع القديم وحده
// الاستعمال: node update-server.js <commit>
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const REV = process.argv[2] || '', UNITS = process.env.T_UNITS || '/etc/systemd/system', WAIT = +process.env.T_WAIT || 25000;
const RAW = (process.env.T_RAW || 'https://raw.githubusercontent.com/ahmad22390/Ahmed-Net-Manager/') + REV + '/';
const run = (c, a) => { try { return execFileSync(c, a, { stdio: 'pipe' }).toString().trim(); } catch (e) { return String(e.stdout || '').trim() || 'خطأ'; } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const stop = m => { console.log('✗ ' + m + '\nما تغيّر شي. دزلي صورة هذا.'); process.exit(1); };
// كل خدمة مع ملفها الحقيقي، من ملفات systemd نفسها
function find(file) {
  for (const u of fs.readdirSync(UNITS).filter(x => x.endsWith('.service'))) {
    const t = fs.readFileSync(path.join(UNITS, u), 'utf8'), cmd = (t.match(/^ExecStart=(.*)$/m) || [])[1] || '', arg = cmd.split(/\s+/).find(x => path.basename(x) === file);
    if (arg) { const f = path.resolve((t.match(/^WorkingDirectory=(.*)$/m) || [])[1]?.trim() || '/', arg); if (fs.existsSync(f)) return { unit: u.replace(/\.service$/, ''), file: f }; }
  }
  return null;
}
const check = code => { const tmp = path.join(require('os').tmpdir(), 'azo-check-' + process.pid + '.js'); fs.writeFileSync(tmp, code); try { execFileSync(process.execPath, ['--check', tmp], { stdio: 'pipe' }); return true; } catch { return false; } finally { fs.unlinkSync(tmp); } };
async function main() {
  if (!/^[0-9a-f]{40}$/.test(REV)) stop('رقم النسخة ناقص. انسخ الأمر كامل');
  const jobs = [];
  for (const [name, mark] of [['sas-sync.js', 'batchGet'], ['sectors.js', 'REBOOT_POLL = 30000'], ['wa-hub.js', 'repairBotMeta']]) {
    const at = find(name); if (!at) { console.log('· ' + name + ' ما منصّب على هذا السيرفر، نعبره'); continue; }
    const r = await fetch(RAW + name, { signal: AbortSignal.timeout(30000) }).catch(() => null); if (!r?.ok) stop('تعذر تنزيل ' + name);
    const code = await r.text(); if (!code.includes(mark) || !check(code)) stop('فحص ' + name + ' فشل');
    jobs.push({ ...at, code });
  }
  // مزامنة ساس تحتاج ملفات إيرثلنك يمها (agents.js وغيره): تنزل ويه نفس النسخة
  const sync = jobs.find(j => j.file.endsWith('sas-sync.js'));
  if (sync) for (const f of ['earthlink.js', 'xlsx.js', 'agents.js']) {
    const r = await fetch(RAW + 'earthlink/' + f, { signal: AbortSignal.timeout(30000) }).catch(() => null); if (!r?.ok) stop('تعذر تنزيل ' + f);
    const code = await r.text(); if (!check(code)) stop('فحص ' + f + ' فشل');
    jobs.push({ file: path.join(path.dirname(sync.file), f), unit: sync.unit, code, helper: true });
  }
  // قارئ النانو ما موجود بالمستودع: نخفف بس فحص الباسوردات من كل دقيقة لكل 5 دقائق
  const nano = find('nano-agent.js'), old = nano && fs.readFileSync(nano.file, 'utf8'), T = 'secTimer = setInterval(() => loadSec(), 60000)';
  if (old && old.split(T).length === 2) { const code = old.replace(T, T.replace('60000', '300000')); if (check(code)) jobs.push({ ...nano, code }); }
  if (!jobs.length) stop('ماكو شي نحدّثه');
  const tag = '.bak-' + Date.now();
  for (const j of jobs) if (fs.existsSync(j.file)) fs.copyFileSync(j.file, j.file + tag);
  for (const j of jobs) fs.writeFileSync(j.file, j.code);
  // تنظيف: نخلي آخر 3 نسخ قديمة بس لكل ملف
  for (const j of jobs) try {
    const dir = path.dirname(j.file), base = path.basename(j.file) + '.bak-';
    fs.readdirSync(dir).filter(f => f.startsWith(base)).sort((x, y) => +y.slice(base.length) - +x.slice(base.length)).slice(3).forEach(f => fs.unlinkSync(path.join(dir, f)));
  } catch {}
  const count = j => +(run('systemctl', ['show', '-p', 'NRestarts', '--value', j.unit]) || 0);
  for (const j of jobs.filter(x => !x.helper)) { run('systemctl', ['restart', j.unit]); j.n = count(j); }
  console.log('⏳ ننتظر شوية حتى نتأكد…'); await sleep(WAIT);
  const bad = jobs.filter(j => !j.helper && (run('systemctl', ['is-active', j.unit]) !== 'active' || count(j) > j.n));
  if (bad.length) {
    for (const j of jobs) if (fs.existsSync(j.file + tag)) fs.copyFileSync(j.file + tag, j.file);
    for (const j of jobs.filter(x => !x.helper)) run('systemctl', ['restart', j.unit]);
    console.log(`✗ ما اشتغلت: ${bad.map(j => j.unit).join('، ')}. رجّعت القديم. دزلي صورة هذا.`); process.exit(1);
  }
  console.log('✓ تم التحديث: ' + [...new Set(jobs.map(j => j.unit))].join('، '));
  if (old) { // توقيتات قارئ النانو بس، بدون أي باسورد
    const t = [...new Set(old.match(/(?:const|let)\s+[A-Z_]+\s*=\s*[\d.]+(?:\s*\*\s*[\d.e]+)*|set(?:Interval|Timeout)\([^\n]{0,60}?,\s*[\dA-Z_]+(?:\s*\*\s*\d+)*\)|sleep\([\w. *]+\)/g) || [])];
    console.log('--- توقيتات قارئ النانو ---\n' + t.slice(0, 25).map(x => x.slice(0, 90)).join('\n'));
  }
}
main().catch(e => stop(e.message));
