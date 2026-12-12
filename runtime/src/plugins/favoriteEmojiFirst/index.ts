/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Moggcord PC's FavoriteEmojiFirst. The emoji autocomplete asks EmojiStore's searchWithoutFetchingLatest, a store the
 * phone shares with PC: its results are reordered after it, your favorites and aliases first.
 *
 * Aliases are names of your own for an emoji: `:alias:` in a message you send becomes the emoji, and typing it finds
 * the emoji in the autocomplete. PC sets them from an emoji's right-click menu; here from a message's long-press
 * sheet, and they're listed, one per line, in the plugin's settings.
 */

import { t, tx } from "@core/i18n";
import { findAssetId } from "@lib/api/assets";
import { after } from "@lib/api/patcher";
import { showToast } from "@lib/ui/toasts";

import { definePlugin } from "../api";
import { getStore } from "../common";
import { addMessageAction, onSend, outsideCode } from "../hooks";
import { pickOne } from "../shared/actions";
import { prompt } from "../ui/dialogs";

export interface EmojiRef {
    kind: "custom" | "unicode";
    id?: string;
    name: string;
    animated?: boolean;
    /** The emoji itself, for Unicode ones */
    surrogates?: string;
}

const ALIAS = /^[a-z0-9_]{2,32}$/;
const CUSTOM = /<(a?):(\w+):(\d+)>/g;

// Hermes may not know every Unicode property: without it, the emoji blocks themselves
const UNICODE = (() => {
    try {
        return new RegExp("\\p{Extended_Pictographic}(?:\\p{Emoji_Modifier}|\\uFE0F|\\u200D\\p{Extended_Pictographic}\\p{Emoji_Modifier}?)*", "gu");
    } catch {
        return /(?:[☀-➿]|[\uD83C-\uD83E][\uDC00-\uDFFF])(?:️|‍(?:[☀-➿]|[\uD83C-\uD83E][\uDC00-\uDFFF]))*/g;
    }
})();

export const normalizeAlias = (input: string) => typeof input === "string" ? input.trim().replace(/^:+|:+$/g, "").toLowerCase() : "";

/** Why an alias can't be used, in PC's words, or null when it can */
export function aliasError(input: string): string | null {
    const normalized = normalizeAlias(input);
    if (!normalized.length) return t("Alias is required.");
    if (!ALIAS.test(normalized)) return t("Alias must be 2-32 characters and only use lowercase letters, numbers, or underscores.");
    return null;
}

export const markup = (ref: EmojiRef) => ref.kind === "custom" ? `<${ref.animated ? "a" : ""}:${ref.name}:${ref.id}>` : ref.surrogates ?? ref.name;
export const shown = (ref: EmojiRef) => ref.kind === "custom" ? `:${ref.name}:` : ref.surrogates ?? ref.name;
export const identity = (ref: EmojiRef) => ref.kind === "custom" ? `custom:${ref.id}` : `unicode:${ref.surrogates ?? ref.name}`;

/** An emoji written as Discord writes it, or a Unicode emoji */
export function parseEmoji(text: string): EmojiRef | undefined {
    const trimmed = text.trim();
    const custom = /^<(a?):(\w+):(\d+)>$/.exec(trimmed);
    if (custom) return { kind: "custom", id: custom[3], name: custom[2], animated: !!custom[1] };
    UNICODE.lastIndex = 0;
    const unicode = UNICODE.exec(trimmed);
    return unicode && unicode[0] === trimmed ? { kind: "unicode", name: trimmed, surrogates: trimmed } : undefined;
}

/** The aliases of the setting's lines, like "wave = 👋"; lines that aren't one are left out */
export function parseAliases(text: string): Record<string, EmojiRef> {
    const aliases: Record<string, EmojiRef> = {};
    for (const line of String(text ?? "").split("\n")) {
        const match = /^\s*:?([A-Za-z0-9_]{2,32}):?\s*=\s*(\S.*?)\s*$/.exec(line);
        const ref = match && parseEmoji(match[2]);
        if (ref) aliases[match[1].toLowerCase()] = ref;
    }
    return aliases;
}

export const writeAliases = (aliases: Record<string, EmojiRef>) => Object.entries(aliases).map(([alias, ref]) => `${alias} = ${markup(ref)}`).join("\n");

/** Each emoji in a message's text, once, custom ones first */
export function emojisIn(content: string): EmojiRef[] {
    const found = new Map<string, EmojiRef>();
    const text = String(content ?? "");
    for (const m of text.matchAll(CUSTOM)) {
        const ref: EmojiRef = { kind: "custom", id: m[3], name: m[2], animated: !!m[1] };
        found.set(identity(ref), ref);
    }
    UNICODE.lastIndex = 0;
    for (const m of text.replace(CUSTOM, " ").matchAll(UNICODE)) {
        const ref: EmojiRef = { kind: "unicode", name: m[0], surrogates: m[0] };
        found.set(identity(ref), ref);
    }
    return [...found.values()];
}

/** `:alias:` to its emoji, as PC does before a message is sent */
export const replaceAliases = (content: string, aliases: Record<string, EmojiRef>) =>
    outsideCode(content, text => text.replace(/:([a-z0-9_]{2,32}):/gi, (match, alias) => {
        const ref = aliases[alias.toLowerCase()];
        return ref ? markup(ref) : match;
    }));

const resultIdentity = (emoji: any) => {
    const id = emoji?.id ?? emoji?.emojiObject?.id;
    if (id) return `custom:${id}`;
    const surrogates = emoji?.surrogates ?? emoji?.emojiObject?.surrogates;
    return surrogates ? `unicode:${surrogates}` : `unicode-name:${String(emoji?.uniqueName ?? emoji?.name ?? "").toLowerCase()}`;
};

