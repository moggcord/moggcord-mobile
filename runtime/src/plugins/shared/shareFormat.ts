/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * How a config, which plugins are on and their settings, travels between Moggcord users.
 *
 * In #configs it's a post anyone can read, with the config itself in a file, which has room for every setting:
 *
 *     ### 🧩 Daily setup
 *     42 plugins for Moggcord Mobile, 9 with their own settings
 *     MessageLogger, SmoothType, ViewIcons, Translate and 38 more
 *     -# Open this in Moggcord Mobile and tap "Use this config".
 *     (moggcord-config.json)
 *
 * As text, for any other chat, its JSON sits in a code block tagged moggcord-config. That's how every config was posted
 * up to Moggcord Mobile 0.6.1, and Custom Profiles once were too (moggcord-profile), so both are still read.
 */

import { t } from "@core/i18n";

import type { SettingsSchema } from "../api";

export type ShareKind = "profile" | "config";

/** Discord's limit for a message without Nitro */
export const MAX_MESSAGE_LENGTH = 2000;
/** Longest message read back, so a post from someone with Nitro still opens */
const MAX_READ_LENGTH = 8000;
/** Far larger than a config with every plugin and setting; a bigger file isn't one */
export const MAX_CONFIG_SIZE = 256 * 1024;

const BLOCK = /```moggcord-(profile|config)\n([\s\S]+?)\n?```/;
const TITLE = /\*\*(?:Custom Profile|Moggcord config): ([^*\n]{1,60})\*\*/;

type JsonObject = Record<string, unknown>;
const isPlainObject = (value: unknown): value is JsonObject => !!value && typeof value === "object" && !Array.isArray(value);

function parseObject(text: string): JsonObject | null {
    try {
        const value: unknown = JSON.parse(text);
        return isPlainObject(value) ? value : null;
    } catch {
        return null;
    }
}

