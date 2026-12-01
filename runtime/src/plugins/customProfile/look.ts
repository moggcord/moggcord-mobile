/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * The part of a Custom Profile that can be shared: how it looks. Names, the old username, email and phone belong to
 * the account and never leave it, and so do pictures picked from the phone (they're stored in the profile itself and
 * too large for a message). Reading a shared look checks every field, since anyone can post one.
 */

import type { CustomProfileData } from "./data";

/** The fields of a profile that stay with the account when it's shared or a shared look is applied */
export const IDENTITY_FIELDS = ["username", "globalName", "oldName", "email", "phone"] as const;

const isWebImage = (value: unknown): value is string => typeof value === "string" && /^https:\/\/[^\s"'<>]{1,500}$/i.test(value);
const isInt = (value: unknown, min: number, max: number): value is number =>
    typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
const isShortText = (value: unknown, max: number): value is string => typeof value === "string" && value.length <= max;
const ID = /^[a-z0-9_-]{1,32}$/i;

/** What sharing a profile posts, and which of its parts stay behind */
export function lookOf(data: CustomProfileData): { look: CustomProfileData; leftOut: ("names" | "contact" | "pictures")[]; } {
    const look = readLook(data as Record<string, unknown>);
    const leftOut: ("names" | "contact" | "pictures")[] = [];
    if (data.username || data.globalName || data.oldName) leftOut.push("names");
    if (data.email || data.phone) leftOut.push("contact");
    if ((data.avatar && !look.avatar) || (data.banner && !look.banner)) leftOut.push("pictures");
    return { look, leftOut };
}

/** The look in a shared profile, with everything checked and anything unknown or invalid left out */
export function readLook(input: Record<string, unknown>): CustomProfileData {
    const look: CustomProfileData = {};
    if (isWebImage(input.avatar)) look.avatar = input.avatar;
    if (isWebImage(input.banner)) look.banner = input.banner;
    if (isShortText(input.bio, 400) && input.bio.trim()) look.bio = input.bio;
    if (isShortText(input.pronouns, 40) && input.pronouns.trim()) look.pronouns = input.pronouns;
    if (isInt(input.accentColor, 0, 0xFFFFFF)) look.accentColor = input.accentColor;
    if (isInt(input.accentColor2, 0, 0xFFFFFF)) look.accentColor2 = input.accentColor2;
    if (isInt(input.badgeFlags, 0, 0x7FFFFFFF)) look.badgeFlags = input.badgeFlags;
    if (typeof input.createdAt === "string" && /^\d{4}-\d{2}-\d{2}$/.test(input.createdAt)) look.createdAt = input.createdAt;
    if (typeof input.nitro === "boolean") look.nitro = input.nitro;
    if (isInt(input.nitroLevel, -1, 32)) look.nitroLevel = input.nitroLevel;
    if (isInt(input.boostMonths, -1, 32)) look.boostMonths = input.boostMonths;
    if (Array.isArray(input.customBadgeIds)) {
        // The old username badge shows the old name, which stays with the account
        const ids = input.customBadgeIds.filter((id): id is string => typeof id === "string" && ID.test(id) && id !== "oldname");
        if (ids.length) look.customBadgeIds = [...new Set(ids)].slice(0, 16);
    }
    if (input.tieredBadges && typeof input.tieredBadges === "object" && !Array.isArray(input.tieredBadges)) {
        const tiers = Object.entries(input.tieredBadges as Record<string, unknown>)
            .filter((entry): entry is [string, number] => ID.test(entry[0]) && isInt(entry[1], -1, 32)).slice(0, 16);
        if (tiers.length) look.tieredBadges = Object.fromEntries(tiers);
    }
    if (typeof input.decorationAsset === "string" && /^[\w-]{1,80}$/.test(input.decorationAsset)) look.decorationAsset = input.decorationAsset;
    if (typeof input.profileEffectId === "string" && /^\d{1,25}$/.test(input.profileEffectId)) look.profileEffectId = input.profileEffectId;
    return look;
}

/** A shared look on top of an account's own names and contact details */
export function withLook(current: CustomProfileData, look: CustomProfileData): CustomProfileData {
    const own = Object.fromEntries(IDENTITY_FIELDS.filter(key => current[key] !== undefined).map(key => [key, current[key]]));
    return { ...own, ...look };
}
