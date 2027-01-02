'use strict';
process.env.TZ = process.env.TZ || 'Asia/Baghdad';
// قارئ السكترات: كل دقيقتين يقرأ قائمة المشتركين المتصلين على كل سكتر (الإشارة، CCQ، السرعة، الـ IP)
// ويحفظها بقاعدة أزو نت (مجموعة stations) حتى تظهر بالتطبيق من تفتح السكتر
const { execFile } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), https = require('https'), net = require('net'), crypto = require('crypto');
const APP = { apiKey: 'AIzaSyAfehiMROCjmBfHdM3BEyjUOl8yzpDkU9o', projectId: 'ahmed-f644f' };
const ROOT = (process.env.FB_DB || 'https://firestore.googleapis.com') + `/v1/projects/${APP.projectId}/databases/(default)/documents`;
const cfg = JSON.parse(fs.readFileSync(process.env.AGENT_CFG || '/root/nano-agent/config.json', 'utf8'));
const EVERY = 2 * 60000;
const log = (...a) => console.log(new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Baghdad' }), ...a);
const get = (u, init = {}) => fetch(u, { signal: AbortSignal.timeout(30000), ...init });
const within = (p, ms, msg = 'timeout') => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(msg)), ms))]);
const num = v => { const m = String(v ?? '').match(/-?\d+(\.\d+)?/); return m ? Number(m[0]) : null; };
const list = v => String(v ?? '').split(/[,،]/).map(x => x.trim()).filter(Boolean);

// ---------- Firebase ----------
let ses = null, TP = '';
async function token() {
  if (ses && ses.exp - 120000 > Date.now()) return ses.token;
  const r = await get(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${APP.apiKey}`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: cfg.email, password: cfg.password, returnSecureToken: true }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('Firebase: ' + (j.error?.message || r.status));
  ses = { token: j.idToken, uid: j.localId, exp: Date.now() + (+j.expiresIn || 3600) * 1000 };
  return ses.token;
}
const auth = async () => ({ Authorization: 'Bearer ' + await token(), 'Content-Type': 'application/json' });
async function tenant() {
  if (TP) return TP;
  await token();
  const r = await get(`${ROOT}/invites/${encodeURIComponent(cfg.email.toLowerCase())}`, { headers: await auth() });
  const j = r.ok ? await r.json() : null;
  return (TP = 'tenants/' + (j?.fields?.tenant?.stringValue || ses.uid));
}
async function readCollection(name) {
  const r = await get(`${ROOT}/${await tenant()}:runQuery`, { method: 'POST', headers: await auth(), body: JSON.stringify({ structuredQuery: {
    from: [{ collectionId: 'docs' }], where: { fieldFilter: { field: { fieldPath: 'collection' }, op: 'EQUAL', value: { stringValue: name } } } } }) });
  const res = await r.json().catch(() => null);
  if (!r.ok || !Array.isArray(res)) throw new Error('Firebase قراءة: ' + (res?.error?.message || r.status));
  return res.filter(x => x.document && !x.document.fields?.deleted?.booleanValue)
    .map(x => { try { return JSON.parse(x.document.fields.data.stringValue); } catch { return null; } }).filter(Boolean);
}
async function readDoc(name) {
  const r = await get(`${ROOT}/${await tenant()}/docs/${name}`, { headers: await auth() });
  if (!r.ok) return null;
  try { return JSON.parse((await r.json()).fields.data.stringValue); } catch { return null; }
}
// باسوردات الأجهزة: من مستند الأسرار (صاحب الشغل بس)، وإذا بعدها ما انتقلت من الإعدادات
async function secrets() {
  const r = await get(`${ROOT}/${await tenant()}/secrets/main`, { headers: await auth() });
  if (r.ok) return JSON.parse((await r.json()).fields.data.stringValue);
  if (r.status !== 404 && r.status !== 403) throw new Error('Firebase أسرار: ' + r.status);
  return { devCreds: (await readDoc('settings__main'))?.devCreds || {}, dev: {} };
}
async function writeDocs(col, items) {
  if (!items.length) return;
  const t = await tenant();
  const writes = items.map(it => ({
    update: { name: `projects/${APP.projectId}/databases/(default)/documents/${t}/docs/${(col + '__' + it.id).replace(/\//g, '_')}`, fields: {
      collection: { stringValue: col }, id: { stringValue: it.id }, data: { stringValue: JSON.stringify(it) }, deleted: { booleanValue: false } } },
    updateTransforms: [{ fieldPath: 'updated_at', setToServerValue: 'REQUEST_TIME' }] }));
  const r = await get(`${ROOT}:commit`, { method: 'POST', headers: await auth(), body: JSON.stringify({ writes }) });
  if (!r.ok) throw new Error('Firebase حفظ: ' + r.status);
}

