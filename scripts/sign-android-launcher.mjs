/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";

const launcherFingerprint = "92dde2e96de0495e32d163aebf5aee25867380f64c37ca761ff228155dc3cf5f";
const {
    MOGGCORD_ANDROID_KEYSTORE, MOGGCORD_ANDROID_KEYSTORE_BASE64, MOGGCORD_ANDROID_KEY_PASSWORD,
    MOGGCORD_ANDROID_KEY_ALIAS, MOGGCORD_ANDROID_STORE_PASSWORD, MOGGCORD_APKSIGNER_JAR, ...env
} = process.env;
const [input, output] = process.argv.slice(2);
if (!input || !output || [input, output].some(path => extname(path).toLowerCase() !== ".apk")) {
    throw new Error("Usage: node scripts/sign-android-launcher.mjs <unsigned.apk> <signed.apk>");
}
const source = realpathSync(input);
const destination = resolve(output);
if (source === destination || (existsSync(destination) && source === realpathSync(destination))) {
    throw new Error("Choose a separate path for the signed launcher APK.");
}
if ((!MOGGCORD_ANDROID_KEYSTORE && !MOGGCORD_ANDROID_KEYSTORE_BASE64) || !MOGGCORD_ANDROID_STORE_PASSWORD) {
    throw new Error("Configure the existing launcher keystore and its store password.");
}

const sdk = env.ANDROID_HOME ?? env.ANDROID_SDK_ROOT;
const apksigner = MOGGCORD_APKSIGNER_JAR ?? (sdk && join(sdk, "build-tools", "35.0.0", "lib", "apksigner.jar"));
if (!apksigner || !existsSync(apksigner)) throw new Error("Install Android Build Tools 35.0.0 or set MOGGCORD_APKSIGNER_JAR.");
const java = env.JAVA_HOME ? join(env.JAVA_HOME, "bin", process.platform === "win32" ? "java.exe" : "java") : "java";
const staging = mkdtempSync(join(dirname(destination), ".moggcord-sign-"));
// A keystore from the environment goes to the system temp folder, never next to the files a build uploads.
const vault = MOGGCORD_ANDROID_KEYSTORE ? null : mkdtempSync(join(tmpdir(), "moggcord-keystore-"));
try {
    const apk = join(staging, "signed.apk");
    const keystore = MOGGCORD_ANDROID_KEYSTORE ?? join(vault, "launcher.p12");
    if (vault) writeFileSync(keystore, Buffer.from(MOGGCORD_ANDROID_KEYSTORE_BASE64, "base64"), { mode: 0o600 });
    // apksigner picks the only key on its own, so the alias is only needed for a keystore with several keys.
    const alias = MOGGCORD_ANDROID_KEY_ALIAS ? ["--ks-key-alias", MOGGCORD_ANDROID_KEY_ALIAS] : [];
    execFileSync(java, ["-jar", apksigner, "sign", "--ks", keystore, "--ks-type", "PKCS12", ...alias,
        "--ks-pass", "env:MOGGCORD_ANDROID_STORE_PASSWORD",
        "--key-pass", "env:MOGGCORD_ANDROID_KEY_PASSWORD", "--v4-signing-enabled", "false", "--out", apk, source], {
        stdio: "inherit",
        env: { ...env, MOGGCORD_ANDROID_STORE_PASSWORD, MOGGCORD_ANDROID_KEY_PASSWORD: MOGGCORD_ANDROID_KEY_PASSWORD || MOGGCORD_ANDROID_STORE_PASSWORD }
    });
    const report = execFileSync(java, ["-jar", apksigner, "verify", "--print-certs", apk], { env, encoding: "utf8" });
    const certificates = [...report.matchAll(/^Signer #\d+ certificate SHA-256 digest: ([\da-f]{64})\r?$/gmi)];
    if (certificates.length !== 1 || certificates[0][1].toLowerCase() !== launcherFingerprint) {
        throw new Error("Signing certificate differs from the published Moggcord launcher. Existing installations could not update.");
    }
    renameSync(apk, destination);
    process.stdout.write(`Verified the signed Android launcher at ${destination}\n`);
} finally {
    rmSync(staging, { recursive: true, force: true, maxRetries: 3 });
    if (vault) rmSync(vault, { recursive: true, force: true, maxRetries: 3 });
}
