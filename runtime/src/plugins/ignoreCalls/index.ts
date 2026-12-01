/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { t, tx } from "@core/i18n";
import { findAssetId } from "@lib/api/assets";
import { showToast } from "@lib/ui/toasts";

import { definePlugin } from "../api";
import { currentUserId, onAction } from "../common";
import { displayName, getChannel, getUser } from "../hooks";
import { addChannelAction } from "../sheetActions";
import { ids } from "../shared/filters";
import { addUserAction } from "../userActions";

// Discord's DM and group DM channel types
const DM = 1, GROUP_DM = 3;

/** The comma-separated IDs with one added or taken out; true when it's in them now */
function toggled(text: string, id: string): [string, boolean] {
    const list = ids(text ?? "");
    const added = !list.has(id);
    if (added) list.add(id);
    else list.delete(id);
    return [[...list].join(", "), added];
}

export default definePlugin({
    id: "moggcord.ignore-calls",
    name: "IgnoreCalls",
    description: tx("Allows you to ignore calls from specific users or dm groups."),
    icon: "PhoneHangUpIcon",
    tags: ["Privacy", "Voice"],
    settings: {
        permanentlyIgnoredUsers: {
            type: "string",
            label: tx("Ignored callers"),
            description: tx("User IDs (comma + space) who should be permanently ignored"),
            placeholder: tx("e.g. 123456789012345678, 234567890123456789"),
            default: "",
        },
        ignoredGroups: { type: "string", label: tx("Ignored group DMs"), description: tx("Channel IDs of group DMs whose calls don't ring"), default: "" },
    },
    start({ store, cleanup }) {
        const unring = (payload: { channelId: string; ringing?: string[]; }) => {
            const me = currentUserId();
            if (!me || !payload.ringing?.includes(me)) return;
            const channel = getChannel(payload.channelId);
            const ignored = ids(store.permanentlyIgnoredUsers);
            const fromIgnored = channel?.recipients?.length === 1 ? ignored.has(channel.recipients[0]) : ids(store.ignoredGroups).has(payload.channelId);
            if (fromIgnored) return { ringing: payload.ringing.filter(id => id !== me) };
        };

        const isIgnored = (userId: string) => ids(store.permanentlyIgnoredUsers ?? "").has(userId);
        const toggleUser = (userId: string) => {
            const [text, ignored] = toggled(store.permanentlyIgnoredUsers, userId);
            store.permanentlyIgnoredUsers = text;
            const name = displayName(getUser(userId) ?? { id: userId });
            showToast(ignored ? t("Calls from {user} won't ring anymore", { user: name }) : t("Calls from {user} ring again", { user: name }), findAssetId("PhoneHangUpIcon"));
        };
        /** The other person of a DM, which is who calls in it */
        const recipientOf = (channel: any): string | undefined => channel?.type === DM
            ? channel.recipients?.[0] ?? channel.getRecipientId?.() : undefined;

        cleanup(
            onAction("CALL_CREATE", unring as any),
            onAction("CALL_UPDATE", unring as any),
            // Like Moggcord PC's Permanently Ignore Calls: from a profile or a message's author
            addUserAction({
                key: "ignore-calls",
                icon: "PhoneHangUpIcon",
                label: user => isIgnored(user.id) ? t("Stop Ignoring Calls") : t("Ignore Calls"),
                visible: user => !!user?.id && user.id !== currentUserId() && !user.bot,
                onPress: user => toggleUser(user.id),
            }),
            // And from a DM or group DM you long-press in your DM list
            addChannelAction({
                key: "ignore-calls",
                icon: "PhoneHangUpIcon",
                label: channel => (channel.type === GROUP_DM ? ids(store.ignoredGroups ?? "").has(channel.id) : isIgnored(recipientOf(channel)!))
                    ? t("Stop Ignoring Calls") : t("Ignore Calls"),
                visible: channel => channel.type === GROUP_DM || !!recipientOf(channel),
                onPress: channel => {
                    if (channel.type !== GROUP_DM) return toggleUser(recipientOf(channel)!);
                    const [text, ignored] = toggled(store.ignoredGroups, channel.id);
                    store.ignoredGroups = text;
                    showToast(ignored ? t("Calls in this group won't ring anymore") : t("Calls in this group ring again"), findAssetId("PhoneHangUpIcon"));
                },
            }),
        );
    },
});