// ---------- Ubiquiti airOS ----------
function request(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url), lib = u.protocol === 'https:' ? https : http;
    const opts = { method, timeout: 8000, headers: { ...headers, ...(body != null && { 'Content-Length': Buffer.byteLength(body) }) } };
    if (lib === https) Object.assign(opts, { rejectUnauthorized: false, minVersion: 'TLSv1', ciphers: 'DEFAULT:@SECLEVEL=0',
      secureOptions: crypto.constants.SSL_OP_LEGACY_SERVER_CONNECT });
    const req = lib.request(u, opts, res => {
      const chunks = []; res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}
const cookies = (res, jar = {}) => { for (const c of [].concat(res.headers['set-cookie'] || [])) { const kv = c.split(';')[0], i = kv.indexOf('='); if (i > 0) jar[kv.slice(0, i).trim()] = kv.slice(i + 1).trim(); } return jar; };
const cookieHeader = jar => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
const json = t => { try { return JSON.parse(t); } catch { return null; } };
// يرجع هيدرز جلسة مسجلة، أو null إذا الطريقة ما تناسب الجهاز
async function airosLogin(base, user, pass) {
  const r = await request(base + '/api/auth', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `username=${encodeURIComponent(user)}&password=${encodeURIComponent(pass)}` });
  if (r.status === 401 || r.status === 403) throw new Error('باسورد غلط');
  if (r.status === 200) { const csrf = r.headers['x-csrf-id']; return { Cookie: cookieHeader(cookies(r)), ...(csrf && { 'X-CSRF-ID': csrf }) }; }
  const page = await request(base + '/login.cgi'), jar = cookies(page), sid = crypto.randomBytes(16).toString('hex');
  if (!Object.keys(jar).some(k => /^AIROS_/.test(k))) jar.AIROS_SESSIONID = sid;
  const named = (page.text.match(/AIROS_[A-Za-z0-9]{4,}/) || [])[0];
  if (named && !jar[named]) jar[named] = sid;
  const b = '----azonet' + Date.now(), part = (k, v) => `--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`;
  const r2 = await request(base + '/login.cgi', { method: 'POST', headers: { 'Content-Type': 'multipart/form-data; boundary=' + b, Cookie: cookieHeader(jar) },
    body: part('uri', '/sta.cgi') + part('username', user) + part('password', pass) + `--${b}--\r\n` });
  cookies(r2, jar);
  if (r2.status === 200 && /invalid|incorrect|wrong/i.test(r2.text)) throw new Error('باسورد غلط');
  return { Cookie: cookieHeader(jar) };
}
// معلومات السكتر نفسه (المعالج، الذاكرة، التردد ...) من status.cgi، لـ airOS 6 و 8
const pct = v => v == null || !isFinite(v) ? null : Math.max(0, Math.min(100, Math.round(v)));
function airosInfo(s, stats) {
  if (!s?.host) return null;
  const h = s.host, w = s.wireless || {}, p = w.polling || {}, ifs = s.interfaces || [];
  const eth = ifs.find(i => /^eth\d/.test(i.ifname) && i.status?.plugged) || ifs.find(i => /^eth\d/.test(i.ifname));
  const bytes = list => { const i = (list || []).find(x => /^(ath|wifi|wlan)\d/.test(x.ifname) && (x.stats || x.status)?.tx_bytes != null), b = i && (i.stats || i.status); return b ? [num(b.tx_bytes), num(b.rx_bytes)] : null; };
  const ccq = num(w.ccq);
  return { model: String(h.devmodel || '').trim(), fw: h.fwversion || '', cpu: pct(num(h.cpuload)), mem: h.totalram ? pct((h.totalram - h.freeram) / h.totalram * 100) : null, temp: num(h.temperature) || null,
    ccq: ccq ? pct(ccq > 100 ? ccq / 10 : ccq) : null, quality: pct(num(p.quality)), capacity: pct(num(p.capacity)), use: p.use != null ? pct(num(p.use) / 10) : null,
    freq: num(w.frequency), bw: num(w.chanbw ?? w.chwidth), power: num(w.txpower), noise: num(w.noisef), signal: w.signal ? num(w.signal) : null, ssid: w.essid || '', mac: w.apmac || '', mode: ({ 'ap-ptmp': 'AP PtMP', 'ap-ptp': 'AP PtP', 'sta-ptmp': 'Station', 'sta-ptp': 'Station PtP', ap: 'AP', sta: 'Station' })[w.mode] || w.mode || '', band: w.ieeemode || w.opmode || '',
    uptime: num(h.uptime), lan: eth ? (eth.status?.plugged ? num(eth.status.speed) : 0) : null, bytes: bytes(ifs) || bytes(stats) };
}
async function airosStations(ip, users, passes) {
  let lastErr = 'ما يوصل';
  for (const scheme of ['https', 'http']) {
    const base = `${scheme}://${ip}`;
    for (const user of users) for (const pass of passes) {
      try {
        const h = await airosLogin(base, user, pass);
        const s = await request(base + '/sta.cgi', { headers: h }), arr = json(s.text);
        if (Array.isArray(arr)) {
          const st = json((await request(base + '/status.cgi', { headers: h }).catch(() => ({}))).text || '');
          let info = airosInfo(st);
          if (info && !info.bytes) info = airosInfo(st, json((await request(base + '/ifstats.cgi', { headers: h }).catch(() => ({}))).text || '')?.interfaces);
          return { info, list: arr.map(x => ({
          mac: x.mac || '', ip: x.lastip || x.remote?.ipaddr?.[0] || '', name: x.remote?.hostname || x.name || x.hostname || '',
          signal: num(x.signal), ccq: num(x.ccq ?? x.airmax?.quality), tx: num(x.tx_rate ?? x.txrate ?? x.tx), rx: num(x.rx_rate ?? x.rxrate ?? x.rx),
          rsig: num(x.remote?.signal), lat: num(x.tx_latency ?? x.remote?.tx_latency), model: x.remote?.platform || '',
          lan: (e => !e ? null : e.plugged === false || e.plugged === 0 ? 0 : num(e.speed))((x.remote?.ethlist || [])[0]),
          uptime: num(x.uptime), distance: num(x.distance) })) };
        }
        lastErr = /login/i.test(s.text) ? 'باسورد غلط' : 'رد غير مفهوم';
      } catch (e) { lastErr = e.message; if (!/باسورد/.test(e.message)) break; }
    }
  }
  throw new Error(/timeout|EHOSTUNREACH|ECONNREFUSED|ENETUNREACH|ECONNRESET/.test(lastErr) ? 'ما يوصل' : lastErr);
}

// ---------- MikroTik (API 8728) ----------
function encLen(n) {
  if (n < 0x80) return Buffer.from([n]);
  if (n < 0x4000) return Buffer.from([(n >> 8) | 0x80, n & 0xff]);
  if (n < 0x200000) return Buffer.from([(n >> 16) | 0xc0, (n >> 8) & 0xff, n & 0xff]);
  return Buffer.from([(n >>> 24) | 0xe0, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]);
}
function mtSession(ip) {
  const [host, port = '8728'] = ip.split(':');
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host, port: +port });
    let buf = Buffer.alloc(0), sentence = [], waiting = null, replies = [], done = false;
    const fail = e => { if (waiting) { waiting.reject(e); waiting = null; } else if (!done) reject(e); sock.destroy(); };
    sock.setTimeout(8000, () => fail(new Error('timeout')));
    sock.on('error', fail);
    sock.on('close', () => fail(new Error('انقطع الاتصال')));
    sock.on('data', d => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        if (!buf.length) break;
        const b = buf[0]; let len, hdr;
        if (b < 0x80) { len = b; hdr = 1; }
        else if (b < 0xc0) { if (buf.length < 2) break; len = ((b & 0x3f) << 8) | buf[1]; hdr = 2; }
        else if (b < 0xe0) { if (buf.length < 3) break; len = ((b & 0x1f) << 16) | (buf[1] << 8) | buf[2]; hdr = 3; }
        else { if (buf.length < 4) break; len = ((b & 0x0f) << 24) | (buf[1] << 16) | (buf[2] << 8) | buf[3]; hdr = 4; }
        if (buf.length < hdr + len) break;
        const w = buf.subarray(hdr, hdr + len).toString('utf8'); buf = buf.subarray(hdr + len);
        if (w !== '') { sentence.push(w); continue; }
        const [kind, ...rest] = sentence; sentence = [];
        const obj = {}; for (const x of rest) { const i = x.indexOf('=', 1); if (x[0] === '=' && i > 0) obj[x.slice(1, i)] = x.slice(i + 1); }
        if (kind === '!re') replies.push(obj);
        else if (kind === '!trap') replies.trap = obj.message || 'trap';
        else if (kind === '!done' || kind === '!fatal') {
          const r = replies; r.done = obj; replies = [];
          if (kind === '!fatal') r.trap = rest.join(' ');
          if (waiting) { const wt = waiting; waiting = null; wt.resolve(r); }
        }
      }
    });
    sock.on('connect', () => { done = true; resolve({
      cmd: ws => new Promise((res, rej) => { if (sock.destroyed) return rej(new Error('انقطع الاتصال')); waiting = { resolve: res, reject: rej };
        sock.write(Buffer.concat([...ws.flatMap(w => { const b = Buffer.from(w, 'utf8'); return [encLen(b.length), b]; }), Buffer.from([0])])); }),
      quiet: ms => sock.setTimeout(ms), // أوامر ترد ببطء (Scan)
      close: () => { done = true; waiting = null; sock.removeAllListeners('close'); sock.destroy(); } }); });
  });
}
const mtRate = v => { const m = String(v ?? '').match(/([\d.]+)\s*([GM])/i); return m ? Math.round(+m[1] * (/g/i.test(m[2]) ? 1000 : 1)) : null; };
// تفاصيل إضافية للمايكروتك: الحرارة والفولتية، وضع البث، الباند، المنافذ وسرعتها هسه
const mtHealth = rows => { const o = {}; for (const r of rows || []) { if (r.name != null && r.value != null) o[r.name] = r.value; else Object.assign(o, r); } return { temp: num(o.temperature ?? o['cpu-temperature'] ?? o['board-temperature1']), volt: num(o.voltage) }; };
const mtMode = m => ({ 'ap-bridge': 'AP Bridge', 'bridge': 'Bridge', 'station': 'Station', 'station-bridge': 'Station Bridge', 'station-pseudobridge': 'Station Pseudo', 'ap': 'AP', 'station-wds': 'Station WDS' })[m] || m || '';
const mtIfaces = (all, mon) => (all || []).filter(i => /ether|bridge|wlan|wifi|sfp|vlan/i.test(i.type + ' ' + i.name)).slice(0, 8).map(i => ({ name: i.name, type: i.type || '', up: i.running === 'true', off: i.disabled === 'true',
  speed: i.name === 'ether1' && mon ? (mon.status === 'link-ok' ? mtRate(mon.rate) : 0) : null, tx: num(i['tx-byte']), rx: num(i['rx-byte']) }));
