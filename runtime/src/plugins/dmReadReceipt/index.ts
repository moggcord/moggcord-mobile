/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Moggcord PC's DmReadReceipt: your messages in a DM say "Seen" once the other person has answered after them, or
 * while they're typing. The phone's chat is native, so it's said after the message's time.
 */

import { t, tx } from "@core/i18n";

import { definePlugin } from "../api";
import { currentUserId, getStore, subscribe } from "../common";
import { appendToTimestamp, currentChannelId, getChannel, loadedMessages, onMessageRow, redrawMessage } from "../hooks";
import { timeOf } from "../shared/rows";

const DM = 1;

/** The person a DM is with; nobody for servers and group DMs */
function recipientOf(channelId: string): string | undefined {
    const channel = getChannel(channelId);
    return channel?.type === DM ? channel.recipients?.[0] ?? channel.getRecipientId?.() : undefined;
}

/** Whether the other person has seen a message of yours: they're typing, or the chat's last message is theirs and newer */
export function seenStatus(message: any): "typing" | "seen" | null {
    const recipient = recipientOf(message.channel_id);
    if (!recipient) return null;
    if (getStore("TypingStore")?.isTyping?.(message.channel_id, recipient)) return "typing";
    const messages = loadedMessages(message.channel_id);
    const last = messages[messages.length - 1];
    return last?.author?.id === recipient && timeOf(last) > timeOf(message) ? "seen" : null;
}

export default definePlugin({
    id: "moggcord.dm-read-receipt",
    name: "DmReadReceipt",
    description: tx("Shows a Seen indicator on your messages in DMs when the other person has read them."),
    icon: "EyeIcon",
    tags: ["Chat", "Utility"],
    start({ cleanup }) {
        // Your messages in the open DM change together: when they start or stop typing, and when the last message changes
        const redraw = (payload: any) => {
            const channelId: string | undefined = payload.channelId ?? payload.message?.channel_id;
            if (!channelId || channelId !== currentChannelId()) return;
            const recipient = recipientOf(channelId);
            if (!recipient || (payload.type?.startsWith("TYPING") && payload.userId !== recipient)) return;
            const me = currentUserId();
            for (const message of loadedMessages(channelId).slice(-50)) {
                if (message.author?.id === me) redrawMessage(channelId, message.id);
            }
        };
        cleanup(
            onMessageRow("dm-read-receipt", (row, message) => {
                if (message.author?.id !== currentUserId()) return;
                const status = seenStatus(message);
                if (status) appendToTimestamp(row, ` · ${status === "typing" ? t("Seen · typing...") : t("Seen ✓")}`);
            }),
            ...["TYPING_START", "TYPING_STOP", "MESSAGE_CREATE", "MESSAGE_DELETE"].map(type => subscribe(type, redraw)),
        );
    },
});
