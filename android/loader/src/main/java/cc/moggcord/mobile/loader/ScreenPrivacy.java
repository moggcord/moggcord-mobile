/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
package cc.moggcord.mobile.loader;

import android.app.Activity;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.view.WindowManager;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.WeakHashMap;

import de.robv.android.xposed.XC_MethodHook;
import de.robv.android.xposed.XposedHelpers;

/**
 * PrivacyCurtain's native half: keeps Discord out of the recent apps screen, or out of screenshots and recordings too.
 * The mode is saved, so it's there before Discord's first window on the next start, long before plugins run.
 */
final class ScreenPrivacy {
    private static final String TAG = "MoggcordMobile";
    private static final String OFF = "off", RECENTS = "recents", ALL = "all";
    /** Every open activity, and whether its secure flag is ours: Discord sets one of its own on some screens */
    private static final Map<Activity, Boolean> ACTIVITIES = new WeakHashMap<>();
    private static volatile String mode = OFF;
    private static File saved;
    private static boolean installed;

    private ScreenPrivacy() { }

    static synchronized void install(File dataDir) {
        if (installed) return;
        saved = new File(dataDir, "files/moggcord-screen-privacy");
        try {
            if (saved.isFile()) mode = known(new String(Files.readAllBytes(saved.toPath()), StandardCharsets.UTF_8).trim());
        } catch (IOException error) {
            Log.w(TAG, "Couldn't read what PrivacyCurtain hides.", error);
        }
        XposedHelpers.findAndHookMethod(Activity.class, "onCreate", Bundle.class, new XC_MethodHook() {
            @Override
            protected void afterHookedMethod(MethodHookParam call) {
                Activity activity = (Activity) call.thisObject;
                synchronized (ACTIVITIES) {
                    ACTIVITIES.put(activity, false);
                }
                if (!OFF.equals(mode)) apply(activity);
            }
        });
        installed = true;
    }

    /** From PrivacyCurtain: "off", "recents" or "all" */
    static Object set(List<Object> args) throws IOException {
        if (!installed) throw new IllegalStateException("The screen's privacy couldn't be attached.");
        String wanted = known(args.isEmpty() ? null : args.get(0));
        mode = wanted;
        List<Activity> open;
        synchronized (ACTIVITIES) {
            open = new ArrayList<>(ACTIVITIES.keySet());
        }
        for (Activity activity : open) {
            if (activity != null) activity.runOnUiThread(() -> apply(activity));
        }
        if (OFF.equals(wanted)) {
            Files.deleteIfExists(saved.toPath());
        } else {
            Files.createDirectories(saved.getParentFile().toPath());
            Files.write(saved.toPath(), wanted.getBytes(StandardCharsets.UTF_8));
        }
        return wanted;
    }

    private static String known(Object value) {
        return RECENTS.equals(value) || ALL.equals(value) ? (String) value : OFF;
    }

    /** On the main thread */
    private static void apply(Activity activity) {
        try {
            String current = mode;
            // Android 13 can hide the preview alone. Before, only the secure flag does, which blocks screenshots too
            boolean previewSwitch = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU;
            boolean secure = ALL.equals(current) || RECENTS.equals(current) && !previewSwitch;
            synchronized (ACTIVITIES) {
                boolean ours = Boolean.TRUE.equals(ACTIVITIES.get(activity));
                boolean set = (activity.getWindow().getAttributes().flags & WindowManager.LayoutParams.FLAG_SECURE) != 0;
                if (secure && !set) {
                    activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
                    ACTIVITIES.put(activity, true);
                } else if (!secure && ours) {
                    activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
                    ACTIVITIES.put(activity, false);
                }
            }
            if (previewSwitch) activity.setRecentsScreenshotEnabled(OFF.equals(current));
        } catch (Throwable error) {
            Log.w(TAG, "Couldn't change what others see of " + activity.getClass().getName(), error);
        }
    }
}
