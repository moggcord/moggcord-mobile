/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * How long you seem to have had Nitro, on your screen only: your account reads as subscribed for the time picked,
 * as on PC, and your profile's Nitro badge is the one for that long with its "Subscriber since" date. PC's button by
 * your name becomes the plugin's setting; turning the plugin off shows your real Nitro again.
 */

import { t, tx } from "@core/i18n";
import { after } from "@lib/api/patcher";
import formatDate from "@lib/utils/formatDate";

import { definePlugin, onSettingChange } from "../api";
import { currentUserId, getStore } from "../common";
import { extendProfileBadges, linkedBadge } from "../profileBadges";

// PC's choices, in months
const PRESETS: Array<[number, string]> = [
    [1, tx("1 month")], [2, tx("2 months")], [3, tx("3 months")], [6, tx("6 months")], [12, tx("1 year")],
    [24, tx("2 years")], [36, tx("3 years")], [48, tx("4 years")], [60, tx("5 years")], [72, tx("6 years")],
];

// Discord's Nitro badge for each length of subscription, longest first
const TENURE_BADGES: Array<[number, string]> = [
    [72, "5b154df19c53dce2af92c9b61e6be5e2"], [60, "cd5e2cfd9d7f27a8cdcd3e8a8d5dc9f4"], [36, "11e2d339068b55d3a506cff34d3780f3"],
    [24, "0d61871f72bb9a33a7ae568c1fb4f20a"], [12, "0334688279c8359120922938dcb1d6f8"], [6, "2895086c18d5531d499862e41d1155a6"],
    [3, "4514fab914bdbfb4ad2fa23df76121a6"], [1, "4f33c4a9c64ce221936bd256c356f91f"], [0, "2ba85e8026a8614b640c2837bcdfe21b"],
];

function monthsAgo(months: number) {
    const since = new Date();
    since.setMonth(since.getMonth() - months);
    return since;
}

const isNitroBadge = (badge: any) => typeof badge?.id === "string" && (badge.id === "premium" || badge.id.startsWith("premium_tenure"));

/** The badges with Discord's Nitro ones swapped for the one of the fake length, where Discord shows Nitro */
function withTenureBadge(badges: any[], months: number) {
    const icon = TENURE_BADGES.find(([least]) => months >= least)![1];
    const date = formatDate(monthsAgo(months), { year: "numeric", month: "short", day: "numeric" });
    const badge = linkedBadge("moggcord_fake_nitro_age", t("Subscriber since {date}", { date }), `https://cdn.discordapp.com/badge-icons/${icon}.png`);
    // In place of Discord's own Nitro badge, or before the boosting ones for an account without Nitro
    const at = badges.findIndex(b => isNitroBadge(b) || String(b?.id).startsWith("guild_booster"));
    const rest = badges.filter(b => !isNitroBadge(b));
    rest.splice(at === -1 ? rest.length : at, 0, badge);
    return rest;
}

export default definePlugin({
    id: "moggcord.fake-nitro-age",
    name: "FakeNitroAge",
    description: tx("Client-side button to set how many months/years of Nitro your profile shows."),
    icon: "NitroWheelIcon",
    tags: ["Customisation", "Fun"],
    settings: {
        months: {
            type: "select",
            label: tx("Fake Nitro Age"),
            description: tx("Sets how long your client shows you've had Nitro. Client-side only."),
            default: "12",
            options: PRESETS.map(([months, label]) => ({ label, value: String(months) })),
        },
    },
    start({ store, cleanup, logger }) {
        const users = getStore("UserStore");
        if (typeof users?.getCurrentUser !== "function") throw new Error("Discord's account wasn't found");
        const months = () => Number(store.months) || 12;

        // Registered first, so your real Nitro shows again once the patches are off
        const redraw = () => {
            for (const name of ["UserStore", "UserProfileStore"]) getStore(name)?.emitChange?.();
        };
        cleanup(redraw);

        // Discord compares what its stores return by reference, so the copy is kept until the account or length changes
        let source: any, sourceMonths = 0, copy: any;
        cleanup(after("getCurrentUser", users, (_, user) => {
            if (!user) return user;
            if (user !== source || months() !== sourceMonths) {
                copy = Object.create(Object.getPrototypeOf(user));
                for (const key of Object.getOwnPropertyNames(user)) Object.defineProperty(copy, key, Object.getOwnPropertyDescriptor(user, key)!);
                copy.premiumSince = monthsAgo(months());
                copy.premiumType = 2;
                source = user;
                sourceMonths = months();
            }
            return copy;
        }));
        try {
            cleanup(extendProfileBadges("fake-nitro-age", (userId, badges) => userId === currentUserId() ? withTenureBadge(badges, months()) : badges));
        } catch (e) {
            logger.warn("Your profile's Nitro badge can't be changed", e);
        }
        cleanup(onSettingChange(store, redraw));
        redraw();
    },
});
