/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * What AutoReply and AutoResponder share so that they only answer people, once per cooldown at most, and can't keep
 * answering another auto-replier (or each other) in a loop.
 */

import { currentUserId } from "../common";
import { api, getChannel, localSnowflake, snowflakeTime } from "../hooks";

/** Older messages aren't answered: Discord can bring in a backlog of them after reconnecting */
const FRESH_MS = 2 * 60_000;

/** The nonces of the replies either plugin sent, to tell them apart from the messages you write */
const automatic = new Set<string>();

/** A message someone wrote to you in a one-to-one DM just now; not one of yours, a bot's, a webhook's or Discord's */
export function isDirectMessage(message: any): boolean {
    const author = message?.author;
    if (!author?.id || author.id === currentUserId() || author.bot || author.system || message.webhook_id) return false;
    // 0 is a message and 19 a reply; calls, pins and the like arrive as messages too
    if (message.type !== 0 && message.type !== 19) return false;
    if (!message.id || Date.now() - snowflakeTime(message.id) > FRESH_MS) return false;
    return (getChannel(message.channel_id)?.type ?? message.channel_type) === 1;
}

// Snowflakes are too big for numbers, but a longer one is a later one, and among those as long the order is the text's
const isNewer = (id: string, than: string) => id.length !== than.length ? id.length > than.length : id > than;

/** Counts the automatic replies: per person for the cooldown, and per chat since you last wrote in it yourself */
export function replyGuard(maxInARow: number) {
    const lastSent = new Map<string, number>();
    const inARow = new Map<string, number>();
    const newest = new Map<string, string>();
    const timers = new Set<ReturnType<typeof setTimeout>>();
    let stopped = false;
    return {
        /** False for a message that was already handled: Discord can deliver one twice */
        firstTime(message: any) {
            const last = newest.get(message.channel_id);
            if (last && !isNewer(message.id, last)) return false;
            newest.set(message.channel_id, message.id);
            return true;
        },
        /** How many ms until this person can get another automatic reply */
        cooldownLeft: (userId: string, cooldownMs: number) => Math.max(0, (lastSent.get(userId) ?? -Infinity) + cooldownMs - Date.now()),
        /** Whether the chat had all the automatic replies it gets until you write there again */
        exhausted: (channelId: string) => (inARow.get(channelId) ?? 0) >= maxInARow,
        /** True for a message you wrote yourself, which starts the chat's count again; the automatic ones don't */
        seen(message: any) {
            if (!message?.author?.id || message.author.id !== currentUserId() || automatic.has(message.nonce)) return false;
            inARow.delete(message.channel_id);
            return true;
        },
        /** Runs `fn` in `ms` unless the plugin stopped by then; returns what cancels it */
        later(ms: number, fn: () => void) {
            const timer = setTimeout(() => {
                timers.delete(timer);
                if (!stopped) fn();
            }, ms);
            timers.add(timer);
            return () => {
                clearTimeout(timer);
                timers.delete(timer);
            };
        },
        async send(channelId: string, userId: string, body: Record<string, unknown>) {
            if (stopped) return;
            const nonce = localSnowflake();
            automatic.add(nonce);
            // Counted before it goes out, so a failing request isn't retried for every message
            lastSent.set(userId, Date.now());
            inARow.set(channelId, (inARow.get(channelId) ?? 0) + 1);
            await api("post", `/channels/${channelId}/messages`, { ...body, nonce });
        },
        stop() {
            stopped = true;
            timers.forEach(timer => clearTimeout(timer));
        },
    };
}
