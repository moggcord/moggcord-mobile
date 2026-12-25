/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Backs up Moggcord's settings to a file the user keeps, and restores them, like Moggcord PC's settings export.
 *
 * A backup only carries what is safe to take from a file someone else made: the language, which plugins are on and
 * their settings, what the user made with plugins (profiles, notes, collections...) and the addresses of their
 * themes and fonts. Developer settings stay out (DevTools on start or the eval command would let whoever made the file
 * run code in the app), and so do plugins from repositories, which are code, and the logs plugins keep.
 */

import { LANGUAGES, t } from "@core/i18n";
import { fonts, installFont, selectFont } from "@lib/addons/fonts";
import { corePluginInstances, pluginSettings } from "@lib/addons/plugins";
import { fetchTheme, getCurrentTheme, selectTheme, themes } from "@lib/addons/themes";
import { writeDocument } from "@lib/api/native/fs";
import { NativeFileModule } from "@lib/api/native/modules";
import { settings } from "@lib/api/settings";
import { awaitStorage, flushStorages } from "@lib/api/storage";
import { loadMoggcordPlugin } from "@plugins";
import { manifest } from "@plugins/manifest";
import { version } from "bunny-build-info";

const FORMAT = "moggcord-settings";
const VERSION = 1;
/** Larger than any backup Moggcord makes; a bigger file isn't one */
export const MAX_BACKUP_SIZE = 8 * 1024 * 1024;

/** The general settings a backup carries */
const SETTINGS_KEYS = ["language", "enableDiscordDeveloperSettings"] as const;

/**
 * Plugin settings a backup never carries, and that restoring one leaves as they are: secrets (API keys, passwords),
 * which a shared backup would give away, and the address ChatGPT sends its key to, which a backup someone else made
 * could point elsewhere
 */
const PRIVATE_SETTING = /^(api_?key|password|token|secret|base_?url)$/i;

/** Also those a plugin marks sensitive, as on Moggcord PC */
const isPrivate = (pluginId: string, key: string) => PRIVATE_SETTING.test(key) || !!manifest.find(p => p.id === pluginId)?.sensitive?.includes(key);

const withoutPrivate = (pluginId: string, store: JsonObject): JsonObject =>
    Object.fromEntries(Object.entries(store).filter(([key]) => !isPrivate(pluginId, key)));
const onlyPrivate = (pluginId: string, store: JsonObject | undefined): JsonObject =>
    Object.fromEntries(Object.entries(store ?? {}).filter(([key]) => isPrivate(pluginId, key)));

/** Storages of what the user made with plugins; the logs and caches plugins keep for themselves aren't in backups */
const DATA_STORES = [
    "MOGGCORD_BOOKMARKS", "MOGGCORD_CHANNEL_NOTES", "MOGGCORD_CUSTOM_PROFILE", "MOGGCORD_CUSTOM_SOUNDS",
    "MOGGCORD_FAKE_CONNECTIONS", "MOGGCORD_FAKE_DMS", "MOGGCORD_FAVORITE_MEDIA", "MOGGCORD_FRIEND_NICKNAMES",
    "MOGGCORD_FRIEND_TAGS", "MOGGCORD_GIF_COLLECTIONS", "MOGGCORD_MESSAGE_TAGS", "MOGGCORD_MESSAGE_VAULT", "MOGGCORD_PINS",
    "MOGGCORD_PROFILE_SETS", "MOGGCORD_STATUS_PRESETS", "MOGGCORD_TEXT_REPLACE_RULES",
];

/** Plugin IDs older Moggcord Mobile panels saved, and the plugin each is now */
export const LEGACY_PLUGIN_IDS: Record<string, string> = {
    messagelogger: "moggcord.message-logger",
    calltimer: "moggcord.call-timer",
    fakedeafen: "moggcord.fake-mute",
};

/** Moggcord PC plugins that this phone has under another name, by their name without case or spaces */
const PC_PLUGIN_NAMES: Record<string, string> = {
    favouriteanything: "moggcord.favorite-anything",
};

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json; };
export type JsonObject = { [key: string]: Json; };

