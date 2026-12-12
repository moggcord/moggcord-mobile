/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { t, tx } from "@core/i18n";

import { definePlugin } from "../api";
import { dispatchSoon } from "../common";
import { botMessage, command, getChannel, getUser, localSnowflake, receiveLocalMessage } from "../hooks";
import { rawUser } from "../shared/tools";

/** The author as Discord sends it, with the badges and avatar decoration the user has */
export function author(user: any) {
    const decoration = user.avatarDecorationData ?? user.avatar_decoration_data;
    return {
        ...rawUser(user),
        public_flags: user.publicFlags ?? user.public_flags ?? 0,
        premium_type: user.premiumType ?? user.premium_type ?? 0,
        avatar_decoration_data: decoration ? { asset: decoration.asset, sku_id: decoration.skuId ?? decoration.sku_id } : null,
    };
}

export default definePlugin({
    id: "moggcord.impersonate",
    name: "Impersonate",
    description: tx("Locally simulates a message sent by any user via the /impersonate command. Only visible to you."),
    icon: "UserIcon",
    tags: ["Fun"],
    start({ cleanup }) {
        const timers = new Set<ReturnType<typeof setTimeout>>();
        cleanup(
            command({
                name: "impersonate",
                description: tx("Impersonate a user."),
                options: [
                    { name: "user", description: tx("The user you wish to impersonate."), type: "user", required: true },
                    { name: "message", description: tx("The message you would like this user to say."), required: true },
                    { name: "channel", description: tx("Channel the impersonated message should be sent in."), type: "channel" },
                    { name: "delay", description: tx("Delay for the impersonated message to appear on your client (in seconds)."), type: "integer" },
                ],
                run: ({ user: userId, message, channel, delay }, ctx) => {
                    const user = getUser(userId);
                    if (!user) {
                        botMessage(ctx.channel.id, t("Couldn't find that user."));
                        return;
                    }
                    const channelId = channel ? String(channel) : ctx.channel.id;
                    // Given a delay, they're seen typing until the message comes, as on PC; an hour at most
                    if (delay != null) dispatchSoon({ type: "TYPING_START", channelId, userId: user.id });
                    const seconds = delay != null ? Math.min(Math.max(Number(delay) || 0, 0), 3600) : 0.5;
                    const timer = setTimeout(() => {
                        timers.delete(timer);
                        receiveLocalMessage(channelId, {
                            id: localSnowflake(),
                            channel_id: channelId,
                            guild_id: getChannel(channelId)?.guild_id,
                            author: author(user),
                            content: String(message),
                            timestamp: new Date().toISOString(),
                            edited_timestamp: null,
                            type: 0,
                            flags: 0,
                            tts: false,
                            mention_everyone: false,
                            mentions: [],
                            mention_roles: [],
                            attachments: [],
                            embeds: [],
                            components: [],
                            reactions: [],
                            pinned: false,
                            state: "SENT",
                        });
                    }, seconds * 1000);
                    timers.add(timer);
                },
            }),
            () => timers.forEach(timer => clearTimeout(timer)),
        );
    },
});
