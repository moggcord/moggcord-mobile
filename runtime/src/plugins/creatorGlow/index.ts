/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Moggcord PC gives Moggcord Creator badge holders a golden, glowing name. The phone's chat draws a name in a single
 * color and can't make it glow, so here their name is golden in chat.
 */

import { tx } from "@core/i18n";

import { definePlugin } from "../api";
import { onMessageRow, redrawChannel, RowOrder } from "../hooks";
import { remoteJson } from "../remote";
import { setNameColor } from "../shared/rows";

export const CREATOR_GOLD = "#ffcb05";

/** Moggcord's badge list, the same one Moggcord PC reads */
const BADGES_URL = "https://api.ninifxe.de/api/data";

// The creator badge's IDs on PC; a badge named for a creator or an owner counts too
const CREATOR_BADGE_IDS = new Set(["creator_of_moggcord", "owner", "owner_moggcord"]);

type BadgeEntry = string | { badgeId?: string; id?: string; tooltip?: string; } | null;

/** The people with Moggcord's creator badge, from its badge list */
export function creatorsIn(data: any): Set<string> {
    const definitions = data?.badges ?? {};
    const isCreatorBadge = (entry: BadgeEntry) => {
        const id = typeof entry === "string" ? entry : entry?.badgeId ?? entry?.id;
        if (typeof id !== "string" || !id) return false;
        const tooltip = (typeof entry === "object" ? entry?.tooltip : undefined) ?? definitions[id]?.tooltip ?? id;
        return CREATOR_BADGE_IDS.has(id) || /creator|owner/i.test(String(tooltip));
    };
    const creators = new Set<string>();
    for (const [userId, entries] of Object.entries(data?.users ?? {})) {
        if (Array.isArray(entries) && entries.some(isCreatorBadge)) creators.add(userId);
    }
    return creators;
}

export default definePlugin({
    id: "moggcord.creator-glow",
    name: "CreatorGlow",
    description: tx("Golden names in chat for Moggcord Creator badge holders"),
    icon: "SparklesIcon",
    tags: ["Appearance"],
    start({ cleanup, logger }) {
        // Loaded the first time a message is drawn, and refreshed every few hours
        const creators = remoteJson(BADGES_URL, {
            parse: creatorsIn,
            onError: e => logger.warn("Couldn't load Moggcord's badges", e),
        });
        cleanup(
            creators.clear,
            creators.onLoad(redrawChannel),
            // After every other name color, even one chosen for someone: on PC a creator's gold wins over them all
            onMessageRow("creator-glow", (row, message) => {
                if (creators.get()?.has(message.author?.id)) setNameColor(row, CREATOR_GOLD);
            }, RowOrder.OVERRIDE + 1),
        );
    },
});
