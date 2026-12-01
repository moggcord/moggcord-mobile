/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { t, tx } from "@core/i18n";
import { findAssetId } from "@lib/api/assets";
import { showToast } from "@lib/ui/toasts";

import { definePlugin } from "../api";
import { displayName } from "../hooks";
import { addGuildAction } from "../sheetActions";
import { addUserAction } from "../userActions";
import { showText } from "../ui/dialogs";

/** The ReviewDB reviews of a user or a server, which it keeps under the same kind of ID */
async function showReviews(id: string, name: string, none: string) {
    try {
        const data = await fetch(`https://manti.vendicated.dev/api/reviewdb/users/${id}/reviews?flags=0&offset=0`).then(r => r.json());
        const reviews: any[] = (data?.reviews ?? []).filter((r: any) => r?.comment && r.type !== 3);
        showText(t("Reviews of {user}", { user: name }), reviews.length
            ? reviews.slice(0, 50).map(r => `${r.sender?.username ?? "?"} · ${new Date(r.timestamp * 1000).toLocaleDateString()}\n${r.comment}`).join("\n\n")
            : none);
    } catch {
        showToast(t("Couldn't reach ReviewDB"), findAssetId("CircleXIcon-primary"));
    }
}

export default definePlugin({
    id: "moggcord.review-db",
    name: "ReviewDB",
    description: tx("Read the ReviewDB reviews of a user from profiles and message menus"),
    icon: "StarIcon",
    tags: ["Friends", "Utility"],
    start({ cleanup }) {
        cleanup(
            addUserAction({
                key: "review-db",
                icon: "StarIcon",
                label: () => t("View Reviews"),
                visible: user => !!user?.id && !user.bot,
                onPress: user => showReviews(user.id, displayName(user), t("Nobody has reviewed this user yet.")),
            }),
            // Like Moggcord PC's View Reviews in the server menu
            addGuildAction({
                key: "review-db",
                icon: "StarIcon",
                label: () => t("View Reviews"),
                onPress: guild => showReviews(guild.id, guild.name, t("Nobody has reviewed this server yet.")),
            }),
        );
    },
});
