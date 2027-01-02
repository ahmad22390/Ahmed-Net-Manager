#!/bin/bash
# تحويل السيرفر للجديد (Supabase): البوابة + كل الخدمات تمر بيها. Firebase يبقى على حاله احتياط.
set -e
DIR=/root/sbgate; mkdir -p "$DIR"; chmod 700 "$DIR"
R="https://raw.githubusercontent.com/ahmad22390/Ahmed-Net-Manager/${REF:-main}/sbgate"
curl -fsSL "$R/gate.js" -o "$DIR/gate.new.js" && node --check "$DIR/gate.new.js" && mv "$DIR/gate.new.js" "$DIR/gate.js"
curl -fsSL "$R/switch.sh" -o "$DIR/switch.sh" && bash -n "$DIR/switch.sh"
N=$(command -v node)
cat > /etc/systemd/system/azonet-gate.service <<EOF
[Unit]
Description=AzoNet gate (services -> Supabase)
After=network-online.target
[Service]
WorkingDirectory=$DIR
ExecStart=$N $DIR/gate.js
Restart=always
RestartSec=5
[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable azonet-gate >/dev/null 2>&1; systemctl restart azonet-gate
# أول مرة، أو إذا كان على الجديد: نحوّل. إذا رجعت للقديم بإيدك ما نغيّر شي
M=$(cat "$DIR/mode" 2>/dev/null || echo first)
if [ "$M" = old ]; then echo "السيرفر على القديم (اخترته أنت). حتى تحوّل: bash $DIR/switch.sh new"; else bash "$DIR/switch.sh" new; fi
