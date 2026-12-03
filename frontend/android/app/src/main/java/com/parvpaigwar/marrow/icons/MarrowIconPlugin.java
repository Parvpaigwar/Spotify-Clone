package com.parvpaigwar.marrow.icons;

import android.app.Activity;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.parvpaigwar.marrow.media.MarrowMediaPlugin;
import java.util.ArrayList;
import java.util.List;

/**
 * Marrow's alternate app icons (Android), like Telegram's / Snapchat's. JS side: frontend/src/app/core/app-icons.ts.
 *
 *   listIcons() → {icons: [{name, alias, isDefault}]}
 *   getIcon()   → {name, pending}        name = the icon the launcher shows now, pending = chosen, not applied yet
 *   setIcon({name, now?}) → {name, pending, applied}
 *   pinShortcut({url | data, label?}) → {supported, requested, updated}   "Your picture" (CustomIconShortcut)
 *   disableShortcut() → {disabled}
 *
 * How: every icon is an {@code <activity-alias>} of MarrowActivity with the LAUNCHER intent filter
 * (AndroidManifest.xml); exactly one is enabled. Switching = enable the new alias FIRST, then disable the others
 * (never zero launcher entries), all with DONT_KILL_APP.
 *
 * Why the switch waits: disabling the alias the running task was started from makes Android close that task
 * (DONT_KILL_APP keeps the process, not the task), which would stop the music in the WebView. So setIcon() only
 * remembers the choice; it is applied when Marrow is in the background with nothing in the player (no lock-screen
 * player shown by MarrowMedia), checked when the activity stops and every 30 s while it stays in the background.
 * {@code now: true} (the picker's Save, after the listener confirmed "Marrow will close for a moment") switches at
 * once and RESTARTS Marrow from the new alias (switchNowAndRestart): JS saved the position and paused first.
 * The launcher itself can take a few seconds to redraw.
 */
@CapacitorPlugin(name = "MarrowIcon")
public class MarrowIconPlugin extends Plugin {

    private static final String TAG = "MarrowIcon";
    private static final String PREFS = "marrow_icon";
    private static final String KEY_PENDING = "pending";
    private static final long RECHECK_MS = 30_000;
    private static final String NAMESPACE = "com.parvpaigwar.marrow"; // = android.namespace in app/build.gradle

    /** name ↔ alias class (relative to the app's Java package). The first one is the default (enabled in the manifest). */
    private static final String[][] ICONS = {
        { "default", ".MainActivity" },
        { "pink", ".IconPink" },
        { "shades", ".IconShades" },
        { "boombox", ".IconBoombox" },
        { "vinyl", ".IconVinyl" },
        { "walkman", ".IconWalkman" },
    };

    private final Handler main = new Handler(Looper.getMainLooper());
    private boolean inBackground = false;
    private final Runnable recheck = new Runnable() {
        @Override
        public void run() {
            if (!inBackground || pending() == null) return;
            if (!tryApplyPending()) main.postDelayed(this, RECHECK_MS);
        }
    };

    @Override
    public void load() {
        // Health check: there must always be a launcher entry. Enabling never closes anything, so it is safe here.
        try {
            if (enabledNames().isEmpty()) {
                Log.w(TAG, "no launcher alias enabled: enabling the default icon");
                setState(ICONS[0][0], PackageManager.COMPONENT_ENABLED_STATE_ENABLED);
            }
            String p = pending();
            if (p != null && p.equals(current()) && enabledNames().size() == 1) savePending(null);
        } catch (Exception e) {
            Log.w(TAG, "icon health check failed", e);
        }
    }

    // ---------- JS API ----------

    @PluginMethod
    public void listIcons(PluginCall call) {
        JSArray list = new JSArray();
        for (int i = 0; i < ICONS.length; i++) {
            JSObject o = new JSObject();
            o.put("name", ICONS[i][0]);
            o.put("alias", ICONS[i][1].substring(1));
            o.put("isDefault", i == 0);
            list.put(o);
        }
        JSObject r = new JSObject();
        r.put("icons", list);
        call.resolve(r);
    }

    @PluginMethod
    public void getIcon(PluginCall call) {
        call.resolve(status(false));
    }