const mtExtra = (health, wl, all, reg, mon, traffic) => {
  const ccqs = (reg || []).map(x => num(x['tx-ccq'])).filter(v => v != null), t = traffic || {};
  return { ...mtHealth(health), mode: mtMode(wl['mode'] || wl['configuration.mode'] || ''), band: wl.band || wl['channel.band'] || '', ccq: ccqs.length ? pct(ccqs.reduce((a, b) => a + b, 0) / ccqs.length) : null,
    ifaces: mtIfaces(all, mon), ethDown: num(t['rx-bits-per-second']) != null ? +(num(t['rx-bits-per-second']) / 1e6).toFixed(1) : null, ethUp: num(t['tx-bits-per-second']) != null ? +(num(t['tx-bits-per-second']) / 1e6).toFixed(1) : null };
};
const retryOf = x => { const n = k => Number(String(x[k] || '').split(',')[0]), f = n('frames'), h = n('hw-frames'); return f > 200 && h >= f ? Math.round((h / f - 1) * 100) : null; }; // نسبة الإرسال المعاد
const mtUptime = v => { let s = 0; for (const [, n, u] of String(v || '').matchAll(/(\d+)([wdhms])/g)) s += n * { w: 604800, d: 86400, h: 3600, m: 60, s: 1 }[u]; return s || null; };
async function mikrotikStations(ip, users, passes) {
  let lastErr = '';
  for (const user of users) for (const pass of passes.length ? passes : ['']) {
    const a = await mtSession(ip);
    try {
      let r = await a.cmd(['/login', '=name=' + user, '=password=' + pass]);
      if (!r.trap && r.done?.ret) {
        const md5 = crypto.createHash('md5').update(Buffer.concat([Buffer.from([0]), Buffer.from(pass), Buffer.from(r.done.ret, 'hex')])).digest('hex');
        r = await a.cmd(['/login', '=name=' + user, '=response=00' + md5]);
      }
      if (r.trap) { lastErr = r.trap; continue; }
      for (const path of ['/interface/wireless/registration-table/print', '/interface/wifi/registration-table/print', '/interface/wifiwave2/registration-table/print']) {
        const reg = await a.cmd([path]);
        if (reg.trap) continue;
        const one = async p => { const z = await a.cmd([p]).catch(() => []); return z.trap ? [] : z; };
        const res = (await one('/system/resource/print'))[0] || {}, wl = (await one(path.replace('/registration-table', '')))[0] || {};
        const all = await one('/interface/print'), wi = all.filter(i => /wlan|wifi|wireless/i.test(i.type + ' ' + i.name));
        const tot = num(res['total-memory']);
        const tr = await a.cmd(['/interface/monitor-traffic', '=interface=ether1', '=once=']).catch(() => []), em = await a.cmd(['/interface/ethernet/monitor', '=numbers=ether1', '=once=']).catch(() => []);
        const ex = mtExtra(await one('/system/health/print'), wl, all, reg, em.trap ? null : em[0], tr.trap ? null : tr[0]);
        const info = { ...ex, model: res['board-name'] || '', fw: res.version || '', cpu: pct(num(res['cpu-load'])), mem: tot ? pct((tot - num(res['free-memory'])) / tot * 100) : null,
          freq: num(wl.frequency), bw: num(wl['channel-width']), power: num(wl['tx-power']), ssid: wl.ssid || '', uptime: mtUptime(res.uptime),
          bytes: wi.length ? [wi.reduce((n, i) => n + (num(i['tx-byte']) || 0), 0), wi.reduce((n, i) => n + (num(i['rx-byte']) || 0), 0)] : null };
        return { info, list: reg.map(x => ({ mac: x['mac-address'] || '', ip: x['last-ip'] || '', name: x['radio-name'] || x.comment || '',
          signal: num(x['signal-strength'] ?? x.signal), ccq: num(x['tx-ccq']), tx: mtRate(x['tx-rate']), rx: mtRate(x['rx-rate']),
          uptime: mtUptime(x.uptime), distance: num(x.distance), rsig: num(x['tx-signal-strength']), retry: retryOf(x) })) };
      }
      return { info: null, list: [] };
    } finally { a.close(); }
  }
  throw new Error(/invalid|cannot log/i.test(lastErr) ? 'باسورد غلط' : 'رفض الدخول: ' + lastErr);
}

// ---------- الريبوت ----------
// التطبيق يحط الطلب بمجموعة rebootq، وهنا ينسحب وينفذ مرة وحدة بس، وتنكتب النتيجة بمجموعة reboots
const sleep = ms => new Promise(r => setTimeout(r, ms));
const REBOOT_POLL = 30000, REBOOT_MAX_AGE = 120000;
const T = { down: +process.env.T_DOWN || 60000, back: +process.env.T_BACK || 300000, step: +process.env.T_STEP || 3000 };
const unreachable = e => /timeout|EHOSTUNREACH|ECONNREFUSED|ENETUNREACH|ECONNRESET|EPROTO|socket hang up|SSL/i.test(e.message);
const pickList = (...a) => [...new Set(a.flat())];

