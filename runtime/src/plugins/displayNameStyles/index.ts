/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Discord's display name styles give a name a Nitro font, effect and colors. The phone's native chat rows take the font
 * as displayNameStyles: { fontId } but draw a single name color, and Discord leaves the font out where it doesn't find
 * the style, like for Moggcord profiles. This gives a name its style's font, where that Discord's chat knows fonts, and
 * its color where no role color is drawn, like Moggcord PC does.
 */

import { tx } from "@core/i18n";

import { definePlugin } from "../api";
import { getStore } from "../common";
import { getChannel, getUser, onMessageRow, RowOrder } from "../hooks";
import { setNameColor } from "../shared/rows";

interface NameStyles {
    fontId?: number;
    effectId?: number;
    colors?: unknown;
}

/** The first color of a display name style, as #rrggbb */
export function styleColor(styles: NameStyles | null | undefined): string | undefined {
    const color = Array.isArray(styles?.colors) ? styles.colors[0] : undefined;
    if (typeof color === "number") {
        return Number.isInteger(color) && color >= 0 && color <= 0xffffff ? "#" + color.toString(16).padStart(6, "0") : undefined;
    }
    if (typeof color === "string" && /^#?[0-9a-f]{6}$/i.test(color)) return "#" + color.replace("#", "").toLowerCase();
}

/** A style as Discord's records name it, or as its API does */
const stylesIn = (value: any): NameStyles | undefined => value?.displayNameStyles ?? value?.display_name_styles ?? undefined;

/**
 * The style of a message's author, wherever Discord has it: the server profile, the user as Discord shows them elsewhere
 * (with CustomProfile's style), the message, the row Discord builds for the chat or the profile. The first with a color.
 */
function stylesOf(row: any, message: any, guildId: string | undefined): NameStyles | undefined {
    const id = message.author?.id;
    const member = guildId ? getStore("GuildMemberStore")?.getMember?.(guildId, id) : undefined;
    for (const source of [member, getUser(id), message.author, row, getStore("UserProfileStore")?.getUserProfile?.(id)]) {
        const styles = stylesIn(source);
        if (styleColor(styles)) return styles;
    }
    // Rows have named it differently between Discord versions
    for (const key of Object.keys(row)) if (/namestyle/i.test(key) && styleColor(row[key])) return row[key];
}

/** The font of the author's style, from the same places as its color */
function fontOf(row: any, message: any, guildId: string | undefined): number | undefined {
    const id = message.author?.id;
    const member = guildId ? getStore("GuildMemberStore")?.getMember?.(guildId, id) : undefined;
    for (const source of [member, getUser(id), message.author, getStore("UserProfileStore")?.getUserProfile?.(id)]) {
        const fontId = stylesIn(source)?.fontId;
        if (Number.isInteger(fontId) && fontId! >= 0 && fontId! <= 1000000) return fontId;
    }
}

/** Whether a server draws the author's name in a role color, which wins over a style like on Discord */
function roleColored(row: any, guildId: string, id: string): boolean {
    const member = getStore("GuildMemberStore")?.getMember?.(guildId, id);
    if (member) return Boolean(member.colorString || member.colorStrings?.primaryColor);
    return Boolean(row.colorString || row.roleColor);
}

export default definePlugin({
    id: "moggcord.display-name-styles",
    name: "DisplayNameStyles",
    description: tx("Shows the color of Discord's display name styles in chat, where no role color is shown"),
    icon: "PaintPaletteIcon",
    tags: ["Appearance", "Chat"],
    enabledByDefault: true,
    settings: {
        inServers: {
            type: "boolean",
            label: tx("In servers too"),
            description: tx("Also for people without a role color in servers, not only in DMs"),
            default: true,
        },
    },
    start({ store, cleanup }) {
        // Only once a row from Discord has had displayNameStyles is the font given: an older Discord for Android would
        // fail to draw the whole chat on a field it doesn't know
        let chatHasFonts = false;
        // Before the plugins that pick a name color, like IrcColors, so theirs is the one shown
        cleanup(onMessageRow("display-name-styles", (row, message) => {
            const id = message.author?.id;
            if (!id) return;
            const guildId = getChannel(message.channel_id)?.guild_id;
            if ("displayNameStyles" in row) chatHasFonts = true;
            if (chatHasFonts && !Number.isInteger(row.displayNameStyles?.fontId)) {
                // Discord's own shape: it gives Android's chat the font alone, and a field it doesn't know could break it
                const fontId = fontOf(row, message, guildId);
                if (fontId !== undefined) row.displayNameStyles = { fontId };
            }
            // DMs have no role colors, so a color or style the row already has there doesn't stop this one: Discord's
            // chat on Android had them and still drew the name white
            if (guildId && (!store.inServers || roleColored(row, guildId, id))) return;
            const color = styleColor(stylesOf(row, message, guildId));
            if (color) setNameColor(row, color);
        }, RowOrder.ADJUST));
    },
});
