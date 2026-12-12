/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * Discord turns a channel you often open up to "All Messages" on its own, in the store method PC makes return false
 * right away; the phone shares that store, so the same method is replaced here.
 */

import { tx } from "@core/i18n";
import { instead } from "@lib/api/patcher";
import { findByProps } from "@metro";

import { definePlugin } from "../api";

export default definePlugin({
    id: "moggcord.stop-auto-unread",
    name: "StopAutoUnread",
    description: tx('Stops Discord from automatically bumping a channels notification setting to "All Messages"'),
    icon: "BellSlashIcon",
    tags: ["Notifications"],
    start({ cleanup }) {
        const upgrader = findByProps("maybeAutoUpgradeChannel");
        if (typeof upgrader?.maybeAutoUpgradeChannel !== "function") throw new Error("Discord's automatic notification upgrade wasn't found");
        cleanup(instead("maybeAutoUpgradeChannel", upgrader, () => false));
    },
});
