/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * How a shared profile reads in the profiles channel. Moggcord PC draws a profile card there, and the phone's chat
 * shows it as an embed. Where the chat draws no embeds, a text says whose profile it is, what it has and how its bio
 * starts.
 */

import { t } from "@core/i18n";

import { BADGES, type CustomProfileData } from "./data";

const BIO_LENGTH = 140;
const CDN = "https://cdn.discordapp.com";
const HASH = /^(a_)?[0-9a-f]{32}$/;
/** Discord's blurple, which Moggcord PC's card also shows without a profile color */
const DEFAULT_COLOR = 0x5865f2;
const AVATAR_SIZE = 128;
/** A profile banner is 5:2, as Moggcord PC's card draws it */
const BANNER_WIDTH = 600;
const BANNER_HEIGHT = 240;

const picture = (kind: string, id: string, hash: string, size: number) =>
    `${CDN}/${kind}/${id}/${hash}.${hash.startsWith("a_") ? "gif" : "png"}?size=${size}`;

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

type Attachment = { url?: string; proxy_url?: string; width?: number; height?: number; };

/** A picture as an embed takes it, at the size its attachment has when it is one */
function embedImage(url: string, attachments: Attachment[], width: number, height: number) {
    const file = attachments.find(attachment => attachment?.url === url);
    return { url, proxy_url: file?.proxy_url ?? url, width: file?.width ?? width, height: file?.height ?? height };
}

/**
 * Moggcord PC's profile card as a Discord embed, which the phone's chat draws itself: the banner, the avatar, the
 * profile color as its edge, the names and the bio. What the profile leaves unset comes from the author's own
 * Discord profile, as on PC
 */
export function profileEmbed(look: CustomProfileData, author: any, attachments: Attachment[] = [], profileBanner?: unknown) {
    const id = String(author?.id ?? "");
    const avatarHash = HASH.test(author?.avatar ?? "") ? author.avatar : undefined;
    const avatar = look.avatar || (avatarHash && id ? picture("avatars", id, avatarHash, AVATAR_SIZE) : undefined);
    const bannerHash = typeof profileBanner === "string" && HASH.test(profileBanner) ? profileBanner : undefined;
    const banner = look.banner || (bannerHash && id ? picture("banners", id, bannerHash, BANNER_WIDTH) : undefined);
    const username = look.username || author?.username;
    const bio = look.bio?.trim();
    const description = [
        [username ? "@" + username : "", look.pronouns].filter(Boolean).join(" · "),
        profileDetails(look).join(" · "),
        bio ? "\n" + bio : "",
    ].filter(Boolean).join("\n");
    return {
        type: "rich",
        title: look.globalName || author?.globalName || author?.username || "",
        ...description && { description },
        color: look.accentColor ?? DEFAULT_COLOR,
        ...avatar && { thumbnail: embedImage(avatar, attachments, AVATAR_SIZE, AVATAR_SIZE) },
        ...banner && { image: embedImage(banner, attachments, BANNER_WIDTH, BANNER_HEIGHT) },
        footer: { text: t("Long-press to copy or preview it.") },
    };
}
