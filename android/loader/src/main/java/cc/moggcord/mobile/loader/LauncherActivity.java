/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
package cc.moggcord.mobile.loader;

import android.animation.AnimatorInflater;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.content.res.ColorStateList;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.Log;
import android.view.View;
import android.view.WindowInsets;
import android.widget.Button;
import android.widget.TextView;
import android.widget.Toast;

public final class LauncherActivity extends Activity {
    private static final String TAG = "MoggcordLauncher";
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    // The install and its confirmation can outlive one Activity instance.
    private static LauncherActivity foreground;
    private static boolean installing;
    private static int message;
    private static String detail;
    private static Intent confirmation;
    // Checked once per start of the launcher; a release that waits for the install permission is kept here.
    private static boolean updateChecked;
    private static boolean requestedUpdatePermission;
    private static LauncherUpdate.Release pendingUpdate;
    private boolean requestedPermission;
    private boolean primaryAction = true;
    private ShineDrawable actionShine;
    private LauncherMotion motion;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(R.layout.launcher);
        if (state != null) requestedPermission = state.getBoolean("requestedPermission");
        View launcher = findViewById(R.id.launcher);
        if (Build.VERSION.SDK_INT >= 30) {
            launcher.setOnApplyWindowInsetsListener((view, insets) -> {
                Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return insets;
            });
            launcher.requestApplyInsets();
        }
        TextView version = findViewById(R.id.launcher_version);
        version.setText(getString(R.string.launcher_version, BuildConfig.RUNTIME_VERSION));
        version.setContentDescription(getString(R.string.launcher_version_description, BuildConfig.RUNTIME_VERSION));
        TextView digits = findViewById(R.id.launcher_digits);
        digits.setText(HeroDigits.create(getColor(R.color.launcher_accent)));
        float band = 140 * getResources().getDisplayMetrics().density;
        ShineDrawable openShine = new ShineDrawable(band, -1f, 0x99FFFFFF);
        actionShine = new ShineDrawable(band, -1f, 0x99FFFFFF);
        findViewById(R.id.open_moggcord).setForeground(openShine);
        findViewById(R.id.discord_action).setForeground(actionShine);
        motion = new LauncherMotion(findViewById(R.id.launcher_title_accent), findViewById(R.id.launcher_halo),
            openShine, actionShine);
        if (state == null) {
            LauncherMotion.rise(findViewById(R.id.launcher_logo), findViewById(R.id.launcher_title),
                findViewById(R.id.launcher_subtitle), findViewById(R.id.launcher_content));
        }
    }

    @Override
    protected void onDestroy() {
        motion.stop();
        super.onDestroy();
    }

    @Override
    protected void onResume() {
        super.onResume();
        foreground = this;
        motion.resume();
        if (requestedPermission) {
            requestedPermission = false;
            if (getPackageManager().canRequestPackageInstalls()) {
                startInstall();
            } else {
                setMessage(R.string.install_permission_required, null);
            }
        }
        if (requestedUpdatePermission) {
            requestedUpdatePermission = false;
            if (getPackageManager().canRequestPackageInstalls() && pendingUpdate != null) {
                startUpdate(pendingUpdate);
            } else {
                pendingUpdate = null;
                setMessage(R.string.launcher_update_permission, null);
            }
        } else if (pendingUpdate != null) {
            startUpdate(pendingUpdate);
        }
        refresh();
        checkForUpdate();
    }

    /** Looks for a newer launcher as soon as it opens and installs it right away, like the desktop installers. */
    private void checkForUpdate() {
        // Debug builds have their own package name, which a release can't update.
        if (updateChecked || BuildConfig.DEBUG || installing) return;
        updateChecked = true;
        new Thread(() -> {
            try {
                LauncherUpdate.Release release = LauncherUpdate.check(BuildConfig.RUNTIME_VERSION);
                if (release != null) MAIN.post(() -> { if (foreground != null) foreground.startUpdate(release); else pendingUpdate = release; });
            } catch (Exception error) {
                Log.w(TAG, "Could not check for a newer launcher.", error);
            }
        }, "moggcord-launcher-update").start();
    }

    private void startUpdate(LauncherUpdate.Release release) {
        if (installing) return;
        if (!getPackageManager().canRequestPackageInstalls()) {
            pendingUpdate = release;
            requestedUpdatePermission = true;
            setMessage(R.string.launcher_update_permission, null);
            if (!open(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName())),
                    R.string.install_permission)) {
                requestedUpdatePermission = false;
            }
            return;
        }
        pendingUpdate = null;
        Context context = getApplicationContext();
        installing = true;
        setMessage(R.string.launcher_update_downloading, getString(R.string.app_version, release.version()));
        new Thread(() -> {
            try {
                LauncherUpdate.install(context, release, BuildConfig.RUNTIME_VERSION);
            } catch (Exception | LinkageError error) {
                Log.e(TAG, "Could not update the launcher.", error);
                MAIN.post(() -> finishInstall(R.string.launcher_update_failed, error.getLocalizedMessage()));
            }
        }, "moggcord-launcher-update").start();
    }

    @Override
    protected void onPause() {
        if (foreground == this) foreground = null;
        motion.pause();
        super.onPause();
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        state.putBoolean("requestedPermission", requestedPermission);
    }

    private void refresh() {
        PackageInfo discord = installedPackage(DiscordPackage.ORIGINAL);
        PackageInfo moggcord = installedPackage(DiscordPackage.MOGGCORD);
        if (moggcord == null && InstallProgress.clearCompleted()) {
            message = 0;
            detail = null;
        }
        TextView status = findViewById(R.id.discord_status);
        status.setText(describe(discord, R.string.discord_missing));
        badge(findViewById(R.id.discord_badge), discord == null ? R.string.badge_missing : R.string.badge_found,
            discord == null ? R.color.launcher_hot : R.color.launcher_live);
        TextView copy = findViewById(R.id.moggcord_status);
        copy.setText(describe(moggcord, R.string.moggcord_missing));
        badge(findViewById(R.id.moggcord_badge),
            installing ? R.string.badge_installing : moggcord == null ? R.string.badge_not_installed : R.string.badge_installed,
            installing ? R.color.launcher_accent : moggcord == null ? R.color.launcher_muted : R.color.launcher_live);

        Button install = findViewById(R.id.discord_action);
        install.setEnabled(!installing);
        // Once the copy is installed, Open Moggcord leads and reinstalling becomes the quieter action.
        emphasize(install, discord == null || moggcord == null);
        install.setVisibility(discord == null && moggcord != null ? View.GONE : View.VISIBLE);
        install.setText(installing ? R.string.installing : discord == null ? R.string.get_discord :
            moggcord == null ? R.string.install_in_discord : R.string.reinstall_moggcord);
        install.setOnClickListener(view -> {
            if (discord == null) {
                open(new Intent(Intent.ACTION_VIEW,
                    Uri.parse("https://play.google.com/store/apps/details?id=" + DiscordPackage.ORIGINAL)), R.string.discord);
            } else {
                requestInstall();
            }
        });

        Button launch = findViewById(R.id.open_moggcord);
        launch.setVisibility(moggcord == null ? View.GONE : View.VISIBLE);
        launch.setEnabled(!installing);
        launch.setOnClickListener(view -> open(
            getPackageManager().getLaunchIntentForPackage(DiscordPackage.MOGGCORD), R.string.open_moggcord));

        TextView installStatus = findViewById(R.id.install_status);
        installStatus.setVisibility(message == 0 ? View.GONE : View.VISIBLE);
        if (message != 0) {
            installStatus.setText(detail == null || detail.isBlank() ? getString(message) :
                getString(message) + "\n" + detail);
            installStatus.setTextColor(getColor(message == R.string.install_success ? R.color.launcher_live
                : message == R.string.install_failed || message == R.string.install_permission_required
                    || message == R.string.launcher_update_failed || message == R.string.launcher_update_permission
                    ? R.color.launcher_hot : R.color.launcher_muted));
        }
        Button uninstall = findViewById(R.id.uninstall_moggcord);
        uninstall.setVisibility(moggcord == null ? View.GONE : View.VISIBLE);
        uninstall.setEnabled(!installing);
        uninstall.setOnClickListener(view -> open(new Intent(Intent.ACTION_DELETE,
            Uri.fromParts("package", DiscordPackage.MOGGCORD, null)), R.string.uninstall_moggcord));

        if (confirmation != null) {
            Intent next = confirmation;
            confirmation = null;
            try {
                startActivity(next);
            } catch (ActivityNotFoundException | SecurityException error) {
                Log.w(TAG, "Android did not open the confirmation dialog.", error);
                finishInstall(R.string.install_failed, getString(R.string.confirmation_unavailable));
            }
        }
    }

    private String describe(PackageInfo app, int missing) {
        if (app == null) return getString(missing);
        return app.versionName == null || app.versionName.isBlank() ? getString(R.string.app_found)
            : getString(R.string.app_version, app.versionName);
    }

    private void badge(TextView badge, int text, int color) {
        int tone = getColor(color);
        badge.setText(text);
        badge.setTextColor(tone);
        badge.setCompoundDrawableTintList(ColorStateList.valueOf(tone));
        badge.setBackgroundTintList(ColorStateList.valueOf((tone & 0x00FFFFFF) | 0x1F000000));
    }

    private void emphasize(Button button, boolean primary) {
        if (primary == primaryAction) return;
        primaryAction = primary;
        button.setBackgroundResource(primary ? R.drawable.launcher_button_primary : R.drawable.launcher_button_ghost);
        button.setForeground(primary ? actionShine : null);
        button.setTextColor(getColorStateList(primary ? R.color.launcher_primary_text : R.color.launcher_ghost_text));
        button.setStateListAnimator(AnimatorInflater.loadStateListAnimator(this,
            primary ? R.animator.launcher_glow : R.animator.launcher_press));
    }

    private PackageInfo installedPackage(String name) {
        try {
            return getPackageManager().getPackageInfo(name, 0);
        } catch (PackageManager.NameNotFoundException error) {
            return null;
        }
    }

    private void requestInstall() {
        if (getPackageManager().canRequestPackageInstalls()) {
            startInstall();
            return;
        }
        requestedPermission = true;
        Intent intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.parse("package:" + getPackageName()));
        if (!open(intent, R.string.install_permission)) {
            requestedPermission = false;
            setMessage(R.string.install_permission_required, null);
        }
    }

    private void startInstall() {
        if (installing) return;
        PackageInfo discord = installedPackage(DiscordPackage.ORIGINAL);
        if (discord == null || discord.applicationInfo == null) {
            setMessage(R.string.discord_missing, null);
            return;
        }
        Context context = getApplicationContext();
        installing = true;
        setMessage(R.string.preparing, null);
        new Thread(() -> {
            try {
                DiscordInstaller.install(context, discord.applicationInfo,
                    () -> MAIN.post(() -> setMessage(R.string.confirm_install, null)));
            } catch (Exception | LinkageError error) {
                Log.e(TAG, "Could not prepare Moggcord Discord.", error);
                MAIN.post(() -> finishInstall(R.string.install_failed, error.getLocalizedMessage()));
            }
        }, "moggcord-install").start();
    }

    private static void setMessage(int text, String error) {
        message = text;
        detail = error;
        InstallProgress.onLauncherMessage(text, installing);
        if (foreground != null) foreground.refresh();
    }

    private static void finishInstall(int text, String error) {
        installing = false;
        confirmation = null;
        setMessage(text, error);
    }

    /** Brings the launcher to the front so a confirmation that arrived while it was paused opens its dialog on resume */
    private static void bringForwardForConfirmation(Context context) {
        try {
            context.startActivity(new Intent(context, LauncherActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT));
        } catch (RuntimeException error) {
            Log.w(TAG, "Could not bring the launcher forward for the confirmation dialog.", error);
        }
    }

    private boolean open(Intent intent, int target) {
        if (intent != null) {
            try {
                startActivity(intent);
                return true;
            } catch (ActivityNotFoundException | SecurityException error) {
                Log.w(TAG, "Could not open requested app.", error);
            }
        }
        Toast.makeText(this, getString(R.string.could_not_open, getString(target)), Toast.LENGTH_SHORT).show();
        return false;
    }

    public static final class InstallResultReceiver extends BroadcastReceiver {
        @Override
        public void onReceive(Context context, Intent intent) {
            boolean update = LauncherUpdate.RESULT.equals(intent.getAction());
            if (!update && !DiscordInstaller.RESULT.equals(intent.getAction())) return;
            int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
            int failed = update ? R.string.launcher_update_failed : R.string.install_failed;
            switch (status) {
                case PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                    confirmation = Build.VERSION.SDK_INT >= 33
                        ? intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class)
                        : intent.getParcelableExtra(Intent.EXTRA_INTENT);
                    if (confirmation == null) {
                        finishInstall(failed, context.getString(R.string.confirmation_unavailable));
                    } else {
                        installing = true;
                        setMessage(update ? R.string.launcher_update_confirm : R.string.confirm_install, null);
                        // The system's install dialog only opens from a resumed Activity, inside refresh(). A long
                        // install often leaves the launcher paused, so foreground is null and the dialog never opened:
                        // the install sat at "waiting for confirmation" until the user reopened the app themselves.
                        // Bring the launcher back so its onResume shows the dialog. If the system blocks the start, the
                        // old behaviour stands and reopening by hand still works, so this can only help.
                        if (foreground == null) bringForwardForConfirmation(context);
                    }
                }
                case PackageInstaller.STATUS_SUCCESS -> finishInstall(update ? R.string.launcher_update_done : R.string.install_success, null);
                case PackageInstaller.STATUS_FAILURE_ABORTED -> finishInstall(update ? R.string.launcher_update_canceled : R.string.install_canceled, null);
                default -> finishInstall(failed, intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE));
            }
        }
    }
}
