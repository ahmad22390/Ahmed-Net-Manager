#!/bin/bash
# تنصيب «واتساب الوكلاء» على السيرفر. الاستعمال:
#   curl -fsSL https://raw.githubusercontent.com/ahmad22390/Ahmed-Net-Manager/main/wa-hub-setup.sh | bash
set -e
D=/root/wa-hub
RAW=https://raw.githubusercontent.com/ahmad22390/Ahmed-Net-Manager/main
mkdir -p "$D" && cd "$D"
echo "⏳ ينزّل الملف…"
curl -fsSL "$RAW/wa-hub.js" -o wa-hub.new.js
node --check wa-hub.new.js && mv wa-hub.new.js wa-hub.js
if [ ! -d node_modules/@whiskeysockets/baileys ]; then
  echo "⏳ يثبّت مكتبة الواتساب (دقيقة أو دقيقتين)…"
  [ -f package.json ] || echo '{"name":"wa-hub","private":true}' > package.json
  npm i --no-audit --no-fund --loglevel=error --allow-git=all @whiskeysockets/baileys@latest pino
fi
N=$(command -v node)
cat > /etc/systemd/system/wa-hub.service <<EOF
[Unit]
Description=AzoNet WhatsApp for agents
After=network-online.target
[Service]
WorkingDirectory=/root/wa-hub
ExecStart=$N /root/wa-hub/wa-hub.js
Restart=always
RestartSec=20
MemoryMax=450M
StandardOutput=append:/root/wa-hub/hub.log
StandardError=append:/root/wa-hub/hub.log
[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable wa-hub >/dev/null 2>&1
systemctl restart wa-hub
sleep 8
echo "------"
tail -n 8 /root/wa-hub/hub.log
echo "------"
free -m | awk 'NR==2{print "الذاكرة المستعملة: "$3" من "$2" ميغا"}'
echo "✓ خلص. لمتابعة السجل:  tail -f /root/wa-hub/hub.log"
