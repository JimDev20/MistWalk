package io.github.jimdev20.mistwalk;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.location.LocationManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.view.WindowManager;
import androidx.core.content.ContextCompat;
import androidx.core.location.LocationManagerCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.List;

/** The bridge between the map (JavaScript) and the GPS service. */
@CapacitorPlugin(
    name = "WalkTracker",
    permissions = {
        @Permission(alias = "location", strings = { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION }),
        @Permission(alias = "notifications", strings = { "android.permission.POST_NOTIFICATIONS" })
    }
)
public class WalkTrackerPlugin extends Plugin implements WalkService.Listener {

    @Override
    public void load() {
        WalkService.listener = this;
    }

    @Override
    protected void handleOnDestroy() {
        if (WalkService.listener == this) WalkService.listener = null;
    }

    private boolean allowed(String permission) {
        return ContextCompat.checkSelfPermission(getContext(), permission) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean locationOn() {
        LocationManager manager = (LocationManager) getContext().getSystemService(Context.LOCATION_SERVICE);
        return LocationManagerCompat.isLocationEnabled(manager);
    }

    @PluginMethod
    public void status(PluginCall call) {
        JSObject out = new JSObject();
        out.put("running", WalkService.running || WalkService.starting);
        out.put("pending", TrackLog.get(getContext()).size());
        out.put("allowed", allowed(Manifest.permission.ACCESS_FINE_LOCATION));
        out.put("locationOn", locationOn());
        call.resolve(out);
    }

    /** Starts tracking. With ask=true it may show Android's permission questions first. */
    @PluginMethod
    public void start(PluginCall call) {
        if (allowed(Manifest.permission.ACCESS_FINE_LOCATION)) askNotice(call);
        else if (call.getBoolean("ask", false)) requestPermissionForAlias("location", call, "locationAnswered");
        else call.reject("Location is not allowed", "denied");
    }

    @PermissionCallback
    private void locationAnswered(PluginCall call) {
        if (allowed(Manifest.permission.ACCESS_FINE_LOCATION)) askNotice(call);
        else if (allowed(Manifest.permission.ACCESS_COARSE_LOCATION)) call.reject("Only a rough location is allowed", "approximate");
        else call.reject("Location is not allowed", "denied");
    }

    private void askNotice(PluginCall call) {
        boolean ask = Build.VERSION.SDK_INT >= 33 && call.getBoolean("ask", false);
        if (ask && !allowed("android.permission.POST_NOTIFICATIONS")) requestPermissionForAlias("notifications", call, "noticeAnswered");
        else begin(call);
    }

    /** Tracking also works when the notification is refused, so the answer does not matter. */
    @PermissionCallback
    private void noticeAnswered(PluginCall call) {
        begin(call);
    }

    private void begin(PluginCall call) {
        if (!locationOn()) {
            call.reject("Location is turned off", "off");
            return;
        }
        try {
            WalkService.starting = !WalkService.running;
            ContextCompat.startForegroundService(getContext(), new Intent(getContext(), WalkService.class));
            call.resolve();
        } catch (RuntimeException e) {
            WalkService.starting = false;
            call.reject("Tracking could not start", "failed", e);
        }
    }

    /** Stops tracking and forgets the points the map has not used. */
    @PluginMethod
    public void stop(PluginCall call) {
        getContext().stopService(new Intent(getContext(), WalkService.class));
        TrackLog.get(getContext()).clear();
        call.resolve();
    }

    @PluginMethod
    public void read(PluginCall call) {
        // getLong() ignores small numbers from JavaScript, so read the value directly.
        long seq = call.getData().optLong("after", 0);
        List<TrackLog.Point> points = TrackLog.get(getContext()).after(seq, call.getInt("limit", 300));
        JSArray rows = new JSArray();
        for (TrackLog.Point point : points) {
            rows.put(point.csv);
            seq = point.seq;
        }
        JSObject out = new JSObject();
        out.put("rows", rows);
        out.put("seq", seq);
        call.resolve(out);
    }

    @PluginMethod
    public void saved(PluginCall call) {
        TrackLog.get(getContext()).drop(call.getData().optLong("seq", 0));
        call.resolve();
    }

    @PluginMethod
    public void keepAwake(PluginCall call) {
        boolean on = call.getBoolean("on", false);
        getActivity().runOnUiThread(() -> {
            if (on) getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            call.resolve();
        });
    }

    /** Opens Android's own page: "app" for this app (permissions, battery) or "location" for the GPS switch. */
    @PluginMethod
    public void openSettings(PluginCall call) {
        Intent intent = "location".equals(call.getString("page"))
            ? new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)
            : new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", getContext().getPackageName(), null));
        getActivity().startActivity(intent);
        call.resolve();
    }

    @Override
    public void onPoint() {
        notifyListeners("point", new JSObject());
    }

    @Override
    public void onProvider(boolean on) {
        JSObject out = new JSObject();
        out.put("on", on);
        notifyListeners("provider", out);
    }

    @Override
    public void onStopped(String reason) {
        JSObject out = new JSObject();
        out.put("reason", reason);
        notifyListeners("stopped", out);
    }
}
