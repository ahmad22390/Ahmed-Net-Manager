#!/bin/bash
# رجوع للقديم أو رجوع للجديد بأمر واحد
#   bash /root/bridge/switch.sh old   ← يطفي الجسر: القديم (Firebase) يبقى على آخر حالة، والجديد يوگف يوصله شي
#   bash /root/bridge/switch.sh new   ← يشغّل الجسر: الي تغيّر بالجهتين وكت الإطفاء يتجمع
case "$1" in
  old) systemctl disable --now azonet-bridge >/dev/null 2>&1; echo "✓ رجعنا للقديم. اشتغل على التطبيق الأصلي بس (لا تشتغل عالتجريبية هسه). كل خدمات السيرفر شغالة عليه." ;;
  new) systemctl enable --now azonet-bridge >/dev/null 2>&1; sleep 20; journalctl -u azonet-bridge -n 4 --no-pager -o cat; echo "✓ الجسر رجع يشتغل" ;;
  *) echo "الاستعمال: bash /root/bridge/switch.sh old  أو  new"; systemctl is-active azonet-bridge ;;
esac