    @PluginMethod
    public void setIcon(PluginCall call) {
        String name = call.getString("name");
        if (name == null || aliasOf(name) == null) {
            call.reject("Unknown icon: " + name, "UNKNOWN_ICON");
            return;
        }
        boolean now = Boolean.TRUE.equals(call.getBoolean("now", false));
        try {
            List<String> enabled = enabledNames();
            if (enabled.size() == 1 && enabled.get(0).equals(name)) {
                savePending(null); // already this icon (e.g. picked another one, then back again before it applied)
                call.resolve(status(false));
                return;
            }
            savePending(name);
            boolean applied = false;
            if (now) {
                // Answer JS first, then switch + restart on the next main-loop turn (the old task goes away)
                call.resolve(status(false));
                main.post(() -> switchNowAndRestart(name));
                return;
            } else {
                // Enabling the new alias early is harmless, but it shows two icons until the old one goes:
                // so nothing changes on the launcher before the switch is safe.
                if (inBackground) applied = tryApplyPending();
            }
            call.resolve(status(applied));
        } catch (Exception e) {
            Log.w(TAG, "setIcon failed", e);
            call.reject("Could not change the icon", "FAILED", e);
        }
    }

    // ---------- "Your picture": a pinned home-screen shortcut (CustomIconShortcut) ----------

    @PluginMethod
    public void pinShortcut(PluginCall call) {
        final String url = call.getString("url");
        final String data = call.getString("data");
        String l = call.getString("label", "Marrow Music");
        final String label = l == null || l.trim().isEmpty() ? "Marrow Music" : l.trim();
        new Thread(() -> {
            final Bitmap icon;
            try {
                icon = CustomIconShortcut.adaptiveBitmap(CustomIconShortcut.load(url, data));
            } catch (Exception e) {
                Log.w(TAG, "custom icon picture failed", e);
                call.reject("The picture couldn't be loaded", "PICTURE_FAILED", e);
                return;
            }
            main.post(() -> {
                try {
                    CustomIconShortcut.Result r = CustomIconShortcut.publish(getContext(), icon, label);
                    JSObject o = new JSObject();
                    o.put("supported", r.supported);
                    o.put("requested", r.requested);
                    o.put("updated", r.updated);
                    call.resolve(o);
                } catch (Exception e) {
                    Log.w(TAG, "pinShortcut failed", e);
                    call.reject("Could not add the shortcut", "FAILED", e);
                }
            });
        }, "MarrowIconShortcut").start();
    }

    @PluginMethod
    public void disableShortcut(PluginCall call) {
        JSObject o = new JSObject();
        o.put("disabled", CustomIconShortcut.disable(getContext()));
        call.resolve(o);
    }

    // ---------- switch right now (Save in the picker), then restart Marrow from the new icon ----------

    /**
     * 1. enable the new alias (never zero launcher entries); 2. close this task and start a new one through the new
     * alias. The order matters: MarrowActivity is singleTask, so while the old instance is alive a start would just
     * reuse it inside the old task, which Android removes once its alias is disabled. finishAndRemoveTask() first
     * (the activity is still on screen, so the start is allowed as a foreground start); 3. disable the other aliases
     * (apply(), which also clears the pending choice). Any failure → the switch still happens and the listener opens
     * Marrow again from the new icon.
     */
    private void switchNowAndRestart(String name) {
        String alias = aliasOf(name);
        if (alias == null) return;
        try {
            getContext().getPackageManager().setComponentEnabledSetting(component(alias), PackageManager.COMPONENT_ENABLED_STATE_ENABLED, PackageManager.DONT_KILL_APP);
        } catch (Exception e) {
            Log.w(TAG, "enabling the new icon failed", e);
            return; // nothing changed: the old icon stays, the app stays open
        }
        Activity activity = getActivity();
        if (activity != null && !activity.isFinishing()) {
            Intent launch = new Intent(Intent.ACTION_MAIN)
                .addCategory(Intent.CATEGORY_LAUNCHER)
                .setComponent(component(alias))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            try {
                activity.finishAndRemoveTask();
                activity.startActivity(launch);
                activity.overridePendingTransition(0, 0);
            } catch (Exception e) {
                Log.w(TAG, "restart after the icon switch failed (the listener opens Marrow again)", e);
            }
        }
        try {
            apply(name);
        } catch (Exception e) {
            Log.w(TAG, "disabling the old icons failed", e);
        }
    }

    // ---------- lifecycle: apply a waiting choice once it can't close a playing app ----------

    @Override
    protected void handleOnStop() {
        super.handleOnStop();
        inBackground = true;
        main.removeCallbacks(recheck);
        if (pending() != null && !tryApplyPending()) main.postDelayed(recheck, RECHECK_MS);
    }

