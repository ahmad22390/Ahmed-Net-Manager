'use strict';
// تقرير قراءة بس لسكتر مايكروتك. كل الأوامر print أو monitor، وما يغيّر شي ولا يسوي Scan
// الاستعمال: node sector-read.js <ip>
const S = require('./sectors.js'), ip = process.argv[2] || '';
const p = (v, n) => String(v ?? '-').slice(0, n).padEnd(n);
(async () => {
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) throw new Error('IP?');
  const sec = await S.secrets(), d = (await S.readCollection('devices')).find(x => String(x.ip).split(':')[0] === ip && x.type === 'sector');
  if (!d) throw new Error('هذا الـ IP مو سكتر بأزو نت');
  const t = await S.target({ kind: 'device', id: d.id }, sec), c = sec.devCreds || {}, full = String(t.ip).trim();
  const a = await S.mikrotikOpen(/:/.test(full) ? full : full + ':8728', S.pickList(S.list(t.user), S.list(c.mtUser), S.list(S.cfg.mtUser), 'admin'), S.pickList(S.list(t.pass), S.list(c.mtPass), S.list(S.cfg.mtPass), ''));
  const get = async (cmd, ...w) => { if (!/\/(print|monitor|monitor-traffic)$/.test(cmd)) throw new Error('قراءة بس'); const r = await a.cmd([cmd, ...w]).catch(() => []); return r.trap && !r.length ? [] : r; };
  const one = async (cmd, refs, ...w) => { for (const x of refs) { const r = await get(cmd, x, ...w); if (r.length) return r[0]; } return {}; };
  try {
    const wl = (await get('/interface/wireless/print')).find(w => /bridge/.test(w.mode)) || {}, refs = ['=.id=' + wl['.id'], '=numbers=' + wl.name];
    const m = await one('/interface/wireless/monitor', refs, '=once='), e = await one('/interface/ethernet/monitor', ['=numbers=ether1', '=.id=ether1'], '=once=');
    const ei = (await get('/interface/print')).find(x => x.name === 'ether1') || {}, r = (await get('/system/resource/print'))[0] || {}, tr = await one('/interface/monitor-traffic', ['=interface=' + wl.name], '=once=');
    const mb = v => v == null ? '-' : (v / 1e6).toFixed(1) + 'M';
    console.log(`== ${ip} ==`);
    console.log(`freq ${wl.frequency} (${m.channel || '-'})  width ${wl['channel-width']}  noise ${m['noise-floor'] ?? '-'}  CCQ ${m['overall-tx-ccq'] ?? '-'}`);
    console.log(`ether1 ${e.rate || '-'} full:${e['full-duplex'] ?? '-'} downs:${ei['link-downs'] ?? '-'}  cpu ${r['cpu-load'] ?? '-'}%  up ${r.uptime || '-'}`);
    console.log(`traffic down ${mb(tr['tx-bits-per-second'])} up ${mb(tr['rx-bits-per-second'])}`);
    console.log('\n' + p('name', 14) + p('tx/rx', 9) + p('ch0/ch1', 9) + p('ccq', 8) + p('retry', 7) + 'uptime');
    for (const x of await get('/interface/wireless/registration-table/print')) {
      const n = k => String(x[k] ?? '-').split('@')[0], q = S.retryOf(x);
      console.log(p(x['radio-name'] || x['mac-address'], 13) + ' ' + p(n('tx-signal-strength') + '/' + n('signal-strength'), 9) + p(n('signal-strength-ch0') + '/' + n('signal-strength-ch1'), 9) + p((x['tx-ccq'] ?? '-') + '/' + (x['rx-ccq'] ?? '-'), 8) + p(q == null ? '-' : q + '%', 7) + (x.uptime || '-'));
    }
    const lg = (await get('/log/print')).filter(x => !/via api/.test(x.message || ''));
    console.log('\nlog:'); for (const x of lg.slice(-10)) console.log(`${x.time} ${String(x.message).slice(0, 62)}`);
  } finally { a.close(); }
})().then(() => process.exit(0), e => { console.log('✗ ' + e.message); process.exit(1); });
