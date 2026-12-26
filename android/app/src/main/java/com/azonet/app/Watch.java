package com.azonet.app;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

/** إشعارات الانتهاء: كل 20 دقيقة يقرا المشتركين من القاعدة (حتى لو التطبيق مسكّر) وينبّه على اللي خلص أو قرب يخلص. */
public class Watch extends JobService {
    static final int JOB = 77;
    static final String CH = "expiry", PREFS = "azo-watch";
    static final long DAY = 86400000L, SOON = 3 * DAY;

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences(PREFS, MODE_PRIVATE); }

    /** يحفظ الدخول (من صفحة التطبيق) ويشغّل المراقبة. null = تسجيل خروج */
    static void setup(Context c, JSONObject a) {
        JobScheduler js = (JobScheduler) c.getSystemService(JOB_SCHEDULER_SERVICE);
        if (a == null) { prefs(c).edit().clear().apply(); js.cancel(JOB); return; }
        SharedPreferences p = prefs(c);
        boolean changed = !a.optString("tenant").equals(p.getString("tenant", ""));
        SharedPreferences.Editor e = p.edit().putString("key", a.optString("apiKey")).putString("project", a.optString("projectId"))
            .putString("refresh", a.optString("refreshToken")).putString("tenant", a.optString("tenant"));
        if (changed) e.remove("sent");
        e.apply();
        schedule(c);
    }

    static void schedule(Context c) {
        if (prefs(c).getString("refresh", "").isEmpty()) return;
        if (Push.active(c)) return; // إشعارات السيرفر شغالة: ما نحتاج فحص بالخلفية
        JobScheduler js = (JobScheduler) c.getSystemService(JOB_SCHEDULER_SERVICE);
        JobInfo old = js.getPendingJob(JOB);
        if (old != null && old.getIntervalMillis() == 15 * 60000L) return;
        js.schedule(new JobInfo.Builder(JOB, new ComponentName(c, Watch.class))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPersisted(true)
            .setPeriodic(15 * 60000L).build());
    }

    @Override public boolean onStartJob(JobParameters params) {
        new Thread(() -> {
            try { check(this); } catch (Exception ignored) { }
            jobFinished(params, false);
        }).start();
        return true;
    }
    @Override public boolean onStopJob(JobParameters params) { return true; }

    // ---------- الشبكة ----------
    static String call(String url, String type, String body, String token) throws Exception {
        HttpURLConnection h = (HttpURLConnection) new URL(url).openConnection();
        h.setConnectTimeout(20000); h.setReadTimeout(30000);
        if (token != null) h.setRequestProperty("Authorization", "Bearer " + token);
        if (body != null) {
            h.setRequestMethod("POST"); h.setDoOutput(true); h.setRequestProperty("Content-Type", type);
            try (OutputStream o = h.getOutputStream()) { o.write(body.getBytes("UTF-8")); }
        }
        int code = h.getResponseCode();
        InputStream in = code < 400 ? h.getInputStream() : h.getErrorStream();
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        if (in != null) { byte[] buf = new byte[8192]; for (int n; (n = in.read(buf)) > 0; ) b.write(buf, 0, n); in.close(); }
        if (code >= 400) throw new Exception("HTTP " + code);
        return b.toString("UTF-8");
    }

    // ---------- نسخة محلية من القاعدة: قراءة كاملة مرة باليوم، وبعدها بس اللي تغيّر (حتى ما تخلص حصة Firebase) ----------
    static final String[] COLS = { "subs", "devices", "stations" };
    static Map<String, Map<String, JSONObject>> local;
    static String localTenant = "", localSince = "";
    /** وقت Firestore بشكل ثابت حتى المقارنة تصح (الكسور بطول 9) */
    static String norm(String t) {
        if (t == null || t.isEmpty()) return "";
        int dot = t.indexOf('.'), z = t.indexOf('Z');
        if (z < 0) return t;
        String frac = dot > 0 ? t.substring(dot + 1, z) : "";
        while (frac.length() < 9) frac += "0";
        return (dot > 0 ? t.substring(0, dot) : t.substring(0, z)) + "." + frac + "Z";
    }
    static String rows(String project, String tenant, String token, String q) throws Exception {
        return call("https://firestore.googleapis.com/v1/projects/" + project + "/databases/(default)/documents/" + tenant + ":runQuery", "application/json", q, token);
    }
    static synchronized Map<String, Map<String, JSONObject>> cache(Context c, String project, String tenant, String token, long now) throws Exception {
        java.io.File file = new java.io.File(c.getFilesDir(), "watch-cache.json");
        JSONObject root = null;
        if (local == null && file.exists()) try (InputStream in = new java.io.FileInputStream(file)) { ByteArrayOutputStream b = new ByteArrayOutputStream(); byte[] buf = new byte[16384]; for (int n; (n = in.read(buf)) > 0; ) b.write(buf, 0, n); root = new JSONObject(b.toString("UTF-8")); } catch (Exception ignored) { }
        if (root != null && !tenant.equals(root.optString("tenant"))) root = null;
        if (local != null && !tenant.equals(localTenant)) local = null;
        String since = root != null ? root.optString("since") : localSince;
        boolean full = (local == null && root == null) || since.isEmpty() || now - prefs(c).getLong("cacheFull", 0) > DAY;
        if (local == null && root != null) {
            local = new HashMap<>();
            JSONObject cols = root.getJSONObject("cols");
            for (String n : COLS) { Map<String, JSONObject> m = new HashMap<>(); JSONObject o = cols.optJSONObject(n); if (o != null) for (java.util.Iterator<String> it = o.keys(); it.hasNext(); ) { String k = it.next(); m.put(k, o.getJSONObject(k)); } local.put(n, m); }
        }
        if (full || local == null) {
            local = new HashMap<>(); since = "";
            for (String n : COLS) {
                Map<String, JSONObject> m = new HashMap<>();
                JSONArray res = new JSONArray(rows(project, tenant, token, "{\"structuredQuery\":{\"from\":[{\"collectionId\":\"docs\"}],\"where\":{\"fieldFilter\":{\"field\":{\"fieldPath\":\"collection\"},\"op\":\"EQUAL\",\"value\":{\"stringValue\":\"" + n + "\"}}}}}"));
                since = take(res, null, m, since);
                local.put(n, m);
            }
            prefs(c).edit().putLong("cacheFull", now).apply();
        } else {
            for (int page = 0; page < 10; page++) {
                JSONArray res = new JSONArray(rows(project, tenant, token, "{\"structuredQuery\":{\"from\":[{\"collectionId\":\"docs\"}],\"where\":{\"fieldFilter\":{\"field\":{\"fieldPath\":\"updated_at\"},\"op\":\"GREATER_THAN\",\"value\":{\"timestampValue\":\"" + since + "\"}}},\"orderBy\":[{\"field\":{\"fieldPath\":\"updated_at\"},\"direction\":\"ASCENDING\"}],\"limit\":300}}"));
                int got = 0; for (int i = 0; i < res.length(); i++) if (res.getJSONObject(i).has("document")) got++;
                since = take(res, local, null, since);
                if (got < 300) break;
            }
        }
        JSONObject cols = new JSONObject();
        for (String n : COLS) { JSONObject o = new JSONObject(); for (Map.Entry<String, JSONObject> e : local.get(n).entrySet()) o.put(e.getKey(), e.getValue()); cols.put(n, o); }
        try (OutputStream o = new java.io.FileOutputStream(file)) { o.write(new JSONObject().put("tenant", tenant).put("since", since).put("cols", cols).toString().getBytes("UTF-8")); }
        localTenant = tenant; localSince = since;
        return local;
    }
    /** يدخّل نتايج الاستعلام بالنسخة المحلية، ويرجع أحدث وقت تعديل */
    static String take(JSONArray res, Map<String, Map<String, JSONObject>> all, Map<String, JSONObject> one, String since) throws Exception {
        for (int i = 0; i < res.length(); i++) {
            JSONObject d = res.getJSONObject(i).optJSONObject("document");
            if (d == null) continue;
            JSONObject f = d.getJSONObject("fields");
            String at = f.has("updated_at") ? f.getJSONObject("updated_at").optString("timestampValue") : d.optString("updateTime");
            at = norm(at);
            if (at.compareTo(since) > 0) since = at;
            String col = f.has("collection") ? f.getJSONObject("collection").optString("stringValue") : "", id = f.has("id") ? f.getJSONObject("id").optString("stringValue") : "";
            Map<String, JSONObject> m = one != null ? one : all.get(col);
            if (m == null || id.isEmpty()) continue;
            if (f.has("deleted") && f.getJSONObject("deleted").optBoolean("booleanValue")) { m.remove(id); continue; }
            try { m.put(id, new JSONObject(f.getJSONObject("data").getString("stringValue"))); } catch (Exception ignored) { }
        }
        return since;
    }
    static List<JSONObject> cached(String name) { return local == null || local.get(name) == null ? new ArrayList<>() : new ArrayList<>(local.get(name).values()); }

    /** يقرا مجموعة كاملة (subs, stations, devices …) */
    static List<JSONObject> collection(String project, String tenant, String token, String name) throws Exception {
        String q = "{\"structuredQuery\":{\"from\":[{\"collectionId\":\"docs\"}],\"where\":{\"fieldFilter\":{\"field\":{\"fieldPath\":\"collection\"},\"op\":\"EQUAL\",\"value\":{\"stringValue\":\"" + name + "\"}}}}}";
        JSONArray res = new JSONArray(call("https://firestore.googleapis.com/v1/projects/" + project + "/databases/(default)/documents/" + tenant + ":runQuery", "application/json", q, token));
        List<JSONObject> out = new ArrayList<>();
        for (int i = 0; i < res.length(); i++) {
            JSONObject d = res.getJSONObject(i).optJSONObject("document");
            if (d == null) continue;
            JSONObject f = d.getJSONObject("fields");
            if (f.has("deleted") && f.getJSONObject("deleted").optBoolean("booleanValue")) continue;
            try { out.add(new JSONObject(f.getJSONObject("data").getString("stringValue"))); } catch (Exception ignored) { }
        }
        return out;
    }

    /** انقطاع: سكتر ما يوصل بقراءتين ورا بعض (السيرفر يقرا كل دقيقتين) → إشعار، ولما يرجع → إشعار. يرجع عدد الطافية */
    static int outages(Context c, SharedPreferences p, String project, String tenant, String token, long now, PendingIntent open) {
        try {
            Map<String, String> names = new HashMap<>();
            for (JSONObject d : cached("devices")) names.put(d.optString("id"), d.optString("name", d.optString("ip")));
            Set<String> wasDown = new HashSet<>(p.getStringSet("down", new HashSet<>())), down = new HashSet<>();
            NotificationManager nm = (NotificationManager) c.getSystemService(NOTIFICATION_SERVICE);
            if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel("net") == null)
                nm.createNotificationChannel(new NotificationChannel("net", "انقطاع الأجهزة", NotificationManager.IMPORTANCE_HIGH));
            for (JSONObject st : cached("stations")) {
                String id = st.optString("id");
                if (!names.containsKey(id) || now - st.optLong("ts", 0) > 15 * 60000) continue; // قراءة قديمة: قارئ السيرفر واكف، ما نحكم
                boolean off = !st.optBoolean("ok", true) && "ما يوصل".equals(st.optString("error"));
                if (!off) {
                    if (wasDown.contains(id)) { Notification.Builder b = build(c, "رجع يشتغل ✅", names.get(id), open); if (Build.VERSION.SDK_INT >= 26) b.setChannelId("net"); nm.notify(("up" + id).hashCode(), b.build()); }
                    continue;
                }
                down.add(id);
                long since = p.getLong("downSince_" + id, 0);
                if (since == 0) { p.edit().putLong("downSince_" + id, now).apply(); since = now; }
                if (!wasDown.contains(id) && now - since >= 9 * 60000) {
                    Notification.Builder b = build(c, "⚠️ جهاز طافي", names.get(id) + " ما يوصل من " + Math.max(10, (now - since) / 60000) + " دقيقة", open);
                    if (Build.VERSION.SDK_INT >= 26) b.setChannelId("net");
                    nm.notify(("down" + id).hashCode(), b.build());
                } else if (!wasDown.contains(id)) continue; // بعده ما صار 10 دقايق، ننتظر الفحص الجاي
                wasDown.add(id);
            }
            SharedPreferences.Editor e = p.edit();
            Set<String> keep = new HashSet<>();
            for (String id : wasDown) if (down.contains(id)) keep.add(id);
            for (String k : p.getAll().keySet()) if (k.startsWith("downSince_") && !down.contains(k.substring(10))) e.remove(k);
            e.putStringSet("down", keep).apply();
            return down.size();
        } catch (Exception ignored) { return -1; }
    }

    static void check(Context c) throws Exception {
        if (Push.active(c)) return; // السيرفر يدز الإشعارات
        SharedPreferences p = prefs(c);
        String key = p.getString("key", ""), project = p.getString("project", ""), refresh = p.getString("refresh", ""), tenant = p.getString("tenant", "");
        if (key.isEmpty() || refresh.isEmpty() || tenant.isEmpty()) return;
        JSONObject t = new JSONObject(call("https://securetoken.googleapis.com/v1/token?key=" + key, "application/x-www-form-urlencoded",
            "grant_type=refresh_token&refresh_token=" + URLEncoder.encode(refresh, "UTF-8"), null));
        String token = t.getString("id_token");
        if (!t.optString("refresh_token", refresh).equals(refresh)) p.edit().putString("refresh", t.getString("refresh_token")).apply();

        long now0 = System.currentTimeMillis();
        cache(c, project, tenant, token, now0);
        List<JSONObject> subsList = cached("subs");

        long now = System.currentTimeMillis();
        notice(c, p, project, token, now);
        Set<String> sent = new HashSet<>(p.getStringSet("sent", new HashSet<>())), keep = new HashSet<>();
        List<String[]> fresh = new ArrayList<>(); // {النوع, الاسم, المفتاح}
        int expiredToday = 0, soon = 0; double debt = 0;
        long nextAt = Long.MAX_VALUE; JSONArray upcoming = new JSONArray(); // الأحداث الجاية: حتى المنبّه يصحّي التليفون بوقتها بالضبط
        Calendar mid = Calendar.getInstance(); mid.set(Calendar.HOUR_OF_DAY, 0); mid.set(Calendar.MINUTE, 0); mid.set(Calendar.SECOND, 0);
        long dayStart = mid.getTimeInMillis();
        for (JSONObject s : subsList) {
            long exp = s.optLong("expiry", 0);
            if (exp <= 0) continue;
            long left = exp - now;
            String name = s.optString("name", "").trim();
            String user = s.optString("username", "").trim();
            String who = name.isEmpty() ? user : (user.isEmpty() ? name : name + " (" + user + ")");
            String type = left <= 0 ? (left > -2 * DAY ? "expired" : null) : left <= SOON ? "soon" : null;
            if (left <= 0 && exp >= dayStart) expiredToday++;
            if (left > 0 && left <= SOON) soon++;
            if (s.optDouble("debt", 0) > 0) debt += s.optDouble("debt", 0);
            for (int ev = 0; ev < 2; ev++) {
                long at = ev == 0 ? exp : exp - SOON; String evType = ev == 0 ? "expired" : "soon";
                if (at <= now) continue;
                nextAt = Math.min(nextAt, at);
                if (at - now < 2 * DAY) upcoming.put(new JSONObject().put("k", s.optString("id") + "|" + evType + "|" + exp).put("type", evType).put("who", who).put("at", at).put("exp", exp));
            }
            if (type == null) continue;
            String k = s.optString("id") + "|" + type + "|" + exp;
            keep.add(k);
            if (!sent.contains(k)) {
                String when = left <= 0 ? "" : left < DAY ? "باقي " + Math.max(1, left / 3600000L) + " ساعة" : "باقي " + (left / DAY) + " يوم";
                fresh.add(new String[] { type, who, k, when });
            }
        }

        p.edit().putString("upcoming", upcoming.toString()).apply();
        arm(c, nextAt == Long.MAX_VALUE ? 0 : nextAt + 20000);
        if (Thread.currentThread().isInterrupted()) return; // المنبّه طوّل وراح بالطريقة الاحتياطية
        NotificationManager nm = channel(c);
        PendingIntent open = openApp(c);

        int downNow = outages(c, p, project, tenant, token, now, open);
        for (String[] n : fresh) {
            boolean ex = n[0].equals("expired");
            nm.notify(n[2].hashCode(), build(c, ex ? "انتهى اشتراك" : "مشترك قرب انتهاء اشتراكه", n[1] + (n[3].isEmpty() ? "" : " — " + n[3]), open)
                .setGroup("subs").build());
        }
        if (fresh.size() > 1)
            nm.notify(1, build(c, "أزو نت", fresh.size() + " تنبيه اشتراك", open).setGroup("subs").setGroupSummary(true).build());

        // مربع الشاشة: يتحدث من الفحص بالخلفية (التحصيل ينكتب من التطبيق نفسه لمن ينفتح)
        try {
            JSONObject w = new JSONObject(p.getString("widget", "{}"));
            String day = new java.text.SimpleDateFormat("yyyyMMdd", Locale.US).format(new java.util.Date());
            if (!day.equals(w.optString("day"))) { w.remove("paid"); w.put("day", day); }
            w.put("expired", expiredToday).put("soon", soon).put("debt", debt).put("at", now);
            Widget.save(c, w);
        } catch (Exception ignored) { }

        // ملخص الصبح: مرة باليوم بعد الساعة 9
        Calendar cal = Calendar.getInstance();
        String today = cal.get(Calendar.YEAR) + "-" + cal.get(Calendar.DAY_OF_YEAR);
        if (cal.get(Calendar.HOUR_OF_DAY) >= 9 && !today.equals(p.getString("summary", ""))) {
            String text = (expiredToday > 0 ? expiredToday + " انتهوا اليوم" : "ماكو منتهي اليوم") + " · " + soon + " ينتهون خلال 3 أيام"
                + (debt > 0 ? "\nالديون المستحقة: " + String.format(Locale.US, "%,d", Math.round(debt)) + " د.ع" : "")
                + (downNow > 0 ? "\n⚠️ " + downNow + " جهاز طافي هسه" : downNow == 0 ? "\nكل الأجهزة شغالة ✅" : "");
            nm.notify(2, build(c, "ملخص اليوم", text, open).build());
            p.edit().putString("summary", today).apply();
        }
        for (String[] n : fresh) keep.add(n[2]);
        p.edit().putStringSet("sent", keep).apply();
    }

    static NotificationManager channel(Context c) {
        NotificationManager nm = (NotificationManager) c.getSystemService(NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CH) == null)
            nm.createNotificationChannel(new NotificationChannel(CH, "انتهاء الاشتراكات", NotificationManager.IMPORTANCE_HIGH));
        return nm;
    }
    static void netChannel(NotificationManager nm) {
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel("net") == null)
            nm.createNotificationChannel(new NotificationChannel("net", "انقطاع الأجهزة", NotificationManager.IMPORTANCE_HIGH));
    }
    static PendingIntent openApp(Context c) {
        return PendingIntent.getActivity(c, 0, new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    /** منبّه على وقت أقرب انتهاء: يشتغل حتى لو التليفون نايم (Doze)، فالإشعار يطلع بوقته مو لما تفتح التطبيق */
    static void arm(Context c, long at) {
        AlarmManager am = (AlarmManager) c.getSystemService(ALARM_SERVICE);
        PendingIntent pi = PendingIntent.getBroadcast(c, 5, new Intent(c, WatchAlarm.class), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        if (at <= 0) { am.cancel(pi); return; }
        long now = System.currentTimeMillis();
        am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, Math.max(now + 60000, at), pi);
    }

    /** إذا النت ما رد بوقت المنبّه: نطلّع الإشعار من آخر قائمة محفوظة */
    static void offline(Context c) {
        SharedPreferences p = prefs(c);
        long now = System.currentTimeMillis(), next = Long.MAX_VALUE;
        Set<String> sent = new HashSet<>(p.getStringSet("sent", new HashSet<>()));
        NotificationManager nm = channel(c); PendingIntent open = openApp(c);
        try {
            JSONArray a = new JSONArray(p.getString("upcoming", "[]"));
            for (int i = 0; i < a.length(); i++) {
                JSONObject e = a.getJSONObject(i); long at = e.getLong("at");
                if (at > now) { next = Math.min(next, at); continue; }
                String k = e.getString("k");
                if (sent.contains(k) || now - at > DAY) continue;
                boolean ex = "expired".equals(e.getString("type"));
                long left = e.getLong("exp") - now;
                nm.notify(k.hashCode(), build(c, ex ? "انتهى اشتراك" : "مشترك قرب انتهاء اشتراكه", e.getString("who") + (ex ? "" : " — باقي " + Math.max(1, left / DAY) + " يوم"), open).setGroup("subs").build());
                sent.add(k);
            }
        } catch (Exception ignored) { }
        p.edit().putStringSet("sent", sent).apply();
        if (next != Long.MAX_VALUE) arm(c, next + 20000);
    }

    /** إشعار من مدير التطبيق لكل الوكلاء (config/notice): يطلع مرة وحدة */
    static void notice(Context c, SharedPreferences p, String project, String token, long now) {
        try {
            JSONObject f = new JSONObject(call("https://firestore.googleapis.com/v1/projects/" + project + "/databases/(default)/documents/config/notice", null, null, token)).getJSONObject("fields");
            String id = f.getJSONObject("id").getString("stringValue"), text = f.getJSONObject("text").getString("stringValue");
            String title = f.has("title") ? f.getJSONObject("title").optString("stringValue", "إشعار") : "إشعار";
            if (id.equals(p.getString("notice", ""))) return;
            p.edit().putString("notice", id).apply();
            long at = Long.parseLong(id, 36); // المعرّف هو وقت الإرسال
            if (now - at > 10 * DAY || text.isEmpty()) return;
            NotificationManager nm = (NotificationManager) c.getSystemService(NOTIFICATION_SERVICE);
            if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel("news") == null)
                nm.createNotificationChannel(new NotificationChannel("news", "إشعارات أزو نت", NotificationManager.IMPORTANCE_HIGH));
            PendingIntent open = PendingIntent.getActivity(c, 3, new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            Notification.Builder b = build(c, title, text, open);
            if (Build.VERSION.SDK_INT >= 26) b.setChannelId("news");
            nm.notify(3, b.build());
        } catch (Exception ignored) { }
    }

    @SuppressWarnings("deprecation")
    static Notification.Builder build(Context c, String title, String text, PendingIntent open) {
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(c, CH) : new Notification.Builder(c).setPriority(Notification.PRIORITY_HIGH);
        // صورة التطبيق تطلع بالإشعار (الكبيرة)، والصغيرة برج أبيض مثل الشعار
        try { b.setLargeIcon(android.graphics.BitmapFactory.decodeResource(c.getResources(), R.mipmap.ic_launcher)); } catch (Exception ignored) { }
        return b.setSmallIcon(R.drawable.ic_stat).setContentTitle(title).setContentText(text)
            .setStyle(new Notification.BigTextStyle().bigText(text)).setColor(0xFF2E7D32)
            .setAutoCancel(true).setContentIntent(open).setWhen(System.currentTimeMillis()).setShowWhen(true);
    }
}
