/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { t, tx } from "@core/i18n";

import { definePlugin } from "../api";
import { addMessageAction, copy } from "../hooks";
import { addChannelAction, addGuildAction } from "../sheetActions";
import { showText } from "../ui/dialogs";

/** A message, server or channel as JSON, without the parts that point back at stores */
function rawJson(item: any) {
    const seen = new WeakSet();
    return JSON.stringify(item, (key, value) => {
        if (key.startsWith("_")) return undefined;
        if (value && typeof value === "object") {
            if (seen.has(value)) return undefined;
            seen.add(value);
            // A server's features are a Set, which JSON would show as {}
            const kind = Object.prototype.toString.call(value);
            if (kind === "[object Set]") return [...value];
            if (kind === "[object Map]") return Object.fromEntries(value);
        }
        return value;
    }, 2);
}

export default definePlugin({
    id: "moggcord.view-raw",
    name: "ViewRaw",
    description: tx("View and copy the raw content and data of any message"),
    icon: "PaperIcon",
    tags: ["Utility"],
    start({ cleanup }) {
        cleanup(
            addMessageAction({
                key: "view-raw",
                icon: "PaperIcon",
                label: () => t("View Raw"),
                onPress: message => showText(t("View Raw"), message.content ? `${message.content}\n\n${rawJson(message)}` : rawJson(message)),
            }),
            addMessageAction({
                key: "copy-raw",
                icon: "CopyIcon",
                label: () => t("Copy Raw"),
                visible: message => !!message.content,
                onPress: message => copy(message.content),
            }),
            // Like Moggcord PC's View Raw in the server and channel context menus
            addGuildAction({
                key: "view-raw",
                icon: "PaperIcon",
                label: () => t("View Raw"),
                onPress: guild => showText(guild.name ?? t("View Raw"), rawJson(guild)),
            }),
            addChannelAction({
                key: "view-raw",
                icon: "PaperIcon",
                label: () => t("View Raw"),
                onPress: channel => showText(channel.name || t("View Raw"), rawJson(channel)),
            }),
        );
    },
});
