/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { t, tx } from "@core/i18n";
import { findAssetId } from "@lib/api/assets";
import { showToast } from "@lib/ui/toasts";

import { definePlugin } from "../api";
import { currentUserId } from "../common";
import { api, botMessage, command, displayName, getUser, jumpTo, loadedMessages } from "../hooks";
import { addChannelAction } from "../sheetActions";

// Categories, directories, forums and media channels have no messages of their own
const NO_MESSAGES = new Set([4, 14, 15, 16]);

/** Jumps to someone's last message in a channel: a loaded one, or the newest the search finds */
async function jumpToLastFrom(userId: string, channel: { id: string; guild_id?: string | null; }, say: (text: string) => void) {
    const channelId = channel.id;
    const loaded = [...loadedMessages(channelId)].reverse().find(m => m.author?.id === userId);
    if (loaded) return void jumpTo(channelId, loaded.id);
    const guildId = channel.guild_id;
    const url = guildId
        ? `/guilds/${guildId}/messages/search?author_id=${userId}&channel_id=${channelId}`
        : `/channels/${channelId}/messages/search?author_id=${userId}`;
    const result = await api("get", url);
    const found = result?.messages?.[0]?.[0] ?? result?.messages?.[0];
    if (found?.id) jumpTo(channelId, found.id);
    else say(t("No messages from {user} here.", { user: displayName(getUser(userId) ?? { id: userId }) }));
}

export default definePlugin({
    id: "moggcord.last-active",
    name: "LastActive",
    description: tx("Jump to the last message of yourself or someone else in a chat with /lastactive"),
    icon: "ClockIcon",
    tags: ["Chat"],
    start({ cleanup }) {
        cleanup(
            command({
                name: "lastactive",
                description: tx("Jump to someone's last message here"),
                options: [{ name: "user", description: tx("Whose message (defaults to you)"), type: "user" }],
                run: ({ user }, ctx) => {
                    const userId = user ?? currentUserId();
                    return jumpToLastFrom(userId, ctx.channel, text => botMessage(ctx.channel.id, text));
                },
            }),
            // Like Moggcord PC's Your Last Message in the channel context menu
            addChannelAction({
                key: "last-active",
                icon: "ClockIcon",
                label: () => t("Your Last Message"),
                visible: channel => !NO_MESSAGES.has(channel.type) && !!currentUserId(),
                onPress: channel => jumpToLastFrom(currentUserId()!, channel, text => showToast(text, findAssetId("ClockIcon"))),
            }),
        );
    },
});
