/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Moggcord PC's notification opens the message when clicked. Discord's toasts on the phone can't be tapped, so the
 * toast says where the message was sent instead.
 */

import { t, tx } from "@core/i18n";
import { findAssetId } from "@lib/api/assets";
import { showToast } from "@lib/ui/toasts";

import { definePlugin } from "../api";
import { currentUserId, getStore, subscribe } from "../common";
import { currentChannelId, displayName, getChannel } from "../hooks";
import { ids, placeOf } from "../shared/notify";
import { addUserAction } from "../userActions";

const DM = 1;
// Messages people write, plain and replies; not joins, pins or calls
const WRITTEN = new Set([0, 19]);

/** Your friend nickname for someone, or their display name */
const nameOf = (user: any): string => getStore("RelationshipStore")?.getNickname?.(user.id) ?? displayName(user);

export default definePlugin({
    id: "moggcord.message-notifier",
    name: "MessageNotifier",
    description: tx("Get toasts for when chosen users send a message"),
    icon: "BellIcon",
    tags: ["Chat", "Notifications"],
    settings: {
        users: {
            type: "string",
            label: tx("Users"),
            description: tx("Comma separated list of user ids to get message toasts for"),
            placeholder: tx("e.g. 123456789012345678, 234567890123456789"),
            default: "",
        },
    },
    start({ store, cleanup }) {
        cleanup(
            subscribe("MESSAGE_CREATE", ({ message, optimistic }) => {
                if (optimistic || !WRITTEN.has(message?.type) || message.channel_id === currentChannelId()) return;
                if (!message.author?.id || !ids(store.users).has(message.author.id)) return;
                const user = nameOf(message.author);
                // A DM's chat is named after them, so it goes without saying
                const place = getChannel(message.channel_id)?.type === DM ? "" : placeOf(message.channel_id);
                showToast(place ? t("{user} sent a message in {place}", { user, place }) : t("{user} sent a message", { user }), findAssetId("BellIcon"));
            }),
            // Choosing someone from their profile or message, rather than typing their ID
            addUserAction({
                key: "message-notifier",
                icon: "BellIcon",
                label: user => ids(store.users).has(user.id) ? t("Stop Notifying Me of Their Messages") : t("Notify Me of Their Messages"),
                visible: user => !!user?.id && user.id !== currentUserId(),
                onPress: user => {
                    const list = ids(store.users);
                    const added = !list.delete(user.id);
                    if (added) list.add(user.id);
                    store.users = [...list].join(", ");
                    const name = nameOf(user);
                    showToast(added ? t("You'll get a toast when {user} sends a message", { user: name }) : t("No more toasts for {user}'s messages", { user: name }), findAssetId("BellIcon"));
                },
            }),
        );
    },
});