    @Override
    protected void handleOnStart() {
        super.handleOnStart();
        inBackground = false;
        main.removeCallbacks(recheck);
    }

    @Override
    protected void handleOnDestroy() {
        main.removeCallbacks(recheck);
        // The activity is going away anyway (finished / task removed): nothing left to close.
        if (pending() != null && getActivity() != null && getActivity().isFinishing() && !MarrowMediaPlugin.isPlayerShown()) {
            try {
                apply(pending());
            } catch (Exception e) {
                Log.w(TAG, "apply on destroy failed", e);
            }
        }
        super.handleOnDestroy();
    }

    /** Applies the pending icon if nothing is in the player. Returns true when applied. */
    private boolean tryApplyPending() {
        String p = pending();
        if (p == null) return true;
        if (MarrowMediaPlugin.isPlayerShown()) return false;
        try {
            return apply(p);
        } catch (Exception e) {
            Log.w(TAG, "applying the icon failed", e);
            return false;
        }
    }

    /** Enable {@code name} first, then disable every other alias. */
    private boolean apply(String name) {
        String alias = aliasOf(name);
        if (alias == null) return false;
        PackageManager pm = getContext().getPackageManager();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            // One atomic call on Android 13+ (the list order is kept: the new alias is enabled first)
            List<PackageManager.ComponentEnabledSetting> settings = new ArrayList<>();
            settings.add(new PackageManager.ComponentEnabledSetting(component(alias), PackageManager.COMPONENT_ENABLED_STATE_ENABLED, PackageManager.DONT_KILL_APP));
            for (String[] icon : ICONS) {
                if (icon[0].equals(name)) continue;
                settings.add(new PackageManager.ComponentEnabledSetting(component(icon[1]), PackageManager.COMPONENT_ENABLED_STATE_DISABLED, PackageManager.DONT_KILL_APP));
            }
            pm.setComponentEnabledSettings(settings);
        } else {
            setState(name, PackageManager.COMPONENT_ENABLED_STATE_ENABLED);
            for (String[] icon : ICONS) {
                if (!icon[0].equals(name)) setState(icon[0], PackageManager.COMPONENT_ENABLED_STATE_DISABLED);
            }
        }
        savePending(null);
        Log.i(TAG, "launcher icon is now " + name);
        return true;
    }

    // ---------- helpers ----------

    private JSObject status(boolean applied) {
        JSObject r = new JSObject();
        r.put("name", current());
        String p = pending();
        r.put("pending", p == null ? JSObject.NULL : p);
        r.put("applied", applied);
        return r;
    }

    /** The icon the launcher shows: the one enabled alias (if two are enabled after an interrupted switch, the non-default one). */
    private String current() {
        List<String> enabled = enabledNames();
        if (enabled.isEmpty()) return ICONS[0][0];
        for (String n : enabled) if (!n.equals(ICONS[0][0])) return n;
        return enabled.get(0);
    }

    private List<String> enabledNames() {
        PackageManager pm = getContext().getPackageManager();
        List<String> out = new ArrayList<>();
        for (int i = 0; i < ICONS.length; i++) {
            int s = pm.getComponentEnabledSetting(component(ICONS[i][1]));
            boolean on = s == PackageManager.COMPONENT_ENABLED_STATE_ENABLED || (s == PackageManager.COMPONENT_ENABLED_STATE_DEFAULT && i == 0);
            if (on) out.add(ICONS[i][0]);
        }
        return out;
    }

    private void setState(String name, int state) {
        getContext().getPackageManager().setComponentEnabledSetting(component(aliasOf(name)), state, PackageManager.DONT_KILL_APP);
    }

    private ComponentName component(String alias) {
        // Alias names in the manifest are relative to the namespace (build.gradle); the package is the applicationId.
        // A string, not MainActivity.class.getPackage(): aliases are no classes, and R8 may move real ones.
        return new ComponentName(getContext().getPackageName(), NAMESPACE + alias);
    }

    private static String aliasOf(String name) {
        for (String[] icon : ICONS) if (icon[0].equals(name)) return icon[1];
        return null;
    }

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private String pending() {
        String p = prefs().getString(KEY_PENDING, null);
        return p != null && aliasOf(p) != null ? p : null;
    }

    private void savePending(String name) {
        if (name == null) prefs().edit().remove(KEY_PENDING).apply();
        else prefs().edit().putString(KEY_PENDING, name).apply();
    }
}