/**
 * Where a backup came from:
 * - "mobile": a backup file from Moggcord Mobile, with everything;
 * - "panel": the text older Moggcord Mobile panels showed, with the panel's color, saved items and plugin switches;
 * - "pc": a settings backup from Moggcord PC, of which the switches of plugins the phone also has are taken, and those
 *   of their settings that the phone's plugin has too, with the same kind of value.
 */
export type BackupSource = "mobile" | "panel" | "pc";

export interface Backup {
    format: typeof FORMAT;
    version: number;
    /** The Moggcord version that made it */
    moggcord: string;
    createdAt: string;
    settings: Partial<Record<typeof SETTINGS_KEYS[number], Json>>;
    /** Built-in plugins by ID, and whether each is on */
    plugins: Record<string, boolean>;
    /** Moggcord plugins' settings by plugin ID */
    pluginSettings: Record<string, JsonObject>;
    /** What the user made with plugins, by storage */
    data: Record<string, JsonObject>;
    /** Left out when the backup has none, and the installed ones then stay as they are */
    themes?: { urls: string[]; selected: string | null; };
    fonts?: { urls: string[]; selected: string | null; };
    /** The Moggcord Mobile panel's color and saved items, checked again by the panel before it uses them */
    panel?: JsonObject;
}

/** A backup as read from a file, with where it came from and how much of it this phone can't use */
export interface ParsedBackup extends Backup {
    source: BackupSource;
    /** Plugins switched on in the backup that this phone doesn't have */
    unknownPlugins: number;
    /** Made by a newer Moggcord than this one, which may have the plugins missing here */
    fromNewer?: boolean;
}

const storePath = (name: string) => `vd_mmkv/${name}`;

async function readStore(name: string): Promise<JsonObject | undefined> {
    const path = `${NativeFileModule.getConstants().DocumentsDirPath}/${storePath(name)}`;
    if (!await NativeFileModule.fileExists(path)) return undefined;
    try {
        const data = JSON.parse(await NativeFileModule.readFile(path, "utf8"));
        return isPlainObject(data) ? data : undefined;
    } catch {
        return undefined;
    }
}

/** With its last good copy (lib/api/storage/durable.ts), or a file damaged soon after would bring the old settings back */
async function writeStore(name: string, data: JsonObject) {
    const text = JSON.stringify(data);
    await writeDocument(storePath(name), text);
    await writeDocument(`${storePath(name)}.bak`, text).catch(e => console.warn(`[Moggcord] The copy of ${name} couldn't be saved`, e));
}

/** A plugin's saved settings without its secrets, as a shared config starts from them; undefined when it has none */
export async function readPluginSettings(id: string): Promise<JsonObject | undefined> {
    const store = await readStore(`MOGGCORD_PLUGIN_${id}`);
    return store && withoutPrivate(id, store);
}

/**
 * Writes settings from a shared config over a plugin's own. Settings the config doesn't have, like lists and secrets,
 * stay as they are. Discord should reload after: a running plugin holds its settings in memory until then.
 */
export async function mergePluginSettings(id: string, shared: JsonObject) {
    const name = `MOGGCORD_PLUGIN_${id}`;
    await writeStore(name, { ...await readStore(name) ?? {}, ...withoutPrivate(id, shared) });
}

