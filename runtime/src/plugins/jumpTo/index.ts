/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { t, tx } from "@core/i18n";
import { findAssetId } from "@lib/api/assets";
import { showToast } from "@lib/ui/toasts";

import { definePlugin } from "../api";
import { api, botMessage, command, getChannel, jumpTo, loadedMessages } from "../hooks";
import { addChannelAction } from "../sheetActions";

// Categories, directories, forums and media channels have no messages of their own
const NO_MESSAGES = new Set([4, 14, 15, 16]);

async function jumpToFirst(channelId: string, say: (text: string) => void) {
    const [first] = await api("get", `/channels/${channelId}/messages?after=0&limit=1`);
    if (first?.id) jumpTo(channelId, first.id);
    else say(t("This chat has no messages."));
}

function jumpToLast(channelId: string, say: (text: string) => void) {
    const last = getChannel(channelId)?.lastMessageId ?? loadedMessages(channelId).at(-1)?.id;
    if (last) jumpTo(channelId, last);
    else say(t("This chat has no messages."));
}

const toast = (text: string) => showToast(text, findAssetId("CircleInformationIcon"));

export default definePlugin({
    id: "moggcord.jump-to",
    name: "JumpTo",
    description: tx("Jump to the first or the latest message of a chat with /jumpto"),
    icon: "ArrowAngleLeftUpIcon",
    tags: ["Chat"],
    start({ cleanup }) {
        cleanup(
            command({
                name: "jumpto",
                description: tx("Jump to the start or the end of this chat"),
                options: [{ name: "where", description: tx("Where to go"), required: true, choices: [{ name: t("First message"), value: "first" }, { name: t("Latest message"), value: "last" }] }],
                run: async ({ where }, ctx) => {
                    const channelId = ctx.channel.id;
                    if (where === "last") {
                        const last = getChannel(channelId)?.lastMessageId ?? loadedMessages(channelId).at(-1)?.id;
                        if (last) jumpTo(channelId, last);
                        return;
                    }
                    await jumpToFirst(channelId, text => botMessage(channelId, text));
                },
            }),
            // Like Moggcord PC's entries in the channel and DM context menus
            addChannelAction({
                key: "jump-to-first",
                icon: "ChevronLargeUpIcon",
                label: () => t("Jump To First Message"),
                visible: channel => !NO_MESSAGES.has(channel.type),
                onPress: channel => jumpToFirst(channel.id, toast),
            }),
            addChannelAction({
                key: "jump-to-last",
                icon: "ChevronLargeDownIcon",
                label: () => t("Jump To Last Message"),
                visible: channel => !NO_MESSAGES.has(channel.type),
                onPress: channel => jumpToLast(channel.id, toast),
            }),
        );
    },
});
