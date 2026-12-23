#!/bin/bash
# يضيف إيرثلنك لمزامنة ساس على السيرفر (كل 5 دقايق)
set -e
REF=${REF:-main}
RAW=https://raw.githubusercontent.com/ahmad22390/Ahmed-Net-Manager/$REF
cd /root/sas-sync
cp -f sas-sync.js sas-sync.backup.js 2>/dev/null || true
curl -fsSL $RAW/sas-sync.js -o sas-sync.new.js && node --check sas-sync.new.js && mv sas-sync.new.js sas-sync.js
curl -fsSL $RAW/earthlink/earthlink.js -o earthlink.js
curl -fsSL $RAW/earthlink/xlsx.js -o xlsx.js
node --check earthlink.js && node --check xlsx.js
systemctl restart sas-sync
echo "⏳ ينتظر أول مزامنة (دقيقة)…"
sleep 60
journalctl -u sas-sync -n 8 --no-pager -o cat 2>/dev/null | tail -n 8 || true