/** A share's name without markdown, mentions or line breaks */
export function cleanTitle(title: unknown): string {
    if (typeof title !== "string") return "";
    return title.replace(/[`*_~|<>@#[\]\\:]/g, "").replace(/\s+/g, " ").trim().slice(0, 48).trim();
}

export interface ParsedShare {
    kind: ShareKind;
    title: string;
    payload: JsonObject;
}

/** The share in a message's text, or null when the message isn't one */
export function parseShare(content: unknown, maxLength = MAX_READ_LENGTH): ParsedShare | null {
    if (typeof content !== "string" || content.length > maxLength) return null;
    const match = BLOCK.exec(content);
    const payload = match && parseObject(match[2]);
    return payload ? { kind: match[1] as ShareKind, title: cleanTitle(TITLE.exec(content)?.[1]), payload } : null;
}

/** The config in a file or in pasted text, or null when there's none: the file of a post, or text with a code block */
export function parseConfig(text: unknown): { title: string; payload: JsonObject; } | null {
    if (typeof text !== "string" || text.length > MAX_CONFIG_SIZE) return null;
    const share = parseShare(text, MAX_CONFIG_SIZE);
    if (share) return share.kind === "config" ? share : null;
    const payload = parseObject(text.replace(/^\uFEFF/, ""));
    // What a backup and any other JSON don't have
    return typeof payload?.v === "number" && typeof payload.app === "string" ? { title: cleanTitle(payload.name), payload } : null;
}

// ---------------------------------------------------------------------------------------------------------------------
// What a config carries
// ---------------------------------------------------------------------------------------------------------------------

export type Settings = Record<string, boolean | number | string>;

export interface SharedConfig {
    v: 1;
    app: "mobile";
    /** What whoever made it called it, and the Moggcord it was made with; configs from before 0.6.2 have neither */
    name?: string;
    moggcord?: string;
    /** Plugin IDs, without the "moggcord." most of them start with */
    on: string[];
    /** Settings of those plugins, by the same short IDs */
    settings?: Record<string, Settings>;
}

const PREFIX = "moggcord.";
export const shortId = (id: string) => id.startsWith(PREFIX) ? id.slice(PREFIX.length) : id;
export const fullId = (id: string) => id.includes(".") ? id : PREFIX + id;

const MAX_TEXT = 40;
const LINK = /[a-z][\w+.-]*:\/\//i;
const DISCORD_ID = /\d{15,}/;

/**
 * The settings a config for everyone may carry, checked against what the plugin's own code says about them: switches,
 * numbers, choices, and the text it marks shareable. Anything else someone typed stays on their phone, like blocked
 * words, account names, automatic replies and keys. Configs from others are read through this too, so one can't
 * bring in more than that, or a value the plugin doesn't know.
 */
export function publicSettings(schema: SettingsSchema | undefined, store: JsonObject | undefined): Settings {
    const out: Settings = {};
    for (const [key, def] of Object.entries(schema ?? {})) {
        const value = store?.[key];
        if (def.type === "boolean") {
            if (typeof value === "boolean") out[key] = value;
        } else if (def.type === "number") {
            if (typeof value === "number" && Number.isFinite(value)) out[key] = Math.min(def.max, Math.max(def.min, value));
        } else if (typeof value !== "string" || def.sensitive) {
            continue;
        } else if (def.type === "select") {
            if (def.options.some(option => option.value === value)) out[key] = value;
        } else if (def.shareable && value.length <= MAX_TEXT && !LINK.test(value) && !DISCORD_ID.test(value)) {
            out[key] = value;
        }
    }
    return out;
}

/** A plugin that's on, as a config is made from it, with all its settings as they are now */
export interface ConfigPlugin {
    id: string;
    name: string;
    popular?: number;
    schema?: SettingsSchema;
    store?: JsonObject;
}

/** The names of plugins, the most telling first: the popular ones, then those with settings of their own */
export const tellingNames = (plugins: Pick<ConfigPlugin, "id" | "name" | "popular">[], hasOwn: (id: string) => boolean) =>
    [...plugins].sort((a, b) => (a.popular ?? Infinity) - (b.popular ?? Infinity) || Number(hasOwn(b.id)) - Number(hasOwn(a.id))
        || a.name.localeCompare(b.name)).map(plugin => plugin.name);

/** A config that's about to be shared: all of it, and what its post says about it */
export interface ConfigDraft {
    title: string;
    config: SharedConfig;
    /** Only the settings that were changed, for where there's little room */
    changed: Record<string, Settings>;
    /** The names of its plugins, the most telling first */
    names: string[];
}

export function draftConfig(title: string, moggcord: string, plugins: ConfigPlugin[]): ConfigDraft {
    const name = cleanTitle(title) || "Untitled config";
    const settings: Record<string, Settings> = {};
    const changed: Record<string, Settings> = {};
    for (const { id, schema, store } of plugins) {
        const kept = publicSettings(schema, store);
        if (Object.keys(kept).length) settings[shortId(id)] = kept;
        const own = Object.fromEntries(Object.entries(kept).filter(([key, value]) => schema![key].default !== value));
        if (Object.keys(own).length) changed[shortId(id)] = own;
    }
    return {
        title: name,
        config: { v: 1, app: "mobile", name, moggcord, on: plugins.map(plugin => shortId(plugin.id)), ...Object.keys(settings).length ? { settings } : {} },
        changed,
        names: tellingNames(plugins, id => shortId(id) in changed),
    };
}

// ---------------------------------------------------------------------------------------------------------------------
// How it's posted
// ---------------------------------------------------------------------------------------------------------------------

export const CONFIG_FILE = "moggcord-config.json";
/** The file's name in a message, also when a phone or Discord put a number behind it */
export const isConfigFile = (name: unknown) => typeof name === "string" && /^moggcord-config[\w .()-]{0,40}\.(?:json|txt)$/i.test(name);

/** How many plugins a post names */
const NAMED = 8;
/** The post's last line, for those who come across it; Moggcord Mobile shows its button there instead */
export const POST_HINT = "-# Open this in Moggcord Mobile and tap \"Use this config\".";
/** The last line of Moggcord PC's posts, whose configs only a PC can use */
export const PC_HINT = "-# Open this in Moggcord PC and click \"Use this config\".";

/** A config in words, as its post says it. In English, since everyone in the channel reads it */
export function describeConfig(title: string, names: string[], ownSettings: number): string {
    const count = `${names.length} ${names.length === 1 ? "plugin" : "plugins"} for Moggcord Mobile`;
    const more = names.length - NAMED;
    return `### 🧩 ${cleanTitle(title) || "Untitled config"}\n${count}${ownSettings ? `, ${ownSettings} with their own settings` : ""}\n`
        + names.slice(0, NAMED).join(", ") + (more > 0 ? ` and ${more} more` : "");
}

export const configPost = ({ title, names, changed }: ConfigDraft) => `${describeConfig(title, names, Object.keys(changed).length)}\n${POST_HINT}`;

export const configFile = ({ config }: ConfigDraft) => JSON.stringify(config, null, 2);

/** The message that shares a profile or config as text */
export function formatShare(kind: ShareKind, title: string, payload: unknown): string {
    const name = cleanTitle(title) || (kind === "profile" ? "Untitled profile" : "Untitled config");
    // A backtick in the JSON would end the code block early. Written as \u0060 it reads the same
    const json = JSON.stringify(payload).replace(/`/g, "\\u0060");
    return `${kind === "profile" ? "🎨 **Custom Profile" : "🧩 **Moggcord config"}: ${name}**\n`
        + `-# Long-press this message in Moggcord to ${kind === "profile" ? "preview and use it" : "use it"}.\n`
        + "```moggcord-" + kind + "\n" + json + "\n```";
}

/** A shared config in a message's text, with the lines above its JSON that say so */
const CONFIG_TEXT = /(?:🧩 \*\*Moggcord config[^\n]*\n)?(?:-# [^\n]*\n)?```moggcord-config\n[\s\S]+?\n?```/;
/** A message's text with something readable where its config was */
export const replaceConfigText = (content: string, text: string) => content.replace(CONFIG_TEXT, () => text);

/** A config as text that fits in a message: with the changed settings if there's room, and `settingsLeftOut` if not */
export function configText({ title, config, changed }: ConfigDraft): { text: string; settingsLeftOut: boolean; } {
    // The heading says its name
    const { v, app, moggcord, on } = config;
    const hasSettings = Object.keys(changed).length > 0;
    const text = formatShare("config", title, { v, app, moggcord, on, ...hasSettings ? { settings: changed } : {} });
    if (text.length <= MAX_MESSAGE_LENGTH) return { text, settingsLeftOut: false };
    return { text: formatShare("config", title, { v, app, moggcord, on }), settingsLeftOut: hasSettings };
}

// ---------------------------------------------------------------------------------------------------------------------
// Reading one from someone else
// ---------------------------------------------------------------------------------------------------------------------

export interface ReadConfig {
    /** The plugins it turns on that this app has, and their settings, by full ID */
    on: string[];
    settings: Record<string, Settings>;
    /** The short IDs of those it doesn't have */
    missing: string[];
    /** The Moggcord it was made with, if it says */
    moggcord?: string;
}

/**
 * A config from someone else, keeping only the plugins this app has (`known`) and the settings a config may carry;
 * throws, with a message to show, when it can't be used here
 */
export function readSharedConfig(payload: JsonObject, known: (id: string) => boolean, schemaOf: (id: string) => SettingsSchema | undefined): ReadConfig {
    if (payload.app !== "mobile") throw new Error(t("This config is for Moggcord on PC, so it can't be used on a phone."));
    if (payload.v !== 1 || !Array.isArray(payload.on)) throw new Error(t("This config is from a newer Moggcord. Update Moggcord, then try again."));
    const ids = [...new Set(payload.on.filter((id): id is string => typeof id === "string" && /^[\w.-]{1,64}$/.test(id)).map(fullId))].slice(0, 2000);
    const on = ids.filter(known);
    const settings: Record<string, Settings> = {};
    for (const id of on) {
        const store = isPlainObject(payload.settings) ? payload.settings[shortId(id)] : undefined;
        if (!isPlainObject(store)) continue;
        const kept = publicSettings(schemaOf(id), store);
        if (Object.keys(kept).length) settings[id] = kept;
    }
    const moggcord = typeof payload.moggcord === "string" && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(payload.moggcord) ? payload.moggcord : undefined;
    return { on, settings, missing: ids.filter(id => !known(id)).map(shortId), moggcord };
}
