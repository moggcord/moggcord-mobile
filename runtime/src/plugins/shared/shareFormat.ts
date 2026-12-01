/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * The format of community shares: a Custom Profile or a config that someone posts as a message of their own in the
 * Moggcord server, after confirming it. The JSON sits in a code block tagged moggcord-profile or moggcord-config, so
 * Moggcord on phones and PCs can find and read it, while everyone else sees plain text. Code blocks never ping anyone,
 * and the heading is cleaned of markdown and mentions.
 *
 *     🎨 **Custom Profile: Neon night**
 *     -# Long-press this message in Moggcord to preview and use it.
 *     ```moggcord-profile
 *     {"v":1,"look":{...}}
 *     ```
 */

export type ShareKind = "profile" | "config";

export const SHARE_TAGS: Record<ShareKind, string> = { profile: "moggcord-profile", config: "moggcord-config" };

/** The channels in the Moggcord server that shares go to, by preference */
export const SHARE_CHANNELS: Record<ShareKind, string[]> = { profile: ["profiles", "profile"], config: ["configs", "config"] };

/** Discord's limit for a message without Nitro */
export const MAX_MESSAGE_LENGTH = 2000;

/** Longest message read back, so a post from someone with Nitro still opens */
const MAX_READ_LENGTH = 8000;

const HEADINGS: Record<ShareKind, string> = { profile: "Custom Profile", config: "Moggcord config" };
const BLOCK = /```moggcord-(profile|config)\n([\s\S]{2,7000}?)\n?```/;
const TITLE = /\*\*(?:Custom Profile|Moggcord config): ([^*\n]{1,60})\*\*/;

/** A share's name without markdown, mentions or line breaks */
export function cleanTitle(title: unknown): string {
    if (typeof title !== "string") return "";
    return title.replace(/[`*_~|<>@#[\]\\:]/g, "").replace(/\s+/g, " ").trim().slice(0, 48);
}

/** The message that shares a profile or config */
export function formatShare(kind: ShareKind, title: string, payload: unknown): string {
    const name = cleanTitle(title) || (kind === "profile" ? "Untitled profile" : "Untitled config");
    // A backtick in the JSON would end the code block early. To a JSON reader, ` is the same character.
    const json = JSON.stringify(payload).replace(/`/g, "\\u0060");
    return `${kind === "profile" ? "🎨" : "🧩"} **${HEADINGS[kind]}: ${name}**\n`
        + "-# Long-press this message in Moggcord to preview and use it.\n"
        + "```" + SHARE_TAGS[kind] + "\n" + json + "\n```";
}

export interface ParsedShare {
    kind: ShareKind;
    title: string;
    payload: Record<string, unknown>;
}

/** The share in a message's text, or null when the message isn't one */
export function parseShare(content: unknown): ParsedShare | null {
    if (typeof content !== "string" || content.length > MAX_READ_LENGTH) return null;
    const match = BLOCK.exec(content);
    if (!match) return null;
    let payload: unknown;
    try {
        payload = JSON.parse(match[2]);
    } catch {
        return null;
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
    return { kind: match[1] as ShareKind, title: cleanTitle(TITLE.exec(content)?.[1] ?? ""), payload: payload as Record<string, unknown> };
}

// ---------------------------------------------------------------------------------------------------------------------
// Configs: which plugins are on, and their simple settings
// ---------------------------------------------------------------------------------------------------------------------

type Json = null | boolean | number | string | Json[] | { [key: string]: Json; };
export type Settings = Record<string, Json>;

export interface SharedConfig {
    v: 1;
    app: "mobile";
    /** Plugin IDs, without the "moggcord." most of them start with */
    on: string[];
    /** Simple settings of those plugins, by the same short IDs */
    settings?: Record<string, Settings>;
}

const PREFIX = "moggcord.";
export const shortId = (id: string) => id.startsWith(PREFIX) ? id.slice(PREFIX.length) : id;
export const fullId = (id: string) => id.includes(".") ? id : PREFIX + id;

/**
 * The settings a public post may carry: switches, numbers and short choices. Lists and maps (like ignored users or
 * per-user colors), long text, links and anything with a Discord ID stay on the phone. Keys that look private, like
 * API keys, never get here: the backup code leaves them out first.
 */
export function publicSettings(store: Settings): Settings {
    const out: Settings = {};
    for (const [key, value] of Object.entries(store)) {
        if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) out[key] = value;
        else if (typeof value === "string" && value.length <= 40 && !/\d{15,}/.test(value) && !/^[a-z][\w+.-]*:/i.test(value)) out[key] = value;
    }
    return out;
}

/**
 * The config to post, with settings only while the message still fits; `settingsLeftOut` says when they didn't.
 * `settingsOf` gives each plugin's settings without its secrets.
 */
export function buildSharedConfig(title: string, enabledIds: string[], settingsOf: (id: string) => Settings | undefined) {
    const on = enabledIds.map(shortId);
    const settings: Record<string, Settings> = {};
    for (const id of enabledIds) {
        const store = settingsOf(id);
        const shared = store && publicSettings(store);
        if (shared && Object.keys(shared).length) settings[shortId(id)] = shared;
    }
    const full: SharedConfig = Object.keys(settings).length ? { v: 1, app: "mobile", on, settings } : { v: 1, app: "mobile", on };
    if (formatShare("config", title, full).length <= MAX_MESSAGE_LENGTH) return { config: full, settingsLeftOut: false };
    return { config: { v: 1, app: "mobile", on } as SharedConfig, settingsLeftOut: full.settings !== undefined };
}

// Keys that could change an object's prototype are dropped below, and the settings kept are copied into new objects
const isPlainObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/**
 * A posted config, keeping only plugins this app has (`known`) and settings a post may carry; throws, with a message
 * to show, when it can't be used here
 */
export function readSharedConfig(payload: Record<string, unknown>, known: (id: string) => boolean): { on: string[]; settings: Record<string, Settings>; } {
    if (payload.app !== "mobile") throw new Error("This config is for Moggcord on PC, so it can't be imported on a phone.");
    if (payload.v !== 1 || !Array.isArray(payload.on)) throw new Error("This config is from a newer Moggcord. Update Moggcord, then try again.");
    const on = [...new Set(payload.on.filter((id): id is string => typeof id === "string" && /^[\w.-]{1,64}$/.test(id)).map(fullId))]
        .filter(known).slice(0, 400);
    const settings: Record<string, Settings> = {};
    if (isPlainObject(payload.settings)) {
        for (const [short, store] of Object.entries(payload.settings)) {
            const id = fullId(short);
            if (!on.includes(id) || !isPlainObject(store)) continue;
            const kept = publicSettings(Object.fromEntries(Object.entries(store)
                .filter(([key]) => /^[\w-]{1,64}$/.test(key) && key !== "__proto__" && key !== "constructor" && key !== "prototype")) as Settings);
            if (Object.keys(kept).length) settings[id] = kept;
        }
    }
    return { on, settings };
}
