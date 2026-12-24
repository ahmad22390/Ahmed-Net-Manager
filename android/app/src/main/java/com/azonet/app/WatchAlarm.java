package com.azonet.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** يصحّي التطبيق بوقت انتهاء المشترك بالضبط، وبعد إعادة تشغيل التليفون يرجّع المنبّه */
public class WatchAlarm extends BroadcastReceiver {
    @Override public void onReceive(Context ctx, Intent intent) {
        final Context c = ctx.getApplicationContext();
        final PendingResult done = goAsync();
        new Thread(() -> {
            Thread work = new Thread(() -> { try { Watch.check(c); } catch (Exception e) { Watch.offline(c); } });
            work.start();
            try { work.join(8000); } catch (InterruptedException ignored) { }
            if (work.isAlive()) { work.interrupt(); Watch.offline(c); }
            if (Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction())) Watch.schedule(c);
            done.finish();
        }).start();
    }
}
