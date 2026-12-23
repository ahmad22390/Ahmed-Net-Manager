package com.azonet.app;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.regex.*;
import java.util.zip.*;
import javax.net.ssl.*;
import org.json.JSONObject;

/**
 * لوحة إيرثلنك من تليفون الوكيل (عن طريق الـ VPN مالته): يدخل، ويصدّر المشتركين Excel، ويرجع أوراق الملف كنص.
 * يتصل بس بـ admin.earthlink.iq، وبس إذا عنوانه داخلي (يعني الـ VPN شغال).
 */
final class Earthlink {
    static final String HOST = "admin.earthlink.iq", BASE = "https://" + HOST + "/";
    private final Map<String, String> jar = new LinkedHashMap<>();

    private static final class Res { int status; String location; byte[] body = new byte[0]; String type = ""; }

    private Res req(String url, String form) throws IOException {
        URL u = new URL(url);
        if (!HOST.equals(u.getHost()) || !"https".equals(u.getProtocol())) throw new IOException("رابط غلط");
        Net.local(InetAddress.getByName(HOST).getHostAddress()); // لازم يطلع داخلي، يعني من الـ VPN
        HttpsURLConnection c = (HttpsURLConnection) u.openConnection(Proxy.NO_PROXY);
        try {
            c.setSSLSocketFactory(Net.OldTls.get());
            c.setHostnameVerifier((h, s) -> HOST.equals(h));
            c.setInstanceFollowRedirects(false);
            c.setUseCaches(false);
            c.setConnectTimeout(15000);
            c.setReadTimeout(60000);
            c.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14) Chrome/120 Mobile");
            c.setRequestProperty("Accept-Encoding", "identity");
            if (!jar.isEmpty()) {
                StringBuilder sb = new StringBuilder();
                for (Map.Entry<String, String> e : jar.entrySet()) sb.append(sb.length() > 0 ? "; " : "").append(e.getKey()).append('=').append(e.getValue());
                c.setRequestProperty("Cookie", sb.toString());
            }
            if (form != null) {
                byte[] d = form.getBytes(StandardCharsets.UTF_8);
                c.setRequestMethod("POST");
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
                c.setFixedLengthStreamingMode(d.length);
                try (OutputStream o = c.getOutputStream()) { o.write(d); }
            }
            Res r = new Res();
            r.status = c.getResponseCode();
            r.location = c.getHeaderField("Location");
            r.type = c.getContentType() == null ? "" : c.getContentType();
            List<String> set = c.getHeaderFields().get("Set-Cookie");
            if (set == null) set = c.getHeaderFields().get("set-cookie");
            if (set != null) for (String s : set) {
                String kv = s.split(";", 2)[0];
                int i = kv.indexOf('=');
                if (i > 0) jar.put(kv.substring(0, i).trim(), kv.substring(i + 1));
            }
            InputStream in = r.status >= 400 ? c.getErrorStream() : c.getInputStream();
            if (in != null) try (InputStream i = in) {
                ByteArrayOutputStream o = new ByteArrayOutputStream();
                byte[] b = new byte[16384];
                for (int n; (n = i.read(b)) > 0; ) { o.write(b, 0, n); if (o.size() > (16 << 20)) throw new IOException("الرد كبير"); }
                r.body = o.toByteArray();
            }
            return r;
        } finally { c.disconnect(); }
    }

    /** طلب ويتبع التحويلات */
    private Res go(String path, String form) throws IOException {
        String url = new URL(new URL(BASE), path).toString();
        for (int hop = 0; hop < 6; hop++) {
            Res r = req(url, form);
            if (r.status >= 300 && r.status < 400 && r.location != null) { url = new URL(new URL(url), r.location).toString(); form = null; continue; }
            if (r.status >= 400) throw new IOException("إيرثلنك: " + r.status);
            r.location = url;
            return r;
        }
        throw new IOException("إيرثلنك: تحويلات كثيرة");
    }

    private static final Pattern INPUT = Pattern.compile("<input[^>]*>", Pattern.CASE_INSENSITIVE);
    private static String attr(String tag, String name) {
        Matcher m = Pattern.compile(name + "=\"([^\"]*)\"", Pattern.CASE_INSENSITIVE).matcher(tag);
        return m.find() ? m.group(1).replace("&amp;", "&") : null;
    }
    private static String enc(String s) throws UnsupportedEncodingException { return URLEncoder.encode(s, "UTF-8"); }
    /** الحقول المخفية (__VIEWSTATE …) + الحقول الإضافية */
    private static String form(String html, String... extra) throws UnsupportedEncodingException {
        StringBuilder sb = new StringBuilder("__EVENTTARGET=&__EVENTARGUMENT=");
        Matcher m = INPUT.matcher(html);
        while (m.find()) {
            String t = m.group();
            if (!"hidden".equalsIgnoreCase(attr(t, "type"))) continue;
            String n = attr(t, "name"), v = attr(t, "value");
            if (n == null || n.equals("__EVENTTARGET") || n.equals("__EVENTARGUMENT")) continue;
            sb.append('&').append(enc(n)).append('=').append(enc(v == null ? "" : v));
        }
        for (int i = 0; i + 1 < extra.length; i += 2) sb.append('&').append(enc(extra[i])).append('=').append(enc(extra[i + 1]));
        return sb.toString();
    }

    static JSONObject fetch(String user, String pass) throws Exception {
        Earthlink e = new Earthlink();
        String login = new String(e.go("Login.aspx", null).body, StandardCharsets.UTF_8);
        Res r = e.go("Login.aspx", form(login, "Login1$UserName", user, "Login1$Password", pass, "Login1$LoginButton", "Login"));
        String after = new String(r.body, StandardCharsets.UTF_8);
        if (after.contains("Login1$Password")) throw new IOException(after.matches("(?s).*doesn.?t match.*") ? "باسورد غلط" : "إيرثلنك: الدخول فشل");
        Res list = e.go("UserManagement.aspx?userst=1", null);
        String html = new String(list.body, StandardCharsets.UTF_8);
        Matcher b = Pattern.compile("<input[^>]*name=\"([^\"]*ExportToExcelButton)\"[^>]*>", Pattern.CASE_INSENSITIVE).matcher(html);
        if (!b.find()) throw new IOException("إيرثلنك: ما لكيت زر التصدير");
        String val = attr(b.group(), "value");
        Res x = e.req(list.location, form(html, b.group(1), val == null ? "" : val));
        if (x.body.length < 4 || x.body[0] != 'P' || x.body[1] != 'K') throw new IOException("إيرثلنك: التصدير ما رجّع ملف Excel");
        // نفك الـ xlsx ونرجع الورقة والنصوص المشتركة
        String sheet = null, shared = "";
        try (ZipInputStream z = new ZipInputStream(new ByteArrayInputStream(x.body))) {
            for (ZipEntry en; (en = z.getNextEntry()) != null; ) {
                String n = en.getName().toLowerCase(Locale.ROOT);
                boolean isSheet = n.startsWith("xl/worksheets/") && n.endsWith(".xml") && n.indexOf('/', 14) < 0;
                if (!isSheet && !n.equals("xl/sharedstrings.xml")) continue;
                ByteArrayOutputStream o = new ByteArrayOutputStream();
                byte[] buf = new byte[16384];
                for (int k; (k = z.read(buf)) > 0; ) o.write(buf, 0, k);
                String s = new String(o.toByteArray(), StandardCharsets.UTF_8);
                if (isSheet) { if (sheet == null) sheet = s; } else shared = s;
            }
        }
        if (sheet == null) throw new IOException("إيرثلنك: الملف بدون ورقة");
        return new JSONObject().put("sheet", sheet).put("shared", shared);
    }
}
