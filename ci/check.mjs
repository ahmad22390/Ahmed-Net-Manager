// فحص قبل ما يوصل التعديل للناس: كود الـ JS سليم، ورقم الكاش تغيّر إذا تغيّرت ملفات التطبيق
import fs from 'fs'; import { execFileSync } from 'child_process'; import os from 'os'; import path from 'path';
let bad = 0; const fail = m => { console.log('✗ ' + m); bad++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chk-'));
const check = (name, code) => {
  const f = path.join(tmp, name.replace(/\W/g, '_') + '.js'); fs.writeFileSync(f, code);
  try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); } catch (e) { fail(name + '\n' + String(e.stderr).split('\n').slice(0, 5).join('\n')); }
};
const files = execFileSync('git', ['ls-files'], { encoding: 'utf8' }).split('\n').filter(Boolean);
for (const f of files) {
  if (f.startsWith('rules/') || f.startsWith('android/')) continue;
  if (f.endsWith('.js')) check(f, fs.readFileSync(f, 'utf8'));
  if (f.endsWith('.html')) {
    const html = fs.readFileSync(f, 'utf8'); let i = 0;
    for (const m of html.matchAll(/<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/g)) if (!/type=["']?(module|application\/(ld\+)?json)/.test(m[1])) check(`${f} script ${++i}`, m[2]);
  }
}
// رقم الكاش: إذا تغيّر index.html أو phone-reader.js بدون sw.js، التطبيق يبقى يفتح النسخة القديمة
const before = process.env.BEFORE;
if (before && !/^0+$/.test(before)) {
  let changed = [];
  try { changed = execFileSync('git', ['diff', '--name-only', before, 'HEAD'], { encoding: 'utf8' }).split('\n'); } catch { console.log('… ما گدرت أقارن بالنسخة القبلها'); }
  const app = ['index.html', 'phone-reader.js', 'manifest.webmanifest'], portal = ['my.html', 'my.webmanifest'];
  if (changed.some(f => app.includes(f)) && !changed.includes('sw.js')) fail('تغيّر التطبيق بس رقم الكاش (CACHE) بـ sw.js ما تغيّر');
  if (changed.some(f => portal.includes(f)) && !changed.includes('my-sw.js')) fail('تغيّرت بوابة المشترك بس رقم الكاش بـ my-sw.js ما تغيّر');
}
fs.rmSync(tmp, { recursive: true, force: true });
if (bad) { console.log(`\n${bad} مشكلة`); process.exit(1); }
console.log('✓ كلشي سليم');
