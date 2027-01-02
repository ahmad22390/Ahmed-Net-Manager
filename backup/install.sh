#!/bin/bash
# نسخة احتياطية يومية مشفرة الساعة 4 الصبح (بغداد) + سكربت الاستعادة
set -e
mkdir -p /root/backups /root/backup
curl -fsSL "https://raw.githubusercontent.com/ahmad22390/Ahmed-Net-Manager/${REF:-main}/backup/backup.js" -o /root/backup/backup.js
curl -fsSL "https://raw.githubusercontent.com/ahmad22390/Ahmed-Net-Manager/${REF:-main}/backup/restore.js" -o /root/backup/restore.js
node --check /root/backup/backup.js && node --check /root/backup/restore.js
N=$(command -v node)
cat > /etc/systemd/system/azo-backup.service <<EOF
[Unit]
Description=AzoNet daily backup
[Service]
Type=oneshot
ExecStart=$N /root/backup/backup.js
StandardOutput=append:/root/backups/backup.log
StandardError=append:/root/backups/backup.log
EOF
cat > /etc/systemd/system/azo-backup.timer <<'EOF'
[Unit]
Description=AzoNet daily backup
[Timer]
OnCalendar=*-*-* 01:00:00 UTC
Persistent=true
[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload
systemctl enable --now azo-backup.timer >/dev/null 2>&1
# النسخة تصرف قراءات: نسويها بالتنصيب بس إذا ماكو نسخة اليوم
if ls /root/backups/azonet-$(date -u +%F).azb >/dev/null 2>&1; then echo "✓ نسخة اليوم موجودة (الجاية الساعة 4 الصبح)"; node -e "const s=require('/root/backups/status.json');console.log(s.ok?'✓ آخر نسخة سليمة':'✗ آخر نسخة: '+s.err)" 2>/dev/null || true; else node /root/backup/backup.js; fi
