/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * PlatformIndicators in member lists and on profiles, taken over from Endcord Mobile: the icons beside a name, and as
 * badges before a profile's others. The icons in the chat are drawn by Moggcord's own loader (render.ts).
 */

import { t, tx } from "@core/i18n";
import { after } from "@lib/api/patcher";
import { findByTypeNameAll } from "@metro";
import { FluxUtils } from "@metro/common";
import { cloneElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { Image } from "react-native";

import { getStore } from "../common";
import { extendProfileBadges, linkedBadge } from "../profileBadges";
import { type IconsImage, iconsImage, type Platform } from "./icons";

/** An icon's height in member lists: PC's small size (17 px) */
const LIST_ICON_SIZE = 16;
/** Marks the icons added to a name, so a row drawn by two patched components gets them once */
const LIST_KEY = "moggcord-platform-indicators";
const NAMES: Readonly<Record<string, string>> = {
    desktop: tx("Desktop"),
    web: tx("Web"),
    mobile: tx("Mobile"),
    embedded: tx("Console"),
    vr: tx("VR"),
};

/** Someone's platforms with their statuses, in the order they're shown */
export type PlatformStatuses = ReadonlyArray<readonly [platform: string, status: string]>;

export interface ListOptions {
    statusesOf(userId: string): PlatformStatuses;
    inLists(): boolean;
    onProfiles(): boolean;
}

/** Adds the icons to Discord's member rows and profile badges; returns what takes them off again */
export function installPlatformLists({ statusesOf, inLists, onProfiles }: ListOptions): Array<() => void> {
    const undo: Array<() => void> = [];

    function ListIcons({ userId }: { userId: string; }) {
        const stores = ["PresenceStore", "SessionsStore"].map(name => getStore(name)).filter(Boolean);
        const key: string = FluxUtils.useStateFromStores(stores, () => keyOf(statusesOf(userId)), [userId]);
        const icons = imageFor(key);
        if (!icons) return null;
        return <Image
            source={{ uri: icons.uri }}
            accessibilityLabel={icons.label}
            style={{ width: Math.round(LIST_ICON_SIZE * icons.width / icons.height), height: LIST_ICON_SIZE, marginLeft: 4 }}
        />;
    }

    // Member lists, friends and the like: Discord's UserRow, in more than one module
    for (const row of findByTypeNameAll("UserRow")) {
        if (typeof row?.type !== "function") continue;
        undo.push(after("type", row, ([props], element) => {
            try {
                const user = props?.user;
                const label = element?.props?.label;
                if (!inLists() || !user?.id || user.bot || !isValidElement(label)) return;
                const children = (label.props as any)?.children;
                const list: ReactNode[] = Array.isArray(children) ? children : [children];
                if (list.some(child => isValidElement(child) && child.key === LIST_KEY)) return;
                const icons = <ListIcons key={LIST_KEY} userId={user.id} />;
                return cloneElement(element as ReactElement<any>, { label: cloneElement(label, undefined, ...list, icons) });
            } catch (e) {
                console.error("[Moggcord] PlatformIndicators couldn't decorate a member", e);
            }
        }));
    }

    // As on PC, before the profile's other badges
    undo.push(extendProfileBadges("platform-indicators", (userId, badges) => {
        if (!onProfiles() || getStore("UserStore")?.getUser?.(userId)?.bot) return badges;
        const ours = statusesOf(userId).flatMap(([platform, status]) => {
            const icon = imageFor(`${platform}:${status}`);
            return icon ? [linkedBadge(`moggcord-platform-${platform}-${status}`, t(NAMES[platform]), icon.uri)] : [];
        });
        return ours.length ? [...ours, ...badges] : badges;
    }));
    return undo;
}

const keyOf = (statuses: PlatformStatuses) => statuses.map(([platform, status]) => `${platform}:${status}`).join(",");

/** Per set of platforms and statuses: the image, and what it says for screen readers. There are only so many */
const images = new Map<string, (IconsImage & { label: string; }) | null>();

function imageFor(key: string): (IconsImage & { label: string; }) | null {
    if (!key) return null;
    if (!images.has(key)) {
        const entries = key.split(",").map(part => part.split(":")).map(([platform, status]) => ({ platform: platform as Platform, status }));
        const image = iconsImage(entries);
        images.set(key, image && { ...image, label: entries.map(e => t(NAMES[e.platform])).join(", ") });
    }
    return images.get(key)!;
}
