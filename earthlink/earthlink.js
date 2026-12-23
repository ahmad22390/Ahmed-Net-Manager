'use strict';
// لوحة إيرثلنك (admin.earthlink.iq): يدخل بحساب الوكيل، ويصدّر كل المشتركين Excel مرة وحدة، ويرجعهم بشكل التطبيق.
// اللوحة تنفتح بس من الـ VPN مال إيرثلنك (openvpn-client@earthlink على السيرفر).
const { readSheet } = require('./xlsx');
const BASE = 'https://admin.earthlink.iq/';
const LIST = 'UserManagement.aspx?userst=1';

function session() {
  const jar = new Map();
  const cookie = () => [...jar].map(([k, v]) => k + '=' + v).join('; ');
  const keep = r => { for (const c of r.headers.getSetCookie?.() || []) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar.set(kv.slice(0, i).trim(), kv.slice(i + 1)); } };
  return async function req(path, body, raw) {
    let url = new URL(path, BASE).href;
    for (let hop = 0; hop < 6; hop++) {
      const r = await fetch(url, { method: body ? 'POST' : 'GET', redirect: 'manual', signal: AbortSignal.timeout(90000),
        headers: { Cookie: cookie(), 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) Chrome/120 Mobile', ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
        body: body ? new URLSearchParams(body).toString() : undefined });
      keep(r);
      if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { url = new URL(r.headers.get('location'), url).href; body = null; continue; }
      if (!r.ok) throw new Error('إيرثلنك: ' + r.status);
      return { url, type: r.headers.get('content-type') || '', buf: raw ? Buffer.from(await r.arrayBuffer()) : null, html: raw ? '' : await r.text() };
    }
    throw new Error('إيرثلنك: تحويلات كثيرة');
  };
}
const hidden = html => Object.fromEntries([...html.matchAll(/<input[^>]*type="hidden"[^>]*>/gi)]
  .map(m => [(/name="([^"]+)"/.exec(m[0]) || [])[1], ((/value="([^"]*)"/.exec(m[0]) || [])[1] || '').replace(/&amp;/g, '&')]).filter(x => x[0]));

// تاريخ Excel (أيام من 1899-12-30) بتوقيت بغداد
const excelDate = v => {
  const n = parseFloat(v);
  if (!isFinite(n) || n < 20000) return null;
  return Math.round((n - 25569) * 86400000) - 3 * 3600000;
};
const phone = v => {
  let d = String(v || '').replace(/[٠-٩]/g, c => '٠١٢٣٤٥٦٧٨٩'.indexOf(c)).replace(/\D/g, '');
  if (d.startsWith('964')) d = '0' + d.slice(3);
  return d.length >= 10 ? d : '';
};

async function fetchUsers({ user, password }) {
  const req = session();
  const login = await req('Login.aspx');
  const r = await req('Login.aspx', { __EVENTTARGET: '', __EVENTARGUMENT: '', ...hidden(login.html), 'Login1$UserName': user, 'Login1$Password': password, 'Login1$LoginButton': 'Login' });
  if (/Login1\$Password/.test(r.html)) throw new Error(/doesn.?t match/i.test(r.html) ? 'إيرثلنك: اليوزر أو الباسورد غلط' : 'إيرثلنك: الدخول فشل');
  const page = await req(LIST);
  const btn = /<input[^>]*name="([^"]*ExportToExcelButton)"[^>]*>/i.exec(page.html);
  if (!btn) throw new Error('إيرثلنك: ما لكيت زر التصدير');
  const val = (/value="([^"]*)"/.exec(btn[0]) || [])[1] || '';
  const x = await req(page.url, { __EVENTTARGET: '', __EVENTARGUMENT: '', ...hidden(page.html), [btn[1]]: val }, true);
  if (x.buf[0] !== 0x50 || x.buf[1] !== 0x4b) throw new Error('إيرثلنك: التصدير ما رجّع ملف Excel');
  const rows = readSheet(x.buf).filter(r => r.some(c => String(c).trim()));
  const h = rows.findIndex(r => r.some(c => /^user ?name$/i.test(String(c).trim())));
  if (h < 0) throw new Error('إيرثلنك: ما لكيت عمود UserName');
  const head = rows[h].map(c => String(c).trim().toLowerCase());
  const at = (...names) => head.findIndex(c => names.includes(c));
  const I = { user: at('username', 'user name'), plan: at('accountname'), status: at('accountstatus'), display: at('display name'),
    first: at('first name'), last: at('last name'), mobile: at('mobile phone'), cust: at('customer phone'), cust2: at('customer 2nd phone'),
    home: at('home phone'), exp: at('expiration date'), mac: at('usermac'), notes: at('usernotes') };
  const get = (row, i) => (i >= 0 ? String(row[i] ?? '').trim() : '');
  return rows.slice(h + 1).map(row => {
    const name = get(row, I.display) || [get(row, I.first), get(row, I.last)].filter(Boolean).join(' ');
    const out = { username: get(row, I.user), name, plan: get(row, I.plan),
      phone: phone(get(row, I.mobile)) || phone(get(row, I.cust)) || phone(get(row, I.cust2)) || phone(get(row, I.home)),
      expiry: excelDate(get(row, I.exp)) };
    const st = get(row, I.status);
    if (st) out.elStatus = st; // Active / Suspended …
    return out;
  }).filter(r => r.username);
}
module.exports = { fetchUsers, excelDate };
