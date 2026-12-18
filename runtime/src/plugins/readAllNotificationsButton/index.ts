/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { t, tx } from "@core/i18n";
import { findAssetId } from "@lib/api/assets";
import { showToast } from "@lib/ui/toasts";

import { definePlugin } from "../api";
import { addToolboxAction } from "../common";
import { botMessage, command } from "../hooks";
import { addGuildAction } from "../sheetActions";
import { readAll } from "../shared/notify";

const ICON = "CheckmarkLargeIcon";

/** Like the Read All button above the server list on PC: every server's channels and threads, at once */
function readAllWithToast() {
    const count = readAll();
    showToast(count ? t("Marked {count} channels as read.", { count }) : t("Everything is already read."), findAssetId(ICON));
}

export default definePlugin({
    id: "moggcord.read-all-notifications",
    name: "ReadAllNotificationsButton",
    description: tx("Mark every server as read at once: long-press a server, use MoggcordToolbox or type /readall"),
    icon: ICON,
    tags: ["Notifications", "Servers"],
    start({ cleanup }) {
        cleanup(
            addGuildAction({
                key: "read-all-notifications",
                icon: ICON,
                label: () => t("Read all servers"),
                onPress: readAllWithToast,
            }),
            addToolboxAction("read-all-notifications", { label: () => t("Read all servers"), icon: ICON, run: readAllWithToast }),
            command({
                name: "readall",
                description: tx("Mark every server as read"),
                run: (_, ctx) => {
                    const count = readAll();
                    botMessage(ctx.channel.id, count ? t("Marked {count} channels as read.", { count }) : t("Everything is already read."));
                },
            }),
        );
    },
});
