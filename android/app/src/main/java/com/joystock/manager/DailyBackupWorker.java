package com.joystock.manager;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * WorkManager background worker for daily backup scheduling and shop alerts
 * independent of foreground app startup.
 */
public class DailyBackupWorker extends Worker {
    public static final String PREFS_WORKER = "joy_stock_worker_v4";
    public static final String KEY_LAST_CHECK_DATE = "last_check_date";
    public static final String KEY_LAST_BACKUP_DATE = "last_backup_date";
    public static final String KEY_BACKUP_NEEDED = "backup_needed";
    private static final String CHANNEL_ID = "joy_stock_alerts";

    public DailyBackupWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull
    @Override
    public Result doWork() {
        Context ctx = getApplicationContext();
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS_WORKER, Context.MODE_PRIVATE);
        String today = new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date());
        String lastBackup = prefs.getString(KEY_LAST_BACKUP_DATE, "");

        prefs.edit()
            .putString(KEY_LAST_CHECK_DATE, today)
            .putBoolean(KEY_BACKUP_NEEDED, !today.equals(lastBackup))
            .apply();

        if (!today.equals(lastBackup)) {
            postReminderNotification(ctx, "Daily Backup Due", "Open JOY STOCK MANAGER to sync your daily encrypted backup.");
        }
        return Result.success();
    }

    private void postReminderNotification(Context ctx, String title, String message) {
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                NotificationChannel ch = new NotificationChannel(
                    CHANNEL_ID,
                    "JOY STOCK Backup & Alerts",
                    NotificationManager.IMPORTANCE_DEFAULT
                );
                nm.createNotificationChannel(ch);
            }
            Intent launch = new Intent(ctx, MainActivity.class);
            launch.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            int flags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                ? PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
                : PendingIntent.FLAG_UPDATE_CURRENT;
            PendingIntent pi = PendingIntent.getActivity(ctx, 101, launch, flags);
            NotificationCompat.Builder builder = new NotificationCompat.Builder(ctx, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(title)
                .setContentText(message)
                .setAutoCancel(true)
                .setContentIntent(pi);
            nm.notify(4001, builder.build());
        } catch (Exception ignored) {
            // Notification permission may be withheld on Android 13+; state is still persisted for in-app banner
        }
    }
}
