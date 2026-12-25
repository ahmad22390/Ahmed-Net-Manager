package com.azonet.app;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.security.cert.X509Certificate;
import java.util.*;
import javax.net.ssl.*;

/** الاتصال بأجهزة الشبكة الداخلية بس. ما يتصل بأي عنوان عام. */
final class Net {
    static final int CONNECT = 5000, READ = 9000, MAX = 4 << 20;

    static final class AuthError extends IOException { AuthError() { super("باسورد غلط"); } }

    /** عناوين خاصة فقط: 10/8 و 100.64/10 و 172.16/12 و 192.168/16 */
    static InetAddress local(String host) throws IOException {
        String[] p = host.split("\\.", -1);
        if (p.length != 4) throw new IOException("لازم IP داخلي");
        byte[] b = new byte[4];
        for (int i = 0; i < 4; i++) {
            if (!p[i].matches("[0-9]{1,3}") || Integer.parseInt(p[i]) > 255) throw new IOException("لازم IP داخلي");
            b[i] = (byte) Integer.parseInt(p[i]);
        }
        int a = b[0] & 255, c = b[1] & 255;
        if (!(a == 10 || (a == 100 && c >= 64 && c < 128) || (a == 172 && c >= 16 && c < 32) || (a == 192 && c == 168)))
            throw new IOException("لازم IP داخلي");
        return InetAddress.getByAddress(b);
    }

    // ---------- HTTP ----------
    static final class Reply { int status; String text = "", csrf; List<String> cookies = new ArrayList<>(); }

    static Reply http(String url, String method, Map<String, String> headers, String body) throws IOException {
        URL u = new URL(url);
        if (!u.getProtocol().equals("http") && !u.getProtocol().equals("https")) throw new IOException("رابط غلط");
        if (u.getUserInfo() != null) throw new IOException("رابط غلط");
        local(u.getHost());
        HttpURLConnection c = (HttpURLConnection) u.openConnection(Proxy.NO_PROXY);
        try {
            if (c instanceof HttpsURLConnection) {
                ((HttpsURLConnection) c).setSSLSocketFactory(OldTls.get());
                ((HttpsURLConnection) c).setHostnameVerifier((h, s) -> true);
            }
            c.setInstanceFollowRedirects(false);
            c.setUseCaches(false);
            c.setConnectTimeout(CONNECT);
            c.setReadTimeout(READ);
            c.setRequestMethod(method);
            c.setRequestProperty("Connection", "close");
            c.setRequestProperty("Accept-Encoding", "identity");
            for (Map.Entry<String, String> h : headers.entrySet()) c.setRequestProperty(h.getKey(), h.getValue());
            if (body != null) {
                byte[] d = body.getBytes(StandardCharsets.UTF_8);
                c.setDoOutput(true);
                c.setFixedLengthStreamingMode(d.length);
                try (OutputStream o = c.getOutputStream()) { o.write(d); }
            }
            Reply r = new Reply();
            r.status = c.getResponseCode();
            for (Map.Entry<String, List<String>> h : c.getHeaderFields().entrySet()) {
                if (h.getKey() == null) continue;
                if (h.getKey().equalsIgnoreCase("Set-Cookie")) r.cookies.addAll(h.getValue());
                if (h.getKey().equalsIgnoreCase("X-CSRF-ID") && !h.getValue().isEmpty()) r.csrf = h.getValue().get(0);
            }
            InputStream in = r.status >= 400 ? c.getErrorStream() : c.getInputStream();
            if (in != null) try (InputStream i = in) {
                ByteArrayOutputStream o = new ByteArrayOutputStream();
                byte[] b = new byte[8192];
                try {
                    for (int n; (n = i.read(b)) > 0; ) { o.write(b, 0, n); if (o.size() > MAX) throw new IOException("الرد كبير"); }
                } catch (IOException e) {
                    // بعض راوترات TP-Link تگول الرد مقطّع (chunked) وهو مو مقطّع: نعيد الطلب بـ HTTP/1.0 ونقرا الرد خام
                    String m = String.valueOf(e.getMessage());
                    if (u.getProtocol().equals("http") && (m.contains("Expected leading") || m.contains("chunk"))) return raw(u, method, headers, body);
                    throw e;
                }
                r.text = new String(o.toByteArray(), StandardCharsets.UTF_8);
            }
            return r;
        } finally { c.disconnect(); }
    }