function isPlainObject(value: unknown): value is JsonObject {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** No key anywhere in it could change an object's prototype when copied, as Moggcord PC checks */
function isSafe(value: unknown, depth = 0): boolean {
    if (depth > 64) return false;
    if (typeof value !== "object" || value === null) return true;
    for (const key of Object.keys(value)) {
        if (key === "__proto__" || key === "constructor" || key === "prototype") return false;
        if (!isSafe((value as any)[key], depth + 1)) return false;
    }
    return true;
}

// Not with URL, which React Native only partly implements
const isHttps = (url: unknown): url is string => typeof url === "string" && /^https:\/\/\S+$/i.test(url);

/** Moggcord's settings as the text of a backup file, with the Moggcord Mobile panel's own when given */
export async function createBackup(panel?: JsonObject, { withData = true }: { withData?: boolean; } = {}): Promise<string> {
    await awaitStorage(pluginSettings);

    const plugins: Record<string, boolean> = {};
    for (const id of corePluginInstances.keys()) plugins[id] = Boolean(pluginSettings[id]?.enabled);

    const pluginStores: Record<string, JsonObject> = {};
    await Promise.all(manifest.filter(p => p.hasSettings).map(async p => {
        const store = await readStore(`MOGGCORD_PLUGIN_${p.id}`);
        const shared = store && withoutPrivate(p.id, store);
        if (shared && Object.keys(shared).length) pluginStores[p.id] = shared;
    }));

    const data: Record<string, JsonObject> = {};
    if (withData) await Promise.all(DATA_STORES.map(async name => {
        const store = await readStore(name);
        if (store && Object.keys(store).length) data[name] = store;
    }));

    const installedFonts = Object.entries(fonts).filter(([name]) => name !== "__selected") as [string, any][];
    const selectedFont = installedFonts.find(([name]) => name === fonts.__selected)?.[1]?.source;

    const backup: Backup = {
        format: FORMAT,
        version: VERSION,
        moggcord: version,
        createdAt: new Date().toISOString(),
        settings: Object.fromEntries(SETTINGS_KEYS.filter(k => settings[k] !== undefined).map(k => [k, settings[k] as Json])),
        plugins,
        pluginSettings: pluginStores,
        data,
        themes: {
            urls: Object.keys(themes).filter(isHttps),
            selected: getCurrentTheme()?.id ?? null,
        },
        fonts: {
            urls: installedFonts.map(([, font]) => font?.source).filter(isHttps),
            selected: isHttps(selectedFont) ? selectedFont : null,
        },
    };
    if (panel && isPlainObject(panel)) backup.panel = panel;
    return JSON.stringify(backup, null, 2);
}

/** Whether version `a`, like 0.5.42, is newer than `b`; false for anything that isn't a version */
function isNewer(a: string, b: string): boolean {
    const [left, right] = [a, b].map(v => /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(v) ? v.split(".").map(Number) : undefined);
    if (!left || !right) return false;
    const i = left.findIndex((part, at) => part !== right[at]);
    return i >= 0 && left[i] > right[i];
}

const notABackup = () => new Error(t("This file isn't a Moggcord backup"));

/** The plugin with this name on Moggcord PC, matched by name as both apps call their plugins the same */
function pluginNamed(name: string): string | undefined {
    const key = name.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (LEGACY_PLUGIN_IDS[key]) return LEGACY_PLUGIN_IDS[key];
    if (PC_PLUGIN_NAMES[key]) return PC_PLUGIN_NAMES[key];
    return manifest.find(p => p.name.toLowerCase().replace(/[^a-z0-9]/g, "") === key)?.id;
}

/** The switches of an older Moggcord Mobile panel's backup: the plugins it lists are on, the others off */
function parsePanelBackup(parsed: any): ParsedBackup {
    const listed = new Set((parsed.enabledPlugins as unknown[]).filter((id): id is string => typeof id === "string")
        .map(id => LEGACY_PLUGIN_IDS[id] ?? id));
    const plugins: Record<string, boolean> = {};
    for (const p of manifest) if (corePluginInstances.has(p.id)) plugins[p.id] = listed.has(p.id);
    return {
        format: FORMAT, version: VERSION, moggcord: "?", createdAt: "", source: "panel",
        unknownPlugins: [...listed].filter(id => !(id in plugins)).length,
        settings: {}, plugins, pluginSettings: {}, data: {},
        panel: { palette: parsed.palette, saved: parsed.saved },
    };
}

/**
 * The settings of a Moggcord PC plugin that the phone's plugin has too, with the same kind of value. Both apps mostly
 * name a plugin's settings the same; the others, and secrets, are left out.
 */
function settingsFromPc(id: string, store: Record<string, unknown>): JsonObject {
    if (!manifest.find(p => p.id === id)?.hasSettings) return {};
    let schema: Record<string, any> | undefined;
    try {
        schema = loadMoggcordPlugin(id).settings;
    } catch {
        return {};
    }
    const values: JsonObject = {};
    for (const [key, setting] of Object.entries(schema ?? {})) {
        const value = store[key];
        if (value === undefined || PRIVATE_SETTING.test(key)) continue;
        if (setting.type === "boolean" && typeof value === "boolean") values[key] = value;
        else if (setting.type === "string" && typeof value === "string" && value.length <= 100_000) values[key] = value;
        else if (setting.type === "number" && typeof value === "number" && Number.isFinite(value)) {
            values[key] = Math.min(setting.max ?? value, Math.max(setting.min ?? value, value));
        } else if (setting.type === "select" && setting.options?.some((option: any) => option.value === value)) {
            values[key] = value as string;
        }
    }
    return values;
}

/** The plugin switches in a Moggcord PC settings backup, for the plugins this phone has, with the settings both have */
function parsePcBackup(parsed: any): ParsedBackup {
    const plugins: Record<string, boolean> = {};
    const pluginStores: Record<string, JsonObject> = {};
    let unknownPlugins = 0;
    for (const [name, store] of Object.entries(parsed.settings.plugins as Record<string, unknown>)) {
        if (!isPlainObject(store) || typeof store.enabled !== "boolean") continue;
        const id = pluginNamed(name);
        if (id && corePluginInstances.has(id)) {
            plugins[id] = store.enabled;
            const values = settingsFromPc(id, store);
            if (Object.keys(values).length) pluginStores[id] = values;
        } else if (store.enabled) unknownPlugins++;
    }
    if (!Object.keys(plugins).length) throw new Error(t("This Moggcord PC backup has no plugins this app has"));
    return {
        format: FORMAT, version: VERSION, moggcord: "PC", createdAt: "", source: "pc", unknownPlugins,
        settings: {}, plugins, pluginSettings: pluginStores, data: {},
    };
}

/**
 * The backup in a file's text, keeping only what Moggcord takes from backups; throws, with a message to show, when it
 * isn't one. Reads Moggcord Mobile's backup files, the text older Moggcord Mobile panels showed, and Moggcord PC's
 * settings backups.
 */
export function parseBackup(text: string): ParsedBackup {
    if (typeof text !== "string" || text.length > MAX_BACKUP_SIZE) throw notABackup();
    let parsed: any;
    try {
        parsed = JSON.parse(text.trim().replace(/^\uFEFF/, ""));
    } catch {
        throw notABackup();
    }
    if (!isPlainObject(parsed)) throw notABackup();
    if (!isSafe(parsed)) throw new Error(t("This backup is damaged and can't be restored"));

    if (parsed.schema === 1 && typeof parsed.palette === "string" && Array.isArray(parsed.saved)) {
        return parsePanelBackup({ ...parsed, enabledPlugins: Array.isArray(parsed.enabledPlugins) ? parsed.enabledPlugins : [] });
    }
    if (parsed.format === undefined && isPlainObject(parsed.settings) && isPlainObject(parsed.settings.plugins)) {
        return parsePcBackup(parsed);
    }
    if (parsed.format !== FORMAT || typeof parsed.version !== "number") throw notABackup();
    if (parsed.version > VERSION) throw new Error(t("This backup is from a newer Moggcord. Update Moggcord, then try again."));

    const object = (value: unknown): JsonObject => isPlainObject(value) ? value : {};
    const raw = object(parsed.settings);
    const backupSettings: Backup["settings"] = {};
    if (raw.language === "auto" || LANGUAGES.some(l => l.code === raw.language)) backupSettings.language = raw.language;
    if (typeof raw.enableDiscordDeveloperSettings === "boolean") backupSettings.enableDiscordDeveloperSettings = raw.enableDiscordDeveloperSettings;

    const plugins = Object.fromEntries(Object.entries(object(parsed.plugins))
        .filter(([id, on]) => corePluginInstances.has(id) && typeof on === "boolean")) as Record<string, boolean>;
    const pluginStores = Object.fromEntries(Object.entries(object(parsed.pluginSettings))
        .filter(([id, store]) => manifest.some(p => p.id === id) && isPlainObject(store))
        .map(([id, store]) => [id, withoutPrivate(id, store as JsonObject)])) as Record<string, JsonObject>;
    const data = Object.fromEntries(Object.entries(object(parsed.data))
        .filter(([name, store]) => DATA_STORES.includes(name) && isPlainObject(store))) as Record<string, JsonObject>;

    const addons = (value: unknown): Backup["themes"] => {
        const list = object(value);
        const urls = [...new Set(Array.isArray(list.urls) ? list.urls.filter(isHttps) : [])].slice(0, 200);
        return { urls, selected: typeof list.selected === "string" && urls.includes(list.selected) ? list.selected : null };
    };

    const unknownPlugins = Object.entries(object(parsed.plugins))
        .filter(([id, on]) => on === true && !corePluginInstances.has(id)).length;

    return {
        format: FORMAT,
        version: parsed.version,
        moggcord: typeof parsed.moggcord === "string" ? parsed.moggcord : "?",
        createdAt: typeof parsed.createdAt === "string" ? parsed.createdAt : "",
        source: "mobile",
        unknownPlugins,
        fromNewer: isNewer(String(parsed.moggcord), version),
        settings: backupSettings,
        plugins,
        pluginSettings: pluginStores,
        data,
        themes: addons(parsed.themes),
        fonts: addons(parsed.fonts),
        ...isPlainObject(parsed.panel) ? { panel: parsed.panel } : {},
    };
}

/**
 * Themes and fonts download side by side, and each gets this long at most: the phone only shows a toast meanwhile, so
 * a slow download used to look like Moggcord had frozen. One that doesn't make it counts as failed.
 */
const DOWNLOAD_TIME = 8_000;
/** The most a whole restore takes, downloads included. Saving takes a second; a file the phone never saves held it up for good */
const RESTORE_TIME = 20_000;

/** The promise, or an error once it has taken this long */
function within<T>(promise: Promise<T>, ms: number, message = "Timed out"): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** The same for saving, with an error that says what to do when the phone never finishes */
export const savedWithin = <T>(saving: Promise<T>, ms: number): Promise<T> =>
    within(saving, ms, t("Your phone didn't save the settings in time. Restart Discord, then try again."));

/**
 * Replaces Moggcord's settings with a backup's. Discord should reload right after: plugins that are running hold their
 * settings in memory until then. Resolves to how many themes and fonts couldn't be installed again, and always ends:
 * throws, with a message to show, when the phone doesn't save it all in time.
 */
export const restoreBackup = (backup: Backup): Promise<number> => savedWithin(applyBackup(backup), RESTORE_TIME);

async function applyBackup(backup: Backup): Promise<number> {
    await awaitStorage(pluginSettings);

    for (const key of SETTINGS_KEYS) {
        if (key in backup.settings) (settings as any)[key] = backup.settings[key];
    }
    // Only what changes: every change is announced to whatever shows the plugins
    for (const [id, enabled] of Object.entries(backup.plugins)) {
        if (pluginSettings[id] && Boolean(pluginSettings[id].enabled) === enabled) continue;
        pluginSettings[id] = { ...pluginSettings[id], enabled };
    }

    await Promise.all([
        ...Object.entries(backup.pluginSettings).map(async ([id, store]) => {
            const name = `MOGGCORD_PLUGIN_${id}`;
            const current = await readStore(name);
            // A PC backup only has the settings both apps share; the phone's other settings stay as they are
            await writeStore(name, (backup as ParsedBackup).source === "pc"
                ? { ...current, ...store }
                : { ...store, ...onlyPrivate(id, current) });
        }),
        ...Object.entries(backup.data).map(([name, store]) => writeStore(name, store)),
    ]);

    const installedFonts = Object.entries(fonts).filter(([name]) => name !== "__selected") as [string, any][];
    const { themes: backupThemes, fonts: backupFonts } = backup;
    const installed = await Promise.allSettled([
        ...(backupThemes?.urls ?? []).map(url => within(fetchTheme(url, url === backupThemes!.selected), DOWNLOAD_TIME)),
        ...(backupFonts?.urls ?? []).map(url => within((async () => {
            // A font already here stays as it is, only selected if the backup had it selected
            const name = installedFonts.find(([, font]) => font?.source === url)?.[0];
            if (name === undefined) return installFont(url, url === backupFonts!.selected);
            if (url === backupFonts!.selected) await selectFont(name);
        })(), DOWNLOAD_TIME)),
    ]);
    if (backupThemes && backupThemes.selected === null) await selectTheme(null);
    if (backupFonts && backupFonts.selected === null && fonts.__selected) await selectFont(null);

    // The plugin manager saves which plugins are on a moment after a change; the reload must not come first
    await flushStorages();
    return installed.filter(r => r.status === "rejected").length;
}
