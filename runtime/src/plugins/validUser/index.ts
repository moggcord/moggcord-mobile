/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Mentions of people Discord hasn't loaded, such as those in bots' messages, show as @unknown-user. Moggcord PC's
 * ValidUser loads them when the mention is hovered; a phone can't hover, so they're loaded when their message is
 * drawn, one at a time, and the message is drawn again with their names.
 */

import { tx } from "@core/i18n";

import { definePlugin } from "../api";
import { dispatchSoon } from "../common";
import { api, getUser, onMessageRow, redrawMessage } from "../hooks";
import { sleep } from "../shared/tools";

const MENTION = /<@!?(\d{17,20})>/g;
/** The wait after each request, as on PC, so Discord doesn't limit them */
const PACE = 300;
/** How many people wait to be loaded, the latest drawn first; those dropped are asked for when drawn again */
const MAX_WAITING = 20;

/** The people a message mentions, in its text and in its embeds, where mentions are drawn too */
export function mentionedIds(message: any): string[] {
    const texts = [message.content, ...(message.embeds ?? []).flatMap((e: any) => [
        e?.rawDescription ?? e?.description,
        ...(e?.fields ?? []).map((f: any) => f?.rawValue ?? f?.value)
    ])];
    const ids = new Set<string>();
    for (const text of texts) {
        if (typeof text !== "string" || !text.includes("<@")) continue;
        for (let m = MENTION.exec(text); m; m = MENTION.exec(text)) ids.add(m[1]);
    }
    return [...ids];
}

export default definePlugin({
    id: "moggcord.valid-user",
    name: "ValidUser",
    description: tx("Fix mentions for unknown users showing up as '@unknown-user'"),
    icon: "AtIcon",
    tags: ["Chat", "Utility"],
    start({ cleanup }) {
        let running = true;
        let busy = false;
        const queue: string[] = [];
        // User ID → the messages mentioning them (message ID → channel ID), to draw again once they're loaded
        const waiting = new Map<string, Map<string, string>>();
        // Each person is asked for once: Discord knows them from then on, or has no such account. Even if its store
        // didn't take them, their messages wouldn't keep asking.
        const asked = new Set<string>();

        const settle = (id: string) => {
            for (const [messageId, channelId] of waiting.get(id) ?? []) redrawMessage(channelId, messageId);
            waiting.delete(id);
        };

        async function work() {
            if (busy) return;
            busy = true;
            try {
                while (running && queue.length) {
                    const id = queue.pop()!;
                    try {
                        const user = await api("get", `/users/${id}`);
                        if (!running) return;
                        asked.add(id);
                        if (user?.id === id) dispatchSoon({ type: "USER_UPDATE", user });
                        settle(id);
                    } catch (e: any) {
                        if (!running) return;
                        if (e?.status === 429) {
                            queue.push(id);
                            await sleep((e.body?.retry_after ?? 1) * 1000);
                            continue;
                        }
                        // Discord has no such account to show; anything else, like being offline, is tried again the
                        // next time the message is drawn
                        if (e?.status >= 400 && e?.status < 500) asked.add(id);
                        waiting.delete(id);
                    }
                    await sleep(PACE);
                }
            } finally {
                busy = false;
            }
        }

        cleanup(
            () => {
                running = false;
                queue.length = 0;
                waiting.clear();
                asked.clear();
            },
            onMessageRow("valid-user", (_row, message) => {
                let added = false;
                for (const id of mentionedIds(message)) {
                    if (asked.has(id) || getUser(id)) continue;
                    let rows = waiting.get(id);
                    if (!rows) {
                        waiting.set(id, rows = new Map());
                        queue.push(id);
                        if (queue.length > MAX_WAITING) waiting.delete(queue.shift()!);
                        added = true;
                    }
                    rows.set(message.id, message.channel_id);
                }
                if (added) void work();
            }),
        );
    },
});
