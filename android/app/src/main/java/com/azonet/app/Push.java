package com.azonet.app;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.job.JobScheduler;
import android.content.Context;
import android.os.Build;
import com.google.firebase.messaging.FirebaseMessaging;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Map;

/** إشعارات من السيرفر عن طريق گوگل (مثل واتساب): التطبيق ما يشتغل بالخلفية حتى يطلعها */
public class Push extends FirebaseMessagingService {
    static final long FRESH = 30 * 3600000L; // إذا ما وصل شي من السيرفر 30 ساعة، يرجع الفحص القديم احتياط

    static boolean active(Context c) { return System.currentTimeMillis() - Watch.prefs(c).getLong("pushSeen", 0) < FRESH; }

    /** ياخذ رقم التليفون من گوگل ويحفظه، والتطبيق يرفعه للقاعدة */
    static void init(Context c) {
        try { FirebaseMessaging.getInstance().getToken().addOnSuccessListener(t -> Watch.prefs(c).edit().putString("pushToken", t).apply()); } catch (Exception ignored) { }
    }

    @Override public void onNewToken(String t) { Watch.prefs(this).edit().putString("pushToken", t).apply(); }

    @Override public void onMessageReceived(RemoteMessage m) {
        Context c = getApplicationContext();
        Watch.prefs(c).edit().putLong("pushSeen", System.currentTimeMillis()).apply();
        // السيرفر شغال: نطفي الفحص القديم بالخلفية حتى ما يتكرر الإشعار وما تنصرف البطارية
        try { ((JobScheduler) c.getSystemService(JOB_SCHEDULER_SERVICE)).cancel(Watch.JOB); Watch.arm(c, 0); } catch (Exception ignored) { }
        Map<String, String> d = m.getData();
        String title = d.get("title"), body = d.get("body");
        if (title == null || title.isEmpty()) return; // رسالة نبض بس
        NotificationManager nm = Watch.channel(c); Watch.netChannel(nm);
        Notification.Builder b = Watch.build(c, title, body == null ? "" : body, Watch.openApp(c));
        if ("net".equals(d.get("ch")) && Build.VERSION.SDK_INT >= 26) b.setChannelId("net");
        String g = d.get("group"); if (g != null) b.setGroup(g);
        nm.notify(String.valueOf(d.getOrDefault("key", title + body)).hashCode(), b.build());
    }
}
