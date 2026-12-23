#!/bin/bash
# يحفظ يوزر وباسورد لوحة إيرثلنك على السيرفر (بس هنا) ويفحص صفحة المشتركين
set -e
F=/root/earthlink-panel.json
mkdir -p /root/earthlink && cd /root/earthlink
curl -fsSL "https://raw.githubusercontent.com/ahmad22390/Ahmed-Net-Manager/${REF:-main}/earthlink/probe.js" -o probe.js
if [ ! -s "$F" ] || [ "$1" = "--pass" ]; then
  echo "اكتب يوزر لوحة إيرثلنك (اكتبه بيدك)، وبعدين Enter:"
  read -r U </dev/tty
  echo "اكتب باسورد اللوحة (ما يبين وانت تكتب)، وبعدين Enter:"
  read -rs P </dev/tty; echo
  U="$U" P="$P" node -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({ user: process.env.U, password: process.env.P }))' "$F"
  chmod 600 "$F"
fi
echo "⏳ يدخل اللوحة…"
node probe.js
