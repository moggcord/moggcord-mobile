/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { t, tx } from "@core/i18n";
import { findAssetId } from "@lib/api/assets";
import { showToast } from "@lib/ui/toasts";
import formatDate from "@lib/utils/formatDate";

import { definePlugin } from "../api";
import { appendToTimestamp, displayName, onMessageRow, redrawChannel } from "../hooks";
import { cached, lines, timeOf, withLine } from "../shared/rows";
import { prompt } from "../ui/dialogs";
import { addUserAction } from "../userActions";

/** A time zone's own spelling, like Europe/Berlin for europe/berlin; undefined when the device doesn't know it */
function zoneName(zone: string): string | undefined {
    try {
        const format = new Intl.DateTimeFormat(undefined, { timeZone: zone });
        format.format(0);
        return format.resolvedOptions().timeZone ?? zone;
    } catch {
        return undefined;
    }
}

/** The device's own time zone, as an example */
function deviceZone() {
    try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/Berlin";
    } catch {
        return "Europe/Berlin";
    }
}

export default definePlugin({
    id: "moggcord.timezones",
    name: "Timezones",
    description: tx("Shows the local time of the users you choose next to their messages"),
    icon: "GlobeEarthIcon",
    tags: ["Utility"],
    settings: {
        timezones: {
            type: "string",
            label: tx("Users' time zones"),
            description: tx("One per line: user ID = time zone, like 123456789012345678 = Europe/Istanbul"),
            placeholder: "123456789012345678 = Europe/Istanbul",
            multiline: true,
            default: "",
        },
        twentyFourHourFormat: { type: "boolean", label: tx("24-hour clock"), description: tx("Show time in 24h format"), default: true },
        showTimezoneInfo: { type: "boolean", label: tx("Show the time zone"), description: tx("Show timezone info next to time"), default: false },
    },
    start({ store, cleanup }) {
        const zones = cached(lines);
        cleanup(
            onMessageRow("timezones", (row, message) => {
                const zone = zones(store.timezones).get(message.author?.id);
                if (!zone) return;
                try {
                    const local = formatDate(timeOf(message), { timeZone: zone, hour: "2-digit", minute: "2-digit", hour12: !store.twentyFourHourFormat });
                    appendToTimestamp(row, ` · 🕒 ${local}${store.showTimezoneInfo ? ` (${zone})` : ""}`);
                } catch {
                    // Unknown time zone
                }
            }),
            // Like Moggcord PC's Set Local Timezone in the user menu, instead of typing IDs into the settings
            addUserAction({
                key: "timezones",
                icon: "GlobeEarthIcon",
                label: () => t("Set Local Timezone"),
                visible: user => !!user?.id,
                onPress: user => {
                    const name = displayName(user);
                    const current = zones(store.timezones ?? "").get(user.id);
                    prompt({
                        title: t("{user}'s time zone", { user: name }),
                        description: t("A time zone like {example}. Their local time shows next to their messages; leave it empty to remove it.", { example: deviceZone() }),
                        placeholder: deviceZone(),
                        initial: current ?? "",
                        allowEmpty: true,
                        onSubmit: value => {
                            const typed = value.trim();
                            const zone = typed ? zoneName(typed) : undefined;
                            if (typed && !zone) throw new Error(t("{zone} isn't a time zone this phone knows", { zone: typed }));
                            store.timezones = withLine(store.timezones ?? "", user.id, zone);
                            redrawChannel();
                            showToast(zone ? t("{user}'s local time: {zone}", { user: name, zone }) : t("Removed {user}'s time zone", { user: name }), findAssetId("GlobeEarthIcon"));
                        },
                    });
                },
            }),
        );
    },
});
