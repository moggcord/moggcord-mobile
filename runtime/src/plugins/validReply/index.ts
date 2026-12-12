/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Replies whose message Discord didn't load say "Message could not be loaded". Moggcord PC's ValidReply loads that
 * message when the reply is hovered; a phone can't hover, so it's loaded when the reply is drawn. Discord's store of
 * replied-to messages hands it out from then on, and the reply is drawn again.
 */

import { tx } from "@core/i18n";
import { after } from "@lib/api/patcher";
import { findByProps } from "@metro";

import { definePlugin } from "../api";
import { getStore, subscribe } from "../common";
import { api, onMessageRow, redrawMessage } from "../hooks";
import { sleep } from "../shared/tools";

/** Discord's message type for a reply, and the reference type that is a reply rather than a forward */
const REPLY = 19;
const REFERENCE_DEFAULT = 0;
// What Discord's store knows of the message a reply quotes
const LOADED = 0, NOT_LOADED = 1, DELETED = 2;
/** The wait after each request, so Discord doesn't limit them */
const PACE = 300;
/** How many quoted messages wait to be loaded, the latest drawn first; those dropped are asked for when drawn again */
const MAX_WAITING = 20;

interface Quoted {
    channelId: string;
    /** The replies that quote it (message ID → channel ID), to draw again */
    replies: Map<string, string>;
    /** As Discord's store has it: the message, or that it was deleted */
    result?: { state: number; message?: any; };
}

export default definePlugin({
    id: "moggcord.valid-reply",
    name: "ValidReply",
    description: tx("Fixes \"Message could not be loaded\" in replies"),
    icon: "RetryIcon",
    tags: ["Chat", "Utility"],
    start({ cleanup }) {
        const references = getStore("ReferencedMessageStore");
        if (typeof references?.getMessageByReference !== "function") throw new Error("Discord's replies weren't found");
        const createMessageRecord = findByProps("createMessageRecord")?.createMessageRecord;
        if (typeof createMessageRecord !== "function") throw new Error("Discord's message records weren't found");

        let running = true;
        let busy = false;
        const queue: string[] = [];
        // Quoted message ID → what is known of it
        const quoted = new Map<string, Quoted>();
        // Messages Discord won't give, such as in channels you can't read, aren't asked for again
        const failed = new Set<string>();

        const settle = (id: string, result: Quoted["result"]) => {
            const entry = quoted.get(id);
            if (!entry) return;
            entry.result = result;
            for (const [replyId, channelId] of entry.replies) redrawMessage(channelId, replyId);
        };

        async function work() {
            if (busy) return;
            busy = true;
            try {
                while (running && queue.length) {
                    const id = queue.pop()!;
                    const entry = quoted.get(id);
                    if (!entry) continue;
                    try {
                        const messages = await api("get", `/channels/${entry.channelId}/messages?limit=1&around=${id}`);
                        if (!running) return;
                        const found = Array.isArray(messages) ? messages[0] : undefined;
                        // Discord answers with the nearest message when the one asked for is gone
                        settle(id, found?.id === id ? { state: LOADED, message: createMessageRecord(found) } : { state: DELETED });
                    } catch (e: any) {
                        if (!running) return;
                        if (e?.status === 429) {
                            queue.push(id);
                            await sleep((e.body?.retry_after ?? 1) * 1000);
                            continue;
                        }
                        // Anything else, like being offline, is tried again the next time the reply is drawn
                        if (e?.status >= 400 && e?.status < 500) failed.add(id);
                        quoted.delete(id);
                    }
                    await sleep(PACE);
                }
            } finally {
                busy = false;
            }
        }

        // A message loaded here isn't in Discord's store, which would otherwise follow its deletion
        const deleted = (ids: string[]) => {
            for (const id of ids) if (quoted.get(id)?.result?.state === LOADED) settle(id, { state: DELETED });
        };

        cleanup(
            () => {
                running = false;
                queue.length = 0;
                quoted.clear();
                failed.clear();
            },
            after("getMessageByReference", references, ([reference]: any[], result: any) => {
                if (result?.state !== NOT_LOADED) return;
                return quoted.get(reference?.message_id)?.result;
            }),
            subscribe("MESSAGE_DELETE", ({ id }) => deleted([id])),
            subscribe("MESSAGE_DELETE_BULK", ({ ids }) => deleted(ids ?? [])),
            onMessageRow("valid-reply", (_row, message) => {
                const reference = message.messageReference;
                const id: string | undefined = reference?.message_id;
                if (message.type !== REPLY || !id || (reference.type ?? REFERENCE_DEFAULT) !== REFERENCE_DEFAULT || failed.has(id)) return;
                let entry = quoted.get(id);
                if (!entry) {
                    if (references.getMessageByReference(reference)?.state !== NOT_LOADED) return;
                    quoted.set(id, entry = { channelId: reference.channel_id ?? message.channel_id, replies: new Map() });
                    queue.push(id);
                    if (queue.length > MAX_WAITING) quoted.delete(queue.shift()!);
                    void work();
                }
                entry.replies.set(message.id, message.channel_id);
            }),
        );
    },
});
