/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { t, tx } from "@core/i18n";

import { definePlugin } from "../api";
import { addChatButton, subscribe } from "../common";
import { chatButtonSetting, ToggleButton } from "../shared/compose";
import { ids } from "../shared/filters";
import { pick } from "../shared/text";
import { isDirectMessage, replyGuard } from "./guard";

/** The automatic replies a chat gets until you write there yourself again */
const MAX_IN_A_ROW = 3;

export default definePlugin({
    id: "moggcord.auto-reply",
    name: "AutoReply",
    description: tx("Automatically replies to received messages. Button in the text bar (next to VoiceDictation)."),
    icon: "ArrowAngleLeftUpIcon",
    tags: ["Chat", "Utility"],
    settings: {
        active: { type: "boolean", label: tx("Active"), description: tx("Auto-reply active (toggle in the text bar)"), default: false },
        messages: {
            type: "string",
            label: tx("Messages"),
            description: tx("Reply messages separated by | — e.g.: Hi!|I'm away|Come back later"),
            default: "Hi! I'm currently away, I'll get back to you as soon as possible.",
            multiline: true,
        },
        replyToUsers: { type: "string", label: tx("Only reply to these users"), description: tx("User IDs to reply to (comma-separated). Empty = everyone."), default: "" },
        replyToChannels: { type: "string", label: tx("Only in these channels"), description: tx("Enabled channel IDs (comma-separated). Empty = all channels."), default: "" },
        replyMode: {
            type: "select",
            label: tx("Reply message selection mode"),
            default: "random",
            options: [
                { label: tx("Random message from list"), value: "random" },
                { label: tx("Sequential messages"), value: "sequential" },
                { label: tx("Always the first message"), value: "first" },
            ],
        },
        cooldown: { type: "number", label: tx("Cooldown between replies to the same user (seconds)"), default: 30, min: 10, max: 86400 },
        replyWithMention: { type: "boolean", label: tx("Mention the user in the automatic reply"), default: false },
        replyAsQuote: { type: "boolean", label: tx("Reply by quoting the original message (Discord reply)"), default: true },
        minDelayMs: { type: "number", label: tx("Minimum delay before reply (ms) — to appear natural"), default: 1000, min: 0, max: 60000 },
        maxDelayMs: { type: "number", label: tx("Maximum delay before reply (ms)"), default: 3000, min: 0, max: 60000 },
        button: chatButtonSetting,
    },
    start({ store, cleanup, logger }) {
        const guard = replyGuard(MAX_IN_A_ROW);
        // Chats a reply is on its way to; what arrives there meanwhile gets no reply of its own
        const pending = new Set<string>();
        let next = 0;
        const pickReply = () => {
            const replies = store.messages.split("|").map(m => m.trim()).filter(Boolean);
            if (!replies.length) return;
            if (store.replyMode === "first") return replies[0];
            if (store.replyMode === "sequential") return replies[next++ % replies.length];
            return pick(replies);
        };
        cleanup(
            guard.stop,
            subscribe("MESSAGE_CREATE", ({ message, optimistic }) => {
                guard.seen(message);
                // Replies to a message are left alone, as on PC: they're usually a conversation already
                if (optimistic || !store.active || !isDirectMessage(message) || message.message_reference || !message.content?.trim() || !guard.firstTime(message)) return;
                const userId: string = message.author.id, channelId: string = message.channel_id;
                const users = ids(store.replyToUsers), channels = ids(store.replyToChannels);
                if (users.size && !users.has(userId) || channels.size && !channels.has(channelId)) return;
                if (pending.has(channelId) || guard.exhausted(channelId) || guard.cooldownLeft(userId, store.cooldown * 1000)) return;
                const reply = pickReply();
                if (!reply) return;
                const body: Record<string, unknown> = { content: store.replyWithMention ? `<@${userId}> ${reply}` : reply, tts: false, flags: 0 };
                if (store.replyAsQuote) {
                    body.message_reference = { message_id: message.id, channel_id: channelId };
                    body.allowed_mentions = { parse: ["users", "roles"], replied_user: store.replyWithMention };
                }
                pending.add(channelId);
                const min = store.minDelayMs, max = Math.max(store.maxDelayMs, min);
                guard.later(min + Math.random() * (max - min), () => {
                    guard.send(channelId, userId, body)
                        .catch(e => logger.warn("Couldn't send an automatic reply", e))
                        .finally(() => pending.delete(channelId));
                });
            }),
            addChatButton({
                key: "auto-reply",
                side: () => store.button as "left" | "right" | "none",
                render: () => <ToggleButton store={store} field="active" icon="ArrowAngleLeftUpIcon" label="AutoReply" on={t("{name} is on", { name: "AutoReply" })} off={t("{plugin} is off", { plugin: "AutoReply" })} />,
            }),
        );
    },
});
