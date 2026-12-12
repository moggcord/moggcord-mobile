/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Discord's display name styles give a name a Nitro font, effect and colors. Discord draws them on desktop and the
 * web, but the phone's native chat rows only draw a single name color, so the names there looked like anyone's. This
 * gives a name its style's color where no role color is drawn instead, like Moggcord PC does.
 */

import { tx } from "@core/i18n";

import { definePlugin } from "../api";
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
    if (typeof color !== "number" || !Number.isInteger(color) || color < 0 || color > 0xffffff) return;
    return "#" + color.toString(16).padStart(6, "0");
}

/** The style of a message's author: on the message, or on the user Discord knows */
function stylesOf(author: any): NameStyles | undefined {
    if (!author?.id) return;
    return author.displayNameStyles ?? author.display_name_styles ?? getUser(author.id)?.displayNameStyles ?? undefined;
}

/** A row whose name already has a role color, or a style Discord draws itself */
const colored = (row: any) => Boolean(row.colorString || row.roleColor)
    || Object.keys(row).some(key => /namestyle|fontid|effectid/i.test(key) && row[key] != null);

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
        // Before the plugins that pick a name color, like IrcColors, so theirs is the one shown
        cleanup(onMessageRow("display-name-styles", (row, message) => {
            if (colored(row)) return;
            if (!store.inServers && getChannel(message.channel_id)?.guild_id) return;
            const color = styleColor(stylesOf(message.author));
            if (color) setNameColor(row, color);
        }, RowOrder.ADJUST));
    },
});