    /** طلب HTTP/1.0 خام (بدون chunked) للأجهزة اللي ردها مخربط */
    static Reply raw(URL u, String method, Map<String, String> headers, String body) throws IOException {
        int port = u.getPort() > 0 ? u.getPort() : 80;
        String path = (u.getPath() == null || u.getPath().isEmpty() ? "/" : u.getPath()) + (u.getQuery() != null ? "?" + u.getQuery() : "");
        byte[] d = body == null ? new byte[0] : body.getBytes(StandardCharsets.UTF_8);
        try (Socket so = new Socket(Proxy.NO_PROXY)) {
            so.connect(new InetSocketAddress(u.getHost(), port), CONNECT);
            so.setSoTimeout(READ);
            StringBuilder q = new StringBuilder(method + " " + path + " HTTP/1.0\r\nHost: " + u.getHost() + (u.getPort() > 0 ? ":" + port : "") + "\r\nConnection: close\r\nAccept-Encoding: identity\r\n");
            for (Map.Entry<String, String> h : headers.entrySet()) q.append(h.getKey()).append(": ").append(h.getValue().replaceAll("[\r\n]", "")).append("\r\n");
            if (body != null) q.append("Content-Length: ").append(d.length).append("\r\n");
            q.append("\r\n");
            OutputStream o = so.getOutputStream(); o.write(q.toString().getBytes(StandardCharsets.UTF_8)); o.write(d); o.flush();
            ByteArrayOutputStream all = new ByteArrayOutputStream(); InputStream in = so.getInputStream(); byte[] b = new byte[8192];
            try { for (int n; (n = in.read(b)) > 0; ) { all.write(b, 0, n); if (all.size() > MAX) break; } } catch (SocketTimeoutException ignored) { }
            String t = new String(all.toByteArray(), StandardCharsets.ISO_8859_1);
            int cut = t.indexOf("\r\n\r\n"); if (cut < 0) cut = t.indexOf("\n\n");
            String head = cut < 0 ? t : t.substring(0, cut);
            byte[] raw = Arrays.copyOfRange(all.toByteArray(), cut < 0 ? all.size() : cut + (t.startsWith("\r\n\r\n", cut) ? 4 : 2), all.size());
            Reply r = new Reply();
            String[] lines = head.split("\r?\n");
            try { r.status = Integer.parseInt(lines[0].split(" ")[1]); } catch (Exception e) { r.status = 200; }
            boolean chunked = false;
            for (int i = 1; i < lines.length; i++) {
                int k = lines[i].indexOf(':'); if (k < 0) continue;
                String name = lines[i].substring(0, k).trim(), val = lines[i].substring(k + 1).trim();
                if (name.equalsIgnoreCase("Set-Cookie")) r.cookies.add(val);
                if (name.equalsIgnoreCase("Transfer-Encoding") && val.toLowerCase().contains("chunked")) chunked = true;
            }
            r.text = new String(chunked ? dechunk(raw) : raw, StandardCharsets.UTF_8);
            return r;
        }
    }
    /** فك chunked بتسامح: إذا الشكل مو صحيح نرجع الرد مثل ما هو */
    static byte[] dechunk(byte[] b) {
        ByteArrayOutputStream o = new ByteArrayOutputStream(); int i = 0;
        try {
            while (i < b.length) {
                int e = i; while (e < b.length - 1 && !(b[e] == '\r' && b[e + 1] == '\n')) e++;
                String h = new String(b, i, e - i, StandardCharsets.ISO_8859_1).trim(); int sc = h.indexOf(';'); if (sc >= 0) h = h.substring(0, sc);
                int n = Integer.parseInt(h, 16); if (n == 0) break;
                o.write(b, e + 2, n); i = e + 2 + n + 2;
            }
            return o.toByteArray();
        } catch (Exception x) { return b; }
    }

    /** أجهزة Ubiquiti شهادتها ذاتية وأحياناً TLS قديم. هذا يستعمل للأجهزة الداخلية بس، مو للإنترنت. */
    static final class OldTls extends SSLSocketFactory {
        private static OldTls one;
        private final SSLSocketFactory f;
        static synchronized OldTls get() throws IOException {
            if (one == null) try { one = new OldTls(); } catch (Exception e) { throw new IOException(e); }
            return one;
        }
        private OldTls() throws Exception {
            SSLContext x = SSLContext.getInstance("TLS");
            x.init(null, new TrustManager[]{ new X509TrustManager() {
                public void checkClientTrusted(X509Certificate[] c, String a) { }
                public void checkServerTrusted(X509Certificate[] c, String a) { }
                public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
            } }, new SecureRandom());
            f = x.getSocketFactory();
        }
        private Socket open(Socket s) {
            SSLSocket t = (SSLSocket) s;
            List<String> p = new ArrayList<>();
            for (String v : t.getSupportedProtocols()) if (v.startsWith("TLSv")) p.add(v);
            List<String> k = new ArrayList<>();
            for (String v : t.getSupportedCipherSuites()) if (!v.contains("_anon_") && !v.contains("_NULL_")) k.add(v);
            t.setEnabledProtocols(p.toArray(new String[0]));
            t.setEnabledCipherSuites(k.toArray(new String[0]));
            return t;
        }
        public String[] getDefaultCipherSuites() { return f.getDefaultCipherSuites(); }
        public String[] getSupportedCipherSuites() { return f.getSupportedCipherSuites(); }
        public Socket createSocket() throws IOException { return open(f.createSocket()); }
        public Socket createSocket(Socket s, String h, int p, boolean a) throws IOException { return open(f.createSocket(s, h, p, a)); }
        public Socket createSocket(String h, int p) throws IOException { return open(f.createSocket(h, p)); }
        public Socket createSocket(String h, int p, InetAddress l, int q) throws IOException { return open(f.createSocket(h, p, l, q)); }
        public Socket createSocket(InetAddress h, int p) throws IOException { return open(f.createSocket(h, p)); }
        public Socket createSocket(InetAddress h, int p, InetAddress l, int q) throws IOException { return open(f.createSocket(h, p, l, q)); }
    }

