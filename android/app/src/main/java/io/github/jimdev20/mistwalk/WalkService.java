package io.github.jimdev20.mistwalk;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Bundle;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Log;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;
import java.util.Locale;

/** Keeps GPS running with the screen off, with a notification that says so and can stop it. */
public class WalkService extends Service implements LocationListener {

    static final String ACTION_STOP = "io.github.jimdev20.mistwalk.STOP";
    private static final String CHANNEL = "walk";
    private static final int NOTICE = 12;
    private static final long INTERVAL_MS = 2000;

    interface Listener {
        void onPoint();
        void onProvider(boolean on);
        void onStopped(String reason);
    }

    static volatile boolean running = false;
    /** Asked to start, but Android has not created the service yet. */
    static volatile boolean starting = false;
    static volatile Listener listener = null;

    private LocationManager locations;
    private PowerManager.WakeLock wakeLock;
    private boolean gpsSeen = false;
    private String stopReason = "ended";

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            stopReason = "user";
            stopSelf();
            return START_NOT_STICKY;
        }
        if (running) return START_STICKY;
        try {
            ServiceCompat.startForeground(this, NOTICE, notice(), ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
            listen();
            running = true;
        } catch (RuntimeException e) {
            Log.w("MistWalk", "Tracking could not start", e);
            stopReason = "failed";
            starting = false;
            stopSelf();
            return START_NOT_STICKY;
        }
        starting = false;
        // If Android ends the app during a walk, it starts the service again and the walk goes on.
        return START_STICKY;
    }

    private void listen() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            throw new SecurityException("Location is not allowed");
        }
        locations = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        locations.requestLocationUpdates(LocationManager.GPS_PROVIDER, INTERVAL_MS, 0f, this, Looper.getMainLooper());
        // A rough position from Wi-Fi and phone masts shows the right part of town until GPS is ready.
        if (locations.getAllProviders().contains(LocationManager.NETWORK_PROVIDER)) {
            locations.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, INTERVAL_MS, 0f, this, Looper.getMainLooper());
        }
        PowerManager power = (PowerManager) getSystemService(Context.POWER_SERVICE);
        wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "MistWalk:walk");
        wakeLock.acquire(12 * 60 * 60 * 1000L);
    }

    @Override
    public void onLocationChanged(Location location) {
        boolean gps = LocationManager.GPS_PROVIDER.equals(location.getProvider());
        if (gps) gpsSeen = true;
        else if (gpsSeen) return;
        long age = Math.max(0, (SystemClock.elapsedRealtimeNanos() - location.getElapsedRealtimeNanos()) / 1_000_000L);
        if (age > 60_000) return;
        String csv = String.format(
            Locale.US,
            "%d,%.7f,%.7f,%.1f,%.2f,%.1f,%.2f",
            System.currentTimeMillis() - age,
            location.getLatitude(),
            location.getLongitude(),
            location.hasAccuracy() ? location.getAccuracy() : 999f,
            location.hasSpeed() ? location.getSpeed() : -1f,
            location.hasBearing() ? location.getBearing() : -1f,
            location.hasSpeedAccuracy() ? location.getSpeedAccuracyMetersPerSecond() : -1f
        );
        if (!TrackLog.get(this).add(csv)) {
            stopReason = "full";
            stopSelf();
            return;
        }
        Listener target = listener;
        if (target != null) target.onPoint();
    }

    @Override
    public void onProviderEnabled(String provider) {
        tellProvider(provider, true);
    }

    @Override
    public void onProviderDisabled(String provider) {
        tellProvider(provider, false);
    }

    @Override
    public void onStatusChanged(String provider, int status, Bundle extras) {
        // Android 10 still calls this.
    }

    private void tellProvider(String provider, boolean on) {
        Listener target = listener;
        if (target != null && LocationManager.GPS_PROVIDER.equals(provider)) target.onProvider(on);
    }

    private Notification notice() {
        NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        NotificationChannel channel = new NotificationChannel(CHANNEL, getString(R.string.walk_channel), NotificationManager.IMPORTANCE_LOW);
        channel.setShowBadge(false);
        manager.createNotificationChannel(channel);
        PendingIntent open = PendingIntent.getActivity(
            this,
            0,
            new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE
        );
        PendingIntent stop = PendingIntent.getService(
            this,
            1,
            new Intent(this, WalkService.class).setAction(ACTION_STOP),
            PendingIntent.FLAG_IMMUTABLE
        );
        return new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_walk)
            .setContentTitle(getString(R.string.walk_title))
            .setContentText(getString(R.string.walk_text))
            .setContentIntent(open)
            .addAction(0, getString(R.string.walk_stop), stop)
            .setOngoing(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .build();
    }

    @Override
    public void onDestroy() {
        if (locations != null) locations.removeUpdates(this);
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        running = false;
        Listener target = listener;
        if (target != null) target.onStopped(stopReason);
        super.onDestroy();
    }
}
