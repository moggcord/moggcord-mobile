/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */

import { t, tx } from "@core/i18n";
import { awaitStorage, createMMKVBackend, createStorage, wrapSync } from "@core/vendetta/storage";
import { findAssetId } from "@lib/api/assets";
import { showToast } from "@lib/ui/toasts";

import { definePlugin } from "../api";
import { currentUserId, subscribe } from "../common";
import { api, getChannel } from "../hooks";
import { addChannelAction } from "../sheetActions";

const GROUP_DM = 3;
/** The system message Discord posts when someone is added to a group */
const RECIPIENT_ADD = 1;

// Kept across restarts: on a phone the app is closed often, and a lock that silently went away wouldn't protect anything
const locked = wrapSync(createStorage<{ ids: string[]; }>(createMMKVBackend("MOGGCORD_LOCKED_GROUPS", { ids: [] })));

const lockedIds = () => Array.isArray(locked.ids) ? locked.ids : [];
export const isLocked = (channelId: string) => lockedIds().includes(channelId);

const groupName = (channel: any) => channel?.name || t("Unnamed group");

/** A group DM you own, the only kind you can remove people from */
const ownGroup = (channel: any) => channel?.type === GROUP_DM && !!currentUserId() && channel.ownerId === currentUserId();

export default definePlugin({
    id: "moggcord.lock-group",
    name: "LockGroup",
    description: tx("Lock/unlock groups via the context menu (prevents adding members)"),
    icon: "LockIcon",
    tags: ["Privacy", "Utility"],
    settings: {
        showNotifications: { type: "boolean", label: tx("Show notifications for actions"), default: true },
    },
    async start({ store, cleanup, logger }) {
        await awaitStorage(locked);
        const notify = (text: string, icon = "LockIcon") => {
            if (store.showNotifications) showToast(text, findAssetId(icon));
        };

        function toggleGroupLock(channel: any) {
            if (!channel || channel.type !== GROUP_DM || !currentUserId()) return;
            if (!ownGroup(channel)) {
                notify(t("Only the group owner can lock or unlock the group"), "CircleXIcon-primary");
                return;
            }
            const name = groupName(channel);
            if (isLocked(channel.id)) {
                locked.ids = lockedIds().filter(id => id !== channel.id);
                notify(t("Group \"{name}\" unlocked - Member adds allowed", { name }));
            } else {
                locked.ids = [...lockedIds(), channel.id];
                notify(t("Group \"{name}\" locked - Member adds blocked", { name }));
            }
        }

        cleanup(
            addChannelAction({
                key: "lock-group",
                icon: "LockIcon",
                label: channel => isLocked(channel.id) ? t("Unlock group") : t("Lock group"),
                visible: ownGroup,
                onPress: toggleGroupLock,
            }),
            subscribe("MESSAGE_CREATE", ({ message, optimistic }) => {
                if (optimistic || message?.type !== RECIPIENT_ADD || !isLocked(message.channel_id)) return;
                const channel = getChannel(message.channel_id);
                if (!ownGroup(channel)) return;
                const me = currentUserId();
                const addedUserId: string | undefined = message.mentions?.[0]?.id;
                // Adds made by the owner are allowed
                if (!addedUserId || message.author?.id === me || addedUserId === me) return;
                api("del", `/channels/${channel.id}/recipients/${addedUserId}`).catch(e => logger.warn("Couldn't remove someone added to a locked group", e));
                notify(t("Member added without permission in \"{name}\" and then removed", { name: groupName(channel) }));
            }),
        );
    },
});
