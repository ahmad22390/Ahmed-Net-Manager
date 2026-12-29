#!/bin/bash
# ينصّب قارئ سكترات أزو نت (sectors.js) كخدمة azonet-sectors، وما يلمس فاحص السكاتر (sectors.service)
# الاستعمال: bash sectors-install.sh <commit>
set -u
REV="${1:-}"; DIR="${T_DIR:-/root/sas-sync}"; CFG="${T_CFG:-/root/nano-agent/config.json}"; UNIT=azonet-sectors; FILE="${T_UNITS:-/etc/systemd/system}/$UNIT.service"
stop() { echo "✗ $1"; echo "ما تغيّر شي. دزلي صورة هذا."; exit 1; }
[[ "$REV" =~ ^[0-9a-f]{40}$ ]] || stop "رقم النسخة ناقص. انسخ الأمر كامل"
[ -f "$CFG" ] || stop "ملف إعدادات قارئ النانو مو موجود"
[ -d "$DIR" ] || stop "مجلد sas-sync مو موجود"
[ -f "$FILE" ] && stop "الخدمة منصبة من قبل"
pgrep -f 'node .*sectors\.js' >/dev/null && stop "قارئ السكترات شغال أصلاً بطريقة ثانية"
NODE=$(command -v node) || stop "node مو موجود"
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
curl -fsSL "https://raw.githubusercontent.com/ahmad22390/Ahmed-Net-Manager/$REV/sectors.js" -o "$TMP/sectors.js" || stop "تعذر التنزيل"
grep -q 'tuneq' "$TMP/sectors.js" && "$NODE" --check "$TMP/sectors.js" || stop "فحص الملف فشل"
BAK=""; [ -f "$DIR/sectors.js" ] && { BAK="$DIR/sectors.js.bak-$(date +%s)"; cp "$DIR/sectors.js" "$BAK" || stop "تعذرت النسخة الاحتياطية"; }
cp "$TMP/sectors.js" "$DIR/sectors.js" || stop "تعذر النسخ"
cat > "$FILE" <<U
[Unit]
Description=AzoNet sectors reader
After=network-online.target fortivpn.service
[Service]
WorkingDirectory=$DIR
Environment=AGENT_CFG=$CFG
ExecStart=$NODE $DIR/sectors.js
Restart=always
RestartSec=15
[Install]
WantedBy=multi-user.target
U
systemctl daemon-reload; systemctl enable --now "$UNIT" >/dev/null 2>&1
echo "⏳ ننتظر أول قراءة، حوالي دقيقة…"; sleep "${T_WAIT:-60}"
if [ "$(systemctl is-active "$UNIT")" != active ] || [ "$(systemctl show -p NRestarts --value "$UNIT")" != 0 ]; then
  journalctl -u "$UNIT" -n 8 --no-pager -o cat
  systemctl disable --now "$UNIT" >/dev/null 2>&1; rm -f "$FILE"; systemctl daemon-reload
  [ -n "$BAK" ] && cp "$BAK" "$DIR/sectors.js"
  echo "✗ ما اشتغل، ورجّعت كلشي مثل ما كان. دزلي صورة هذا."; exit 1
fi
journalctl -u "$UNIT" -n 14 --no-pager -o cat
echo "✓ قارئ السكترات اشتغل"
