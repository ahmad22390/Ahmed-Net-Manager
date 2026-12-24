'use strict';
// تحديث قارئ النانو بالسيرفر: باسورد خاص لكل مشترك (من مستند الأسرار، مفتاحه معرّف المشترك).
// يعدّل سطر قائمة المشتركين بس. إذا ما لكى المكان بالضبط، ما يغيّر شي.
const fs = require('fs'), { execFileSync } = require('child_process');
const NANO = process.env.T_NANO || '/root/nano-agent/nano-agent.js';
const stop = m => { console.log('✗ ' + m + '\nما تغيّر شي. دزلي صورة هذا.'); process.exit(1); };
let c = fs.readFileSync(NANO, 'utf8');
if (c.includes('percreds v1')) { console.log('✓ القارئ محدّث من قبل'); process.exit(0); }
if (!c.includes('secrets v1')) stop('القارئ بعده بدون تحديث الأسرار (secure-update)');
// 1) قائمة المشتركين: نضيف user/pass من الأسرار
const subRe = /kind: 'sub' \}/g, n = (c.match(subRe) || []).length;
if (n !== 1) stop(`ما لكيت قائمة المشتركين (${n})`);
c = c.replace(subRe, "kind: 'sub', user: SEC?.dev?.[s.id]?.user || '', pass: SEC?.dev?.[s.id]?.pass || '' } /* percreds v1 */");
// 2) لازم القراءة تستعمل user/pass مال الهدف (نفس اللي تسويه للأجهزة)
const uses = /readDevice\([^)]*\.(pass|user)[^)]*\)|readNano\([^)]*\.(pass|user)/.test(c) || /\b(s|t|d)\.pass\b/.test(c.replace(/kind: 'sub'[^}]*\}/, ''));
if (!uses) {
  const line = (c.match(/.*readDevice\(.*/) || [''])[0].trim().slice(0, 160);
  stop('القراءة ما تاخذ باسورد الهدف. السطر: ' + line);
}
const tmp = NANO + '.new.js';
fs.writeFileSync(tmp, c);
try { execFileSync(process.execPath, ['--check', tmp], { stdio: 'pipe' }); } catch { fs.unlinkSync(tmp); stop('فحص الكود فشل'); }
fs.unlinkSync(tmp);
fs.copyFileSync(NANO, NANO + '.bak-' + Date.now());
fs.writeFileSync(NANO, c);
try { execFileSync('systemctl', ['restart', 'nano-agent']); } catch {}
console.log('✓ تم: قارئ النانو صار يستعمل باسورد كل مشترك (إذا محطوط)، وبعدها الباسوردات العامة');
