/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
package cc.moggcord.mobile.loader;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.net.Uri;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.regex.Pattern;

/**
 * Keeps the launcher itself current, like the desktop installers: when it opens it looks for a newer release, checks the
 * download against the SHA-256 digest GitHub reports for it and hands it to Android, which asks to confirm the update.
 */
final class LauncherUpdate {
    static final String RESULT = "cc.moggcord.mobile.loader.UPDATE_RESULT";
    private static final String REPOSITORY = "moggcord/moggcord-mobile";
    private static final String ASSET = "Moggcord-Android.apk";
    private static final long MAX_SIZE = 256L * 1024 * 1024;
    private static final Pattern VERSION = Pattern.compile("v(0|[1-9]\\d{0,5})\\.(0|[1-9]\\d{0,5})\\.(0|[1-9]\\d{0,5})");
    private static final Pattern DIGEST = Pattern.compile("sha256:([a-f0-9]{64})");

    record Release(String version, String url, String sha256, long size) {}

    private LauncherUpdate() {}

    /** The newest release when it is newer than this launcher, otherwise null. */
    static Release check(String current) throws Exception {
        var connection = open("https://api.github.com/repos/" + REPOSITORY + "/releases/latest", current);
        connection.setRequestProperty("Accept", "application/vnd.github+json");
        JSONObject release;
        try (InputStream input = connection.getInputStream()) {
            release = new JSONObject(new String(read(input, 1024 * 1024), StandardCharsets.UTF_8));
        } finally {
            connection.disconnect();
        }
        if (release.optBoolean("draft", true) || release.optBoolean("prerelease", true)) return null;
        String tag = release.optString("tag_name");
        if (!VERSION.matcher(tag).matches() || compare(tag.substring(1), current) <= 0) return null;
        String url = "https://github.com/" + REPOSITORY + "/releases/download/" + tag + "/" + ASSET;
        JSONArray assets = release.optJSONArray("assets");
        for (int index = 0; assets != null && index < assets.length(); index++) {
            JSONObject asset = assets.getJSONObject(index);
            if (!ASSET.equals(asset.optString("name"))) continue;
            var digest = DIGEST.matcher(asset.optString("digest").toLowerCase());
            long size = asset.optLong("size");
            if (!"uploaded".equals(asset.optString("state")) || !url.equals(asset.optString("browser_download_url"))
                    || !digest.matches() || size <= 0 || size > MAX_SIZE) {
                throw new IOException("The launcher download could not be verified.");
            }
            return new Release(tag.substring(1), url, digest.group(1), size);
        }
        return null;
    }

    /** Downloads and verifies the release, then starts Android's update of this launcher. */
    static void install(Context context, Release release, String current) throws Exception {
        File apk = new File(context.getCacheDir(), "launcher-update.apk");
        try {
            download(release, apk, current);
            PackageInstaller installer = context.getPackageManager().getPackageInstaller();
            var params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
            params.setAppPackageName(context.getPackageName());
            params.setSize(apk.length());
            if (Build.VERSION.SDK_INT >= 31) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
            int id = installer.createSession(params);
            boolean committed = false;
            try (PackageInstaller.Session session = installer.openSession(id)) {
                try (var input = new FileInputStream(apk); var output = session.openWrite(ASSET, 0, apk.length())) {
                    byte[] buffer = new byte[64 * 1024];
                    for (int count; (count = input.read(buffer)) != -1; ) output.write(buffer, 0, count);
                    session.fsync(output);
                }
                Intent status = new Intent(context, LauncherActivity.InstallResultReceiver.class).setAction(RESULT)
                    .setData(Uri.fromParts("moggcord-update", Integer.toString(id), null));
                int flags = PendingIntent.FLAG_UPDATE_CURRENT;
                if (Build.VERSION.SDK_INT >= 31) flags |= PendingIntent.FLAG_MUTABLE;
                session.commit(PendingIntent.getBroadcast(context, id, status, flags).getIntentSender());
                committed = true;
            } finally {
                if (!committed) installer.abandonSession(id);
            }
        } finally {
            //noinspection ResultOfMethodCallIgnored
            apk.delete();
        }
    }

    private static void download(Release release, File target, String current) throws Exception {
        var connection = open(release.url, current);
        var digest = MessageDigest.getInstance("SHA-256");
        long received = 0;
        try (InputStream input = connection.getInputStream(); var output = new FileOutputStream(target)) {
            if (!connection.getURL().getProtocol().equals("https")) throw new IOException("The launcher download needs a secure connection.");
            byte[] buffer = new byte[64 * 1024];
            for (int count; (count = input.read(buffer)) != -1; ) {
                received += count;
                if (received > release.size) throw new IOException("The launcher download is larger than expected.");
                digest.update(buffer, 0, count);
                output.write(buffer, 0, count);
            }
            output.getFD().sync();
        } finally {
            connection.disconnect();
        }
        if (received != release.size || !release.sha256.equals(hex(digest.digest()))) {
            throw new IOException("The launcher download is incomplete or damaged.");
        }
    }

    private static byte[] read(InputStream input, int limit) throws IOException {
        var result = new java.io.ByteArrayOutputStream();
        byte[] buffer = new byte[16 * 1024];
        for (int count; (count = input.read(buffer)) != -1; ) {
            if (result.size() + count > limit) throw new IOException("The release information is too large.");
            result.write(buffer, 0, count);
        }
        return result.toByteArray();
    }

    private static HttpURLConnection open(String address, String current) throws IOException {
        var connection = (HttpURLConnection) new URL(address).openConnection();
        connection.setConnectTimeout(10_000);
        connection.setReadTimeout(30_000);
        connection.setInstanceFollowRedirects(true);
        connection.setRequestProperty("User-Agent", "Moggcord-Android-Launcher/" + current);
        return connection;
    }

    static int compare(String left, String right) {
        String[] a = left.split("\\."), b = right.split("\\.");
        for (int i = 0; i < 3; i++) {
            int difference = Integer.compare(i < a.length ? Integer.parseInt(a[i]) : 0, i < b.length ? Integer.parseInt(b[i]) : 0);
            if (difference != 0) return difference;
        }
        return 0;
    }

    private static String hex(byte[] bytes) {
        var result = new StringBuilder(bytes.length * 2);
        for (byte value : bytes) result.append(Character.forDigit((value >>> 4) & 15, 16)).append(Character.forDigit(value & 15, 16));
        return result.toString();
    }
}