    // ---------- MikroTik API ----------
    static final class Rows { final List<Map<String, String>> re = new ArrayList<>(); Map<String, String> done = new HashMap<>(); String trap; }

    static List<Rows> mikrotik(String host, int port, String user, String pass, List<List<String>> cmds) throws Exception {
        try (Socket s = new Socket(Proxy.NO_PROXY)) {
            s.connect(new InetSocketAddress(local(host), port), CONNECT);
            s.setSoTimeout(READ);
            DataInputStream in = new DataInputStream(new BufferedInputStream(s.getInputStream()));
            OutputStream out = s.getOutputStream();
            Rows r = run(in, out, Arrays.asList("/login", "=name=" + user, "=password=" + pass));
            String ch = r.done.get("ret");
            if (r.trap == null && ch != null) { // RouterOS قديم
                MessageDigest m = MessageDigest.getInstance("MD5");
                m.update((byte) 0);
                m.update(pass.getBytes(StandardCharsets.UTF_8));
                for (int i = 0; i + 1 < ch.length(); i += 2) m.update((byte) Integer.parseInt(ch.substring(i, i + 2), 16));
                StringBuilder h = new StringBuilder("00");
                for (byte b : m.digest()) h.append(String.format(Locale.ROOT, "%02x", b & 255));
                r = run(in, out, Arrays.asList("/login", "=name=" + user, "=response=" + h));
            }
            if (r.trap != null) throw new AuthError();
            List<Rows> all = new ArrayList<>();
            for (List<String> c : cmds) all.add(run(in, out, c));
            return all;
        }
    }
    private static Rows run(DataInputStream in, OutputStream out, List<String> words) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        for (String w : words) {
            byte[] d = w.getBytes(StandardCharsets.UTF_8);
            int n = d.length;
            if (n < 0x80) b.write(n);
            else if (n < 0x4000) { b.write(n >> 8 | 0x80); b.write(n); }
            else throw new IOException("أمر طويل");
            b.write(d);
        }
        b.write(0);
        out.write(b.toByteArray());
        out.flush();
        Rows r = new Rows();
        for (;;) {
            List<String> s = new ArrayList<>();
            for (String w; !(w = word(in)).isEmpty(); ) s.add(w);
            if (s.isEmpty()) continue;
            Map<String, String> o = new HashMap<>();
            for (String w : s) { int i = w.indexOf('=', 1); if (w.charAt(0) == '=' && i > 0) o.put(w.substring(1, i), w.substring(i + 1)); }
            switch (s.get(0)) {
                case "!re": r.re.add(o); break;
                case "!trap": r.trap = o.containsKey("message") ? o.get("message") : "trap"; break;
                case "!fatal": throw new IOException("المايكروتك قطع الاتصال");
                case "!done": r.done = o; return r;
                default: break;
            }
        }
    }
    private static String word(DataInputStream in) throws IOException {
        int b = in.readUnsignedByte(), n;
        if (b < 0x80) n = b;
        else if (b < 0xc0) n = (b & 0x3f) << 8 | in.readUnsignedByte();
        else if (b < 0xe0) n = (b & 0x1f) << 16 | in.readUnsignedShort();
        else throw new IOException("رد غير مفهوم");
        if (n > MAX) throw new IOException("الرد كبير");
        byte[] d = new byte[n];
        in.readFully(d);
        return new String(d, StandardCharsets.UTF_8);
    }

    // ---------- Ping ----------
    /** يرجع الزمن بالملي ثانية، أو -1 إذا ما رد */
    static long ping(String host) throws IOException {
        InetAddress a = local(host);
        long t = System.nanoTime();
        try { if (a.isReachable(2000)) return (System.nanoTime() - t) / 1000000; } catch (IOException ignored) { }
        for (int port : new int[]{80, 443, 8728, 22}) {
            t = System.nanoTime();
            try (Socket s = new Socket(Proxy.NO_PROXY)) { s.connect(new InetSocketAddress(a, port), 1500); return (System.nanoTime() - t) / 1000000; }
            catch (IOException e) { if (String.valueOf(e.getMessage()).contains("refused")) return (System.nanoTime() - t) / 1000000; }
        }
        return -1;
    }

    static String explain(Exception e) {
        if (e instanceof SocketTimeoutException || e instanceof ConnectException || e instanceof NoRouteToHostException) return "ما يوصل";
        String m = e.getMessage();
        if (e instanceof SocketException || e instanceof SSLException || e instanceof EOFException || m == null) return "انقطع الاتصال بالجهاز";
        return m;
    }
}
