/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Moggcord PC's NoServerEmojis. PC drops server emojis inside EmojiStore's searchWithoutFetchingLatest, the search the
 * emoji autocomplete asks; the phone shares that store, so the same search's results are filtered after it.
 */

import { tx } from "@core/i18n";
import { after } from "@lib/api/patcher";

import { definePlugin } from "../api";
import { getStore } from "../common";

// Discord's emoji types: 0 is a Unicode emoji, 1 a server's own
const GUILD_EMOJI = 1;

const guildOf = (channel: any): string | null => channel == null ? null : channel.getGuildId?.() ?? channel.guild_id ?? null;

/** Whether the autocomplete leaves the emoji out, as PC's shouldSkip decides */
export function shouldSkip(shownEmojis: string, channel: any, emoji: any): boolean {
    if (emoji?.type !== GUILD_EMOJI) return false;
    if (shownEmojis === "onlyUnicode") return true;
    if (shownEmojis === "currentServer") return emoji.guildId !== guildOf(channel);
    return false;
}

/** The search's locked and unlocked results without the skipped emojis */
export function filterResults(results: any, shownEmojis: string, channel: any) {
    if (shownEmojis === "all" || !results || typeof results !== "object") return results;
    const keep = (list: unknown) => Array.isArray(list) ? list.filter(emoji => !shouldSkip(shownEmojis, channel, emoji)) : list;
    return { ...results, unlocked: keep(results.unlocked), locked: keep(results.locked) };
}

export default definePlugin({
    id: "moggcord.no-server-emojis",
    name: "NoServerEmojis",
    description: tx("Do not show server emojis in the autocomplete menu."),
    icon: "ReactionIcon",
    tags: ["Emotes", "Servers"],
    settings: {
        shownEmojis: {
            type: "select",
            label: tx("Shown emojis"),
            description: tx("The types of emojis to show in the autocomplete menu."),
            default: "onlyUnicode",
            options: [
                { label: tx("Only unicode emojis"), value: "onlyUnicode" },
                { label: tx("Unicode emojis and server emojis from current server"), value: "currentServer" },
                { label: tx("Unicode emojis and all server emojis (Discord default)"), value: "all" },
            ],
        },
    },
    start({ store, cleanup }) {
        const emojis = getStore("EmojiStore");
        if (typeof emojis?.searchWithoutFetchingLatest !== "function") throw new Error("Discord's emoji search wasn't found");
        cleanup(after("searchWithoutFetchingLatest", emojis, ([options], results) => filterResults(results, store.shownEmojis, options?.channel)));
    },
});
