#!/bin/bash
# VPN إيرثلنك على السيرفر: بس طلبات لوحة admin.earthlink.iq تمر بيه، وباقي الإنترنت والنانوات مثل ما هي.
# ملف الكونفج خاص بالشركة وما ينرفع على GitHub: ارفعه للسيرفر أول باسم /root/earthlink.ovpn
set -e
SRC=/root/earthlink.ovpn
[ -s "$SRC" ] || { echo "✗ ما لكيت $SRC . ارفع ملف الكونفج للسيرفر أول"; exit 1; }
command -v openvpn >/dev/null || { echo "⏳ يثبّت OpenVPN…"; apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq openvpn >/dev/null; }
mkdir -p /etc/openvpn/client
{
  sed 's/\r$//' "$SRC" | grep -v '^#TestFile' | sed 's#^auth-user-pass.*#auth-user-pass /etc/openvpn/client/earthlink.auth#'
  echo
  echo '# --- إضافات السيرفر: النفق بس للوحة إيرثلنك ---'
  echo 'route-nopull'
  echo 'route admin.earthlink.iq 255.255.255.255'
  echo 'data-ciphers AES-256-GCM:AES-128-GCM:AES-256-CBC'
  echo 'data-ciphers-fallback AES-256-CBC'
  echo 'tls-cipher DEFAULT:@SECLEVEL=0'
} > /etc/openvpn/client/earthlink.conf
if [ ! -s /etc/openvpn/client/earthlink.auth ] || [ "$1" = "--pass" ]; then
  echo "اكتب يوزر VPN إيرثلنك (اكتبه بيدك، لا تلصقه)، وبعدين Enter:"
  read -r U </dev/tty
  echo "اكتب الباسورد (ما يبين وانت تكتب)، وبعدين Enter:"
  read -rs P </dev/tty; echo
  printf '%s\n%s\n' "$U" "$P" > /etc/openvpn/client/earthlink.auth
  chmod 600 /etc/openvpn/client/earthlink.auth
fi
systemctl enable openvpn-client@earthlink >/dev/null 2>&1
systemctl restart openvpn-client@earthlink
echo "⏳ ينتظر الاتصال…"
for i in $(seq 1 20); do journalctl -u openvpn-client@earthlink -n 40 --no-pager -o cat | grep -q "Initialization Sequence Completed" && break; sleep 2; done
echo "------"
journalctl -u openvpn-client@earthlink -n 6 --no-pager -o cat
echo "------"
echo "عنوان اللوحة: $(getent hosts admin.earthlink.iq | awk '{print $1}')"
echo "فحص اللوحة: $(curl -s -o /dev/null -w '%{http_code}' -m 20 https://admin.earthlink.iq/Login.aspx)  (200 أو 302 = يوصل)"
