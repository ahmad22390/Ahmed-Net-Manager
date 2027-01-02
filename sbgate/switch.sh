#!/bin/bash
# bash /root/sbgate/switch.sh new  ← كل خدمات السيرفر على الجديد (Supabase). Firebase يوگف على آخر حالة (احتياط)
# bash /root/sbgate/switch.sh old  ← نرجع للقديم: الخدمات على Firebase، والجسر ينقل الي تغيّر بالجديد للقديم
DIR=/root/sbgate; UNITS="nano-agent sas-sync azonet-sectors wa-hub azonet-push"
case "$1" in
  new)
    sleep 2; curl -s -o /dev/null -m 5 http://127.0.0.1:8790/ || { echo "✗ البوابة ما شغالة، ما حوّلت شي"; journalctl -u azonet-gate -n 5 --no-pager -o cat; exit 1; }
    systemctl disable --now azonet-bridge >/dev/null 2>&1 || true
    for u in $UNITS; do systemctl cat $u >/dev/null 2>&1 || continue; mkdir -p /etc/systemd/system/$u.service.d
      printf '[Service]\nEnvironment=FB_DB=http://127.0.0.1:8790\n' > /etc/systemd/system/$u.service.d/sb.conf; done
    systemctl daemon-reload; for u in $UNITS; do systemctl restart $u 2>/dev/null || true; done
    echo new > $DIR/mode; sleep 30
    echo "--- البوابة"; journalctl -u azonet-gate --since "-1 min" --no-pager -o cat | tail -6
    for u in $UNITS; do printf '%s: %s\n' $u "$(systemctl is-active $u 2>/dev/null)"; done
    echo "✓ السيرفر صار على الجديد (Supabase). اشتغل على التجريبية بس." ;;
  old)
    for u in $UNITS; do rm -f /etc/systemd/system/$u.service.d/sb.conf; done
    systemctl daemon-reload; for u in $UNITS; do systemctl restart $u 2>/dev/null || true; done
    systemctl enable --now azonet-bridge >/dev/null 2>&1 || true
    echo old > $DIR/mode
    echo "✓ رجعنا للقديم. الجسر ينقل الي تغيّر بالجديد للقديم خلال دقايق. اشتغل على التطبيق الأصلي." ;;
  *) echo "الوضع: $(cat $DIR/mode 2>/dev/null || echo ما محوّل)"; echo "bash $DIR/switch.sh new | old" ;;
esac
