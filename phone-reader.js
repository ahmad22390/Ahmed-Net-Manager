'use strict';
// قارئ التليفون: يشتغل بس داخل تطبيق الأندرويد (AzoNative).
// لما الـ VPN شغال بتليفون الوكيل، يقرأ النانوات والسكترات مباشرة من التليفون. قراءة فقط، والشي الوحيد اللي يغيّره هو الريبوت لما المستخدم يضغطه ويأكد.
window.PhoneReader = (() => {
  const N = window.AzoNative;
  if (!N) return null;
  const SWEEP = 2 * 60000, LIVE = 4000, SERVER_FRESH = 3 * 60000, BAD_PW = 30 * 60000, PAR = 8;
  const num = v => { const m = String(v ?? '').match(/-?\d+(\.\d+)?/); return m ? Number(m[0]) : null; };
  const list = v => String(v ?? '').split(/[,،]/).map(x => x.trim()).filter(Boolean);
  const uniq = a => [...new Set(a)];
  const pct = v => v == null || !isFinite(v) ? null : Math.max(0, Math.min(100, Math.round(v)));
  const json = t => { try { return JSON.parse(t); } catch { return null; } };

  // ---------- الاتصال بالجزء الأصلي ----------
  let seq = 0; const pending = new Map();
  window.__azo = (id, text) => { const p = pending.get(id); pending.delete(id); p?.(json(text) || { error: 'رد غير مفهوم' }); };
  const native = (fn, arg) => new Promise((ok, no) => {
    const id = ++seq; pending.set(id, r => r.error ? no(new Error(r.error)) : ok(r)); N[fn](id, JSON.stringify(arg));
  });
  const vpnOn = () => { try { return !!N.vpn(); } catch { return false; } };

  // ---------- Ubiquiti airOS ----------
  const http = (url, o = {}) => native('http', { url, method: o.method || 'GET', headers: o.headers || {}, body: o.body ?? null });
  const take = (r, jar = {}) => { for (const c of r.cookies || []) { const kv = c.split(';')[0], i = kv.indexOf('='); if (i > 0) jar[kv.slice(0, i).trim()] = kv.slice(i + 1).trim(); } return jar; };
  const cookie = jar => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
  const FORM = 'application/x-www-form-urlencoded';
  const isPw = e => /باسورد/.test(e.message);
  async function airosLogin(base, user, pass) {
    const r = await http(base + '/api/auth', { method: 'POST', headers: { 'Content-Type': FORM }, body: `username=${encodeURIComponent(user)}&password=${encodeURIComponent(pass)}` });
    if (r.status === 401 || r.status === 403) throw new Error('باسورد غلط');
    if (r.status === 200) return { Cookie: cookie(take(r)), ...(r.csrf && { 'X-CSRF-ID': r.csrf }) };
    const page = await http(base + '/login.cgi'), jar = take(page);
    const sid = [...crypto.getRandomValues(new Uint8Array(16))].map(x => x.toString(16).padStart(2, '0')).join('');
    if (!Object.keys(jar).some(k => /^AIROS_/.test(k))) jar.AIROS_SESSIONID = sid;
    const named = (page.text.match(/AIROS_[A-Za-z0-9]{4,}/) || [])[0];
    if (named && !jar[named]) jar[named] = sid;
    const b = '----azonet' + Date.now(), part = (k, v) => `--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`;
    const r2 = await http(base + '/login.cgi', { method: 'POST', headers: { 'Content-Type': 'multipart/form-data; boundary=' + b, Cookie: cookie(jar) },
      body: part('uri', '/status.cgi') + part('username', user) + part('password', pass) + `--${b}--\r\n` });
    take(r2, jar);
    if (r2.status === 200 && /invalid|incorrect|wrong/i.test(r2.text)) throw new Error('باسورد غلط');
    return { Cookie: cookie(jar) };
  }
  const sessions = new Map(); // الجلسة تنحفظ بالذاكرة حتى ما نسجل دخول كل 4 ثواني
  async function airosStatus(host, users, passes) {
    const old = sessions.get(host);
    if (old) {
      const st = json((await http(old.base + '/status.cgi', { headers: old.h })).text);
      if (st?.host) return { ...old, st };
      sessions.delete(host);
    }
    let err = new Error('ما يوصل');
    for (const base of ['https://' + host, 'http://' + host]) {
      let reached = false;
      for (const user of users) for (const pass of passes) {
        if (err.down === base) break;
        try {
          const h = await airosLogin(base, user, pass); reached = true;
          const st = json((await http(base + '/status.cgi', { headers: h })).text);
          if (st?.host) { const s = { base, h }; sessions.set(host, s); return { ...s, st }; }
          err = new Error('باسورد غلط');
        } catch (e) { if (isPw(e)) { reached = true; err = e; } else if (!isPw(err)) { err = e; err.down = base; } else break; }
      }
      if (reached) break;
    }
    throw err;
  }
  const ethOf = s => { const i = s.interfaces || []; return i.find(x => /^eth\d/.test(x.ifname) && x.status?.plugged) || i.find(x => /^eth\d/.test(x.ifname)); };
  function airosInfo(s) {
    const h = s.host, w = s.wireless || {}, p = w.polling || {}, eth = ethOf(s), ccq = num(w.ccq);
    const radio = (s.interfaces || []).find(x => /^(ath|wifi|wlan)\d/.test(x.ifname) && (x.stats || x.status)?.tx_bytes != null), by = radio && (radio.stats || radio.status);
    return { model: String(h.devmodel || '').trim(), fw: h.fwversion || '', cpu: pct(num(h.cpuload)), mem: h.totalram ? pct((h.totalram - h.freeram) / h.totalram * 100) : null, temp: num(h.temperature) || null,
      ccq: ccq ? pct(ccq > 100 ? ccq / 10 : ccq) : null, quality: pct(num(p.quality)), capacity: pct(num(p.capacity)), use: p.use != null ? pct(num(p.use) / 10) : null,
      freq: num(w.frequency), bw: num(w.chanbw ?? w.chwidth), power: num(w.txpower), noise: num(w.noisef), signal: num(w.signal) || num(w.sta?.[0]?.signal) || null, ssid: w.essid || '', mode: ({ 'ap-ptmp': 'AP PtMP', 'ap-ptp': 'AP PtP', 'sta-ptmp': 'Station', 'sta-ptp': 'Station PtP', ap: 'AP', sta: 'Station' })[w.mode] || w.mode || '', band: w.ieeemode || w.opmode || '',
      uptime: num(h.uptime), lan: eth ? (eth.status?.plugged ? num(eth.status.speed) : 0) : null, duplex: eth?.status?.plugged ? !!eth.status.duplex : null,
      hostname: h.hostname || '', bytes: by ? [num(by.tx_bytes), num(by.rx_bytes)] : null };
  }
  const airosClients = arr => arr.map(x => {
    const e = (x.remote?.ethlist || [])[0];
    return { mac: x.mac || '', ip: x.lastip || x.remote?.ipaddr?.[0] || '', name: x.remote?.hostname || x.name || x.hostname || '',
      signal: num(x.signal), ccq: num(x.ccq ?? x.airmax?.quality), tx: num(x.tx_rate ?? x.txrate ?? x.tx), rx: num(x.rx_rate ?? x.rxrate ?? x.rx),
      rsig: num(x.remote?.signal), lat: num(x.tx_latency ?? x.remote?.tx_latency), model: x.remote?.platform || '',
      lan: !e ? null : !e.plugged && e.plugged != null ? 0 : num(e.speed), uptime: num(x.uptime), distance: num(x.distance),
      noise: num(x.noisefloor), txb: num(x.stats?.tx_bytes), rxb: num(x.stats?.rx_bytes) };
  });

  // ---------- MikroTik ----------
  const mtRate = v => { const m = String(v ?? '').match(/([\d.]+)\s*([GM])/i); return m ? Math.round(+m[1] * (/g/i.test(m[2]) ? 1000 : 1)) : null; };
  const mtUptime = v => { let s = 0; for (const [, n, u] of String(v || '').matchAll(/(\d+)([wdhms])/g)) s += n * { w: 604800, d: 86400, h: 3600, m: 60, s: 1 }[u]; return s || null; };
  const REG = ['/interface/wireless', '/interface/wifi', '/interface/wifiwave2'];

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
  const goodMt = new Map();
  async function mikrotik(full, users, passes) {
    const [host, port = '8728'] = full.split(':');
    const cmds = [['/system/resource/print'], ['/interface/print'], ['/interface/ethernet/monitor', '=numbers=ether1', '=once='], ['/system/identity/print'],
      ...REG.flatMap(p => [[p + '/registration-table/print'], [p + '/print']]), ['/system/health/print'], ['/interface/monitor-traffic', '=interface=ether1', '=once=']];
    let pairs = users.flatMap(u => passes.map(p => [u, p])); const g = goodMt.get(full);
    if (g) pairs = [g, ...pairs.filter(x => x[0] !== g[0] || x[1] !== g[1])];
    let err = new Error('باسورد غلط');
    for (const pr of pairs) {
      let r; try { r = (await native('mikrotik', { host, port: +port, user: pr[0], pass: pr[1], cmds })).replies; } catch (e) { err = e; if (isPw(e)) continue; throw e; }
      goodMt.set(full, pr);
      const rows = i => r[i]?.trap ? [] : r[i]?.re || [], res = rows(0)[0] || {}, eth = rows(2)[0], k = REG.findIndex((_, i) => !r[4 + i * 2]?.trap);
      const reg = k < 0 ? [] : rows(4 + k * 2), wl = k < 0 ? {} : rows(5 + k * 2)[0] || {}, wi = rows(1).filter(i => /wlan|wifi|wireless/i.test(i.type + ' ' + i.name)), tot = num(res['total-memory']);
      const clients = reg.map(x => ({ mac: x['mac-address'] || '', ip: x['last-ip'] || '', name: x['radio-name'] || x.comment || '', signal: num(x['signal-strength'] ?? x.signal), ccq: num(x['tx-ccq']),
        tx: mtRate(x['tx-rate']), rx: mtRate(x['rx-rate']), uptime: mtUptime(x.uptime), distance: num(x.distance), rsig: num(x['tx-signal-strength']),
        noise: num(x['signal-to-noise']) != null && num(x['signal-strength'] ?? x.signal) != null ? num(x['signal-strength'] ?? x.signal) - num(x['signal-to-noise']) : null,
        txb: num(String(x.bytes || '').split(',')[0]), rxb: num(String(x.bytes || '').split(',')[1]) }));
      const ex = mtExtra(rows(10), wl, rows(1), reg, eth, rows(11)[0]);
      const sta = /station/.test(wl.mode || wl['configuration.mode'] || '') ? clients[0] : null;
      return { info: { ...ex, model: res['board-name'] || '', fw: res.version || '', cpu: pct(num(res['cpu-load'])), mem: tot ? pct((tot - num(res['free-memory'])) / tot * 100) : null,
        freq: num(wl.frequency), bw: num(wl['channel-width']), power: num(wl['tx-power']), ssid: wl.ssid || '', uptime: mtUptime(res.uptime), signal: sta?.signal ?? null, ccq: sta?.ccq ?? ex.ccq,
        lan: !eth ? null : eth.status === 'link-ok' ? mtRate(eth.rate) : 0, duplex: eth?.['full-duplex'] ? eth['full-duplex'] === 'true' : null, hostname: rows(3)[0]?.name || '',
        bytes: wi.length ? [wi.reduce((n, i) => n + (num(i['tx-byte']) || 0), 0), wi.reduce((n, i) => n + (num(i['rx-byte']) || 0), 0)] : null }, list: clients };
    }
    throw err;
  }

  // ---------- المايكروتك الرئيسي: منو متصل عليه (DHCP + PPP + ARP) حتى نربط IPات المشتركين ----------
  async function mtClients(d) {
    const c = creds(), own = { user: d.user || '', pass: d.pass || '' }, ip = String(d.ip || ''), host = ip.split(':')[0], full = ip.includes(':') ? ip : host + ':8728';
    const users = uniq([...list(own.user), ...list(c.mtUser), 'admin']), passes = uniq([...list(own.pass), ...list(c.mtPass)]);
    if (!passes.length) throw new Error('ماكو باسورد مايكروتك. أضفه من «🔑 باسوردات الأجهزة»');
    const cmds = [['/ip/dhcp-server/lease/print'], ['/ppp/active/print'], ['/ip/arp/print']];
    let pairs = users.flatMap(u => passes.map(p => [u, p])); const g = goodMt.get(full);
    if (g) pairs = [g, ...pairs.filter(x => x[0] !== g[0] || x[1] !== g[1])];
    let err = new Error('باسورد غلط');
    for (const pr of pairs) {
      let r; try { r = (await native('mikrotik', { host, port: +(full.split(':')[1] || 8728), user: pr[0], pass: pr[1], cmds })).replies; } catch (e) { err = e; if (isPw(e)) continue; throw e; }
      goodMt.set(full, pr);
      const rows = i => r[i]?.trap ? [] : r[i]?.re || [], out = new Map(), put = (ip, o) => { if (!ip) return; const k = ip.split('/')[0]; out.set(k, { ip: k, ...out.get(k), ...Object.fromEntries(Object.entries(o).filter(([, v]) => v)) }); };
      for (const x of rows(2)) put(x.address, { mac: x['mac-address'], name: x.comment });
      for (const x of rows(0)) put(x['active-address'] || x.address, { mac: x['active-mac-address'] || x['mac-address'], name: x.comment || x['host-name'] });
      for (const x of rows(1)) put(x.address, { name: x.name, user: x.name, mac: x['caller-id'] });
      return [...out.values()].filter(x => x.name || x.user);
    }
    throw err;
  }

  // ---------- جيران المايكروتك (IP > Neighbors): الأجهزة الي يشوفها حتى نضيفها للأجهزة ----------
  async function mtNeighbors(d) {
    const c = creds(), own = { user: d.user || '', pass: d.pass || '' }, ip = String(d.ip || ''), host = ip.split(':')[0], full = ip.includes(':') ? ip : host + ':8728';
    const users = uniq([...list(own.user), ...list(c.mtUser), 'admin']), passes = uniq([...list(own.pass), ...list(c.mtPass)]);
    if (!passes.length) throw new Error('ماكو باسورد مايكروتك. أضفه من «🔑 باسوردات الأجهزة»');
    let pairs = users.flatMap(u => passes.map(p => [u, p])); const g = goodMt.get(full);
    if (g) pairs = [g, ...pairs.filter(x => x[0] !== g[0] || x[1] !== g[1])];
    let err = new Error('باسورد غلط');
    for (const pr of pairs) {
      let r; try { r = (await native('mikrotik', { host, port: +(full.split(':')[1] || 8728), user: pr[0], pass: pr[1], cmds: [['/ip/neighbor/print']] })).replies; } catch (e) { err = e; if (isPw(e)) continue; throw e; }
      goodMt.set(full, pr);
      const out = new Map();
      for (const x of (r[0]?.trap ? [] : r[0]?.re || [])) {
        const a = String(x.address || x.address4 || '').split('/')[0];
        if (!/^\d+\.\d+\.\d+\.\d+$/.test(a) || a === host) continue;
        out.set(a, { ip: a, ...out.get(a), ...Object.fromEntries(Object.entries({ name: x.identity, board: x.board, platform: x.platform, mac: x['mac-address'], iface: x.interface }).filter(([, v]) => v)) });
      }
      return [...out.values()];
    }
    throw err;
  }

  // ---------- قراءة جهاز واحد ----------
  const creds = () => Store.data.devCreds || {};
  const hasCreds = () => !!(creds().nanoPass || creds().mtPass || (Store.data.devices || []).some(d => d.pass));
  const IPOK = /^\d{1,3}(\.\d{1,3}){3}(:\d{1,5})?$/;
  const badPw = new Map(); // ما نعيد باسورد غلط كل دقيقتين حتى الجهاز ما يقفل
  async function readHost(ip, brand, own, wantClients) {
    ip = String(ip || '').trim();
    if (!IPOK.test(ip)) throw new Error('الـ IP مو صحيح');
    const c = creds(), host = ip.split(':')[0], key = ip + JSON.stringify([c, own, brand]), b = badPw.get(key);
    if (b && Date.now() - b < BAD_PW) throw new Error('باسورد غلط');
    const ubnt = async () => {
      const s = await airosStatus(host, uniq([...list(own.user), ...list(c.nanoUser), 'ubnt']), uniq([...list(own.pass), ...list(c.nanoPass)]));
      let cl = [];
      if (wantClients) { const a = json((await http(s.base + '/sta.cgi', { headers: s.h })).text); cl = airosClients(Array.isArray(a) ? a : s.st.wireless?.sta || []); }
      return { info: airosInfo(s.st), list: cl };
    };
    const mt = () => mikrotik(ip.includes(':') ? ip : host + ':8728', uniq([...list(own.user), ...list(c.mtUser), 'admin']), uniq([...list(own.pass), ...list(c.mtPass)]));
    const order = brand === 'ubnt' ? [ubnt] : brand === 'mikrotik' ? [mt] : ip.includes(':') ? [mt, ubnt] : [ubnt, mt];
    const has = f => !!(own.pass || (f === ubnt ? c.nanoPass : c.mtPass)), tries = order.filter(has);
    if (!tries.length) throw new Error('ماكو باسورد لهذا النوع');
    let err;
    for (const f of tries) try { const r = await f(); badPw.delete(key); return r; } catch (e) { if (!err || isPw(e)) err = e; }
    if (isPw(err)) badPw.set(key, Date.now());
    throw err;
  }

  const readings = new Map(), stations = new Map(), prev = new Map();
  function track(id, info, count) {
    const now = Date.now(), b = info?.bytes, p = prev.get(id); let tx = null, rx = null;
    if (b && p) { const sec = (now - p.ts) / 1000, rate = i => { const d = b[i] - p.b[i]; return d < 0 || sec < 3 ? null : Math.round(d * 8 / sec / 1e5) / 10; }; tx = rate(0); rx = rate(1); }
    if (b) prev.set(id, { ts: now, b });
    const base = station(id)?.hist || [], last = base[base.length - 1];
    return { tx, rx, hist: last && now - last[0] < 100000 ? base : [...base, [now, tx, rx, count]].slice(-60) };
  }
  // sub: النانو من IP ثابت، أو IP الجلسة إذا المشترك متصل هسه (لأن بعد ما يفصل ممكن يصير لغيره)
  const targetOf = s => String(s.nanoIp || (s.online ? s.ip : '') || '').trim();
  // راوتر مو نانو: نفتح صفحته الرئيسية ونعرف نوعه من كلامها
  const ROUTERS = [['TP-Link', /tp-?link|\barcher\b|tl-wr|\bdeco\b|tplinkwifi|userrpm|loginrpm|\/webpages\//i], ['Tenda', /tenda|tendawifi|\/goform\/|reasy/i], ['Mercusys', /mercusys/i], ['Huawei', /huawei|hg8|echolife/i], ['ZTE', /\bzte\b|zxhn/i],
    ['MikroTik', /routeros|mikrotik|webfig/i], ['D-Link', /d-?link|dir-\d/i], ['Netis', /netis/i], ['Xiaomi', /xiaomi|miwifi|redmi/i], ['Totolink', /totolink/i], ['Cudy', /cudy/i], ['Asus', /asus|rt-[an]/i], ['Nokia', /nokia|g-240/i]];
  // الصفحة الرئيسية لهواية راوترات (Tenda و TP-Link الجديدة) فارغة وتحوّل لصفحة الدخول بالجافاسكربت: نلحكها
  const hop = t => (String(t).match(/http-equiv=["']?refresh[^>]*url=([^"'>\s]+)/i) || String(t).match(/(?:window\.|top\.|self\.)?location(?:\.href)?\s*=\s*["']([^"']+)["']/i) || [])[1] || '';
  const RPATHS = ['/login.html', '/index.html', '/webpages/login.html', '/main.html', '/login.asp'];
  async function routerPage(base) {
    const r = await http(base + '/').catch(() => null);
    if (!r || !r.status) return null;
    let t = String(r.text || '').slice(0, 20000), status = r.status;
    const known = x => (ROUTERS.find(([, re]) => re.test(x)) || [])[0] || /airos|ubnt|ubiquiti/i.test(x);
    if (!known(t)) {
      const next = hop(t), paths = [...(next && !/^https?:|^\/\//i.test(next) ? ['/' + next.replace(/^\.?\//, '')] : []), ...RPATHS];
      for (const p of [...new Set(paths)].slice(0, 5)) { const x = await http(base + p).catch(() => null); if (x?.status && x.status < 400 && x.text) { t += '\n' + String(x.text).slice(0, 20000); if (known(t)) break; } }
    }
    return { status, text: t };
  }
  async function router(ip) {
    const host = ip.split(':')[0], port = ip.split(':')[1];
    // الإدارة عن بعد (Remote Management): Tenda عادةً على 8080، وTP-Link على 80 أو 443 أو بورت يختاره صاحبه
    const bases = [...(port ? ['http://' + host + ':' + port, 'https://' + host + ':' + port] : []), 'http://' + host, 'https://' + host, 'http://' + host + ':8080', 'https://' + host + ':8443'];
    for (const base of bases) {
      const r = await routerPage(base);
      if (!r || !r.status) continue;
      const t = String(r.text || '').slice(0, 40000);
      if (/airos|ubnt|ubiquiti/i.test(t)) return { nano: true }; // هذا نانو فعلاً
      const title = ((t.match(/<title[^>]*>([^<]{1,60})/i) || [])[1] || '').trim();
      // العنوان أول (أدق)، بعدين كلام الصفحة. مثلاً «text-decoration» بصفحة تيندا جان ينحسب TP-Link (deco)
      const brand = (ROUTERS.find(([, re]) => re.test(title)) || ROUTERS.find(([, re]) => re.test(t)) || [])[0] || '';
      // شنو يطلب الدخول: باسورد بس، لو يوزر وباسورد
      let login = '';
      if (brand === 'TP-Link') { const k = await http(base + '/cgi-bin/luci/;stok=/login?form=keys&operation=read', { method: 'POST' }).catch(() => null); if (k && /"password"\s*:\s*\[/.test(k.text || '')) login = 'pass'; }
      if (!login && r.status === 401) login = 'user';
      if (!login && /<input[^>]+(name|id)\s*=\s*["']?(user(name)?|login_?user|usr|admin_?name)\b/i.test(t)) login = 'user';
      if (!login && /<input[^>]+type\s*=\s*["']?password/i.test(t)) login = 'pass';
      return { brand, title, login };
    }
    return null;
  }
  async function routerInfo(ip, prev) {
    const p = await native('ping', { host: ip.split(':')[0] }).catch(() => ({ alive: false }));
    if (prev && prev.ip === ip && prev.known && 'login' in prev && prev.rv === 2) return { ...prev, ok: !!p.alive };
    const rt = p.alive ? await router(ip).catch(() => null) : null;
    if (rt?.nano) return null; // IP الجلسة طلع نانو مو راوتر: ما نبيّن سطر راوتر
    return { ip, ok: !!p.alive, known: !!rt, rv: 2, brand: rt?.brand || '', login: rt?.login || '', model: rt ? [rt.brand, rt.title].filter(Boolean).join(' · ') : '' };
  }
  // سرعة كل مشترك على السكتر هسه: من فرق البايتات بين قراءة وقراءة (آخر 3 دقايق، بالذاكرة بس)
  const thruMap = new Map();
  function thruAdd(id, cl) {
    const t = Date.now();
    for (const x of cl) {
      if (!x.mac || x.txb == null || x.rxb == null) continue;
      const k = id + '|' + x.mac.toUpperCase(), h = thruMap.get(k) || [];
      h.push({ t, txb: x.txb, rxb: x.rxb }); while (h.length && t - h[0].t > 200000) h.shift();
      thruMap.set(k, h);
    }
  }
  /** نقاط السرعة (ميغابت): down = اللي ينزل للمشترك، up = اللي يرفعه */
  function thru(id, mac) {
    const h = thruMap.get(id + '|' + String(mac).toUpperCase()) || [], out = [];
    for (let i = 1; i < h.length; i++) { const dt = (h[i].t - h[i - 1].t) / 1000; if (dt <= 0) continue;
      const d = h[i].txb - h[i - 1].txb, u = h[i].rxb - h[i - 1].rxb; if (d < 0 || u < 0) continue;
      out.push({ t: h[i].t, down: +(d * 8 / dt / 1e6).toFixed(2), up: +(u * 8 / dt / 1e6).toFixed(2) }); }
    return out;
  }
  async function readSub(s) {
    const ip = targetOf(s), base = { id: s.id, ip, ts: Date.now(), via: 'phone' }, old = readings.get(s.id) || nanoSaved(s.id);
    let r;
    // عرفناه راوتر قبل: بس نتأكد يستجيب، وما نجرب باسوردات النانو عليه
    if (old?.kind === 'router' && old.ip === ip && old.rv === 2) {
      const p = await native('ping', { host: ip.split(':')[0] }).catch(() => ({ alive: false }));
      r = { ...base, ok: !!p.alive, error: p.alive ? '' : 'ما يوصل', kind: 'router', rv: 2, brand: old.brand, model: old.model, login: old.login };
      r.ts = Date.now(); readings.set(s.id, r); return r;
    }
    try { const { info: i } = await readHost(ip, 'auto', (Store.data.nanoCreds || {})[s.id] || {}, false);
      r = { ...base, ok: true, error: '', signal: i.signal, ccq: i.ccq, lan: i.lan, lanSpeed: i.lan, plugged: i.lan == null ? undefined : i.lan > 0, duplex: i.duplex ?? undefined, model: i.model, ap: String(i.ssid || '').replace(/&amp;/g, '&'), hostname: i.hostname, noise: i.noise };
    } catch (e) {
      const rt = await router(ip).catch(() => null);
      r = rt && !rt.nano ? { ...base, ok: true, error: '', kind: 'router', rv: 2, brand: rt.brand, login: rt.login || '', model: [rt.brand, rt.title].filter(Boolean).join(' · ') || 'راوتر' } : { ...base, ok: false, error: e.message };
    }
    // عنده IP نانو مضاف، و IP الجلسة من ساس غيره: هذا الراوتر، نشوف يستجيب ونوعه
    const sip = String(s.online && s.ip || '').trim();
    if (s.nanoIp && sip && sip.split(':')[0] !== String(s.nanoIp).split(':')[0]) { const rt = await routerInfo(sip, old?.router); if (rt) r.router = rt; }
    r.ts = Date.now(); readings.set(s.id, r); return r;
  }
  async function readDevice(d) {
    const base = { id: d.id, ip: d.ip, via: 'phone' }, radio = ['sector', 'link'].includes(d.type);
    if (!radio) { // Ping و Switch: بس نعرف يستجيب لو لا
      const r = await native('ping', { host: String(d.ip).split(':')[0] }).catch(e => ({ alive: false, why: e.message }));
      readings.set(d.id, { ...base, ts: Date.now(), ok: !!r.alive, error: r.alive ? '' : r.why || 'ما يوصل', latency: r.ms ?? null }); return;
    }
    try {
      const { info, list: cl } = await readHost(d.ip, d.brand || 'auto', { user: d.user, pass: d.pass }, true), t = track(d.id, info, cl.length), { bytes, ...i } = info;
      thruAdd(d.id, cl);
      stations.set(d.id, { id: d.id, via: 'phone', ts: Date.now(), ok: true, error: '', info: { ...i, txr: t.tx, rxr: t.rx }, hist: t.hist, list: cl.sort((a, b) => (b.signal ?? -999) - (a.signal ?? -999)) });
      readings.set(d.id, { ...base, ts: Date.now(), ok: true, error: '', signal: i.signal, ccq: i.ccq, lan: i.lan, lanSpeed: i.lan, plugged: i.lan == null ? undefined : i.lan > 0, noise: i.noise, model: i.model, clients: cl.length });
    } catch (e) {
      stations.set(d.id, { id: d.id, via: 'phone', ts: Date.now(), ok: false, error: e.message, hist: station(d.id)?.hist || [], list: [] });
      readings.set(d.id, { ...base, ts: Date.now(), ok: false, error: e.message });
    }
  }


  // ---------- راوتر TP-Link (Archer C6 وفوگ): الدخول المشفّر وتغيير باسورد الواي فاي ----------
  // نفس خطوات صفحة الراوتر: RSA للباسورد، وAES للطلبات مع توقيع (النسخ الجديدة 1.11+ RSA بس)
  const TP = (() => {
    const md5 = str => {
      const k = [], r = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
      for (let i = 0; i < 64; i++) k[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0;
      const b = new TextEncoder().encode(str), n = ((b.length + 8 >> 6) + 1) * 16, w = new Array(n).fill(0);
      for (let i = 0; i < b.length; i++) w[i >> 2] |= b[i] << (i % 4 * 8);
      w[b.length >> 2] |= 0x80 << (b.length % 4 * 8); w[n - 2] = b.length * 8;
      let [a0, b0, c0, d0] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
      for (let j = 0; j < n; j += 16) {
        let [a, bb, c, d] = [a0, b0, c0, d0];
        for (let i = 0; i < 64; i++) {
          let f, g;
          if (i < 16) { f = (bb & c) | (~bb & d); g = i; } else if (i < 32) { f = (d & bb) | (~d & c); g = (5 * i + 1) % 16; }
          else if (i < 48) { f = bb ^ c ^ d; g = (3 * i + 5) % 16; } else { f = c ^ (bb | ~d); g = (7 * i) % 16; }
          const t = d; d = c; c = bb;
          const x = (a + f + k[i] + (w[j + g] | 0)) | 0, s = r[(i >> 4) * 4 + i % 4];
          bb = (bb + ((x << s) | (x >>> (32 - s)))) | 0; a = t;
        }
        a0 = (a0 + a) | 0; b0 = (b0 + bb) | 0; c0 = (c0 + c) | 0; d0 = (d0 + d) | 0;
      }
      return [a0, b0, c0, d0].map(v => [0, 1, 2, 3].map(i => ((v >>> (i * 8)) & 255).toString(16).padStart(2, '0')).join('')).join('');
    };
    const pow = (b, e, m) => { let r = 1n; b %= m; while (e > 0n) { if (e & 1n) r = r * b % m; b = b * b % m; e >>= 1n; } return r; };
    const rsa = (text, nn, ee) => { // PKCS#1 v1.5
      const n = BigInt('0x' + nn), k = nn.length / 2 | 0, m = new TextEncoder().encode(text);
      if (m.length > k - 11) throw new Error('النص طويل على المفتاح');
      const ps = []; while (ps.length < k - 3 - m.length) { const x = crypto.getRandomValues(new Uint8Array(1))[0]; if (x) ps.push(x); }
      const em = [0, 2, ...ps, 0, ...m].map(x => x.toString(16).padStart(2, '0')).join('');
      return pow(BigInt('0x' + em), BigInt('0x' + ee), n).toString(16).padStart(k * 2, '0');
    };
    const hex16 = () => [...crypto.getRandomValues(new Uint8Array(8))].map(x => x.toString(16).padStart(2, '0')).join('');
    const b64 = u => btoa(String.fromCharCode(...new Uint8Array(u)));
    async function aes(key, iv) {
      const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(key), 'AES-CBC', false, ['encrypt', 'decrypt']), v = new TextEncoder().encode(iv);
      return {
        enc: async t => b64(await crypto.subtle.encrypt({ name: 'AES-CBC', iv: v }, k, new TextEncoder().encode(t))),
        dec: async t => new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-CBC', iv: v }, k, Uint8Array.from(atob(t), c => c.charCodeAt(0))))
      };
    }
    const form = o => Object.entries(o).map(([a, b]) => encodeURIComponent(a) + '=' + encodeURIComponent(b)).join('&');
    const jsonOf = t => { try { return JSON.parse(t); } catch { return null; } };
    const sysauth = r => { for (const c of r.cookies || []) { const m = /sysauth=([^;]+)/.exec(c); if (m) return m[1]; } return ''; };
    const fail = d => { const e = d?.errorcode || d?.data?.errorcode; const left = d?.data?.attemptsAllowed;
      return new Error(e === 'login failed' || /fail|password/i.test(e || '') ? 'باسورد الراوتر غلط' + (left != null ? ` (باقي ${left} محاولات)` : '') : e === 'user conflict' || /conflict/i.test(e || '') ? 'أحد فاتح صفحة الراوتر هسه، سكّرها وجرّب' : 'الراوتر رفض: ' + (e || 'رد غير مفهوم')); };

    async function login(host, pass, user = 'admin') {
      let last = new Error('ما يوصل للراوتر');
      for (const base of ['http://' + host, 'https://' + host]) {
        const L = base + '/cgi-bin/luci/;stok=/login?form=';
        const kr = await http(L + 'keys&operation=read', { method: 'POST' }).catch(() => null);
        const kd = kr && jsonOf(kr.text);
        if (!kd?.data?.password) { if (kr?.status) last = new Error('هذا الراوتر مو من نوع Archer الجديد، أو صفحته مقفولة'); continue; }
        const [pn, pe] = kd.data.password, ref = { Referer: base + '/webpages/index.html', Origin: base };
        if (pn.length >= 512) { // نسخة 1.11+: RSA بس
          const r = await http(L + 'login', { method: 'POST', headers: { ...ref, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'operation=login&password=' + rsa(pass, pn, pe) });
          const d = jsonOf(r.text); if (!d?.success || !d.data?.stok) throw fail(d);
          return { base, ref, stok: d.data.stok, auth: sysauth(r), plain: true };
        }
        const ad = jsonOf((await http(L + 'auth&operation=read', { method: 'POST' })).text);
        if (!ad?.data?.key) throw new Error('رد الراوتر غير مفهوم (auth)');
        const [nn, ee] = ad.data.key, seq = +ad.data.seq, key = hex16(), iv = hex16(), c = await aes(key, iv), hash = md5(user + pass);
        const sign = (txt) => { let o = ''; for (let i = 0; i < txt.length; i += 53) o += rsa(txt.slice(i, i + 53), nn, ee); return o; };
        const data = await c.enc(`operation=login&password=${rsa(pass, pn, pe)}&confirm=true`);
        const r = await http(L + 'login', { method: 'POST', headers: { ...ref, 'Content-Type': 'application/x-www-form-urlencoded' }, body: form({ sign: sign(`k=${key}&i=${iv}&h=${hash}&s=${seq + data.length}`), data }) });
        const raw = jsonOf(r.text), d = raw?.data && typeof raw.data === 'string' ? jsonOf(await c.dec(raw.data)) : raw;
        if (!d?.success || !d.data?.stok) throw fail(d || raw);
        return { base, ref, stok: d.data.stok, auth: sysauth(r), c, seq, hash, sign: t => sign(t) };
      }
      throw last;
    }
    async function req(S, path, params) {
      const q = Object.entries(params).map(([k, v]) => `&${k}=${encodeURIComponent(v)}`).join(''), url = `${S.base}/cgi-bin/luci/;stok=${S.stok}/${path}${q}`, body = JSON.stringify(params);
      const headers = { ...S.ref, 'Content-Type': 'application/json', ...(S.auth && { Cookie: 'sysauth=' + S.auth }) };
      let d;
      if (S.plain) d = jsonOf((await http(url, { method: 'POST', headers, body })).text);
      else {
        const data = await S.c.enc(body), r = await http(url, { method: 'POST', headers, body: form({ sign: S.sign(`h=${S.hash}&s=${S.seq + data.length}`), data }) });
        const raw = jsonOf(r.text); d = raw?.data && typeof raw.data === 'string' ? jsonOf(await S.c.dec(raw.data)) : raw;
      }
      if (!d?.success) throw fail(d);
      return d.data || {};
    }
    const logout = S => S.gdpr ? Promise.resolve() : req(S, 'admin/system?form=logout', { operation: 'write' }).catch(() => {});

    // ---------- الجيل اللي قبله (Archer C20/C50، TL-WR840N/841N الجديدة): /cgi_gdpr ----------
    const rsaRaw = (text, nn, ee) => { const k = nn.length / 2 | 0, m = [...new TextEncoder().encode(text)]; while (m.length < k) m.push(0);
      return pow(BigInt('0x' + m.map(x => x.toString(16).padStart(2, '0')).join('')), BigInt('0x' + ee), BigInt('0x' + nn)).toString(16).padStart(k * 2, '0'); };
    const digits16 = () => (Date.now() + '' + (100000000 + Math.floor(Math.random() * 899999999))).slice(0, 16);
    const keep = (S, r) => { for (const c of r?.cookies || []) { const kv = String(c).split(';')[0]; const [k] = kv.split('='); if (k) S.jar[k.trim()] = kv.trim(); } };
    const jar = S => Object.values(S.jar).join('; ');
    async function gdprLogin(host, pass, user = 'admin') {
      let last = new Error('ما يوصل للراوتر');
      for (const base of ['http://' + host, 'https://' + host]) {
        for (const raw of [false, true]) {
          const S = { gdpr: true, base, jar: {}, hash: md5(user + pass) }, hd = () => ({ Referer: base + '/', 'Content-Type': 'text/plain', ...(Object.keys(S.jar).length && { Cookie: jar(S) }) });
          keep(S, await http(base + '/', { headers: { Referer: base + '/' } }).catch(() => null));
          const kr = await http(base + '/cgi/getParm', { method: 'POST', headers: hd() }).catch(() => null);
          const t = kr?.text || '', ee = /var ee="([^"]+)"/.exec(t)?.[1], nn = /var nn="([^"]+)"/.exec(t)?.[1], seq = +(/var seq="([^"]+)"/.exec(t)?.[1]);
          if (!ee || !nn) { if (kr?.status) last = new Error('هذا الراوتر من نوع ما مدعوم بعد'); break; }
          keep(S, kr);
          const key = digits16(), iv = digits16(), c = await aes(key, iv), chunk = raw ? nn.length / 2 : 53, enc1 = raw ? rsaRaw : rsa;
          const sign = txt => { let o = ''; for (let i = 0; i < txt.length; i += chunk) o += enc1(txt.slice(i, i + chunk), nn, ee); return o; };
          const data = await c.enc(`8\r\n[/cgi/login#0,0,0,0,0,0#0,0,0,0,0,0]0,2\r\nusername=${user}\r\npassword=${pass}\r\n`);
          const r = await http(base + '/cgi_gdpr', { method: 'POST', headers: hd(), body: `sign=${sign(`key=${key}&iv=${iv}&h=${S.hash}&s=${seq + data.length}`)}\r\ndata=${data}\r\n` }).catch(() => null);
          keep(S, r);
          let d = ''; try { d = await c.dec(String(r?.text || '').trim()); } catch { }
          if (/\$\.ret=71233/.test(d)) throw new Error('باسورد الراوتر غلط');
          if (!/\$\.ret=0/.test(d)) { last = new Error('الراوتر رفض الدخول' + (d ? ' (' + (/\$\.ret=(\d+)/.exec(d)?.[1] || '?') + ')' : '')); continue; }
          keep(S, await http(base + '/', { headers: hd() }).catch(() => null));
          return Object.assign(S, { c, seq, sign: txt => sign(txt), hd });
        }
      }
      throw last;
    }
    async function act(S, acts) { // acts: [type, oid, stack, attrs[]]
      const body = acts.map(a => a[0]).join('&') + '\r\n' + acts.map(([, oid, st = '0,0,0,0,0,0', at = []], i) => `[${oid}#${st}#0,0,0,0,0,0]${i},${at.length}\r\n${at.join('\r\n')}\r\n`).join('');
      const data = await S.c.enc(body);
      const r = await http(S.base + '/cgi_gdpr', { method: 'POST', headers: S.hd(), body: `sign=${S.sign(`h=${S.hash}&s=${S.seq + data.length}`)}\r\ndata=${data}\r\n` });
      if (r.status !== 200) throw new Error('الراوتر رد بخطأ ' + r.status);
      let d = ''; try { d = await S.c.dec(String(r.text || '').trim()); } catch { d = String(r.text || ''); }
      const out = {}; let cur = null; // كل أمر يرجع قائمة (GL يرجع أكثر من سطر)
      for (const line of d.split('\n')) { const m = /^\[\d+,\d+,\d+,\d+,\d+,\d+\](\d+)/.exec(line); if (m) { cur = {}; (out[m[1]] ||= []).push(cur); continue; } const i = line.indexOf('='); if (cur && i > 0) cur[line.slice(0, i)] = line.slice(i + 1).trim(); }
      const ret = /\$\.ret=(\d+)/.exec(d)?.[1]; if (ret && ret !== '0') throw new Error('الراوتر رفض الأمر (' + ret + ')');
      return out;
    }
    const BANDS = [['1,1,0,0,0,0', '2.4G'], ['1,2,0,0,0,0', '5G']];
    async function anyLogin(host, cred) {
      try { return await login(host, cred.pass, cred.user || 'admin'); }
      catch (e) { if (!/مو من نوع Archer/.test(e.message)) throw e; return gdprLogin(host, cred.pass, cred.user || 'admin'); }
    }
    /** يقرا أسماء الشبكات، ويغيّر الباسورد إذا انطى باسورد جديد */
    async function wifi(ip, cred, next) {
      const S = await anyLogin(String(ip).trim(), cred), out = [];
      try {
        if (S.gdpr) {
          for (const [st, band] of BANDS) {
            let cur; try { cur = (await act(S, [[1, 'LAN_WLAN', st, ['SSID']]]))['0']?.[0]; } catch { continue; }
            if (!cur?.SSID) continue;
            if (next) await act(S, [[2, 'LAN_WLAN', st, ['X_TP_PreSharedKey=' + next]]]);
            out.push({ band, ssid: cur.SSID });
          }
        } else for (const band of ['wireless_2g', 'wireless_5g']) {
          let cur; try { cur = await req(S, 'admin/wireless?form=' + band, { operation: 'read' }); } catch { continue; }
          const ssid = cur[band + '_ssid'] ?? cur.ssid; if (ssid == null) continue;
          if (next) await req(S, 'admin/wireless?form=' + band, { operation: 'write', [band + '_psk_key']: next });
          out.push({ band: band.endsWith('5g') ? '5G' : '2.4G', ssid });
        }
      } finally { await logout(S); }
      if (!out.length) throw new Error('دخلنا للراوتر بس ما لگينا إعدادات الواي فاي');
      return out;
    }
    /** الموديل والإصدار، وجيل الراوتر */
    async function info(ip, cred) {
      const S = await anyLogin(String(ip).trim(), cred);
      try {
        if (S.gdpr) { const d = (await act(S, [[1, 'IGD_DEV_INFO', '0,0,0,0,0,0', ['hardwareVersion', 'modelName', 'softwareVersion']]]).catch(() => ({})))['0']?.[0] || {};
          return { gen: 'جيل C20/C50', model: d.modelName || '', hw: d.hardwareVersion || '', fw: d.softwareVersion || '' }; }
        const d = await req(S, 'admin/firmware?form=upgrade', { operation: 'read' }).catch(() => ({}));
        return { gen: S.plain ? 'حديث (1.11+)' : 'حديث', model: d.model || '', hw: d.hardware_version || '', fw: d.firmware_version || '' };
      } finally { await logout(S); }
    }
    async function reboot(ip, cred) {
      const S = await anyLogin(String(ip).trim(), cred);
      if (S.gdpr) await act(S, [[7, 'ACT_REBOOT']]).catch(e => { if (/رفض/.test(e.message)) throw e; });
      else await req(S, 'admin/system?form=reboot', { operation: 'write' }).catch(e => { if (/باسورد|رفض/.test(e.message)) throw e; });
      return true;
    }
    /** الأجهزة المربوطة على الراوتر هسه (واي فاي وكيبل) */
    async function devices(ip, cred) {
      const S = await anyLogin(String(ip).trim(), cred), out = [];
      let extra = {};
      try {
        if (S.gdpr) {
          const r = await act(S, [[5, 'LAN_HOST_ENTRY', '0,0,0,0,0,0', ['IPAddress', 'MACAddress', 'hostName', 'X_TP_ConnType', 'active']]]);
          for (const x of r['0'] || []) if (x.active !== '0') out.push({ name: x.hostName || '', ip: x.IPAddress || '', mac: x.MACAddress || '', conn: /wire|eth|^0$/i.test(x.X_TP_ConnType || '') ? 'wired' : 'wifi' });
        } else {
          const d = await req(S, 'admin/status?form=all', { operation: 'read' });
          for (const [k, conn] of [['access_devices_wireless_host', 'wifi'], ['access_devices_wired', 'wired'], ['access_devices_wireless_guest', 'guest']])
            for (const x of d[k] || []) out.push({ name: x.hostname || '', ip: x.ipaddr || '', mac: x.macaddr || '', conn: conn === 'wired' ? 'wired' : /5g/i.test(x.wire_type || '') ? 'wifi5' : conn === 'guest' ? 'guest' : 'wifi' });
          extra = { cpu: d.cpu_usage != null ? Math.round(d.cpu_usage * (d.cpu_usage <= 1 ? 100 : 1)) : null, mem: d.mem_usage != null ? Math.round(d.mem_usage * (d.mem_usage <= 1 ? 100 : 1)) : null };
        }
      } finally { await logout(S); }
      return { list: out, ...extra };
    }
    return { wifi, info, reboot, devices, md5 };
  })();

  // ---------- راوتر Tenda (AC و F و N الجديدة: صفحة /goform): دخول بالباسورد بس ----------
  const TD = (() => {
    const FORMH = { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest' };
    const J = t => { try { return JSON.parse(String(t || '').trim()); } catch { return null; } };
    async function login(ip, cred) {
      const host = String(ip).split(':')[0], port = String(ip).split(':')[1], pass = String(cred.pass || '');
      const bases = [...(port ? ['http://' + host + ':' + port] : []), 'http://' + host, 'http://' + host + ':8080', 'https://' + host];
      let last = new Error('ما يوصل للراوتر');
      for (const base of bases) {
        const page = await http(base + '/').catch(() => null); if (!page?.status) continue;
        // كل موديل يشفر الباسورد بطريقة: MD5 (الأغلب)، Base64 (القديمة)، أو بدون
        for (const pw of [TP.md5(pass), btoa(unescape(encodeURIComponent(pass))), pass]) {
          const jar = {}; take(page, jar);
          const r = await http(base + '/login/Auth', { method: 'POST', headers: { ...FORMH, Referer: base + '/', ...(Object.keys(jar).length && { Cookie: cookie(jar) }) }, body: 'username=' + encodeURIComponent(cred.user || 'admin') + '&password=' + encodeURIComponent(pw) }).catch(() => null);
          if (!r?.status) continue; take(r, jar);
          const w = await http(base + '/goform/WifiBasicGet?' + Math.random(), { headers: { Referer: base + '/', Cookie: cookie(jar) } }).catch(() => null), j = J(w?.text);
          if (j && ('wrlSsid' in j || 'wrlEn' in j)) return { base, jar, wifi: j };
          last = new Error(r.status === 404 ? 'موديل تيندا هذا ما مدعوم بعد' : 'باسورد الراوتر غلط، أو موديل تيندا ما مدعوم بعد');
        }
      }
      throw last;
    }
    const hd = S => ({ Referer: S.base + '/', Cookie: cookie(S.jar) });
    async function wifi(ip, cred, next) {
      const S = await login(ip, cred), cur = S.wifi, out = [];
      if (cur.wrlSsid != null) out.push({ band: '2.4G', ssid: cur.wrlSsid });
      if (cur.wrlSsid_5g != null || cur.wrlSsid5g != null) out.push({ band: '5G', ssid: cur.wrlSsid_5g ?? cur.wrlSsid5g });
      if (!out.length) throw new Error('دخلنا للراوتر بس ما لگينا إعدادات الواي فاي');
      if (next) {
        // نرجع نفس الإعدادات كلها، ونبدل الباسورد بس
        const body = Object.entries(cur).filter(([, v]) => v == null || typeof v !== 'object').map(([k, v]) => [k, /^wrlPwd(_?5g)?$/i.test(k) ? next : v]);
        const r = await http(S.base + '/goform/WifiBasicSet', { method: 'POST', headers: { ...FORMH, ...hd(S) }, body: body.map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v ?? '')).join('&') });
        const j = J(r.text); if (r.status !== 200 || (j && String(j.errCode ?? 0) !== '0')) throw new Error('الراوتر رفض تغيير الباسورد' + (j?.errCode != null ? ' (' + j.errCode + ')' : ''));
      }
      return out;
    }
    async function devices(ip, cred) {
      const S = await login(ip, cred);
      for (const path of ['/goform/getOnlineList', '/goform/GetOnlineList', '/goform/getQos']) {
        const r = await http(S.base + path + '?' + Math.random(), { headers: hd(S) }).catch(() => null), j = J(r?.text);
        const arr = Array.isArray(j) ? j : Array.isArray(j?.onlineList) ? j.onlineList : Array.isArray(j?.qosList) ? j.qosList : null;
        if (!arr) continue;
        const f = (x, re) => { const k = Object.keys(x).find(k => re.test(k)); return k ? String(x[k] || '') : ''; };
        return { list: arr.filter(x => x && typeof x === 'object').map(x => ({ name: f(x, /hostname|devname|name$/i), ip: f(x, /ip$/i), mac: f(x, /mac$/i), conn: /wire|lan|eth/i.test(f(x, /connect|type|access/i)) ? 'wired' : /5g/i.test(f(x, /band|connect|type/i)) ? 'wifi5' : 'wifi' })) };
      }
      throw new Error('دخلنا للراوتر بس هذا الموديل ما يطلّع قائمة المربوطين');
    }
    async function info(ip, cred) {
      const S = await login(ip, cred);
      for (const path of ['/goform/GetSysStatus', '/goform/SysToolGetStatus', '/goform/getStatus', '/goform/GetRouterStatus']) {
        const r = await http(S.base + path + '?' + Math.random(), { headers: hd(S) }).catch(() => null), j = J(r?.text);
        if (!j || typeof j !== 'object') continue;
        const f = re => { for (const [k, v] of Object.entries(j)) if (re.test(k) && v) return String(v); return ''; };
        return { gen: 'Tenda', model: f(/model|product/i), hw: f(/hard|hw/i), fw: f(/soft|firm|fw|version/i) };
      }
      return { gen: 'Tenda', model: '', hw: '', fw: '' };
    }
    async function reboot(ip, cred) {
      const S = await login(ip, cred);
      const r = await http(S.base + '/goform/SysToolReboot', { method: 'POST', headers: { ...FORMH, ...hd(S) }, body: 'action=0' }).catch(() => null);
      if (!r || r.status >= 400) await http(S.base + '/goform/SysToolReboot?' + Math.random(), { headers: hd(S) }).catch(() => null);
      return true;
    }
    return { wifi, devices, info, reboot };
  })();
  // نختار حسب نوع الراوتر: تيندا بطريقتها، والباقي TP-Link
  const RT = k => async (ip, ...a) => { const b = (await router(ip).catch(() => null))?.brand; return (b === 'Tenda' ? TD : TP)[k](ip, ...a); };

  // ---------- ريبوت: نفس خطوات السيرفر ----------
  const wait = ms => new Promise(r => setTimeout(r, ms));
  async function alive(host) {
    try { return !!(await native('ping', { host })).alive; }
    catch { return false; }
  }
  async function reboot(kind, id, set) {
    const c = creds(), d = kind === 'device' && Store.data.devices.find(x => x.id === id), s = kind === 'sub' && Store.sub(id);
    // بدون IP ثابت والمشترك فاصل: الـ IP ممكن صار لغيره، فما نسوي ريبوت لجهاز شخص ثاني
    if (s && !targetOf(s)) throw new Error('المشترك غير متصل هسه');
    const full = String(d ? d.ip : s ? targetOf(s) : '').trim(), host = full.split(':')[0], own = d ? { user: d.user, pass: d.pass } : {}, brand = d?.brand || 'auto';
    if (!IPOK.test(full)) throw new Error('الجهاز ما عنده IP صحيح');
    const ubnt = async () => {
      sessions.delete(host); // دخول جديد، ونتأكد إنه Ubiquiti قبل أي أمر
      const x = await airosStatus(host, uniq([...list(own.user), ...list(c.nanoUser), 'ubnt']), uniq([...list(own.pass), ...list(c.nanoPass)]));
      return async () => {
        const page = await http(x.base + '/index.cgi', { headers: x.h }).catch(() => null); // airOS 6 يحتاج أحياناً token
        const tok = ((page?.text.match(/<input[^>]*name=["']?token["']?[^>]*>/i) || [])[0] || '').match(/value=["']?([^"'\s>]+)/i)?.[1];
        await http(x.base + '/reboot.cgi', { method: 'POST', headers: { ...x.h, 'Content-Type': FORM, Referer: x.base + '/index.cgi' }, body: 'reboot=yes' + (tok ? '&token=' + encodeURIComponent(tok) : '') }).catch(() => {});
      };
    };
    const mt = async () => {
      const ip = full.includes(':') ? full : host + ':8728';
      await mikrotik(ip, uniq([...list(own.user), ...list(c.mtUser), 'admin']), uniq([...list(own.pass), ...list(c.mtPass)]));
      const [user, pass] = goodMt.get(ip), [h, port] = ip.split(':');
      return async () => {
        // ينقطع الاتصال وقت الريبوت، وهذا طبيعي. الفحص الحقيقي إنه يطفي
        const r = await native('mikrotik', { host: h, port: +port, user, pass, cmds: [['/system/reboot']] }).catch(() => null);
        if (r?.replies?.[0]?.trap) throw new Error('المايكروتك رفض: ' + r.replies[0].trap);
      };
    };
    const has = f => !!(own.pass || (f === ubnt ? c.nanoPass : c.mtPass));
    const tries = (brand === 'ubnt' ? [ubnt] : brand === 'mikrotik' ? [mt] : full.includes(':') ? [mt, ubnt] : [ubnt, mt]).filter(has);
    if (!tries.length) throw new Error('ماكو باسورد لهذا النوع');
    let send = null, err;
    for (const f of tries) try { send = await f(); break; } catch (e) { if (!err || isPw(e)) err = e; }
    if (!send) throw err;
    await send(); sessions.delete(host); set('sent');
    const until = async (want, times, ms) => { let n = 0; for (const end = Date.now() + ms; Date.now() < end; await wait(3000)) { n = await alive(host) === want ? n + 1 : 0; if (n >= times) return true; } return false; };
    if (!await until(false, 2, 75000)) throw new Error('الجهاز استلم الأمر بس ما طفى');
    set('down');
    return await until(true, 1, 300000) ? 'back' : 'lost';
  }

  // الأحدث من الاثنين: قراءة التليفون أو قراءة السيرفر المحفوظة
  const newer = (a, b) => b && (!a || b.ts > a.ts) ? b : a || null;
  // الـ VPN مطفي: ما نبيّن قراءات قديمة، بس اللي ينقرا هسه
  const nanoSaved = id => (Store.data.nano || []).find(x => x.id === id);
  // وبدون VPN: الأجهزة اللي تنفتح على الشبكة مباشرة (راوترات ونانوات راوتر) تطلع قراءتها إذا انقرت هسه
  const fresh = r => r && r.ok && Date.now() - r.ts < 300000 ? r : null;
  const nano = (id, saved) => vpnOn() ? newer(saved, readings.get(id)) : fresh(readings.get(id));
  const station = id => vpnOn() ? newer((Store.data.stations || []).find(x => x.id === id), stations.get(id)) : fresh(stations.get(id));

  // نحفظ بالقاعدة بس إذا تغيّر شي مهم أو مرّت ساعة، حتى ما تخلص حصة Firebase
  const far = (a, b, n) => (a == null) !== (b == null) || a != null && Math.abs(a - b) >= n;
  // القراءات تنعرض من التليفون مباشرة، فالقاعدة تحتاج بس: وقع/رجع، أو تغيّر كبير، أو كل 6 ساعات
  const worth = (o, n, gap) => !o || o.ok !== n.ok || o.kind !== n.kind || o.router?.ok !== n.router?.ok || n.ts - o.ts > gap || (n.ok ? far(o.signal, n.signal, 12) || o.lan !== n.lan : o.error !== n.error);
  function persist() {
    let dirty = false;
    for (const [map, key, gap] of [[readings, 'nano', 6 * 3600e3], [stations, 'stations', 3 * 3600e3]]) {
      const arr = (Store.data[key] ||= []), at = new Map(arr.map((x, i) => [x.id, i]));
      for (const [id, n] of map) {
        const i = at.get(id), o = arr[i];
        if (o && o.ts >= n.ts) continue;
        if (key === 'nano' ? !worth(o, n, gap) : o && o.ok === n.ok && n.ts - o.ts < gap) continue;
        if (i == null) arr.push(n); else arr[i] = n;
        dirty = true;
      }
    }
    if (dirty) Store.save();
  }

  // ---------- الدورات ----------
  let vpn = vpnOn(), running = false, done = 0, total = 0, lastSweep = 0, watchId = '', until = 0, liveBusy = false;
  const ready = () => vpn && !Store.data.demo && Cloud.isActive() && Cloud.seesSecrets() && hasCreds();
  // القراءة المباشرة لجهاز واحد (من تفتح ملفه): نجربها حتى بدون VPN، إذا الجهاز ينفتح على الشبكة توصل
  const liveReady = () => !Store.data.demo && Cloud.isActive() && Cloud.seesSecrets();
  const redraw = () => { if (UI.$('#modal').hidden && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')) App.render(); };
  async function sweep() {
    if (running || !ready() || document.hidden) return;
    running = true; done = 0;
    const stale = id => { const s = (Store.data.nano || []).find(x => x.id === id) || (Store.data.stations || []).find(x => x.id === id); return !s || s.via === 'phone' || Date.now() - s.ts > SERVER_FRESH; };
    const jobs = [...(Store.data.devices || []).filter(d => d.ip && stale(d.id)).map(d => () => readDevice(d)), ...(Store.data.subs || []).filter(s => targetOf(s) && stale(s.id)).map(s => () => readSub(s))];
    total = jobs.length; bars(); let i = 0, stopped = false;
    const worker = async () => { while (i < jobs.length) { vpn = vpnOn(); if (!vpn || !Cloud.isActive()) { stopped = true; return; } const j = jobs[i++]; await j().catch(() => {}); done++; bars(); } };
    try { await Promise.all(Array.from({ length: PAR }, worker)); if (!stopped) { lastSweep = Date.now(); persist(); } } finally { running = false; }
    redraw(); bars();
  }
  async function liveTick() {
    if (!watchId || liveBusy || document.hidden) return;
    if (Date.now() > until || !liveReady()) { watchId = ''; return; }
    liveBusy = true;
    try { const id = watchId, d = Store.data.devices.find(x => x.id === id), s = !d && Store.sub(id); if (d) { await readDevice(d); redraw(); } else if (s && targetOf(s)) await readSub(s); } finally { liveBusy = false; }
  }
  const watch = id => { if (id !== watchId) { watchId = id; setTimeout(liveTick, 0); } until = Date.now() + 180000; };
  const unwatch = () => { watchId = ''; };
  setInterval(liveTick, LIVE);
  setInterval(() => { const v = vpnOn(); if (v !== vpn) { vpn = v; if (!v) sessions.clear(); redraw(); bars(); if (v) sweep(); } else if (Date.now() - lastSweep > SWEEP) sweep(); }, 5000);

  // ---------- شريط الحالة بصفحة الأجهزة ----------
  const barHtml = () => !vpn ? '<b class="warn">شغّل الـ VPN حتى نقرأ الأجهزة</b><div class="sub">القراءات تطلع بس والـ VPN شغال.</div>'
    : !Cloud.seesSecrets() ? '<b>الـ VPN شغال</b><div class="sub">القراءة من التليفون لحساب صاحب الشغل بس.</div>'
    : !hasCreds() ? '<b class="warn">الـ VPN شغال، بس ماكو باسوردات</b><div class="sub">حطها من «🔑 باسوردات الأجهزة» جوه.</div>'
    : running ? `<b class="ok">الـ VPN شغال</b><div class="sub">نقرأ الأجهزة… ${done} من ${total}</div>`
    : `<b class="ok">الـ VPN شغال</b><div class="sub">${lastSweep ? 'آخر قراءة ' + new Date(lastSweep).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : 'نبدي القراءة بعد لحظات'}</div>`;
  const bar = () => `<div class="card" id="phonebar" role="status">${barHtml()}</div>`;
  const bars = () => { const b = document.getElementById('phonebar'); if (b) b.innerHTML = barHtml(); };

  // ---------- إيرثلنك: الدخول والتصدير بالجزء الأصلي، والقراءة هنا ----------
  const unxml = t => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&amp;/g, '&');
  const T = /<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g;
  function sheetRows(sheet, shared) {
    const ss = [...shared.matchAll(/<(?:\w+:)?si>([\s\S]*?)<\/(?:\w+:)?si>/g)].map(m => unxml([...m[1].matchAll(T)].map(t => t[1]).join('')));
    const col = ref => { let n = 0; for (const ch of ref.replace(/\d+/g, '')) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
    return [...sheet.matchAll(/<(?:\w+:)?row(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?row>/g)].map(r => {
      const row = [];
      for (const c of r[1].matchAll(/<(?:\w+:)?c(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
        const a = c[1] || '', body = c[2] || '', ref = (/r="([A-Z]+\d+)"/.exec(a) || [])[1], t = (/t="([^"]+)"/.exec(a) || [])[1];
        const v = (/<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/.exec(body) || [])[1];
        row[ref ? col(ref) : row.length] = t === 's' ? ss[+v] ?? '' : t === 'inlineStr' ? unxml([...body.matchAll(T)].map(x => x[1]).join('')) : v != null ? unxml(v) : '';
      }
      return Array.from(row, x => String(x ?? '').trim());
    });
  }
  const elPhone = v => { let d = String(v || '').replace(/[٠-٩]/g, c => '٠١٢٣٤٥٦٧٨٩'.indexOf(c)).replace(/\D/g, ''); if (d.startsWith('964')) d = '0' + d.slice(3); return d.length >= 10 ? d : ''; };
  const elDate = v => { const n = parseFloat(v); return isFinite(n) && n > 20000 ? Math.round((n - 25569) * 864e5) - 3 * 36e5 : null; };
  async function earthlink(user, pass) {
    if (!vpnOn()) throw new Error('شغّل الـ VPN مال إيرثلنك أول');
    const { sheet, shared } = await native('earthlink', { user, pass });
    const rows = sheetRows(sheet, shared || '').filter(r => r.some(Boolean));
    const h = rows.findIndex(r => r.some(c => /^user ?name$/i.test(c)));
    if (h < 0) throw new Error('إيرثلنك: ما لكيت عمود UserName');
    const head = rows[h].map(c => c.toLowerCase()), at = (...n) => head.findIndex(c => n.includes(c)), get = (r, i) => (i >= 0 ? r[i] || '' : '');
    const I = { user: at('username', 'user name'), plan: at('accountname'), display: at('display name'), first: at('first name'), last: at('last name'),
      mobile: at('mobile phone'), cust: at('customer phone'), cust2: at('customer 2nd phone'), home: at('home phone'), exp: at('expiration date') };
    return rows.slice(h + 1).map(r => ({ username: get(r, I.user), name: get(r, I.display) || [get(r, I.first), get(r, I.last)].filter(Boolean).join(' '),
      plan: get(r, I.plan), phone: elPhone(get(r, I.mobile)) || elPhone(get(r, I.cust)) || elPhone(get(r, I.cust2)) || elPhone(get(r, I.home)),
      expiry: elDate(get(r, I.exp)) })).filter(r => r.username);
  }

  window.print = () => N.print();
  window.__azoBack ||= () => { if (UI.$('#modal').hidden) return false; UI.close(); return true; };
  return { mtClients, mtNeighbors, thru, tpDevices: RT('devices'), tpWifi: RT('wifi'), tpInfo: RT('info'), tpReboot: RT('reboot'), ready, liveReady, reboot, nano, station, watch, unwatch, bar, sweep, readSub, readDevice, earthlink, vpn: vpnOn, hasEarthlink: () => typeof N.earthlink === 'function' };
})();
