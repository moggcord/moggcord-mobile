/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { tx } from "@core/i18n";

import { definePlugin } from "../api";
import { currentUserId, getStore, subscribe } from "../common";
import { installPlatformLists, type PlatformStatuses } from "./lists";
import { installPlatformIconProvider } from "./render";

const ICONS: Record<string, string> = { desktop: "d", mobile: "m", web: "w", embedded: "c", vr: "v" };
const STATUS: Record<string, string> = { online: "0", idle: "1", dnd: "2", offline: "3", invisible: "3" };
const ORDER = ["desktop", "web", "mobile", "embedded", "vr"];

const plugin = definePlugin({
    id: "moggcord.platform-indicators",
    name: "PlatformIndicators",
    description: tx("Shows which devices people are online on (desktop, web or mobile) next to their messages, in member lists and on their profile."),
    popular: 9,
    icon: "MobilePhoneIcon",
    tags: ["Appearance"],
    settings: {
        messages: { type: "boolean", label: tx("Messages"), description: tx("Next to the time of each message"), default: true },
        list: { type: "boolean", label: tx("Member lists"), description: tx("Beside names in member lists and your friends list"), default: true },
        badges: { type: "boolean", label: tx("Profiles"), description: tx("As badges on people's profiles"), default: true },
        self: { type: "boolean", label: tx("Your own messages"), description: tx("Show your own devices too"), default: false },
        offline: { type: "boolean", label: tx("Hide when offline"), description: tx("Show nothing for people who are offline or invisible"), default: true },
    },
    start({ store, cleanup, logger }) {
        cleanup(installPlatformIconProvider("presence", authorId => {
            if (!store.messages || !store.self && authorId === currentUserId()) return "";
            return platformIcons(authorId, store.offline);
        }));

        try {
            cleanup(...installPlatformLists({
                statusesOf: userId => !store.self && userId === currentUserId() ? [] : platformStatuses(userId, store.offline),
                inLists: () => store.list,
                onProfiles: () => store.badges,
            }));
        } catch (error) {
            // The icons beside messages don't need them
            logger.warn("Couldn't add platform icons to member lists and profiles", error);
        }

        cleanup(subscribe("PRESENCE_UPDATES", () => cache.clear()),
            subscribe("SESSIONS_REPLACE", () => cache.clear()), () => cache.clear());
    },
});

const cache = new Map<string, string>();

/** The platforms someone is on, with their status there, in the order they're shown */
function platformStatuses(userId: string, hideOffline: boolean): PlatformStatuses {
    let statuses: Record<string, string> | undefined;
    if (userId === currentUserId()) {
        // Your own sessions: this phone plus any others Discord knows about
        const sessions = getStore("SessionsStore")?.getSessions?.() ?? {};
        statuses = { mobile: "online" };
        for (const session of Object.values<any>(sessions)) {
            const client = session?.clientInfo?.client;
            if (client && Object.hasOwn(ICONS, client)) statuses[client] = session.status ?? "online";
        }
    } else {
        statuses = getStore("PresenceStore")?.getClientStatus?.(userId)
            ?? getStore("PresenceStore")?.getState?.()?.clientStatuses?.[userId];
    }
    return ORDER
        .filter(p => statuses?.[p] && Object.hasOwn(STATUS, statuses[p])
            && (!hideOffline || (statuses[p] !== "offline" && statuses[p] !== "invisible")))
        .map(p => [p, statuses![p]] as const);
}

function platformIcons(userId: string, hideOffline: boolean): string {
    const cacheKey = `${userId}:${hideOffline}`;
    if (cache.has(cacheKey)) return cache.get(cacheKey)!;
    const icons = platformStatuses(userId, hideOffline)
        .map(([platform, status]) => ICONS[platform] + STATUS[status])
        .join("");
    if (cache.size >= 1000) cache.clear();
    cache.set(cacheKey, icons);
    return icons;
}

export default plugin;
