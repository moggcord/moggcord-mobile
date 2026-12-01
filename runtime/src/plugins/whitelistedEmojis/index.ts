/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { t, tx } from "@core/i18n";
import { findAssetId } from "@lib/api/assets";
import { showToast } from "@lib/ui/toasts";

import { definePlugin } from "../api";
import { currentUserId, getStore } from "../common";
import { onIncomingMessage } from "../hooks";
import { addGuildAction } from "../sheetActions";

const ids = (text: string) => new Set(text.split(/[\s,]+/).filter(Boolean));

const serverEmojis = (guildId: string): any[] => getStore("EmojiStore")?.getGuildEmoji?.(guildId) ?? [];

export default definePlugin({
    id: "moggcord.whitelisted-emojis",
    name: "WhitelistedEmojis",
    description: tx("Adds the ability to disable all message emojis except for a whitelisted set."),
    icon: "ReactionIcon",
    tags: ["Emotes", "Chat"],
    settings: {
        whitelist: { type: "string", label: tx("Allowed emojis"), description: tx("Names or IDs of the custom emojis still shown, separated by commas"), default: "" },
    },
    start({ store, cleanup }) {
        /** Whether an emoji is let through, by its ID or by its name, the way the filter below checks */
        const isAllowed = (emoji: any, list = ids((store.whitelist ?? "").toLowerCase())) => list.has(emoji.id) || list.has(String(emoji.name).toLowerCase());
        const toast = (text: string) => showToast(text, findAssetId("ReactionIcon"));

        cleanup(
            onIncomingMessage("whitelisted-emojis", message => {
                const content: string = message.content ?? "";
                // Your own messages keep their emojis, which is what editing them starts from
                if (!content.includes("<") || message.author?.id === currentUserId()) return;
                const allowed = ids(store.whitelist.toLowerCase());
                const replaced = content.replace(/<a?:(\w+):(\d+)>/g, (m, name: string, id: string) => allowed.has(name.toLowerCase()) || allowed.has(id) ? m : `:${name}:`);
                return replaced !== content ? { ...message, content: replaced } : undefined;
            }),
            // Like Moggcord PC's Add All Guild Emojis in the server menu
            addGuildAction({
                key: "whitelisted-emojis-add",
                icon: "ReactionIcon",
                label: () => t("Allow All Server Emojis"),
                visible: guild => serverEmojis(guild.id).some(emoji => !isAllowed(emoji)),
                onPress: guild => {
                    const list = ids(store.whitelist ?? "");
                    const added = serverEmojis(guild.id).filter(emoji => !isAllowed(emoji));
                    for (const emoji of added) list.add(emoji.id);
                    store.whitelist = [...list].join(", ");
                    toast(t("Allowed {count} emojis of {server}", { count: added.length, server: guild.name }));
                },
            }),
            // And Remove All Guild Emojis
            addGuildAction({
                key: "whitelisted-emojis-remove",
                icon: "ReactionIcon",
                label: () => t("Remove All Server Emojis"),
                visible: guild => serverEmojis(guild.id).some(emoji => isAllowed(emoji)),
                onPress: guild => {
                    const emojis = serverEmojis(guild.id);
                    const theirs = new Set(emojis.flatMap(emoji => [emoji.id, String(emoji.name).toLowerCase()]));
                    const kept = [...ids(store.whitelist ?? "")].filter(entry => !theirs.has(entry.toLowerCase()));
                    store.whitelist = kept.join(", ");
                    toast(t("Removed the emojis of {server} from the allowed ones", { server: guild.name }));
                },
            }),
        );
    },
});
