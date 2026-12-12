/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * Moggcord PC's "Copy this profile": your Custom Profile takes on someone's profile as it shows to you. Like a copied
 * shared profile, only you see it, and it's never shared as yours.
 */

import { t } from "@core/i18n";
import { findAssetId } from "@lib/api/assets";
import { showToast } from "@lib/ui/toasts";
import { findByProps } from "@metro";

import { getStore } from "../common";
import { snowflakeTime, toastError } from "../hooks";
import { BADGES, BOOST_MONTHS, type CustomProfileData, NITRO_LEVEL_MONTHS } from "./data";
import { shareMyProfile } from "./share";
import { getProfileDataFor, keepAsPreset, myId, resetAccount, saveAccount } from "./store";

const CDN = "https://cdn.discordapp.com";
const HASH = /^(a_)?[0-9a-f]{32}$/;
const MONTH = 30 * 24 * 60 * 60 * 1000;

// Only Discord's own picture hashes; a Custom Profile shows its banner through a marker that isn't one
const hashOf = (value: unknown) => typeof value === "string" && HASH.test(value) ? value : undefined;
const picture = (kind: string, id: string, hash: string, size: number) =>
    `${CDN}/${kind}/${id}/${hash}.${hash.startsWith("a_") ? "gif" : "png"}?size=${size}`;

function monthsSince(date: unknown): number | undefined {
    const time = typeof date === "string" || typeof date === "number" ? new Date(date).getTime() : NaN;
    return Number.isFinite(time) ? Math.floor((Date.now() - time) / MONTH) : undefined;
}

/** The last of Discord's steps that `months` reaches, as its Nitro and boosting badges step up */
function stepOf(months: number, steps: number[]) {
    let reached = 0;
    steps.forEach((min, index) => {
        if (months >= min) reached = index;
    });
    return reached;
}

/** Someone's profile as a Custom Profile, from their user and profile records. A Custom Profile they share wins */
export function lookOfUser(user: any, profile: any, shared: CustomProfileData | null): CustomProfileData {
    const id = String(user.id);
    const avatar = hashOf(user.avatar);
    const banner = hashOf(profile?.banner) ?? hashOf(user.banner);
    const nitro = (profile?.premiumType ?? user.premiumType ?? 0) > 0;
    const boosting = monthsSince(profile?.premiumGuildSince);
    const decoration = user.avatarDecorationData ?? user.avatarDecoration;
    const decorationId = decoration?.skuId ?? decoration?.asset;
    const effect = profile?.profileEffect?.skuId ?? profile?.profileEffectId;
    const frame = profile?.profileFrame?.skuId;
    const nameplate = user.collectibles?.nameplate;
    const styles = user.displayNameStyles ?? user.display_name_styles;
    const look: CustomProfileData = {
        username: user.username || "",
        globalName: user.globalName || "",
        // Without a picture of their own, Discord shows them one of its default avatars, and so does the copy
        avatar: avatar ? picture("avatars", id, avatar, 512) : `${CDN}/embed/avatars/${Number((BigInt(id) >> 22n) % 6n)}.png`,
        bio: profile?.bio ?? "",
        pronouns: profile?.pronouns ?? "",
        badgeFlags: BADGES.reduce((flags, badge) => (user.publicFlags ?? 0) & badge.flag ? flags | badge.flag : flags, 0),
        nitro,
        nitroLevel: nitro ? stepOf(monthsSince(profile?.premiumSince) ?? 0, NITRO_LEVEL_MONTHS) : -1,
        boostMonths: boosting == null ? -1 : stepOf(boosting, BOOST_MONTHS),
        createdAt: new Date(snowflakeTime(id)).toISOString().slice(0, 10),
    };
    if (banner) look.banner = picture("banners", id, banner, 600);
    const theme = profile?.themeColors;
    const accent = profile?.accentColor ?? user.accentColor;
    if (Array.isArray(theme) && theme.length && theme.every(Number.isInteger)) [look.accentColor, look.accentColor2] = theme;
    else if (Number.isInteger(accent)) look.accentColor = accent;
    if (typeof decorationId === "string") look.decorationAsset = decorationId;
    if (typeof effect === "string") look.profileEffectId = effect;
    if (typeof frame === "string") look.profileFrameId = frame;
    if (typeof nameplate?.skuId === "string" && typeof nameplate.asset === "string") {
        look.nameplate = { skuId: nameplate.skuId, asset: nameplate.asset, label: nameplate.label, palette: nameplate.palette };
    }
    if (Array.isArray(styles?.colors)) look.displayNameStyles = { fontId: styles.fontId, effectId: styles.effectId, colors: styles.colors };
    return shared ? { ...look, ...shared } : look;
}

/** Copies someone's profile into the signed-in account's Custom Profile, keeping your own as a preset first */
export async function copyUserProfile(user: any) {
    const me = myId();
    if (!me) throw new Error(t("No account is logged in"));
    const record = getStore("UserStore")?.getUser?.(user.id) ?? user;
    const profiles = getStore("UserProfileStore");
    let profile = profiles?.getUserProfile?.(user.id);
    // Discord loads a profile when it's opened, so one that wasn't opened yet is loaded the same way
    if (!profile) {
        await Promise.resolve(findByProps("fetchProfile")?.fetchProfile?.(user.id)).catch(() => { });
        profile = profiles?.getUserProfile?.(user.id);
    }
    const look = lookOfUser(record.__cp_origUser ?? record, profile, getProfileDataFor(user.id));
    keepAsPreset(me, t("My profile before copying"));
    saveAccount(me, { ...look, copiedUserId: user.id });
    showToast(t("Profile copied"), findAssetId("CheckmarkLargeIcon"));
    // A copy isn't shared as yours, so the profile shared before it is taken back
    shareMyProfile().catch(toastError);
}

/** Moggcord PC's "Remove copy profile": the account shows its own profile again */
export function removeCopy() {
    const me = myId();
    if (!me) throw new Error(t("No account is logged in"));
    resetAccount(me);
    showToast(t("Profile Reset"), findAssetId("CheckmarkLargeIcon"));
}
