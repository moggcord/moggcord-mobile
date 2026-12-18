/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * The message that shares a Custom Profile with every Moggcord user, on phones and PCs: "mcp1 <json>" in the profiles
 * channel of the Moggcord server, one per person. This is Moggcord PC's format (customProfile/sharing.ts there), and
 * every field is checked exactly as it checks them, so a profile reads the same on both.
 */

import { BADGES, type CustomProfileData, FLAG, SPECIAL_BADGES, TIERED_BADGES } from "./data";

export const PROFILES_GUILD_ID = "1508856416138694686";
export const PROFILES_CHANNEL_ID = "1578555382291238993";
export const PROFILES_INVITE = "https://discord.gg/moggcord";

/** Starts every profile message, with the format's version, so a later format can sit next to this one */
const PREFIX = "mcp1 ";
export const MAX_CONTENT = 2000;

/** A picture the phone keeps itself, as the photo picker gives it */
const PICTURE = /^data:(image\/(png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)$/;

/** A picture that goes along with a profile message as a file, named in the text as "att:<name>" */
export interface ProfileFile {
    name: string;
    type: string;
    base64: string;
}

export const isProfileMessage = (content: unknown): content is string => typeof content === "string" && content.startsWith(PREFIX);

/**
 * Only the characters Discord's own picture links are made of. Moggcord PC puts shared picture links inside CSS url(),
 * where a quote, a parenthesis or a comma could end the link and start another, so none of those get through
 */
const DISCORD_CDN = /^https:\/\/(?:cdn\.discordapp\.com|media\.discordapp\.net)\/[\w\-./?=&%]{1,600}$/;
const TOKEN = /^[\w.-]{1,80}$/;
const SNOWFLAKE = /^\d{1,25}$/;
const ASSET_PATH = /^(?!.*\.\.)[\w\-./]{1,160}$/;
/** Discord names its nameplate palettes like crimson or bubble_gum */
const PALETTE = /^[a-z_]{1,40}$/;
/** Control characters and the invisible marks that hide text or flip its direction. The zero-width joiner stays: emoji are joined with it */
const UNPRINTABLE = /[\u0000-\u001F\u007F-\u009F\u200B\u200C\u200E\u200F\u2028-\u202E\u2060-\u2064\u2066-\u206F\uFEFF]/g;
const UNPRINTABLE_IN_BIO = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u200B\u200C\u200E\u200F\u2028-\u202E\u2060-\u2064\u2066-\u206F\uFEFF]/g;
/** The badge bits CustomProfile knows. The other bits mean something else to Discord: system account, verified bot, spammer */
const BADGE_BITS = Object.values(FLAG).reduce((bits, flag) => bits | flag, 0);

const own = (object: object, key: string) => Object.prototype.hasOwnProperty.call(object, key);

/** A string of at most max characters, without the characters nobody can see */
const text = (value: unknown, max: number, unprintable = UNPRINTABLE) => {
    if (typeof value !== "string" || value.length > max) return undefined;
    const clean = value.replace(unprintable, "");
    return clean.trim() ? clean : undefined;
};
const int = (value: unknown, min: number, max: number) => Number.isInteger(value) && (value as number) >= min && (value as number) <= max ? value as number : undefined;
const matching = (value: unknown, pattern: RegExp) => typeof value === "string" && pattern.test(value) ? value : undefined;
/** A calendar day as the date field stores it, one that exists */
const day = (value: unknown) => {
    const date = matching(value, /^\d{4}-\d{2}-\d{2}$/);
    const time = date ? new Date(`${date}T12:00:00Z`) : null;
    return time && !Number.isNaN(time.getTime()) && time.toISOString().startsWith(date!) ? date : undefined;
};

/**
 * Keeps only what a shared profile may set, each of the right type and size. Everyone's client reads these messages,
 * so pictures must be on Discord's own servers (anything else would tell a stranger who looked at the profile), and
 * email and phone never come from someone else
 */
