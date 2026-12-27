package com.azonet.app;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Bundle;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

public class MainActivity extends Activity {
    static final String HOST = "ahmad22390.github.io", PATH = "/Ahmed-Net-Manager/", HOME = "https://" + HOST + PATH;
    private static final int PICK = 1, LISTEN = 3, CONTACT = 4;
    static volatile String[] pendingGoogle;
    static volatile MainActivity current;
    void deliverGoogle() {
        String[] p = pendingGoogle; if (p == null || web == null) return;
        String js = "window.__azoGoogle?(window.__azoGoogle(" + JSONObject.quote(p[0]) + "," + JSONObject.quote(p[1]) + "),1):0";
        web.evaluateJavascript(js, v -> { if ("1".equals(v)) pendingGoogle = null; });
    }
    private final ExecutorService pool = Executors.newFixedThreadPool(10);
    private WebView web;
    private ValueCallback<Uri[]> picking;
    private volatile boolean trusted;

    static boolean ours(Uri u) {
        return "https".equals(u.getScheme()) && HOST.equals(u.getHost()) && u.getPath() != null && u.getPath().startsWith(PATH);
    }

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        current = this;
        web = new WebView(this);
        setContentView(web);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setSupportZoom(false); s.setBuiltInZoomControls(false); s.setDisplayZoomControls(false); // التطبيق ما يتكبّر ويتصغّر بالأصابع
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        web.addJavascriptInterface(new Bridge(), "AzoNative");
        web.setWebViewClient(new WebViewClient() {
            @Override public void onPageStarted(WebView v, String url, android.graphics.Bitmap icon) { trusted = ours(Uri.parse(url)); }
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                if (ours(u)) return false;
                String k = String.valueOf(u.getScheme());
                // واتساب وتيليجرام والاتصال وصفحات الأجهزة تنفتح برّه التطبيق
                if (k.matches("https?|tel|sms|smsto|mailto|whatsapp|tg"))
                    try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignored) { }
                return true;
            }
            @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                if (r.isForMainFrame()) v.loadDataWithBaseURL(null, "<html dir=rtl><meta name=viewport content='width=device-width'><body style='font:18px sans-serif;text-align:center;padding:40px 20px'>"
                    + "<p>ماكو إنترنت</p><a href='" + HOME + "'>حاول مرة ثانية</a></body></html>", "text/html", "utf-8", null);
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (picking != null) picking.onReceiveValue(null);
                picking = cb;
                Intent i = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
                try { startActivityForResult(i, PICK); } catch (Exception e) { picking = null; return false; }
                return true;
            }
        });
        web.loadUrl(HOME);
        if (android.os.Build.VERSION.SDK_INT >= 33 && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED)
            requestPermissions(new String[] { android.Manifest.permission.POST_NOTIFICATIONS }, 2);
        Watch.schedule(this);
        Push.init(this);
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code == CONTACT) {
            String js = "null";
            if (result == RESULT_OK && data != null && data.getData() != null) {
                try (android.database.Cursor q = getContentResolver().query(data.getData(), new String[] {
                        android.provider.ContactsContract.CommonDataKinds.Phone.NUMBER, android.provider.ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME }, null, null, null)) {
                    if (q != null && q.moveToFirst()) {
                        JSONObject o = new JSONObject().put("tel", new JSONArray().put(q.getString(0))).put("name", new JSONArray().put(q.isNull(1) ? "" : q.getString(1)));
                        js = o.toString();
                    }
                } catch (Exception ignored) { }
            }
            web.evaluateJavascript("window.__azoContact&&window.__azoContact(" + js + ")", null);
            return;
        }
        if (code == LISTEN) {
            JSONArray heard = new JSONArray();
            if (result == RESULT_OK && data != null) { ArrayList<String> r = data.getStringArrayListExtra(android.speech.RecognizerIntent.EXTRA_RESULTS); if (r != null) for (String x : r) heard.put(x); }
            web.evaluateJavascript("window.__azoHeard&&window.__azoHeard(" + heard + ")", null);
            return;
        }
        if (code != PICK || picking == null) return;
        picking.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
        picking = null;
    }

    @SuppressWarnings("deprecation")
    @Override public void onBackPressed() {
        web.evaluateJavascript("!!(window.__azoBack&&window.__azoBack())", v -> { if (!"true".equals(v)) moveTaskToBack(true); });
    }

    @Override protected void onResume() { super.onResume(); current = this; if (web != null) { web.onResume(); web.resumeTimers(); } if (pendingGoogle != null) deliverGoogle(); }
    /** التطبيق بالخلفية: نوقف الصفحة ومؤقتاتها (المزامنة والقراءات) حتى ما تستهلك البطارية. الإشعارات يطلعها الفحص الخفيف بالخلفية */
    @Override protected void onPause() { super.onPause(); if (web != null) { web.onPause(); web.pauseTimers(); } }
    @Override protected void onDestroy() { if (current == this) current = null; pool.shutdownNow(); web.destroy(); super.onDestroy(); }

    private interface Job { JSONObject run(JSONObject in) throws Exception; }

    /** الجسر: يشتغل بس لما صفحة التطبيق نفسها مفتوحة، وبس لعناوين داخلية (Net.local). */
    final class Bridge {
        /** أجهزة الشبكة (نانو، راوتر، سكتر): تشتغل حتى بدون VPN، لأن بعض الراوترات تنفتح على الشبكة مباشرة. العناوين تبقى داخلية بس (Net.local) */
        private void go(int id, String arg, Job job) { go(id, arg, job, false); }
        private void go(int id, String arg, Job job, boolean needVpn) {
            if (!trusted) return;
            pool.execute(() -> {
                JSONObject r;
                try { if (needVpn && !vpnActive()) throw new Exception("الـ VPN مطفي"); r = job.run(new JSONObject(arg)); }
                catch (Exception e) { r = new JSONObject(); try { r.put("error", Net.explain(e)); } catch (Exception ignored) { } }
                String js = "window.__azo&&window.__azo(" + id + "," + JSONObject.quote(r.toString()) + ")";
                runOnUiThread(() -> { if (!isDestroyed()) web.evaluateJavascript(js, null); });
            });
        }
        @JavascriptInterface public boolean vpn() { return trusted && vpnActive(); }
        @JavascriptInterface public void http(int id, String arg) {
            go(id, arg, in -> {
                Map<String, String> h = new HashMap<>();
                JSONObject o = in.getJSONObject("headers");
                for (Iterator<String> k = o.keys(); k.hasNext(); ) { String n = k.next(); h.put(n, o.getString(n)); }
                Net.Reply r = Net.http(in.getString("url"), in.getString("method"), h, in.isNull("body") ? null : in.getString("body"));
                return new JSONObject().put("status", r.status).put("text", r.text).put("csrf", r.csrf).put("cookies", new JSONArray(r.cookies));
            });
        }
        @JavascriptInterface public void mikrotik(int id, String arg) {
            go(id, arg, in -> {
                List<List<String>> cmds = new ArrayList<>();
                JSONArray a = in.getJSONArray("cmds");
                for (int i = 0; i < a.length(); i++) {
                    List<String> c = new ArrayList<>();
                    for (int k = 0; k < a.getJSONArray(i).length(); k++) c.add(a.getJSONArray(i).getString(k));
                    cmds.add(c);
                }
                JSONArray out = new JSONArray();
                for (Net.Rows r : Net.mikrotik(in.getString("host"), in.getInt("port"), in.getString("user"), in.getString("pass"), cmds)) {
                    JSONArray re = new JSONArray();
                    for (Map<String, String> m : r.re) re.put(new JSONObject(m));
                    out.put(new JSONObject().put("re", re).put("trap", r.trap));
                }
                return new JSONObject().put("replies", out);
            });
        }
        /** لوحة إيرثلنك من تليفون الوكيل (الـ VPN مالته) */
        @JavascriptInterface public void earthlink(int id, String arg) {
            go(id, arg, in -> Earthlink.fetch(in.getString("user"), in.getString("pass")), true);
        }
        @JavascriptInterface public void ping(int id, String arg) {
            go(id, arg, in -> { long ms = Net.ping(in.getString("host")); return new JSONObject().put("alive", ms >= 0).put("ms", ms); });
        }
        /** صفحة التطبيق تعطي الدخول حتى نراقب الانتهاء بالخلفية. فارغ = تسجيل خروج */
        @JavascriptInterface public void watch(String arg) {
            if (!trusted) return;
            try { Watch.setup(MainActivity.this, arg == null || arg.isEmpty() ? null : new JSONObject(arg)); } catch (Exception ignored) { }
        }
        /** تجربة: يفحص هسه بدل ما ينتظر */
        @JavascriptInterface public void watchNow() {
            if (trusted) pool.execute(() -> { try { Watch.check(MainActivity.this); } catch (Exception ignored) { } });
        }
        /** رقم نسخة التطبيق المثبتة، حتى الصفحة تعرف إذا أكو أحدث */
        @SuppressWarnings("deprecation")
        @JavascriptInterface public int version() {
            try { android.content.pm.PackageInfo i = getPackageManager().getPackageInfo(getPackageName(), 0);
                return android.os.Build.VERSION.SDK_INT >= 28 ? (int) i.getLongVersionCode() : i.versionCode; } catch (Exception e) { return 0; }
        }
        /** الدخول بحساب كوكل: يرجّع id_token للصفحة، والصفحة تدخل بيه على Firebase */
        @JavascriptInterface public void google(String clientId) {
            if (!trusted) return;
            runOnUiThread(() -> Google.signIn(MainActivity.this, clientId, (token, error) -> {
                // إذا أندرويد سكّر الشاشة وفتحها من جديد وقت نافذة كوكل، النتيجة تنحفظ وتستلمها الشاشة الجديدة
                pendingGoogle = new String[] { token == null ? "" : token, error == null ? "" : error };
                MainActivity a = current;
                if (a != null && !a.isDestroyed()) a.runOnUiThread(() -> a.deliverGoogle());
            }));
        }
        /** نتيجة كوكل اللي وصلت والشاشة مسكّرة: الصفحة تسأل عنها لمن تنفتح */
        @JavascriptInterface public String googlePending() {
            String[] p = pendingGoogle; pendingGoogle = null;
            return p == null ? "" : new JSONArray().put(p[0]).put(p[1]).toString();
        }
        /** إشعار من التطبيق نفسه (مثل الإشارة الضعيفة) */
        @JavascriptInterface public void notify(String title, String text, String key) {
            if (!trusted) return;
            try {
                Context c = getApplicationContext(); android.app.NotificationManager nm = Watch.channel(c); Watch.netChannel(nm);
                android.app.Notification.Builder b = Watch.build(c, title, text, Watch.openApp(c));
                if (android.os.Build.VERSION.SDK_INT >= 26) b.setChannelId("net");
                nm.notify(("js" + key).hashCode(), b.build());
            } catch (Exception ignored) { }
        }
        /** رقم إشعارات گوگل لهذا التليفون (حتى السيرفر يدزله) */
        @JavascriptInterface public String pushToken() { return Watch.prefs(getApplicationContext()).getString("pushToken", ""); }
        /** التطبيق يرسل ملخص اليوم لمربع الشاشة */
        @JavascriptInterface public void widget(String json) {
            try { JSONObject o = new JSONObject(json); o.put("at", System.currentTimeMillis()); Widget.save(getApplicationContext(), o); } catch (Exception ignored) { }
        }
        /** يختار رقم من جهات الاتصال (بدون إذن قراءة كل الجهات: بس الرقم اللي يختاره) */
        @JavascriptInterface public void contact() {
            if (!trusted) return;
            runOnUiThread(() -> {
                try { startActivityForResult(new Intent(Intent.ACTION_PICK, android.provider.ContactsContract.CommonDataKinds.Phone.CONTENT_URI), CONTACT); }
                catch (Exception e) { web.evaluateJavascript("window.__azoContact&&window.__azoContact(null)", null); }
            });
        }
        /** الأوامر بالصوت: نافذة السماع مال Google باللهجة العراقية */
        @JavascriptInterface public void listen() {
            if (!trusted) return;
            runOnUiThread(() -> {
                Intent i = new Intent(android.speech.RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                    .putExtra(android.speech.RecognizerIntent.EXTRA_LANGUAGE_MODEL, android.speech.RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                    .putExtra(android.speech.RecognizerIntent.EXTRA_LANGUAGE, "ar-IQ").putExtra(android.speech.RecognizerIntent.EXTRA_MAX_RESULTS, 4)
                    .putExtra(android.speech.RecognizerIntent.EXTRA_PROMPT, "احچي… مثلاً: جدد لعلي حسن شهر");
                try { startActivityForResult(i, LISTEN); }
                catch (Exception e) { web.evaluateJavascript("window.UI&&UI.toast('تليفونك ما بيه خدمة السماع مال Google')", null); }
            });
        }
        /** هل التطبيق مسموحله يشتغل بالخلفية بدون تقييد البطارية */
        @JavascriptInterface public boolean batteryOk() {
            android.os.PowerManager pm = (android.os.PowerManager) getSystemService(Context.POWER_SERVICE);
            return pm == null || pm.isIgnoringBatteryOptimizations(getPackageName());
        }
        @JavascriptInterface public void battery() {
            if (!trusted) return;
            runOnUiThread(() -> {
                try { startActivity(new Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName()))); }
                catch (Exception e) { try { startActivity(new Intent(android.provider.Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)); } catch (Exception ignored) { } }
            });
        }
        @JavascriptInterface public void print() {
            if (trusted) runOnUiThread(() -> ((PrintManager) getSystemService(Context.PRINT_SERVICE))
                .print("أزو نت", web.createPrintDocumentAdapter("azonet"), new PrintAttributes.Builder().build()));
        }
    }

    @SuppressWarnings("deprecation")
    private boolean vpnActive() {
        ConnectivityManager m = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
        for (Network n : m.getAllNetworks()) {
            NetworkCapabilities c = m.getNetworkCapabilities(n);
            if (c != null && c.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) return true;
        }
        return false;
    }
}
