/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */

import { tx } from "@core/i18n";
import { after } from "@lib/api/patcher";
import { findByProps } from "@metro";

import { definePlugin, onSettingChange } from "../api";
import { dispatchSoon, getStore, onAction } from "../common";

const LOCAL_ACTIVITY_UPDATE = "LOCAL_ACTIVITY_UPDATE";

interface Filter {
    listMode: string;
    idsList: string;
    ignorePlaying: boolean;
    ignoreStreaming: boolean;
    ignoreListening: boolean;
    ignoreWatching: boolean;
    ignoreCompeting: boolean;
}

const idsOf = (list: string) => new Set(String(list ?? "").split(",").map(id => id.trim()).filter(Boolean));

/** Whether an activity stays off your status, by Moggcord PC's rules: a listed ID decides first, then its type */
export function isIgnored(activity: { type?: number; application_id?: string; } | null | undefined, filter: Filter): boolean {
    if (!activity || typeof activity.type !== "number") return false;
    const id = activity.application_id;
    if (id && idsOf(filter.idsList).has(String(id))) return filter.listMode === "blacklist";
    switch (activity.type) {
        case 0: return !!filter.ignorePlaying;
        case 1: return !!filter.ignoreStreaming;
        case 2: return !!filter.ignoreListening;
        case 3: return !!filter.ignoreWatching;
        case 5: return !!filter.ignoreCompeting;
    }
    return false;
}

/** Makes Discord work out your activities again, as Moggcord PC does, so a changed filter applies right away */
function recalculateActivities() {
    const setting = findByProps("ShowCurrentGame")?.ShowCurrentGame;
    try {
        setting?.updateSetting?.(setting.getSetting?.() ?? true);
    } catch { }
}

export default definePlugin({
    id: "moggcord.ignore-activities",
    name: "IgnoreActivities",
    description: tx("Ignore activities from showing up on your status ONLY. You can configure which ones are specifically ignored from the Registered Games and Activities tabs, or use the general settings below"),
    icon: "GameControllerIcon",
    tags: ["Privacy", "Customisation"],
    settings: {
        listMode: {
            type: "select",
            label: tx("Change the mode of the filter list"),
            default: "whitelist",
            options: [{ label: tx("Whitelist"), value: "whitelist" }, { label: tx("Blacklist"), value: "blacklist" }],
        },
        idsList: {
            type: "string",
            label: tx("Filter List"),
            description: tx("Comma separated list of activity IDs to filter (Useful for filtering specific RPC activities and CustomRPC"),
            placeholder: "235834946571337729, 343383572805058560",
            default: "",
        },
        ignorePlaying: { type: "boolean", label: tx("Ignore all playing activities (These are usually game and RPC activities)"), default: false },
        ignoreStreaming: { type: "boolean", label: tx("Ignore all streaming activities"), default: false },
        ignoreListening: { type: "boolean", label: tx("Ignore all listening activities (These are usually spotify activities)"), default: false },
        ignoreWatching: { type: "boolean", label: tx("Ignore all watching activities"), default: false },
        ignoreCompeting: { type: "boolean", label: tx("Ignore all competing activities (These are normally special game activities)"), default: false },
    },
    start({ store, cleanup }) {
        /** What each app or plugin last asked to show, so an activity comes back when it stops being ignored */
        const requested = new Map<string, any>();

        cleanup(
            // Rich presences set on the phone (CustomRPC, Last.fm, music and the like) all arrive as this action
            onAction<{ socketId?: string; activity?: any; }>(LOCAL_ACTIVITY_UPDATE, payload => {
                const key = String(payload.socketId ?? "");
                requested.set(key, payload.activity);
                if (isIgnored(payload.activity, store)) return { activity: {} };
            }, { first: true }),
            () => {
                // The activities this plugin hid come back
                for (const [socketId, activity] of requested) {
                    if (isIgnored(activity, store)) dispatchSoon({ type: LOCAL_ACTIVITY_UPDATE, socketId, activity });
                }
                requested.clear();
                recalculateActivities();
            },
        );

        // The activities Discord itself works out, such as Spotify's
        const localActivities = getStore("LocalActivityStore");
        if (typeof localActivities?.getActivities === "function") {
            cleanup(after("getActivities", localActivities, (_args: unknown[], activities: unknown) =>
                Array.isArray(activities) ? activities.filter(a => !isIgnored(a, store)) : activities));
        }

        cleanup(onSettingChange(store, () => {
            // Sent again as they were asked for, to go through the filter with the new settings
            for (const [socketId, activity] of requested) {
                if (activity && typeof activity.type === "number") dispatchSoon({ type: LOCAL_ACTIVITY_UPDATE, socketId, activity });
            }
            recalculateActivities();
        }));
    },
});
