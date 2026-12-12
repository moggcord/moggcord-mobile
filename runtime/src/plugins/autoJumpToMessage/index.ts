/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Moggcord PC jumps when Discord shows a desktop notification, which the phone doesn't have. Here the messages that
 * notify with Discord's default settings open their chat: DMs, and mentions of you, your roles or everyone.
 */

import { tx } from "@core/i18n";
import { AppState } from "react-native";

import { definePlugin } from "../api";
import { currentUserId, getStore, subscribe } from "../common";
import { currentChannelId, getChannel, jumpTo } from "../hooks";

// Sent with @silent
const SUPPRESS_NOTIFICATIONS = 1 << 12;

/**
 * Whether a message notifies you. Discord doesn't for your own messages, blocked people's, @silent ones, message
 * requests and muted chats, nor while you're on Do Not Disturb.
 */
export function notifies(message: any): boolean {
    const me = currentUserId();
    const author = message?.author?.id;
    if (!me || !author || author === me || (message.flags ?? 0) & SUPPRESS_NOTIFICATIONS) return false;
    const channel = getChannel(message.channel_id);
    if (!channel || getStore("RelationshipStore")?.isBlocked?.(author) || getStore("PresenceStore")?.getStatus?.(me) === "dnd") return false;
    const settings = getStore("UserGuildSettingsStore");
    if (settings?.isGuildOrCategoryOrChannelMuted?.(channel.guild_id, channel.id)) return false;
    if (!channel.guild_id) return !getStore("MessageRequestStore")?.isMessageRequest?.(channel.id);

    const you = (message.mentions ?? []).some((user: any) => (user?.id ?? user) === me);
    const everyone = !!message.mention_everyone && !settings?.isSuppressEveryoneEnabled?.(channel.guild_id);
    const roles: string[] = getStore("GuildMemberStore")?.getMember?.(channel.guild_id, me)?.roles ?? [];
    const yourRoles = !settings?.isSuppressRolesEnabled?.(channel.guild_id) && (message.mention_roles ?? []).some((id: string) => roles.includes(id));
    return you || everyone || yourRoles;
}

export default definePlugin({
    id: "moggcord.auto-jump-to-message",
    name: "AutoJumpToMessage",
    description: tx("Automatically opens the channel from new messages."),
    icon: "ArrowAngleLeftUpIcon",
    tags: ["Chat", "Utility"],
    settings: {
        onlyWhenUnfocused: {
            type: "boolean",
            label: tx("Only in the background"),
            description: tx("Only automatically jump to messages when Discord's window is unfocused."),
            default: true,
        },
    },
    start({ store, cleanup }) {
        cleanup(subscribe("MESSAGE_CREATE", ({ message, optimistic }) => {
            if (optimistic || !message?.id || message.channel_id === currentChannelId()) return;
            // Discord's window on a phone: the app, which is unfocused when it's in the background or being switched away from
            if (store.onlyWhenUnfocused && AppState.currentState === "active") return;
            if (notifies(message)) jumpTo(message.channel_id, message.id);
        }));
    },
});
