'use strict';
// فحص قراءة بس لسكتر Ubiquiti: يعرف شلون يتغير التردد على هذا الإصدار. ما يغيّر شي وما يطبع باسوردات
// الاستعمال: node ubnt-probe.js <ip>           (قراءة بس)
//           node ubnt-probe.js <ip> test 5825  (يغيّر التردد 40 ثانية ويرجع وحده، وبس إذا ماكو مشتركين)
const { execFile } = require('child_process'), fs = require('fs'), os = require('os'), path = require('path');
const S = require('./sectors.js'), ip = process.argv[2] || '';
const PROBE = [
  'echo "[cfg]"; grep -E "^(radio|wireless)[.]" /tmp/system.cfg | grep -E "freq|scan|chanbw|clksel|ieee_mode|countrycode|dfs|cwm|obey" | cut -c1-90',
  'echo "[tools]"; for t in cfgmtd iwconfig iwpriv iwlist wlanconfig nohup setsid crond start-stop-daemon md5sum; do which $t; done',
  'echo "[soft]"; ls /usr/etc/rc.d/ | tr "\\n" " "; echo; grep -vE "^ *#|^ *$" /usr/etc/rc.d/rc.softrestart | cut -c1-90 | head -45',
  'echo "[radio]"; iwconfig ath0 2>/dev/null | grep -iE "freq|mode" | cut -c1-90'
].join('; ');
// التغيير مؤقت بالذاكرة بس (ما ينحفظ)، ومؤقت داخل الجهاز يرجّع القديم حتى لو انقطع الاتصال، والريستارت همين يرجّعه
const TEST = (f, old) => `
echo "[end]"; sed '1,/^do_softrestart/d' /usr/etc/rc.d/rc.softrestart | sed '1,/^}/d' | grep -vE '^[[:space:]]*(#|$)' | cut -c1-90 | head -45
[ -e /var/run/testmode ] && { echo "testmode busy"; exit 1; }
fr() { iwconfig ath0 2>/dev/null | sed -n 's/.*Frequency[:=]\\([0-9.]*\\).*/\\1/p'; }
echo "[test] now $(fr)"
printf 'sleep 40\\niwconfig ath0 freq ${(old / 1000).toFixed(3)}G\\n' > /tmp/azo-rv.sh
( trap '' HUP; sh /tmp/azo-rv.sh ) </dev/null >/dev/null 2>&1 &
G=$!; sleep 1; kill -0 $G 2>/dev/null || { echo "guard failed, no change"; exit 1; }
echo "guard ok"; iwconfig ath0 freq ${(f / 1000).toFixed(3)}G; echo "set rc $?"
for i in 1 2 3 4 5 6 7 8 9 10 11; do sleep 5; echo "$((i*5))s $(fr)"; done
rm -f /tmp/azo-rv.sh`;
function ssh(host, user, pass, READ, ms = 30000) {
  const ask = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'azo-')), 'ask.sh');
  fs.writeFileSync(ask, '#!/bin/sh\nprintf "%s\\n" "$AZO_PW"\n', { mode: 0o700 });
  return new Promise(res => execFile('ssh', ['-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null', '-o', 'LogLevel=ERROR', '-o', 'ConnectTimeout=8', '-o', 'NumberOfPasswordPrompts=1', '-o', 'PubkeyAuthentication=no',
    '-o', 'HostKeyAlgorithms=+ssh-rsa', '-o', 'KexAlgorithms=+diffie-hellman-group1-sha1,diffie-hellman-group14-sha1', '-o', 'Ciphers=+aes128-cbc', '-l', user, host, READ],
  { timeout: ms, env: { ...process.env, SSH_ASKPASS: ask, SSH_ASKPASS_REQUIRE: 'force', DISPLAY: ':0', AZO_PW: pass } },
  (e, out, err) => { fs.rmSync(path.dirname(ask), { recursive: true, force: true }); res(out || '✗ SSH: ' + String(err || e?.code || e).trim().slice(0, 160)); }));
}
(async () => {
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) throw new Error('اكتب IP السكتر');
  const sec = await S.secrets(), c = sec.devCreds || {}, d = (await S.readCollection('devices')).find(x => String(x.ip).split(':')[0] === ip && x.type === 'sector');
  if (!d) throw new Error('هذا الـ IP مو سكتر بأزو نت');
  const own = sec.dev?.[d.id] || {}, u = await S.airosOpen(ip, S.pickList(S.list(own.user || d.user), S.list(c.nanoUser), S.list(S.cfg.nanoUser), 'ubnt'), S.pickList(S.list(own.pass || d.pass), S.list(c.nanoPass), S.list(S.cfg.nanoPass)));
  console.log(`✓ ${d.name} ${ip}`);
  let cmd = PROBE;
  if (process.argv[3] === 'test') {
    const f = +process.argv[4], { info, list } = await S.airosStations(ip, [u.user], [u.pass]);
    if (!S.okFreq(f)) throw new Error('تردد التجربة مو مسموح');
    if (list.length) throw new Error(`عليه ${list.length} مشترك، والتجربة للسكتر الفارغ بس`);
    if (!info?.freq || !/^AP/.test(info.mode || 'AP')) throw new Error('ما عرفنا التردد الحالي أو الجهاز مو AP');
    if (info.freq === f) throw new Error('السكتر أصلاً على هذا التردد');
    cmd = TEST(f, info.freq); console.log('⏳ تجربة، حوالي دقيقة…');
  }
  const out = await ssh(ip, u.user, u.pass, cmd, 100000);
  console.log(u.pass ? out.split(u.pass).join('***') : out);
})().then(() => process.exit(0), e => { console.log('✗ ' + e.message); process.exit(1); });
