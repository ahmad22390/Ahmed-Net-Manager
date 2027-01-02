#!/bin/bash
# تحديث كل السيرفر بأمر واحد: الخدمات + الإشعارات + النسخة الاحتياطية + قواعد فايربيس + جسر التجريبية
# الاستعمال: curl -fsSL https://raw.githubusercontent.com/ahmad22390/Ahmed-Net-Manager/<SHA>/update-all.sh | bash -s <SHA>
S="$1"; [[ "$S" =~ ^[0-9a-f]{40}$ ]] || { echo "✗ لازم رقم النسخة الكامل"; exit 1; }
R="https://raw.githubusercontent.com/ahmad22390/Ahmed-Net-Manager/$S"
echo "=== 1) الخدمات (ساس، السكترات، الواتساب)"; curl -fsSL "$R/update-server.js" -o /tmp/u.js && node /tmp/u.js "$S"
echo "=== 2) الإشعارات"; curl -fsSL "$R/push/install.sh" | bash -s "$S"
echo "=== 3) النسخة الاحتياطية"; curl -fsSL "$R/backup/install.sh" | REF="$S" bash
echo "=== 4) قواعد فايربيس"; curl -fsSL "$R/push/deploy-rules.js" -o /root/push/deploy-rules.js && node /root/push/deploy-rules.js "$S"
echo "=== 5) جسر التجريبية"; curl -fsSL "$R/bridge/install.sh" | REF="$S" bash
echo "=== 6) تحويل السيرفر للجديد"; curl -fsSL "$R/sbgate/install.sh" | REF="$S" bash
echo "=== 7) التحديث التلقائي"; curl -fsSL "$R/autoupdate/install.sh" | REF="$S" bash
echo "=== خلص. صوّر الشاشة ودزها"
