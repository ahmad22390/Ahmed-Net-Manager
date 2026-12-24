package com.azonet.app;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.widget.RemoteViews;
import org.json.JSONObject;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/** مربع أزو نت على شاشة التليفون: المنتهين اليوم، القريبين، تحصيل اليوم والديون */
public class Widget extends AppWidgetProvider {
    @Override public void onUpdate(Context c, AppWidgetManager m, int[] ids) { draw(c, m, ids); }

    /** ينحفظ آخر ملخص (من التطبيق أو من الفحص بالخلفية) ويتحدث المربع */
    static void save(Context c, JSONObject o) {
        c.getSharedPreferences("watch", Context.MODE_PRIVATE).edit().putString("widget", o.toString()).apply();
        AppWidgetManager m = AppWidgetManager.getInstance(c);
        draw(c, m, m.getAppWidgetIds(new ComponentName(c, Widget.class)));
    }

    static String iqd(double n) { return String.format(Locale.US, "%,d", Math.round(n)) + " د.ع"; }

    static void draw(Context c, AppWidgetManager m, int[] ids) {
        if (ids == null || ids.length == 0) return;
        JSONObject o;
        try { o = new JSONObject(c.getSharedPreferences("watch", Context.MODE_PRIVATE).getString("widget", "{}")); } catch (Exception e) { o = new JSONObject(); }
        RemoteViews v = new RemoteViews(c.getPackageName(), R.layout.widget);
        boolean has = o.has("at");
        v.setTextViewText(R.id.w_exp, has ? String.valueOf(o.optInt("expired")) : "-");
        v.setTextViewText(R.id.w_soon, has ? String.valueOf(o.optInt("soon")) : "-");
        v.setTextViewText(R.id.w_paid, has && o.has("paid") ? iqd(o.optDouble("paid")) : "-");
        double debt = o.optDouble("debt", 0);
        v.setTextViewText(R.id.w_debt, !has ? "افتح التطبيق مرة حتى يبدي المربع" : debt > 0 ? "الديون: " + iqd(debt) + (o.optInt("debtors") > 0 ? " · " + o.optInt("debtors") + " مشترك" : "") : "ماكو ديون ✓");
        v.setTextViewText(R.id.w_time, has ? new SimpleDateFormat("h:mm a", new Locale("ar")).format(new Date(o.optLong("at"))) : "");
        PendingIntent open = PendingIntent.getActivity(c, 7, new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        v.setOnClickPendingIntent(R.id.w_root, open);
        for (int id : ids) m.updateAppWidget(id, v);
    }
}
