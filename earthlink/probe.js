'use strict';
// فحص لوحة إيرثلنك: يدخل بحساب الوكيل ويطلّع شكل صفحة المشتركين (الأعمدة وأول كم سطر)
// الاستعمال: node probe.js  (اليوزر والباسورد من /root/earthlink-panel.json)
const fs = require('fs');
const BASE = 'https://admin.earthlink.iq/';
const cfg = JSON.parse(fs.readFileSync(process.env.EL_CFG || '/root/earthlink-panel.json', 'utf8'));
const jar = new Map();
const cookie = () => [...jar].map(([k, v]) => k + '=' + v).join('; ');
const keep = r => { for (const c of r.headers.getSetCookie?.() || []) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar.set(kv.slice(0, i).trim(), kv.slice(i + 1)); } };
async function req(path, body) {
  let url = new URL(path, BASE).href;
  for (let hop = 0; hop < 6; hop++) {
    const r = await fetch(url, { method: body ? 'POST' : 'GET', redirect: 'manual', signal: AbortSignal.timeout(45000),
      headers: { Cookie: cookie(), 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) Chrome/120 Mobile', ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
      body: body ? new URLSearchParams(body).toString() : undefined });
    keep(r);
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { url = new URL(r.headers.get('location'), url).href; body = null; continue; }
    return { url, status: r.status, html: await r.text() };
  }
  throw new Error('تحويلات كثيرة');
}
const hidden = html => Object.fromEntries([...html.matchAll(/<input[^>]*type="hidden"[^>]*>/gi)].map(m => [(/name="([^"]+)"/.exec(m[0]) || [])[1], ((/value="([^"]*)"/.exec(m[0]) || [])[1] || '').replace(/&amp;/g, '&')]).filter(x => x[0]));
const text = s => s.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

(async () => {
  const login = await req('Login.aspx');
  console.log('كوكيز بعد فتح الصفحة:', [...jar.keys()].join(', ') || 'ماكو');
  const r = await req('Login.aspx', { __EVENTTARGET: '', __EVENTARGUMENT: '', ...hidden(login.html), 'Login1$UserName': cfg.user, 'Login1$Password': cfg.password, 'Login1$LoginButton': 'Login' });
  if (/Login1\$Password/.test(r.html)) {
    const body = text(r.html.replace(/<head[\s\S]*?<\/head>/i, '')).slice(0, 400);
    console.log('✗ الدخول فشل. اليوزر: ' + cfg.user + ' (' + cfg.user.length + ' حرف)، الباسورد ' + cfg.password.length + ' حرف');
    console.log('الحالة:', r.status, r.url.replace(BASE, ''), '· كوكيز:', [...jar.keys()].join(', '));
    console.log('نص الصفحة:', body);
    return;
  }
  console.log('✓ دخل. الصفحة بعد الدخول:', r.url.replace(BASE, ''));
  const links = [...new Set([...r.html.matchAll(/href="([^"#]*\.aspx[^"]*)"/gi)].map(m => m[1].replace(/&amp;/g, '&')))].slice(0, 25);
  console.log('الروابط:', links.join('  '));
  const page = await req(cfg.list || 'UserManagement.aspx?userst=1');
  console.log('\nصفحة المشتركين:', page.status, page.url.replace(BASE, ''), 'الحجم', page.html.length);
  const tables = [...page.html.matchAll(/<table[\s\S]*?<\/table>/gi)].map(m => m[0]).sort((a, b) => (b.match(/<tr/gi) || []).length - (a.match(/<tr/gi) || []).length);
  const t = tables[0] || '';
  const rows = [...t.matchAll(/<tr[\s\S]*?<\/tr>/gi)].map(m => [...m[0].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)].map(c => text(c[1]).slice(0, 40)));
  console.log('id الجدول:', (/id="([^"]+)"/.exec(t) || [])[1] || '-', '· عدد الأسطر:', rows.length);
  for (const row of rows.filter(x => x.length > 2).slice(0, 5)) console.log(' | ' + row.join(' | '));
  const pager = text((/class="[^"]*(?:rgPager|rgInfoPart|pager)[^"]*"[^>]*>([\s\S]{0,600})/i.exec(page.html) || [])[1] || '').slice(0, 160);
  if (pager) console.log('الصفحات:', pager);
  const exports = [...page.html.matchAll(/(?:name|id)="([^"]*(?:Export|Excel|Csv|Search|PageSize)[^"]*)"/gi)].map(m => m[1]);
  if (exports.length) console.log('أزرار:', [...new Set(exports)].slice(0, 12).join('  '));
})().catch(e => console.log('✗', e.message));
