import { createElement } from "react";
import * as React from "react";
import * as RN from "react-native";
import { createMobileScreen } from "../../../shared/screen";
import { createPreferenceStore, normalizePreferences } from "../../../shared/preferences";
import { createMobileUpdater } from "../../../shared/updates";
import { BundleUpdaterManager, NativeCacheModule, NativeFileModule } from "@lib/api/native/modules";
import { findAssetId } from "@lib/api/assets";
import { writeDocument } from "@lib/api/native/fs";
import { flushStorages } from "@lib/api/storage";
import { flushStorage } from "@core/vendetta/storage";
import { t } from "@core/i18n";
import { LEGACY_PLUGIN_IDS } from "@core/backup";
import { isSafeMode, toggleSafeMode } from "@core/debug/safeMode";
import { copyBackupText, restoreBackupFile, restoreBackupText, restoreEarlierSettings, runBackupAction, saveBackupFile, setPanelBackupHost } from "@core/backupActions";
import { registerSection } from "@ui/settings";
import { setMainPage } from "@ui/settings/patches/shared";
import { disablePlugin, enablePlugin, isPluginEnabled, registeredPlugins, pluginSettings } from "@lib/addons/plugins";
import { loadMoggcordPlugin } from "@plugins";
import { isMoggcordPluginRunning } from "@plugins/api";
import { BAN_RISK_LEAD, banRiskOf } from "@plugins/banRisk";
import { manifest } from "@plugins/manifest";
import PluginSettings from "@plugins/ui/PluginSettings";
import { openPage } from "@plugins/ui/pages";
import descriptions from "@plugins/descriptions.json";
import { MoggcordIcon, moggcordIconSource } from "./BrandIcon";
import { startCommunity } from "./community";
import { openInvite } from "./invite";

const aliases = LEGACY_PLUGIN_IDS;
const subscribers = new Set<() => void>();
const failures = new Set<string>();
const pending = new Set<string>();
const announce = () => subscribers.forEach(update => update());
const preferences = createPreferenceStore(() => NativeCacheModule);
let updates = Promise.resolve();
let pluginRestart: "idle" | "pending" | "restarting" | "failed" = "idle";
const changedStores = new Set<object>();
const enabledPluginIds = () => manifest.filter(info => isPluginEnabled(info.id)).map(info => info.id);
const iconIds = new Map<string, number | undefined>();

/** Discord's own icon for a name from the plugin manifest, looked up once when the menu first shows it */
function iconSource(name: string) {
    if (!iconIds.has(name)) {
        let id: unknown;
        try { id = findAssetId(name); } catch { id = undefined; }
        iconIds.set(name, typeof id === "number" ? id : undefined);
    }
    return iconIds.get(name);
}
const riskOf = (name: string) => {
    const risk = banRiskOf({ name, moggcord: true });
    return risk ? t(BAN_RISK_LEAD) + " " + t(risk) : undefined;
};
const reloadDiscord = typeof BundleUpdaterManager?.reload === "function" ? async () => {
    await updates;
    await Promise.all([flushStorages(), ...Array.from(changedStores, store => flushStorage(store))]);
    await BundleUpdaterManager.reload();
} : undefined;

function markPluginChange(store?: object) {
    if (store) changedStores.add(store);
    if (pluginRestart === "idle" || pluginRestart === "failed") {
        pluginRestart = "pending";
        announce();
    }
}

const androidUpdates = (globalThis as any).__MOGGCORD_ANDROID_UPDATES__;
const nativeUpdater = (globalThis as any).__MOGGCORD_UPDATER__ ?? (androidUpdates &&
    require("../../../shared/android-updates").createAndroidUpdaterBridge(androidUpdates, NativeFileModule, writeDocument));
const updater = createMobileUpdater({ version: MOGGCORD_MOBILE_VERSION, bridge: nativeUpdater,
    reload: reloadDiscord, android: RN.Platform?.OS === "android" });
updater.subscribe(announce);
export const confirmRuntimeUpdate = () => nativeUpdater?.confirm(MOGGCORD_MOBILE_VERSION);

