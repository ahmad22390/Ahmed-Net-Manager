#!/bin/bash
# تنصيب إشعارات أزو نت (FCM) على السيرفر. الاستعمال:
#   curl -fsSL https://raw.githubusercontent.com/ahmad22390/Ahmed-Net-Manager/<REV>/push/install.sh | bash -s <REV>
set -e
REV="$1"; [ -n "$REV" ] || { echo "✗ لازم رقم النسخة"; exit 1; }
DIR=/root/push; mkdir -p "$DIR"; chmod 700 "$DIR"
for f in push fetch-key; do
  curl -fsSL "https://raw.githubusercontent.com/ahmad22390/Ahmed-Net-Manager/$REV/push/$f.js" -o "$DIR/$f.new.js"
  node --check "$DIR/$f.new.js" || { echo "✗ فحص $f فشل"; exit 1; }
  mv "$DIR/$f.new.js" "$DIR/$f.js"
done

# المفتاح: من التطبيق (مرفوع ومقفول بمفتاح السيرفر)، وإذا ما موجود نطلب لصقه
if [ ! -s "$DIR/sa.json" ]; then
  node "$DIR/fetch-key.js" "$DIR/sa.json" || {
    echo ""
    echo "📋 أو الصق هسه محتوى ملف مفتاح الخدمة كامل، وبعده بسطر جديد اكتب END واضغط Enter:"
    : > "$DIR/sa.json"; chmod 600 "$DIR/sa.json"
    while IFS= read -r line < /dev/tty; do [ "$line" = "END" ] && break; printf '%s\n' "$line" >> "$DIR/sa.json"; done
  }
fi
node -e "const k=JSON.parse(require('fs').readFileSync('$DIR/sa.json','utf8')); if(!k.private_key||!k.client_email) throw 0; console.log('✓ المفتاح سليم: '+k.client_email)" \
  || { echo "✗ الملف مو مفتاح خدمة صحيح. شغّل الأمر مرة ثانية والصقه كامل."; rm -f "$DIR/sa.json"; exit 1; }
chmod 600 "$DIR/sa.json"

cat > /etc/systemd/system/azonet-push.service <<EOF
[Unit]
Description=Azonet push notifications
After=network-online.target
[Service]
WorkingDirectory=$DIR
ExecStart=$(command -v node) $DIR/push.js
Restart=always
RestartSec=20
[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --now azonet-push >/dev/null 2>&1
systemctl restart azonet-push
sleep 25
echo "--- آخر السجل ---"; tail -n 8 "$DIR/push.log" 2>/dev/null || journalctl -u azonet-push -n 15 --no-pager