/**
 * PC's sortEmojis: an alias typed in full first, with your favorites, then aliases that start with what you typed,
 * then the rest; custom emojis an alias names that the search didn't find are added
 */
export function sortResults(results: any[], query: string, aliases: Record<string, EmojiRef>, isFavorite: (emoji: any) => boolean, findCustom: (id: string) => any): any[] {
    const priorities = new Map<string, number>();
    const refs = new Map<string, EmojiRef>();
    for (const [alias, ref] of Object.entries(aliases)) {
        if (!alias.startsWith(query)) continue;
        const priority = alias === query ? 2 : 1;
        const key = identity(ref);
        if (priority > (priorities.get(key) ?? 0)) {
            priorities.set(key, priority);
            refs.set(key, ref);
        }
    }

    const exact: any[] = [], prefix: any[] = [], rest: any[] = [];
    const seen = new Set<string>();
    for (const emoji of results) {
        const key = resultIdentity(emoji);
        if (seen.has(key)) continue;
        seen.add(key);
        const priority = priorities.get(key) ?? 0;
        let favorite = false;
        try {
            favorite = priority === 0 && !!isFavorite(emoji);
        } catch { }
        if (priority === 2 || favorite) exact.push(emoji);
        else if (priority === 1) prefix.push(emoji);
        else rest.push(emoji);
    }
    for (const [key, priority] of priorities) {
        const ref = refs.get(key);
        if (seen.has(key) || ref?.kind !== "custom" || !ref.id) continue;
        const emoji = findCustom(ref.id);
        if (!emoji) continue;
        seen.add(key);
        (priority === 2 ? exact : prefix).push(emoji);
    }
    return [...exact, ...prefix, ...rest];
}

const guildOf = (channel: any): string | null => channel == null ? null : channel.getGuildId?.() ?? channel.guild_id ?? null;

export default definePlugin({
    id: "moggcord.favorite-emoji-first",
    name: "FavoriteEmojiFirst",
    description: tx("Puts your favorite emoji first in the emoji autocomplete and also has emoji alias."),
    icon: "StarIcon",
    tags: ["Emotes", "Customisation"],
    settings: {
        aliases: {
            type: "string",
            label: tx("Emoji aliases"),
            description: tx("Manage your emoji aliases. One per line, like wave = 👋 or pog = <:pog:123456789012345678>"),
            default: "",
            placeholder: "wave = 👋",
            multiline: true,
        },
    },
    start({ store, cleanup }) {
        const emojis = getStore("EmojiStore");
        if (typeof emojis?.searchWithoutFetchingLatest !== "function") throw new Error("Discord's emoji search wasn't found");

        // Parsed again only when the setting's text changes
        let parsedFrom: string | undefined, parsed: Record<string, EmojiRef> = {};
        const aliases = () => {
            if (store.aliases !== parsedFrom) {
                parsedFrom = store.aliases;
                parsed = parseAliases(store.aliases);
            }
            return parsed;
        };
        const aliasOf = (ref: EmojiRef) => Object.entries(aliases()).find(([, r]) => identity(r) === identity(ref))?.[0];

        const setAlias = (ref: EmojiRef) => prompt({
            title: t("Set alias"),
            placeholder: "wave",
            initial: aliasOf(ref) ?? "",
            onSubmit(value) {
                const error = aliasError(value);
                if (error) throw new Error(error);
                const alias = normalizeAlias(value);
                const current = aliases();
                if (current[alias] && identity(current[alias]) !== identity(ref)) throw new Error(t("Duplicate alias"));
                const next = Object.fromEntries(Object.entries(current).filter(([, r]) => identity(r) !== identity(ref)));
                next[alias] = ref;
                store.aliases = writeAliases(next);
                showToast(t("Alias set for {emoji}.", { emoji: shown(ref) }), findAssetId("CheckmarkLargeIcon"));
            },
        });

        cleanup(
            after("searchWithoutFetchingLatest", emojis, ([options], results) => {
                const query = normalizeAlias(options?.query ?? "");
                if (!query || !Array.isArray(results?.unlocked) || !results.unlocked.length && !Object.keys(aliases()).length) return;
                const context = emojis.getDisambiguatedEmojiContext?.(guildOf(options?.channel));
                const sorted = sortResults(results.unlocked, query, aliases(),
                    emoji => context?.isFavoriteEmojiWithoutFetchingLatest?.(emoji),
                    id => emojis.getCustomEmojiById?.(id));
                return { ...results, unlocked: typeof options?.count === "number" ? sorted.slice(0, Math.max(options.count, results.unlocked.length)) : sorted };
            }),
            onSend("favorite-emoji-first", (content, { editing }) => {
                if (editing || !content.includes(":")) return;
                const all = aliases();
                if (!Object.keys(all).length) return;
                return replaceAliases(content, all);
            }),
            addMessageAction({
                key: "favorite-emoji-first-alias",
                icon: "PencilIcon",
                label: message => {
                    const found = emojisIn(message.content);
                    return found.length === 1 && aliasOf(found[0]) ? t("Edit alias") : t("Set alias");
                },
                visible: message => emojisIn(message.content).length > 0,
                onPress: message => pickOne(t("Set alias"), emojisIn(message.content), ref => {
                    const alias = aliasOf(ref);
                    return alias ? `${shown(ref)}  :${alias}:` : shown(ref);
                }, setAlias),
            }),
        );
    },
});
