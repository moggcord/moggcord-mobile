/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * What the user does with backups: save one as a .json file, restore one from a file (their own, a friend's, or one
 * from Moggcord PC), and the same as copied text for when files aren't an option. Restoring always shows what the
 * backup changes first and waits for a tap.
 */

import { createBackup, type JsonObject, MAX_BACKUP_SIZE, type ParsedBackup, parseBackup, restoreBackup } from "@core/backup";
import { isCancelled, openTextFile, saveTextFile } from "@core/files";
import { t } from "@core/i18n";
import { findAssetId } from "@lib/api/assets";
import { BundleUpdaterManager } from "@lib/api/native/modules";
import { dismissAlert, openAlert } from "@lib/ui/alerts";
import { showToast } from "@lib/ui/toasts";
import formatDate from "@lib/utils/formatDate";
import { clipboard } from "@metro/common";
import { AlertActionButton, AlertActions, AlertModal } from "@metro/common/components";

/** The Moggcord Mobile panel's own settings, which backups carry along with the rest */
export interface PanelBackupHost {
    read(): Promise<JsonObject | undefined>;
    restore(panel: JsonObject): Promise<void>;
}

let panelHost: PanelBackupHost | undefined;
export const setPanelBackupHost = (host: PanelBackupHost) => void (panelHost = host);

const tooLarge = () => t("This file isn't an Moggcord backup");

/** Runs an action, showing what went wrong; the user backing out of a file screen isn't an error */
export const runBackupAction = (action: () => Promise<unknown>) => () => void action().catch(e => {
    if (isCancelled(e)) return;
    console.error("[Moggcord] backup", e);
    showToast(e instanceof Error ? e.message : String(e), findAssetId("CircleXIcon-primary"));
});

const backupText = async () => createBackup(await panelHost?.read().catch(() => undefined));

/** Lets the user keep a backup of everything as a .json file */
export async function saveBackupFile() {
    const fileName = `moggcord-mobile-backup-${new Date().toISOString().slice(0, 10)}.json`;
    const how = await saveTextFile(fileName, await backupText());
    if (how === "saved") showToast(t("Backup saved"), findAssetId("CircleCheckIcon-primary"));
}

/** Copies a backup of everything as text, to paste where files can't go */
export async function copyBackupText() {
    clipboard.setString(await backupText());
    showToast(t("Backup copied. Keep it somewhere safe: restore it with \"Restore copied backup\"."), findAssetId("CopyIcon"));
}

/** Restores a backup file the user picks, after showing what it changes */
export async function restoreBackupFile() {
    confirmRestore(parseBackup(await openTextFile(MAX_BACKUP_SIZE, tooLarge())));
}

/** Restores a backup that was copied as text, after showing what it changes */
export async function restoreBackupText() {
    const text = await clipboard.getString?.();
    if (typeof text !== "string" || !text.trim()) throw new Error(t("Copy a backup first, then tap this again."));
    confirmRestore(parseBackup(text));
}

/** What restoring this backup changes, in words */
function describe(backup: ParsedBackup): string {
    const on = Object.values(backup.plugins).filter(Boolean).length;
    let text: string;
    if (backup.source === "pc") {
        text = t("This is a Moggcord PC backup. Of the plugins this phone also has, it turns {on} on and {off} off and takes the settings of {settings}, then reloads Discord. Themes and fonts stay as they are.", {
            on, off: Object.keys(backup.plugins).length - on, settings: Object.keys(backup.pluginSettings).length,
        });
    } else if (backup.source === "panel") {
        text = t("This is an older Moggcord Mobile backup with {count} plugins on. It sets which plugins are on, the panel color and your saved items, then reloads Discord.", { count: on });
    } else {
        const date = Date.parse(backup.createdAt);
        text = t("This backup is from {date}, with {count} plugins on. It replaces your Moggcord settings, which plugins are on and their settings, and what you made with plugins, then reloads Discord. Only restore backups from people you trust: a backup can turn plugins on and change what they do.", {
            date: Number.isNaN(date) ? "?" : formatDate(date, { year: "numeric", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" }),
            count: on,
        });
    }
    if (backup.unknownPlugins) text += "\n\n" + t("{count} plugins from it don't exist on the phone and are left out.", { count: backup.unknownPlugins });
    return text;
}

const RESTORE_ALERT = "moggcord-restore-backup";

function confirmRestore(backup: ParsedBackup) {
    openAlert(RESTORE_ALERT, <AlertModal
        title={t("Restore this backup?")}
        content={describe(backup)}
        actions={<AlertActions>
            <AlertActionButton text={t("Restore and reload")} variant="destructive" onPress={() => startRestore(backup)} />
            <AlertActionButton text={t("Cancel")} variant="secondary" />
        </AlertActions>}
    />);
}

/**
 * Closes the question first and lets the screen show that before the restore starts: restoring while it was still
 * open left the dialog standing on a screen that looked frozen until Discord reloaded
 */
function startRestore(backup: ParsedBackup) {
    try { dismissAlert(RESTORE_ALERT); } catch { }
    setTimeout(runBackupAction(() => restore(backup)), 100);
}

async function restore(backup: ParsedBackup) {
    showToast(t("Restoring your backup…"), findAssetId("DownloadIcon"));
    const failed = await restoreBackup(backup);
    // The panel's color and saved items are the least of it; the rest still applies and Discord still reloads
    if (backup.panel && panelHost) await panelHost.restore(backup.panel).catch(e => console.error("[Moggcord] Couldn't restore the panel", e));
    if (failed) showToast(t("{count} themes or fonts couldn't be installed again", { count: failed }), findAssetId("CircleXIcon-primary"));
    setTimeout(() => BundleUpdaterManager.reload(), failed ? 2000 : 500);
}