const runtime = {
    t,
    snapshot: () => ({
        plugins: manifest.map(info => ({
            id: info.id, title: info.name, priority: info.popular ?? 10000,
            mark: info.name.replace(/[^A-Z]/g, "").slice(0, 2) || info.name.slice(0, 2),
            category: info.tags?.join(" · ") || "Utility", tags: info.tags ?? [], iconName: info.icon,
            description: (descriptions as Record<string, string>)[info.id] || "",
            enabled: isPluginEnabled(info.id),
            active: isMoggcordPluginRunning(info.id),
            available: registeredPlugins.has(info.id),
            failed: failures.has(info.id), busy: pending.has(info.id),
            // Why turning it on can get the account suspended; the panel shows it and asks first
            risk: riskOf(info.name),
            hasSettings: info.hasSettings === true
        })).sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.priority - b.priority || a.title.localeCompare(b.title)),
        log: [], callStarted: null, fakeStatus: "", updater: updater.snapshot(),
        pluginRestart, canRestartDiscord: Boolean(reloadDiscord), safeMode: isSafeMode()
    }),
    setSafeMode: (to: boolean) => toggleSafeMode({ to }),
    setEnabled(ids: string[] | ((enabled: string[]) => string[])) {
        if (pluginRestart === "restarting") return Promise.resolve(false);
        const operation = updates.then(async () => {
            const wantedIds = typeof ids === "function" ? ids(enabledPluginIds()) : ids;
            const selected = new Set(wantedIds.map(id => aliases[id] ?? id));
            let failed = false;
            const operations = manifest.map(async info => {
                const wanted = selected.has(info.id);
                if (wanted === isPluginEnabled(info.id)) return;
                pending.add(info.id);
                failures.delete(info.id);
                announce();
                try {
                    // In safe mode it's only turned on, and starts with the others when that's left
                    if (wanted) await enablePlugin(info.id, !isSafeMode());
                    else disablePlugin(info.id);
                    markPluginChange();
                } catch (error) {
                    failed = true;
                    failures.add(info.id);
                    if (isPluginEnabled(info.id)) disablePlugin(info.id);
                    console.warn("[Moggcord]", info.name, String(error));
                } finally {
                    pending.delete(info.id);
                    announce();
                }
            });
            await Promise.all(operations);
            return !failed;
        });
        updates = operation.then(() => {}, () => {});
        return operation;
    },
    setPluginEnabled(id: string, enabled: boolean): Promise<boolean> {
        return runtime.setEnabled(current => enabled ? [...current, id] : current.filter(value => value !== id));
    },
    subscribe(listener: () => void) {
        subscribers.add(listener);
        // Restoring a backup changes hundreds of plugins at once; the panel draws itself again once for all of them,
        // not once for each, which froze the phone
        let queued: ReturnType<typeof setTimeout> | undefined;
        const changed = () => {
            if (queued === undefined) queued = setTimeout(() => { queued = undefined; listener(); }, 0);
        };
        const emitter = (pluginSettings as any)[Symbol.for("vendetta.storage.emitter")];
        emitter?.on("SET", changed);
        emitter?.on("DEL", changed);
        return () => {
            subscribers.delete(listener);
            clearTimeout(queued);
            emitter?.off("SET", changed);
            emitter?.off("DEL", changed);
        };
    },
    currentEnabled: enabledPluginIds,
    iconSource,
    settingsComponent(id: string) {
        const plugin = loadMoggcordPlugin(id);
        return () => createElement(PluginSettings, { plugin, onChange: markPluginChange });
    },
    async openThemeLibrary() {
        const { LibraryPage } = await import("@plugins/themeLibrary");
        openPage("Theme Library", LibraryPage);
    },
    openInvite,
    async restartForPluginChanges() {
        if (!reloadDiscord || (pluginRestart !== "pending" && pluginRestart !== "failed")) return;
        pluginRestart = "restarting";
        announce();
        try {
            await reloadDiscord();
        } catch {
            pluginRestart = "failed";
            announce();
        }
    },
    clearLog() {},
    // Backups of everything as a .json file or copied text; restoring shows what changes first, then reloads Discord
    saveBackupFile: runBackupAction(saveBackupFile),
    restoreBackupFile: runBackupAction(restoreBackupFile),
    copyBackupText: runBackupAction(copyBackupText),
    restoreBackupText: runBackupAction(restoreBackupText),
    restoreEarlierSettings: runBackupAction(restoreEarlierSettings),
    checkForUpdates: () => updater.check(),
    installUpdate: () => updater.install(),
    restartApp: () => updater.restart()
};

export async function initMoggcordSettings() {
    const saved = await preferences.load();
    const legacy = saved.enabledPlugins.filter(id => Object.prototype.hasOwnProperty.call(aliases, id));
    for (const id of legacy) {
        if (registeredPlugins.has(aliases[id])) {
            try { await enablePlugin(aliases[id], false); }
            catch (error) { console.warn("[Moggcord] Restoring plugin", id, String(error)); }
        }
    }
    saved.enabledPlugins = runtime.currentEnabled();
    if (legacy.length) await preferences.save(saved);
    // Backups carry the panel's color and saved items; which plugins are on comes with the rest of the backup
    setPanelBackupHost({
        async read() {
            const { palette, saved } = await preferences.load();
            return { palette, saved };
        },
        async restore(panel) {
            const current = await preferences.load();
            const next = normalizePreferences({ ...current, palette: panel.palette, saved: panel.saved });
            await preferences.save({ ...current, palette: next.palette, saved: next.saved });
        }
    });
    // Sharing configs and Custom Profiles in the Moggcord server, and the long-press actions for shared posts
    Object.assign(runtime, startCommunity({
        currentEnabled: runtime.currentEnabled,
        setEnabled: ids => runtime.setEnabled(ids),
        restart(now) {
            markPluginChange();
            if (now) void runtime.restartForPluginChanges();
        }
    }));
    const Screen = createMobileScreen(React, RN, preferences, runtime);
    setMainPage(Screen);
    registerSection({
        name: "Moggcord",
        items: [{
            key: "MOGGCORD_MOBILE", title: () => "Moggcord Mobile",
            icon: moggcordIconSource, rawTabsConfig: { IconComponent: MoggcordIcon },
            render: async () => ({ default: Screen })
        }]
    });
}