export function sanitizeShared(raw: unknown): CustomProfileData | null {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const r = raw as Record<string, unknown>;
    const out: CustomProfileData = {};

    const set = <K extends keyof CustomProfileData>(key: K, value: CustomProfileData[K] | undefined) => {
        if (value !== undefined) out[key] = value;
    };

    set("username", text(r.username, 32));
    set("globalName", text(r.globalName, 32));
    set("bio", text(r.bio, 400, UNPRINTABLE_IN_BIO));
    set("pronouns", text(r.pronouns, 40));
    set("oldName", text(r.oldName, 32));
    set("avatar", matching(r.avatar, DISCORD_CDN));
    set("banner", matching(r.banner, DISCORD_CDN));
    set("accentColor", int(r.accentColor, 0, 0xFFFFFF));
    set("accentColor2", int(r.accentColor2, 0, 0xFFFFFF));
    const flags = int(r.badgeFlags, 0, 0x7FFFFFFF);
    if (flags !== undefined && (flags & BADGE_BITS) !== 0) out.badgeFlags = flags & BADGE_BITS;
    set("nitroLevel", int(r.nitroLevel, 0, 20));
    set("nitroSince", matching(r.nitroSince, /^\d{4}-\d{2}-\d{2}$/));
    set("createdAt", day(r.createdAt));
    set("boostMonths", int(r.boostMonths, 0, 30));
    if (typeof r.nitro === "boolean") out.nitro = r.nitro;
    set("decorationAsset", matching(r.decorationAsset, TOKEN));
    set("profileEffectId", matching(r.profileEffectId, SNOWFLAKE));
    set("profileFrameId", matching(r.profileFrameId, SNOWFLAKE));

    if (Array.isArray(r.customBadgeIds) && r.customBadgeIds.length <= 40) {
        // Only badges CustomProfile has, as their own properties: "constructor" and its kind name none
        const known = (id: unknown): id is string => typeof id === "string" && (own(SPECIAL_BADGES, id) || BADGES.some(badge => String(badge.flag) === id));
        const ids = [...new Set(r.customBadgeIds.filter(known))];
        if (ids.length) out.customBadgeIds = ids;
    }
    if (r.tieredBadges && typeof r.tieredBadges === "object" && !Array.isArray(r.tieredBadges)) {
        const tiers: Record<string, number> = {};
        for (const [key, tier] of Object.entries(r.tieredBadges).slice(0, 20)) {
            const type = TIERED_BADGES.find(type => type.key === key);
            if (type && int(tier, 0, type.tiers.length - 1) !== undefined) tiers[key] = tier as number;
        }
        if (Object.keys(tiers).length) out.tieredBadges = tiers;
    }

    const plate = r.nameplate as Record<string, unknown> | undefined;
    if (plate && typeof plate === "object") {
        const skuId = matching(plate.skuId, SNOWFLAKE), asset = matching(plate.asset, ASSET_PATH);
        if (skuId && asset) {
            const nameplate: NonNullable<CustomProfileData["nameplate"]> = { skuId, asset };
            const label = text(plate.label, 80), palette = matching(plate.palette, PALETTE);
            if (label) nameplate.label = label;
            if (palette) nameplate.palette = palette;
            out.nameplate = nameplate;
        }
    }

    const styles = r.displayNameStyles as Record<string, unknown> | undefined;
    if (styles && typeof styles === "object" && Array.isArray(styles.colors) && styles.colors.length <= 4) {
        const fontId = int(styles.fontId, 0, 1000000), effectId = int(styles.effectId, 0, 1000000);
        const colors = styles.colors.filter(color => int(color, 0, 0xFFFFFF) !== undefined) as number[];
        if (fontId !== undefined && effectId !== undefined) out.displayNameStyles = { fontId, effectId, colors };
    }

    return Object.keys(out).length ? out : null;
}

/** A profile message's text and pictures, as the profile it describes, or null when it isn't one */
export function readProfileMessage(content: unknown, attachments: unknown = []): CustomProfileData | null {
    if (!isProfileMessage(content)) return null;
    let raw: any;
    try {
        raw = JSON.parse(content.slice(PREFIX.length));
    } catch {
        return null;
    }
    if (!raw || typeof raw !== "object") return null;
    // Moggcord PC uploads pictures from the computer with the message and names them "att:<file name>"
    const files = Array.isArray(attachments) ? attachments : [];
    for (const key of ["avatar", "banner"] as const) {
        const ref = raw[key];
        if (typeof ref === "string" && ref.startsWith("att:")) raw[key] = files.find(file => file?.filename === ref.slice(4))?.url;
    }
    return sanitizeShared(raw);
}

/**
 * The message that shares a profile: what others may see of it, as compact JSON. Pictures picked on the phone go along
 * as files, which the text names. Links to pictures anywhere but Discord stay on the phone, since only pictures on
 * Discord's servers can be shown to others (`picturesLeftOut` says when). Too long, the bio is shortened, then left out
 */
export function writeProfileMessage(data: CustomProfileData) {
    const shared: Record<string, unknown> = { ...data };
    for (const key of ["email", "phone", "copiedUserId"]) delete shared[key];
    const files: ProfileFile[] = [];
    let picturesLeftOut = false;
    for (const key of ["avatar", "banner"] as const) {
        const value = data[key];
        if (!value || DISCORD_CDN.test(value)) continue;
        // A picture from the phone goes along as a file, the way Moggcord PC sends its pictures
        const picture = PICTURE.exec(value);
        if (picture) {
            const name = `${key}.${picture[2] === "jpeg" ? "jpg" : picture[2]}`;
            files.push({ name, type: picture[1], base64: picture[3] });
            shared[key] = `att:${name}`;
            continue;
        }
        delete shared[key];
        picturesLeftOut = true;
    }

    let content = PREFIX + JSON.stringify(shared);
    if (content.length > MAX_CONTENT && typeof shared.bio === "string") {
        shared.bio = shared.bio.slice(0, Math.max(0, shared.bio.length - (content.length - MAX_CONTENT) - 1));
        content = PREFIX + JSON.stringify(shared);
    }
    if (content.length > MAX_CONTENT) {
        delete shared.bio;
        content = PREFIX + JSON.stringify(shared);
    }
    return { content, files, fits: content.length <= MAX_CONTENT, picturesLeftOut };
}
