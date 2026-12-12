/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * How a shared profile reads in the profiles channel. Moggcord PC draws a profile card there; the phone's chat shows
 * text, so it says whose profile it is, what the profile has and how its bio starts.
 */

import { t } from "@core/i18n";

import { BADGES, type CustomProfileData } from "./data";

const BIO_LENGTH = 140;

/** What a profile has besides its pictures and names: badges, Nitro, collectibles and its age */
export function profileDetails(look: CustomProfileData): string[] {
    const badges = BADGES.filter(badge => (look.badgeFlags ?? 0) & badge.flag).length + (look.customBadgeIds?.length ?? 0)
        + Object.values(look.tieredBadges ?? {}).filter(tier => tier >= 0).length;
    return [
        badges ? t("{count} badges", { count: badges }) : "",
        look.nitro || (look.nitroLevel ?? -1) >= 0 ? t("Nitro") : "",
        look.decorationAsset ? t("Avatar decoration") : "",
        look.profileEffectId ? t("Profile effect") : "",
        look.profileFrameId ? t("Profile frame") : "",
        look.createdAt ? t("Member since {date}", { date: look.createdAt }) : "",
    ].filter(Boolean);
}

/** The text a shared profile's message shows instead of its JSON */
export function profileCard(look: CustomProfileData, author: any): string {
    const name = look.globalName || author?.globalName || author?.username || "";
    const username = look.username || author?.username;
    const bio = look.bio?.replace(/\s+/g, " ").trim() ?? "";
    return [
        "🎨 " + name,
        [username ? "@" + username : "", look.pronouns].filter(Boolean).join(" · "),
        profileDetails(look).join(" · "),
        bio && "“" + (bio.length > BIO_LENGTH ? bio.slice(0, BIO_LENGTH - 1).trimEnd() + "…" : bio) + "”",
        t("Long-press to copy or preview it."),
    ].filter(Boolean).join("\n");
}
