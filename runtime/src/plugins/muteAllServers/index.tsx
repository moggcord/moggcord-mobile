/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * Every server muted and everything marked read at once, from a server's long-press sheet where PC has it in the
 * server's right-click menu. It asks first: a slip on the sheet would replace every server's notification settings.
 */

import { t, tx } from "@core/i18n";
import { findAssetId } from "@lib/api/assets";
import { openAlert } from "@lib/ui/alerts";
import { showToast } from "@lib/ui/toasts";
import type { Logger } from "@lib/utils/logger";
import { findByProps } from "@metro";
import { FluxDispatcher } from "@metro/common";
import { AlertActionButton, AlertActions, AlertModal } from "@metro/common/components";

import { definePlugin } from "../api";
import { getStore } from "../common";
import { api, toastError } from "../hooks";
import { addGuildAction } from "../sheetActions";
import { readAll } from "../shared/notify";

/** Muted until you unmute it, with no notifications, mentions or pushes, as on PC */
const MUTED = {
    muted: true,
    mute_config: { selected_time_window: -1, end_time: null },
    suppress_everyone: true,
    suppress_roles: true,
    message_notifications: 2,
    mobile_push: false,
};

/** Marks every DM and group DM with unread messages as read; readAll does the servers */
function readDms() {
    const readStates = getStore("ReadStateStore");
    const channels = (getStore("ChannelStore")?.getSortedPrivateChannels?.() ?? [])
        .filter((channel: any) => readStates?.hasUnread?.(channel.id))
        .map((channel: any) => ({ channelId: channel.id, messageId: readStates.lastMessageId(channel.id), readStateType: 0 }));
    if (channels.length) FluxDispatcher.dispatch({ type: "BULK_ACK", context: "APP", channels });
}

let running = false;
let stops = 0;

/** Marks everything read, then mutes the servers one after the other, as PC does */
export async function muteAll(guildIds: string[], logger: Logger) {
    if (running) return;
    running = true;
    const run = stops;
    try {
        showToast(t("Muting all and clearing notifications…"), findAssetId("BellSlashIcon"));
        readAll();
        readDms();
        const notifications = findByProps("updateGuildNotificationSettings");
        for (const id of guildIds) {
            if (stops !== run) return;
            try {
                await api("post", `/guilds/${id}/ack`, {}).catch(() => { });
                if (notifications?.updateGuildNotificationSettings) await notifications.updateGuildNotificationSettings(id, MUTED);
                else await api("patch", `/users/@me/guilds/${id}/settings`, MUTED);
            } catch (e) {
                logger.warn(`Couldn't mute ${id}`, e);
            }
        }
        showToast(t("Everything is now muted and read!"), findAssetId("BellSlashIcon"));
    } finally {
        running = false;
    }
}

export default definePlugin({
    id: "moggcord.mute-all-servers",
    name: "MuteAllServers",
    description: tx("Right-click a server → mute all servers and mark all as read in one click."),
    icon: "BellSlashIcon",
    tags: ["Servers", "Notifications"],
    start({ cleanup, logger }) {
        cleanup(
            () => void stops++,
            addGuildAction({
                key: "mute-all-servers",
                icon: "BellSlashIcon",
                label: () => t("Mute all servers & mark as read"),
                visible: () => !running,
                onPress: () => {
                    const guildIds = Object.keys(getStore("GuildStore")?.getGuilds?.() ?? {});
                    openAlert("moggcord-mute-all-servers", <AlertModal
                        title={t("Mute all servers & mark as read")}
                        content={t("Mute all {count} servers and mark everything as read?", { count: guildIds.length })}
                        actions={<AlertActions>
                            <AlertActionButton text={t("Mute")} variant="destructive" onPress={() => void muteAll(guildIds, logger).catch(toastError)} />
                            <AlertActionButton text={t("Cancel")} variant="secondary" />
                        </AlertActions>}
                    />);
                },
            }),
        );
    },
});
