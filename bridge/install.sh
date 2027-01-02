#!/bin/bash
# جسر أزو نت: نفس بياناتك بالأصلية (Firebase) والتجريبية (Supabase) + كل خدمات السيرفر
set -e
# السيرفر على الجديد (البوابة): الجسر مو محتاج
if [ "$(cat /root/sbgate/mode 2>/dev/null)" = new ]; then echo "✓ السيرفر على الجديد، الجسر مطفّي"; exit 0; fi
DIR=/root/bridge; mkdir -p "$DIR"; chmod 700 "$DIR"
curl -fsSL "https://raw.githubusercontent.com/ahmad22390/Ahmed-Net-Manager/${REF:-main}/bridge/bridge.js" -o "$DIR/bridge.new.js"
node --check "$DIR/bridge.new.js" && mv "$DIR/bridge.new.js" "$DIR/bridge.js"
curl -fsSL "https://raw.githubusercontent.com/ahmad22390/Ahmed-Net-Manager/${REF:-main}/bridge/switch.sh" -o "$DIR/switch.sh" && bash -n "$DIR/switch.sh"
N=$(command -v node)
cat > /etc/systemd/system/azonet-bridge.service <<EOF
[Unit]
Description=AzoNet bridge Firebase <-> Supabase
After=network-online.target
[Service]
WorkingDirectory=$DIR
ExecStart=$N $DIR/bridge.js
Restart=always
RestartSec=20
[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
# إذا رجعت للقديم بـ switch.sh old: التحديث ما يشغّل الجسر وحده
if [ -f "$DIR/state.json" ] && ! systemctl is-enabled azonet-bridge >/dev/null 2>&1; then echo "الجسر مطفّي (رجعت للقديم). حتى ترجع للجديد: bash $DIR/switch.sh new"; exit 0; fi
systemctl enable azonet-bridge >/dev/null 2>&1
systemctl restart azonet-bridge
sleep 25
journalctl -u azonet-bridge -n 6 --no-pager -o cat
if journalctl -u azonet-bridge -n 20 --no-pager -o cat | grep -q "دخول Supabase"; then
  echo ""; echo "🔐 باسورد التجريبية غير باسورد الأصلية. اكتبه هنا (ما يطلع بالشاشة):"
  node "$DIR/bridge.js" --login < /dev/tty && systemctl restart azonet-bridge && sleep 20 && journalctl -u azonet-bridge -n 4 --no-pager -o cat
fi
