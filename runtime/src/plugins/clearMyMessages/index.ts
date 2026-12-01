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
import { api, botMessage, command, deleteMessage, toastError } from "../hooks";
import { addChannelAction } from "../sheetActions";
import { sleep } from "../shared/tools";
import { prompt } from "../ui/dialogs";

// Categories, directories, forums and media channels have no messages of their own
const NO_MESSAGES = new Set([4, 14, 15, 16]);

/** Your messages in a channel, newest first, reading back up to `limit` messages */
async function myMessages(channelId: string, limit: number) {
    const mine: any[] = [];
    let before: string | undefined;
    let read = 0;
    while (read < limit) {
        const page: any[] = await api("get", `/channels/${channelId}/messages?limit=100${before ? `&before=${before}` : ""}`);
        if (!Array.isArray(page) || !page.length) break;
        read += page.length;
        mine.push(...page.filter(m => m.author?.id === currentUserId()));
        before = page[page.length - 1].id;
        if (page.length < 100) break;
    }
    return mine;
}

/** How many messages a count asks for: 1 to 200 */
const clamp = (count: unknown) => Math.min(Math.max(Number(count) || 0, 1), 200);

export default definePlugin({
    id: "moggcord.clear-my-messages",
    name: "ClearMyMessages",
    description: tx("Delete your recent messages in a channel with /clearmessages"),
    icon: "TrashIcon",
    tags: ["Privacy", "Chat"],
    start({ cleanup }) {
        let running = false;

        /** Deletes your latest `wanted` messages in a channel, about one a second; `say` tells how it went */
        async function clear(channelId: string, wanted: number, say: (text: string) => void) {
            if (running) {
                say(t("Already deleting messages; wait for it to finish."));
                return;
            }
            running = true;
            try {
                const mine = (await myMessages(channelId, 1000)).slice(0, wanted);
                say(t("Deleting {count} of your messages…", { count: mine.length }));
                for (const message of mine) {
                    await Promise.resolve(deleteMessage(channelId, message.id)).catch(() => { });
                    // Discord limits deletes to about one a second
                    await sleep(1100);
                }
                say(t("Deleted {count} messages.", { count: mine.length }));
            } finally {
                running = false;
            }
        }

        cleanup(
            command({
                name: "clearmessages",
                description: tx("Delete your recent messages in this channel"),
                options: [{ name: "count", description: tx("How many of your messages (up to 200)"), type: "integer", required: true }],
                run: ({ count }, ctx) => clear(ctx.channel.id, clamp(count), text => botMessage(ctx.channel.id, text)),
            }),
            // Long-press a chat in its list; asks how many first, so a slip of the finger deletes nothing
            addChannelAction({
                key: "clear-my-messages",
                icon: "TrashIcon",
                danger: true,
                label: () => t("Delete My Messages"),
                visible: channel => !NO_MESSAGES.has(channel.type),
                onPress: channel => prompt({
                    title: t("Delete My Messages"),
                    description: t("How many of your messages (up to 200)"),
                    placeholder: "10",
                    keyboardType: "numeric",
                    confirm: t("Delete"),
                    onSubmit: value => {
                        if (!/^\d+$/.test(value.trim()) || Number(value) < 1) throw new Error(t("Enter a number from 1 to 200"));
                        const toast = (text: string) => showToast(text, findAssetId("TrashIcon"));
                        // Runs on after the dialog closes; deleting takes about a second a message
                        void clear(channel.id, clamp(value), toast).catch(toastError);
                    },
                }),
            }),
        );
    },
});