async function airosOpen(host, users, passes) {
  let err = 'ما يوصل';
  for (const scheme of ['https', 'http']) {
    const base = `${scheme}://${host}`;
    for (const user of users) for (const pass of passes) {
      try {
        const h = await airosLogin(base, user, pass);
        // نتأكد إن الدخول صحيح وإن الجهاز Ubiquiti قبل أي أمر
        const st = json((await request(base + '/status.cgi', { headers: h })).text);
        if (st?.host) return { base, h, user, pass, uptime: num(st.host.uptime) };
        err = 'باسورد غلط';
      } catch (e) { if (unreachable(e)) break; err = e.message; }
    }
  }
  throw new Error(err);
}
async function airosReboot(s) {
  // airOS 6 يحتاج أحياناً token من الصفحة
  const page = await request(s.base + '/index.cgi', { headers: s.h }).catch(() => null);
  const tag = (page?.text.match(/<input[^>]*name=["']?token["']?[^>]*>/i) || [])[0] || '';
  const tok = (tag.match(/value=["']?([^"'\s>]+)/i) || [])[1];
  const r = await request(s.base + '/reboot.cgi', { method: 'POST', headers: { ...s.h, 'Content-Type': 'application/x-www-form-urlencoded', Referer: s.base + '/index.cgi' },
    body: 'reboot=yes' + (tok ? '&token=' + encodeURIComponent(tok) : '') }).catch(e => ({ status: 0, text: e.message }));
  log('reboot.cgi', r.status);
}
// الطريقة الثانية إذا الويب ما طفّى الجهاز
function sshReboot(host, user, pass) {
  if (!/^[\w.-]+$/.test(user) || user[0] === '-') return Promise.resolve();
  const ask = path.join(os.tmpdir(), `azo-ask-${process.pid}.sh`);
  fs.writeFileSync(ask, '#!/bin/sh\nprintf "%s\\n" "$AZO_PW"\n', { mode: 0o700 });
  return new Promise(res => execFile('ssh', ['-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null', '-o', 'ConnectTimeout=8', '-o', 'NumberOfPasswordPrompts=1',
    '-o', 'PubkeyAuthentication=no', '-o', 'HostKeyAlgorithms=+ssh-rsa', '-o', 'KexAlgorithms=+diffie-hellman-group1-sha1,diffie-hellman-group14-sha1', '-o', 'Ciphers=+aes128-cbc',
    '-l', user, host, 'reboot'], { timeout: 20000, env: { ...process.env, SSH_ASKPASS: ask, SSH_ASKPASS_REQUIRE: 'force', DISPLAY: ':0', AZO_PW: pass } },
    () => { try { fs.unlinkSync(ask); } catch {} res(); }));
}
async function mikrotikOpen(ip, users, passes) {
  let err = 'باسورد غلط';
  for (const user of users) for (const pass of passes.length ? passes : ['']) {
    const a = await mtSession(ip);
    try {
      let r = await a.cmd(['/login', '=name=' + user, '=password=' + pass]);
      if (!r.trap && r.done?.ret) {
        const md5 = crypto.createHash('md5').update(Buffer.concat([Buffer.from([0]), Buffer.from(pass), Buffer.from(r.done.ret, 'hex')])).digest('hex');
        r = await a.cmd(['/login', '=name=' + user, '=response=00' + md5]);
      }
      if (!r.trap) return a;
      a.close();
    } catch (e) { a.close(); err = e.message; }
  }
  throw new Error(err);
}
const tcpUp = (host, port) => new Promise(res => {
  const s = net.connect({ host, port }); const end = v => { s.destroy(); res(v); };
  s.setTimeout(4000, () => end(false)); s.on('connect', () => end(true)); s.on('error', () => end(false));
});
// ينتظر الجهاز يطفي: مرتين ورا بعض بدون رد
async function waitDown(alive, ms) {
  let miss = 0;
  for (const end = Date.now() + ms; Date.now() < end; await sleep(T.step)) { miss = await alive() ? 0 : miss + 1; if (miss >= 2) return true; }
  return false;
}
async function waitBack(alive, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(T.step)) if (await alive()) return true;
  return false;
}
async function target(q, sec) {
  if (q.kind === 'device') {
    const d = await readDoc('devices__' + String(q.id).replace(/\//g, '_'));
    if (!d?.ip || d.type !== 'sector') throw new Error('السكتر مو موجود');
    return { ip: d.ip, brand: d.brand || 'auto', user: sec.dev?.[d.id]?.user || d.user, pass: sec.dev?.[d.id]?.pass || d.pass };
  }
  const s = await readDoc('subs__' + String(q.id).replace(/\//g, '_'));
  if (!s?.id) throw new Error('المشترك مو موجود');
  // IP الجلسة يتبدل: إذا المشترك فاصل ممكن صار لغيره، فما نسوي ريبوت لجهاز شخص ثاني
  if (!s.nanoIp && !s.online) throw new Error('المشترك غير متصل هسه');
  return { ip: s.nanoIp || s.ip, brand: 'auto' };
}
async function runReboot(q, set) {
  const sec = await secrets(), t = await target(q, sec), full = String(t.ip || '').trim(), host = full.split(':')[0];
  if (!/^[0-9a-zA-Z][0-9a-zA-Z.-]*$/.test(host)) throw new Error('الجهاز ما عنده IP صحيح');
  const c = sec.devCreds || {};
  const ubnt = () => airosOpen(host, pickList(list(t.user), list(c.nanoUser), list(cfg.nanoUser), 'ubnt'), pickList(list(t.pass), list(c.nanoPass), list(cfg.nanoPass)));
  const mtIp = /:/.test(full) ? full : host + ':8728';
  const mt = () => mikrotikOpen(mtIp, pickList(list(t.user), list(c.mtUser), list(cfg.mtUser), 'admin'), pickList(list(t.pass), list(c.mtPass), list(cfg.mtPass), ''));
  let u = null, m = null;
  if (t.brand === 'mikrotik') m = await mt();
  else if (t.brand === 'ubnt') u = await ubnt();
  else try { u = await ubnt(); } catch (e) { try { m = await mt(); } catch (e2) { throw unreachable(e2) ? e : e2; } }
  let alive, down;
  if (m) {
    alive = () => tcpUp(host, +mtIp.split(':')[1]);
    let trap = '';
    await m.cmd(['/system/reboot']).then(r => { trap = r.trap || ''; }, () => {});
    m.close();
    if (trap) throw new Error('المايكروتك رفض: ' + trap);
    await set('sent'); down = await waitDown(alive, T.down);
  } else {
    alive = () => tcpUp(host, u.base.startsWith('https') ? 443 : 80);
    await airosReboot(u);
    await set('sent'); down = await waitDown(alive, T.down);
    if (!down) { log('الويب ما طفّاه، نجرب SSH'); await sshReboot(host, u.user, u.pass); down = await waitDown(alive, T.down); }
  }
  if (!down) throw new Error('الجهاز استلم الأمر بس ما طفى');
  await set('down');
  return await waitBack(alive, T.back) ? 'back' : 'lost';
}
// يحجز الطلب بشرط إنه ما تغيّر، حتى لو أكثر من نسخة شغالة ينفذ مرة وحدة
async function claim(doc, item, col = 'reboots') {
  const r = await get(`${ROOT}:commit`, { method: 'POST', headers: await auth(), body: JSON.stringify({ writes: [{
    update: { name: doc.name, fields: { collection: { stringValue: col }, id: { stringValue: item.id }, data: { stringValue: JSON.stringify(item) }, deleted: { booleanValue: false } } },
    currentDocument: { updateTime: doc.updateTime }, updateTransforms: [{ fieldPath: 'updated_at', setToServerValue: 'REQUEST_TIME' }] }] }) });
  return r.ok;
}
async function pollReboots() {
  const r = await get(`${ROOT}/${await tenant()}:runQuery`, { method: 'POST', headers: await auth(), body: JSON.stringify({ structuredQuery: {
    from: [{ collectionId: 'docs' }], where: { fieldFilter: { field: { fieldPath: 'collection' }, op: 'IN', value: { arrayValue: { values: [{ stringValue: 'rebootq' }, { stringValue: 'tuneq' }] } } } } } }) });
  const res = await r.json().catch(() => null);
  if (!r.ok || !Array.isArray(res)) throw new Error('Firebase قراءة: ' + (res?.error?.message || r.status));
  for (const { document: doc } of res.filter(x => x.document)) {
    const q = json(doc.fields?.data?.stringValue); if (!q?.id) continue;
    if (doc.fields.collection?.stringValue === 'tuneq') { await takeTune(doc, q); continue; }
    const item = { id: q.id, kind: q.kind, req: q.req, name: q.name, by: q.by, ts: Date.now(), status: 'run' };
    // طلب قديم (السيرفر جان طافي): ما ينفذ متأخر
    const old = Date.now() - Date.parse(doc.updateTime) > REBOOT_MAX_AGE;
    if (old) Object.assign(item, { status: 'fail', error: 'الطلب قديم، أرسله من جديد' });
    if (!await claim(doc, item) || old) continue;
    const set = (status, error = '') => writeDocs('reboots', [Object.assign(item, { status, error, ts: Date.now() })]).catch(e => log('خطأ:', e.message));
    log('ريبوت', q.name, '—', q.by);
    runReboot(q, set).then(s => { log('ريبوت', q.name, s); return set(s); }, e => { log('✗ ريبوت', q.name, e.message); return set('fail', unreachable(e) ? 'ما يوصل' : e.message); });
  }
}
async function rebootLoop() {
  for (;;) {
    try { await within(pollReboots(), 60000); } catch (e) { log('خطأ الريبوت:', e.message); }
    await sleep(REBOOT_POLL);
  }
}

// ---------- ترتيب الترددات (مايكروتك بس) ----------
// التطبيق يحط الطلب بمجموعة tuneq، والنتيجة تنكتب بمجموعة tunes. نوعين: scan (قراءة، بدون فصل) و apply (تغيير التردد)
const TUNE = { back: +process.env.T_TUNE_BACK || 180000, measure: +process.env.T_TUNE_MEASURE || 180000, step: +process.env.T_TUNE_STEP || 5000, scan: +process.env.T_TUNE_SCAN || 45, stable: 300 };
const GUARD = 'azonet-revert', GUARD_EVERY = '6m';
const tuning = new Set();
const okFreq = f => Number.isInteger(f) && f % 5 === 0 && f >= 5180 && f <= 5825 && !(f > 5590 && f < 5660); // 5600-5650 رادار الطقس
async function must(a, words) { const r = await a.cmd(words); if (r.trap) throw new Error('المايكروتك رفض: ' + r.trap); return r; }
async function tuneOpen(id) {
  const sec = await secrets(), t = await target({ kind: 'device', id }, sec), full = String(t.ip).trim(), c = sec.devCreds || {};
  if (t.brand === 'ubnt') throw new Error('هذا السكتر Ubiquiti، وترتيب الترددات للمايكروتك بس');
  return () => mikrotikOpen(/:/.test(full) ? full : full + ':8728', pickList(list(t.user), list(c.mtUser), list(cfg.mtUser), 'admin'), pickList(list(t.pass), list(c.mtPass), list(cfg.mtPass), ''));
}
async function apRadio(a) {
  const all = (await must(a, ['/interface/wireless/print'])).filter(w => /^(ap-bridge|bridge)$/.test(w.mode) && w.disabled !== 'true' && num(w.frequency) >= 5000);
  if (all.length !== 1) throw new Error(all.length ? 'أكو أكثر من بث على هذا الجهاز، غيّره من Winbox' : 'ماكو بث AP بتردد 5 گيگا على هذا الجهاز');
  if (!/^[\w.-]+$/.test(all[0].name)) throw new Error('اسم الوايرلس بيه رموز ما ينقبلن');
  return all[0];
}
// الترددات اللي يغطيها الفحص، حسب Scan List مال السكتر
function coverOf(v) {
  const out = [];
  for (const p of String(v || 'default').split(',').map(x => x.trim())) {
    const m = p.match(/^(\d{4})(?:-(\d{4}))?(?::\d+)?$/);
    if (m) out.push([+m[1], +(m[2] || m[1])]); else if (/default/.test(p)) out.push([5180, 5320], [5500, 5700], [5745, 5825]);
  }
  return out;
}
function netsOf(rows, own) {
  const by = new Map();
  for (const r of rows) {
    const mac = r.address || r['mac-address'], ch = String(r.channel || r.freq || r.frequency || '').match(/^(\d{4})(?:\/(\d+)(-[Cex]+)?)?/i), sig = num(r.sig ?? r['signal-strength'] ?? r.signal);
    if (!mac || mac === own || !ch || sig == null) continue;
    const w = ch[3] ? 20 * (ch[3].length - 1) : +(ch[2] || 20), o = by.get(mac);
    if (!o || sig > o.sig) by.set(mac, { mac, f: +ch[1], w: Math.max(20, w), sig, ssid: String(r.ssid || '').slice(0, 32), name: String(r['radio-name'] || '').slice(0, 24) });
  }
  return [...by.values()].sort((x, y) => x.f - y.f).slice(0, 80);
}
const mcsIn = v => [...String(v || '').matchAll(/mcs-(\d+)/g)].map(m => +m[1]).sort((a, b) => a - b), mcsOut = l => l.map(n => 'mcs-' + n).join(',');
const okMcs = l => Array.isArray(l) && l.length >= 5 && new Set(l).size === l.length && [0, 1, 2, 8, 9, 10].every(n => l.includes(n)) && l.every(n => Number.isInteger(n) && n >= 0 && n <= 23); // الواطي يبقى دائماً
async function runScan(q) {
  const a = await (await tuneOpen(q.dev))();
  try {
    const wl = await apRadio(a);
    a.quiet((TUNE.scan + 20) * 1000);
    // background=yes دائماً: إذا الجهاز ما يعرفها يرفض الأمر وما ينفصل أحد
    let r, why = '';
    for (const ref of ['=.id=' + wl['.id'], '=number=' + wl.name, '=numbers=' + wl.name]) { r = await a.cmd(['/interface/wireless/scan', ref, '=background=yes', '=duration=' + TUNE.scan]); if (!r.trap || r.length) break; why = r.trap; }
    if (!r.length && r.trap) throw new Error('المايكروتك رفض الفحص: ' + why);
    const nets = netsOf(r, wl['mac-address']);
    if (r.length && !nets.length) log('ردود الفحص ما انفهمت، الخانات:', Object.keys(r[0]).join(','));
    return { freq: num(wl.frequency), bw: wl['channel-width'] || '', mac: wl['mac-address'] || '', cover: coverOf(wl['scan-list']), mcs: mcsIn(wl['ht-supported-mcs']), nets };
  } finally { a.close(); }
}
const regOf = async a => (await must(a, ['/interface/wireless/registration-table/print'])).map(x => {
  return { mac: x['mac-address'], name: x['radio-name'] || x.comment || x['mac-address'], up: mtUptime(x.uptime) || 0, sig: num(x['signal-strength']), ccq: num(x['tx-ccq']), retry: retryOf(x) };
});
const guards = async a => (await must(a, ['/system/scheduler/print'])).filter(x => x.name === GUARD);
async function disarm(a) { for (const g of await guards(a)) await must(a, ['/system/scheduler/remove', '=.id=' + g['.id']]); if ((await guards(a)).length) throw new Error('المؤقت بعده موجود'); }
async function runApply(q, set) {
  if (q.ub) return runApplyUb(q, set);
  const R = q.act === 'rates', mcs = R && okMcs(q.mcs) ? [...q.mcs].sort((a, b) => a - b) : null, freq = Number(q.freq), from = Number(q.from), open = await tuneOpen(q.dev);
  if (R && !mcs) throw new Error('الريتات المطلوبة مو مسموحة');
  if (!R && !okFreq(freq)) throw new Error('تردد مو مسموح');
  let a = await open();
  const again = async f => { for (let i = 0; ; i++) { try { if (!a) a = await open(); return await f(a); } catch (e) { try { a?.close(); } catch {} a = null; if (i >= 2 || /رفض/.test(e.message)) throw e; await sleep(TUNE.step); } } };
  const quietly = f => again(f).catch(e => { log('ترتيب:', e.message); return null; });
  try {
    const wl = await apRadio(a), key = R ? 'ht-supported-mcs' : 'frequency', now = w => R ? mcsOut(mcsIn(w[key])) : String(num(w[key])), old = now(wl), want = R ? mcsOut(mcs) : String(freq), oldB = R ? mcsIn(wl['ht-basic-mcs']) : [];
    // الريتات الأساسية لازم تكون ضمن المدعومة، وإلا المايكروتك يرفض. فنغيّر الاثنين بأمر واحد ونرجّعهم سوا
    const keep = R ? (Array.isArray(q.basic) && q.basic.length ? q.basic : oldB).filter(n => mcs.includes(n)) : [], wantB = oldB.length ? mcsOut(keep.length ? keep : [0]) : '', put = (v, b) => ['/interface/wireless/set', '=.id=' + wl['.id'], `=${key}=${v}`, ...(b ? ['=ht-basic-mcs=' + b] : [])], oldBs = mcsOut(oldB);
    if (R && (!/n/i.test(String(wl.band || '').replace(/ghz/i, '')) || !mcsIn(old).length)) throw new Error('هذا البث مو وضع N، والريتات هنا لوضع N بس');
    if (R && old === want) throw new Error('الريتات أصلاً على هذا الوضع');
    if (!R && old !== String(from)) throw new Error(`التردد هسه ${old}، تغيّر من بعد الفحص. افحصه من جديد`);
    if (!R && old === want) throw new Error('السكتر أصلاً على هذا التردد');
    if (!R && !/^20mhz$/i.test(wl['channel-width'] || '')) throw new Error('عرض القناة مو 20MHz، غيّره من Winbox');
    if ((await guards(a)).length) throw new Error('أكو تغيير قبله بعده ما خلص، انتظر 6 دقايق');
    // نعتمد على المشتركين الثابتين بس، مو موبايل يشبك ويفصل
    const before = (await regOf(a)).filter(x => x.up >= TUNE.stable);
    if (!before.length) throw new Error('ماكو مشتركين متصلين من 5 دقايق حتى نتأكد من رجوعهم');
    // مؤقت داخل السكتر نفسه: يرجّع التردد القديم حتى لو انقطع السيرفر أو الـ VPN
    await must(a, ['/system/scheduler/add', '=name=' + GUARD, '=interval=' + GUARD_EVERY, `=on-event=/interface wireless set [find name="${wl.name}"] ${key}=${old}${oldBs ? ' ht-basic-mcs=' + oldBs : ''}; /system scheduler remove [find name="${GUARD}"]`]);
    const g = (await guards(a))[0];
    if (!g || !g['next-run'] || g.disabled === 'true') { await disarm(a).catch(() => {}); throw new Error('مؤقت الرجوع ما اشتغل، فما غيّرنا شي'); }
    const info = { total: before.length, back: 0, ...(R && { fromMcs: mcsIn(old), fromBasic: oldB }) };
    await set('moving', info);
    const t0 = Date.now(), r = await a.cmd(put(want, wantB)).catch(() => ({}));
    if (r.trap) { await disarm(a).catch(() => {}); throw new Error('المايكروتك رفض التغيير: ' + r.trap); }
    let miss = before, all = false;
    while (Date.now() - t0 < TUNE.back) {
      await sleep(TUNE.step);
      const now = await quietly(regOf); if (!now) continue;
      const here = new Set(now.map(x => x.mac)); miss = before.filter(x => !here.has(x.mac));
      if (before.length - miss.length !== info.back) { info.back = before.length - miss.length; set('moving', info); }
      if (miss.length) { all = false; continue; }
      if (all) break; all = true; // مرتين ورا بعض حتى نتأكد إنهم ثابتين
    }
    if (miss.length || !all) {
      const done = await quietly(async x => { await must(x, put(old, oldBs)); return now(await apRadio(x)) === old; });
      if (done) await quietly(disarm);
      return { status: done ? 'reverted' : 'lost', missing: miss.map(x => x.name).slice(0, 20), ...info };
    }
    const off = await quietly(async x => { await disarm(x); return true; });
    if (!off) return { status: 'lost', missing: [], ...info };
    await set('measure', info);
    await sleep(TUNE.measure);
    const after = new Map((await quietly(regOf) || []).map(x => [x.mac, x]));
    return { status: 'kept', ...info, rows: before.map(b => { const n = after.get(b.mac); return { name: b.name, b: [b.sig, b.ccq, b.retry], a: n ? [n.sig, n.ccq, n.retry] : null }; }).slice(0, 60) };
  } finally { try { a?.close(); } catch {} }
}
// ---------- تغيير تردد Ubiquiti (airOS 6) عن طريق SSH ----------
// iwconfig يغيّر بالذاكرة بس، ومؤقت داخل الجهاز يرجّع القديم. ما ينحفظ بالجهاز إلا بعد ما يرجعون المشتركين
const UB = { back: +process.env.T_UB_BACK || 240000, step: +process.env.T_UB_STEP || 8000, guard: +process.env.T_UB_GUARD || 480 };
function sshRun(host, user, pass, cmd, ms = 30000) {
  if (!/^[\w.-]+$/.test(user) || user[0] === '-') return Promise.reject(new Error('اسم المستخدم بيه رموز ما تنقبل'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azo-')), ask = path.join(dir, 'ask.sh');
  fs.writeFileSync(ask, '#!/bin/sh\nprintf "%s\\n" "$AZO_PW"\n', { mode: 0o700 });
  return new Promise((res, rej) => execFile(process.env.T_SSH || 'ssh', ['-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null', '-o', 'LogLevel=ERROR', '-o', 'ConnectTimeout=8', '-o', 'NumberOfPasswordPrompts=1',
    '-o', 'PubkeyAuthentication=no', '-o', 'HostKeyAlgorithms=+ssh-rsa', '-o', 'KexAlgorithms=+diffie-hellman-group1-sha1,diffie-hellman-group14-sha1', '-o', 'Ciphers=+aes128-cbc', '-l', user, host, cmd],
  { timeout: ms, env: { ...process.env, SSH_ASKPASS: ask, SSH_ASKPASS_REQUIRE: 'force', DISPLAY: ':0', AZO_PW: pass } },
  (e, out) => { fs.rmSync(dir, { recursive: true, force: true }); e && !/AZO:/.test(out || '') ? rej(new Error('ما كدر يدخل على الجهاز بـ SSH')) : res(out || ''); }));
}
const GHZ = f => (f / 1000).toFixed(3) + 'G';
const UB_FR = `fr() { iwconfig ath0 2>/dev/null | sed -n 's/.*Frequency[:=]\\([0-9.]*\\).*/\\1/p'; }; `;
const ubMove = (f, old, tok) => UB_FR + `R=/tmp/azo-rv
[ -e /var/run/testmode ] || [ -e $R.tok ] && { echo AZO:busy; exit; }
grep -q "^radio.1.freq=${old}$" /tmp/system.cfg || { echo AZO:cfg; exit; }
echo ${tok} > $R.tok
printf 'sleep ${UB.guard}\\n[ "$(cat /tmp/azo-rv.tok 2>/dev/null)" = ${tok} ] || exit 0\\niwconfig ath0 freq ${GHZ(old)}\\nrm -f /tmp/azo-rv.tok\\n' > $R.${tok}.sh
( trap '' HUP; sh $R.${tok}.sh ) </dev/null >/dev/null 2>&1 &
G=$!; sleep 1; kill -0 $G 2>/dev/null && [ -s $R.${tok}.sh ] || { rm -f $R.tok; echo AZO:guard; exit; }
iwconfig ath0 freq ${GHZ(f)}; sleep 2; echo "AZO:freq $(fr)"`;
const UB_NOW = UB_FR + 'echo "AZO:freq $(fr)"';
const ubBack = old => UB_FR + `iwconfig ath0 freq ${GHZ(old)}; sleep 2; F=$(fr); echo "AZO:freq $F"`;
const ubClear = 'rm -f /tmp/azo-rv.tok /tmp/azo-rv.*.sh; [ -e /tmp/azo-rv.tok ] && echo AZO:no || echo AZO:clear';
// نفس اللي يسويه حفظ airOS: system.cfg و running.cfg متطابقين، وبعدها cfgmtd
const ubSave = (f, old) => `cd /tmp; for x in system.cfg running.cfg; do sed 's/^radio\\.1\\.freq=${old}$/radio.1.freq=${f}/' $x > azo.$x && [ "$(grep -c "^radio.1.freq=${f}$" azo.$x)" = 1 ] && [ "$(wc -l < $x)" = "$(wc -l < azo.$x)" ] || { rm -f azo.*.cfg; echo AZO:nosave; exit; }; done
cat azo.system.cfg > system.cfg; cat azo.running.cfg > running.cfg; rm -f azo.*.cfg; cfgmtd -w -f /tmp/running.cfg -p /etc/ >/dev/null 2>&1 && echo AZO:saved || echo AZO:nosave`;
const ubMhz = out => { const m = out.match(/AZO:freq ([\d.]+)/); return m ? Math.round(+m[1] * 1000) : null; };
async function runApplyUb(q, set) {
  const freq = Number(q.freq), old = Number(q.from), sec = await secrets(), t = await target({ kind: 'device', id: q.dev }, sec), c = sec.devCreds || {}, host = String(t.ip).trim().split(':')[0];
  if (t.brand === 'mikrotik') throw new Error('هذا السكتر مايكروتك');
  if (!okFreq(freq) || !Number.isInteger(old) || old < 5150 || old > 5900) throw new Error('تردد مو مسموح');
  const u = await airosOpen(host, pickList(list(t.user), list(c.nanoUser), list(cfg.nanoUser), 'ubnt'), pickList(list(t.pass), list(c.nanoPass), list(cfg.nanoPass)));
  const read = () => airosStations(host, [u.user], [u.pass]), sh = (cmd, ms) => sshRun(host, u.user, u.pass, cmd, ms);
  const tries = async (f, n = 3) => { for (let i = 1; ; i++) try { return await f(); } catch (e) { if (i >= n) { log('ترتيب:', e.message); return null; } await sleep(UB.step); } };
  const first = await read(), info = first.info || {};
  if (!/(?:^|v)6\.\d/.test(info.fw || '')) throw new Error(`إصدار الجهاز ${info.fw || 'غير معروف'}، والتغيير انجرب على airOS 6 بس`);
  if (!/^AP/.test(info.mode || '')) throw new Error('الجهاز مو Access Point');
  if (info.freq !== old) throw new Error(`التردد هسه ${info.freq}، تغيّر من بعد الفحص. افتحه من جديد`);
  if (old === freq) throw new Error('السكتر أصلاً على هذا التردد');
  if (info.bw !== 20) throw new Error('عرض القناة مو 20MHz، غيّره من صفحة الجهاز');
  const before = first.list.filter(x => x.mac && (x.uptime || 0) >= TUNE.stable);
  if (!before.length && first.list.length) throw new Error('ماكو مشتركين متصلين من 5 دقايق حتى نتأكد من رجوعهم');
  if (ubMhz(await sh(UB_NOW).catch(() => '')) !== old) throw new Error('ما كدرنا نقرا التردد عن طريق SSH. تأكد إن SSH مفعّل بالجهاز (Services)');
  const st = { total: before.length, back: 0, mins: 4 }, tok = 't' + Date.now(), dead = Date.now() + (UB.guard - 60) * 1000;
  await set('moving', st);
  const t0 = Date.now(), out = await sh(ubMove(freq, old, tok)).catch(() => ''), why = (out.match(/AZO:(busy|cfg|guard)/) || [])[1];
  if (why) throw new Error({ busy: 'أكو تغيير قبله بعده ما خلص، انتظر 8 دقايق', cfg: 'إعدادات الجهاز ما تطابق التردد الحالي، غيّره من صفحة الجهاز', guard: 'مؤقت الرجوع ما اشتغل، فما غيّرنا التردد' }[why]);
  let miss = before, all = false;
  if (ubMhz(out) !== null && ubMhz(out) !== freq) miss = before; // الجهاز ما قبل التردد: نرجّعه
  else while (Date.now() - t0 < UB.back) {
    await sleep(UB.step);
    const r = await read().catch(() => null); if (!r?.info || (r.info.freq !== freq && ubMhz(await sh(UB_NOW).catch(() => '')) !== freq)) { all = false; continue; }
    const here = new Set(r.list.map(x => x.mac)); miss = before.filter(x => !here.has(x.mac));
    if (before.length - miss.length !== st.back) { st.back = before.length - miss.length; set('moving', st); }
    if (miss.length) { all = false; continue; }
    if (all) break; all = true;
  }
  if (miss.length || !all) {
    const done = await tries(async () => { if (ubMhz(await sh(ubBack(old))) !== old) throw new Error('ما رجع التردد'); return true; });
    if (done) await tries(() => sh(ubClear));
    return { status: done ? 'reverted' : 'lost', missing: miss.map(x => x.name || x.mac).slice(0, 20), ...st };
  }
  // نلغي المؤقت أول، وبعدها نحفظ. إذا ما كدرنا نلغيه، المؤقت يرجّع القديم والجهاز ما محفوظ بيه شي
  const off = Date.now() < dead && await tries(async () => { if (!/AZO:clear/.test(await sh(ubClear))) throw new Error('المؤقت بعده موجود'); return true; });
  if (!off) return { status: 'lost', missing: [], ...st };
  const saved = /AZO:saved/.test(await sh(ubSave(freq, old)).catch(() => ''));
  const row = x => [x.signal, x.ccq == null ? null : pct(x.ccq), null];
  if (!before.length) return { status: 'kept', ...st, saved, rows: [] };
  await set('measure', { ...st, saved });
  await sleep(TUNE.measure);
  const after = new Map(((await tries(read))?.list || []).map(x => [x.mac, x]));
  return { status: 'kept', ...st, saved, rows: before.map(b => ({ name: b.name || b.mac, b: row(b), a: after.has(b.mac) ? row(after.get(b.mac)) : null })).slice(0, 60) };
}
// فحص الترددات: 3 سكترات بنفس الوكت بس (السيرفر والـ VPN ما يتحملون 12 سوا)، وإذا طلع timeout نعيده مرة
let scanning = 0; const scanWait = [];
async function scanSlot(f) {
  if (scanning >= 3) await new Promise(r => scanWait.push(r));
  scanning++;
  try { return await f(); } finally { scanning--; scanWait.shift()?.(); }
}
const scanRetry = q => scanSlot(async () => { try { return await runScan(q); } catch (e) { if (!/timeout|ETIMEDOUT|ECONNRESET/i.test(e.message)) throw e; log('ترتيب: نعيد فحص', q.name, '(' + e.message + ')'); await sleep(5000); return runScan(q); } });
async function takeTune(doc, q) {
  const item = { id: q.id, dev: q.dev, act: q.act, req: q.req, name: q.name, by: q.by, freq: q.freq ?? null, from: q.from ?? null, ...(q.act === 'rates' && { mcs: q.mcs }), ts: Date.now(), status: 'run' };
  const bad = Date.now() - Date.parse(doc.updateTime) > REBOOT_MAX_AGE ? 'الطلب قديم، أرسله من جديد' : !['scan', 'apply', 'rates'].includes(q.act) || !q.dev ? 'طلب غير معروف' : tuning.has(q.dev) || (q.act !== 'scan' && tuning.has('*')) ? 'أكو شغل ثاني على السكترات، انتظر يخلص' : '';
  if (bad) Object.assign(item, { status: 'fail', error: bad });
  if (!await claim(doc, item, 'tunes') || bad) return;
  const keys = q.act !== 'scan' ? [q.dev, '*'] : [q.dev]; keys.forEach(k => tuning.add(k));
  let chain = Promise.resolve(); // الكتابات بالترتيب
  const set = (status, more = {}) => (chain = chain.then(() => writeDocs('tunes', [Object.assign(item, more, { status, ts: Date.now() })])).catch(e => log('خطأ:', e.message)));
  log('ترتيب', q.act, q.name, q.freq || '', '—', q.by);
  (q.act === 'scan' ? scanRetry(q).then(r => set('done', r)) : runApply(q, set).then(({ status, ...r }) => { log('ترتيب', q.name, status); return set(status, r); }))
    .catch(e => { log('✗ ترتيب', q.name, e.message); return set('fail', { error: unreachable(e) ? 'ما يوصل' : e.message }); })
    .finally(() => keys.forEach(k => tuning.delete(k)));
}

// ---------- الدورة ----------
let devices = [], creds = {}, loadedAt = 0;
// آخر 60 قراءة لكل سكتر (حوالي ساعتين) للرسم البياني: [الوقت، الإرسال، الاستقبال، المتصلين] بالميغا
const hist = new Map(), prev = new Map();
let histLoaded = false;
function track(id, info, clients) {
  const now = Date.now(), b = info?.bytes, p = prev.get(id); let tx = null, rx = null;
  if (b && p) {
    const sec = (now - p.ts) / 1000, rate = i => { const d = b[i] - p.b[i]; return d < 0 || sec < 5 ? null : Math.round(d * 8 / sec / 1e5) / 10; };
    tx = rate(0); rx = rate(1);
  }
  if (b) prev.set(id, { ts: now, b }); else prev.delete(id);
  const h = [...(hist.get(id) || []), [now, tx, rx, clients]].slice(-60); hist.set(id, h);
  return { tx, rx, hist: h };
}
async function load() {
  if (Date.now() - loadedAt < 10 * 60000 && devices.length) return;
  const sec = await secrets();
  devices = (await readCollection('devices')).filter(d => ['sector', 'link'].includes(d.type) && d.ip)
    .map(d => ({ ...d, user: sec.dev?.[d.id]?.user || d.user, pass: sec.dev?.[d.id]?.pass || d.pass }));
  creds = sec.devCreds || {};
  loadedAt = Date.now();
}
async function readSector(d) {
  const host = String(d.ip).trim(), brand = d.brand || 'auto';
  const pick = (own, app, local, def) => [...new Set([...list(own), ...list(app), ...list(local), def].filter(x => x != null))];
  const ubnt = () => airosStations(host.split(':')[0], pick(d.user, creds.nanoUser, cfg.nanoUser, 'ubnt'), pick(d.pass, creds.nanoPass, cfg.nanoPass));
  const mt = () => mikrotikStations(/:/.test(host) ? host : host + ':8728', pick(d.user, creds.mtUser, cfg.mtUser, 'admin'), pick(d.pass, creds.mtPass, cfg.mtPass, ''));
  if (brand === 'ubnt') return ubnt();
  if (brand === 'mikrotik') return mt();
  try { return await mt(); } catch (e) { if (/باسورد/.test(e.message)) throw e; return ubnt(); }
}
// الحفظ: فوراً إذا السكتر وقع أو رجع، وبعد 4 دقائق إذا تغيّر المتصلين، وإلا كل 10 دقائق (حتى ما تخلص حصة Firebase)
const saved = new Map();
function due(it, now = Date.now()) {
  const o = saved.get(it.id); if (!o || o.ok !== it.ok || o.error !== it.error || o.info?.freq !== it.info?.freq) return true;
  const age = now - o.ts + 5000; if (age >= 10 * 60000) return true;
  if (age < 4 * 60000) return false;
  const old = new Map(o.list.map(c => [c.mac || c.ip, c.signal]));
  return old.size !== it.list.length || it.list.some(c => !old.has(c.mac || c.ip) || Math.abs((old.get(c.mac || c.ip) ?? 0) - (c.signal ?? 0)) >= 6);
}
async function cycle() {
  await load();
  if (!histLoaded) { for (const s of await readCollection('stations')) if (Array.isArray(s.hist)) hist.set(s.id, s.hist); histLoaded = true; }
  const out = [];
  for (const d of devices) {
    let item;
    try { const { list: st, info } = await within(readSector(d), 45000), tr = track(d.id, info, st.length); if (info) delete info.bytes;
      item = { id: d.id, ts: Date.now(), ok: true, error: "", info: info && { ...info, txr: tr.tx, rxr: tr.rx }, hist: tr.hist, list: st.sort((a, b) => (b.signal ?? -999) - (a.signal ?? -999)) }; }
    catch (e) { item = { id: d.id, ts: Date.now(), ok: false, error: /ECONN|EHOST|ENET|timeout|انقطع/.test(e.message) ? 'ما يوصل' : e.message, hist: track(d.id, null, 0).hist, list: [] }; }
    out.push(item);
    log(item.ok ? '✓' : '✗', d.name, d.ip, item.ok ? `${item.list.length} متصل` : item.error);
  }
  const save = out.filter(x => due(x));
  await writeDocs('stations', save);
  for (const x of save) saved.set(x.id, x);
}
async function main() {
  log('قارئ السكترات — كل دقيقتين، والريبوت جاهز');
  rebootLoop();
  for (;;) {
    try { await within(cycle(), 5 * 60000, 'الدورة طولت'); } catch (e) { log('خطأ:', e.message); }
    await new Promise(r => setTimeout(r, EVERY));
  }
}
if (require.main === module) main();
module.exports = { mikrotikOpen, target, retryOf, due, saved, airosStations, mikrotikStations, airosInfo, track, cycle, runReboot, pollReboots, okFreq, secrets, readCollection, airosOpen, pickList, list, cfg, runScan, runApply, ubMove, ubBack, ubClear, ubSave, TUNE, coverOf, netsOf };
