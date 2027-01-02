#!/bin/bash
# تفعيل التحديث التلقائي للسيرفر (كل 10 دقائق). للإيقاف: systemctl disable --now azo-auto.timer
set -e
mkdir -p /root/azo-auto
curl -fsSL "https://raw.githubusercontent.com/ahmad22390/Ahmed-Net-Manager/${REF:-main}/autoupdate/auto.js" -o /root/azo-auto/auto.new.js
node --check /root/azo-auto/auto.new.js && mv /root/azo-auto/auto.new.js /root/azo-auto/auto.js
[ -n "$REF" ] && [ ! -s /root/azo-auto/last ] && echo "$REF" > /root/azo-auto/last
N=$(command -v node)
cat > /etc/systemd/system/azo-auto.service <<EOF
[Unit]
Description=AzoNet server auto-update
[Service]
Type=oneshot
ExecStart=$N /root/azo-auto/auto.js
EOF
cat > /etc/systemd/system/azo-auto.timer <<'EOF'
[Unit]
Description=AzoNet server auto-update every 10 min
[Timer]
OnBootSec=5min
OnUnitActiveSec=10min
[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload
if [ -f /root/azo-auto/off ]; then echo "التحديث التلقائي مطفّي (أنت طفيته)"; else systemctl enable --now azo-auto.timer >/dev/null 2>&1; echo "✓ التحديث التلقائي شغال: كل 10 دقايق"; fi
