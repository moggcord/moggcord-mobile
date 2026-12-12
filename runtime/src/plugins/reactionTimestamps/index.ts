/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Moggcord PC's ReactionTimestamps: remembers when each reaction arrives, from Discord's reaction actions, while the
 * plugin runs. PC writes the time in the reaction popout; the phone's reaction sheet is Discord's own, so the times
 * are listed from the message's long-press sheet instead.
 */

import { t, tx } from "@core/i18n";
import formatDate from "@lib/utils/formatDate";

import { definePlugin } from "../api";
import { subscribe } from "../common";
import { addMessageAction, displayName, getUser } from "../hooks";
import { showText } from "../ui/dialogs";

// As many as PC keeps, the oldest forgotten first
const MAX_TIMESTAMPS = 2000;

interface ReactionEvent {
    optimistic?: boolean;
    channelId: string;
    messageId: string;
    userId: string;
    emoji: { id?: string | null; name?: string; };
}

const emojiKey = (emoji: ReactionEvent["emoji"]) => `${emoji?.name}:${emoji?.id ?? ""}`;
const messageKey = (channelId: string, messageId: string) => `${channelId}:${messageId}`;

export interface Reaction {
    userId: string;
    emoji: ReactionEvent["emoji"];
    at: number;
}

/** The reactions seen per message, in the order they came */
export function createTimestamps(max = MAX_TIMESTAMPS) {
    const byMessage = new Map<string, Map<string, Reaction>>();
    let size = 0;
    return {
        add(e: ReactionEvent, at = Date.now()) {
            if (e.optimistic || !e.channelId || !e.messageId || !e.userId || !e.emoji) return;
            const key = messageKey(e.channelId, e.messageId);
            let reactions = byMessage.get(key);
            if (!reactions) byMessage.set(key, reactions = new Map());
            const id = `${e.userId}:${emojiKey(e.emoji)}`;
            if (reactions.delete(id)) size--;
            reactions.set(id, { userId: e.userId, emoji: e.emoji, at });
            size++;
            while (size > max) {
                const [oldestKey, oldest] = byMessage.entries().next().value!;
                const first = oldest.keys().next().value;
                if (first !== undefined) {
                    oldest.delete(first);
                    size--;
                }
                if (!oldest.size) byMessage.delete(oldestKey);
            }
        },
        remove(e: ReactionEvent) {
            const reactions = byMessage.get(messageKey(e.channelId, e.messageId));
            if (reactions?.delete(`${e.userId}:${emojiKey(e.emoji)}`)) size--;
        },
        /** The message's reactions seen, oldest first; only those it still has */
        of(message: any): Reaction[] {
            const reactions = byMessage.get(messageKey(message.channel_id, message.id));
            if (!reactions) return [];
            const present = Array.isArray(message.reactions) ? new Set(message.reactions.map((r: any) => emojiKey(r.emoji))) : undefined;
            return [...reactions.values()].filter(r => !present || present.has(emojiKey(r.emoji))).sort((a, b) => a.at - b.at);
        },
        clear() {
            byMessage.clear();
            size = 0;
        },
        get size() {
            return size;
        },
    };
}

const emojiText = (emoji: Reaction["emoji"]) => emoji.id ? `:${emoji.name}:` : emoji.name ?? "?";

/** One line per reaction: the emoji, who, and when */
export function describe(reactions: Reaction[]): string {
    return reactions.map(r => {
        const user = getUser(r.userId);
        const name = user ? `${displayName(user)} (@${user.username ?? r.userId})` : r.userId;
        return `${emojiText(r.emoji)} ${t("{user} at {time}", { user: name, time: formatDate(r.at, { dateStyle: "medium", timeStyle: "medium" }) })}`;
    }).join("\n");
}

export default definePlugin({
    id: "moggcord.reaction-timestamps",
    name: "ReactionTimestamps",
    description: tx("Shows each reaction time in the reaction popout."),
    icon: "ClockIcon",
    tags: ["Chat"],
    start({ cleanup }) {
        const timestamps = createTimestamps();
        cleanup(
            () => timestamps.clear(),
            subscribe("MESSAGE_REACTION_ADD", (e: ReactionEvent) => timestamps.add(e)),
            subscribe("MESSAGE_REACTION_REMOVE", (e: ReactionEvent) => timestamps.remove(e)),
            addMessageAction({
                key: "reaction-timestamps",
                icon: "ClockIcon",
                label: () => t("Reaction Times"),
                visible: message => timestamps.of(message).length > 0,
                onPress: message => showText(t("Reaction Times"), describe(timestamps.of(message))),
            }),
        );
    },
});
