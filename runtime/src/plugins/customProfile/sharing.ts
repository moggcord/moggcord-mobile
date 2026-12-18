/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * Custom Profiles shared between Moggcord users, the way Moggcord PC shares them, with Discord itself as the place
 * they're kept. Saving a profile posts one message to the profiles channel in the Moggcord server and deletes the one
 * it replaces, and every Moggcord user in that server reads the channel. Discord vouches for who wrote each message, so
 * nobody can publish a profile for someone else, and nothing goes to a server of Moggcord's.
 */

import { awaitStorage, createMMKVBackend, createStorage, wrapSync } from "@core/vendetta/storage";

import { getStore, subscribe } from "../common";
import { api, getGuild } from "../hooks";
import { base64ToBytes } from "../shared/audio";
import type { CustomProfileData } from "./data";
import { type ProfileFile, PROFILES_CHANNEL_ID, PROFILES_GUILD_ID, readProfileMessage, sanitizeShared, writeProfileMessage } from "./profileMessage";

/** Read the whole channel again this often, which also drops profiles whose messages were deleted */
const FULL_SYNC_EVERY = 12 * 60 * 60 * 1000;
/** Pick up new profiles this often, in case Discord said nothing about the channel */
const SYNC_EVERY = 10 * 60 * 1000;
/** The first read waits this long: Discord has enough to do right after it starts */
const FIRST_SYNC_AFTER = 15000;
/**
 * When Discord only says the channel has a newer message, each client reads it after a random moment up to this long,
 * so the Moggcord users online don't all ask Discord in the same second
 */
const PASSIVE_SPREAD = 3000;
/** Between pages of the channel, to stay well inside Discord's limits */
const PAGE_DELAY = 500;
/** The server list arrives a moment after Discord connects */
const PENDING_AFTER = 20000;
const PAGE_SIZE = 100;
const SNOWFLAKE = /^\d{1,25}$/;

interface SharedEntry {
    /** The message it came from; a newer message from the same person replaces it */
    m: string;
    d: CustomProfileData;
}

interface SharedCache {
    channel: string;
    /** The newest message read, where the next sync starts */
    newest: string | null;
    fullAt: number;
    profiles: Record<string, SharedEntry>;
}

/** Per account: a fingerprint of what it last shared from here (f), the message that holds it (m) and its channel (c) */
type Published = Record<string, { f: string; m?: string; c?: string; }>;

interface Logger {
    warn(...args: unknown[]): void;
    error(...args: unknown[]): void;
}

const saved = wrapSync(createStorage<{ cache?: SharedCache; published: Published; joinAsked?: boolean; }>(
    createMMKVBackend("MOGGCORD_CUSTOM_PROFILE_SHARED", { published: {} })));

const emptyCache = (): SharedCache => ({ channel: PROFILES_CHANNEL_ID, newest: null, fullAt: 0, profiles: {} });
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value));

let cache = emptyCache();
let logger: Logger = console;
let onChange: (userIds: string[]) => void = () => { };
/** The signed-in account and its profile as it may be shared, or null without one */
let getMine: () => { id: string; data: CustomProfileData | null; } | null = () => null;
/**
 * Takes in the profile this account saved on another device (null: taken back there). Returns whether it did: a look
 * copied from someone else stays
 */
let adoptMine: (data: CustomProfileData | null) => boolean = () => false;
/** Following this account's profile from other devices, one change at a time */
let following: Promise<void> = Promise.resolve();
let stops: (() => void)[] = [];
let syncing: Promise<void> | undefined;
let syncTimer: ReturnType<typeof setInterval> | undefined;
let firstSyncTimer: ReturnType<typeof setTimeout> | undefined;
let passiveTimer: ReturnType<typeof setTimeout> | undefined;
let pendingTimer: ReturnType<typeof setTimeout> | undefined;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
/** When a save that slow mode turned away goes out, or 0 */
let retryAt = 0;
/** The newest message id a read was already started for, so the same one never starts another */
let askedFor: string | null = null;

const loaded = () => awaitStorage(saved);

export const isInProfilesServer = () => !!getGuild(PROFILES_GUILD_ID);
/** Another Moggcord user's shared profile, or null */
export const getSharedProfile = (userId: string) => cache.profiles[userId]?.d ?? null;
/** When a save that the channel's slow mode turned away is sent again, or 0 */
export const sharingRetryAt = () => retryAt;

/** Whether the user was already asked to join the Moggcord server after a save; asks only once */
export function askJoinOnce() {
    if (saved.joinAsked) return false;
    saved.joinAsked = true;
    return true;
}

const save = () => {
    saved.cache = plain(cache);
};

// ---- Reading the channel -------------------------------------------------------------------------------------------

const newer = (a: string, b: string) => a.length !== b.length ? a.length > b.length : a > b;

/** Takes a message into the cache, if it's newer than what its author had. Returns whether anything changed */
function takeMessage(message: any): boolean {
    const author = message?.author?.id;
    if (typeof author !== "string" || typeof message.id !== "string" || typeof message.content !== "string") return false;
    if (cache.newest == null || newer(message.id, cache.newest)) cache.newest = message.id;

    const current = cache.profiles[author];
    if (current && !newer(message.id, current.m)) return false;
    const data = readProfileMessage(message.content, message.attachments);
    if (!data) return false;
    cache.profiles[author] = { m: message.id, d: data };
    return true;
}

function dropMessage(messageId: string) {
    const author = Object.keys(cache.profiles).find(id => cache.profiles[id].m === messageId);
    if (author) delete cache.profiles[author];
    return author;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function fetchPage(query: string) {
    const page = await api("get", `/channels/${PROFILES_CHANNEL_ID}/messages?limit=${PAGE_SIZE}${query}`);
    return Array.isArray(page) ? page : [];
}

/** Reads what's new in the channel, or all of it when it's been a while, so deleted profiles drop out too */
async function sync() {
    if (!isInProfilesServer()) return;
    const full = !cache.newest || Date.now() - cache.fullAt > FULL_SYNC_EVERY || cache.channel !== PROFILES_CHANNEL_ID;
    const before = new Map(Object.entries(cache.profiles).map(([id, entry]) => [id, entry.m]));

    if (full) {
        const old = cache;
        cache = { ...emptyCache(), fullAt: Date.now() };
        try {
            let oldest: string | undefined;
            for (;;) {
                const page = await fetchPage(oldest ? `&before=${oldest}` : "");
                for (const message of page) takeMessage(message);
                if (page.length < PAGE_SIZE) break;
                oldest = page[page.length - 1].id;
                await sleep(PAGE_DELAY);
            }
        } catch (e) {
            // Keep what there was rather than showing nobody's profile
            cache = old;
            throw e;
        }
    } else {
        let after = cache.newest!;
        for (;;) {
            const page = await fetchPage(`&after=${after}`);
            for (const message of page) takeMessage(message);
            if (page.length < PAGE_SIZE) break;
            after = page.reduce((max: string, message: any) => newer(message.id, max) ? message.id : max, after);
            await sleep(PAGE_DELAY);
        }
    }

    const changed = [...new Set([...before.keys(), ...Object.keys(cache.profiles)])].filter(id => before.get(id) !== cache.profiles[id]?.m);
    if (changed.length) {
        onChange(changed);
        save();
    }
    // Only reading the whole channel shows that this account's profile is gone
    await followMine(full);
}

export function syncSoon() {
    syncing ??= sync()
        .catch(e => logger.warn("Couldn't read shared profiles", e))
        .finally(() => syncing = undefined);
    return syncing;
}

// Discord sends the channel's messages live to members, so new and changed profiles show without waiting for a sync
function onMessage({ message, channelId }: any) {
    if ((channelId ?? message?.channel_id) !== PROFILES_CHANNEL_ID || !takeMessage(message)) return;
    onChange([message.author.id]);
    save();
    if (message.author.id === getMine()?.id) void followMine(false);
}

function onMessageDelete({ id, channelId }: any) {
    if (channelId !== PROFILES_CHANNEL_ID) return;
    const author = dropMessage(id);
    if (!author) return;
    onChange([author]);
    save();
    if (author === getMine()?.id) void followMine(true);
}

// ---- This account's profile on its other devices -------------------------------------------------------------------

/** A picture on Discord's servers as a data: link, so it stays after the message it came with is replaced */
async function keepPicture(url: string): Promise<string> {
    try {
        const response = await fetch(url);
        if (!response.ok) return url;
        const blob = await response.blob();
        const read: string = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(blob);
        });
        const base64 = read.slice(read.indexOf(",") + 1);
        const type = /^data:(image\/(?:png|jpeg|gif|webp))[;,]/.exec(read)?.[1]
            ?? `image/${/\.(png|gif|webp)(?:\?|$)/i.exec(url)?.[1]?.toLowerCase() ?? "jpeg"}`;
        return base64 ? `data:${type};base64,${base64}` : url;
    } catch (e) {
        logger.warn("Couldn't keep a profile picture", e);
        return url;
    }
}

const remember = (myId: string, data: CustomProfileData | null, messageId: string | undefined) => {
    saved.published = { ...plain(saved.published ?? {}), [myId]: { f: fingerprint(data), m: messageId, c: PROFILES_CHANNEL_ID } };
};

/**
 * Saving the profile on another device (a PC, or this account on another phone) posts a newer message. When nothing
 * saved here is still waiting to go out, this device takes that profile in, so every device shows the same one. When
 * the whole channel was read and the profile is gone, it was taken back elsewhere: it's turned off here, not deleted
 */
function followMine(gone: boolean) {
    following = following.then(() => follow(gone)).catch(e => logger.warn("Couldn't take in the profile from another device", e));
    return following;
}

async function follow(gone: boolean) {
    const mine = getMine();
    if (!mine) return;
    await loaded();
    const last = saved.published?.[mine.id];
    // Something saved here hasn't gone out yet, so this device's profile is the newest
    if (last ? last.f !== fingerprint(mine.data) : mine.data) return;

    const entry = cache.profiles[mine.id];
    if (entry) {
        if (entry.m === last?.m || (last?.m && !newer(entry.m, last.m))) return;
        const data: CustomProfileData = { ...entry.d };
        for (const key of ["avatar", "banner"] as const) {
            if (data[key]) data[key] = await keepPicture(data[key]!);
        }
        const now = getMine();
        // Saved here, switched accounts or replaced again meanwhile
        if (now?.id !== mine.id || fingerprint(now.data) !== fingerprint(mine.data) || cache.profiles[mine.id]?.m !== entry.m) return;
        if (!adoptMine(data)) return;
        remember(mine.id, getMine()?.data ?? data, entry.m);
    } else if (gone && last?.m && mine.data) {
        if (!adoptMine(null)) return;
        remember(mine.id, null, undefined);
    }
}

/** The channel's newest message id, as far as Discord has told this client, or null */
function latestKnown(event?: any): string | null {
    const ids: unknown[] = [getStore("ReadStateStore")?.lastMessageId?.(PROFILES_CHANNEL_ID)];
    for (const channel of Array.isArray(event?.channels) ? event.channels : []) {
        if (channel?.id === PROFILES_CHANNEL_ID) ids.push(channel.lastMessageId ?? channel.last_message_id);
    }
    return (ids.filter(id => typeof id === "string" && SNOWFLAKE.test(id)) as string[])
        .reduce<string | null>((max, id) => !max || newer(id, max) ? id : max, null);
}

/**
 * In a big server Discord doesn't send every member every message, only each channel's newest message id now and then.
 * A newer one here means someone shared a profile. Once per id: when the newest message was deleted, the id stays
 * behind, and it mustn't start a read every time Discord repeats it
 */
function onPassiveUpdate(event?: any) {
    const latest = latestKnown(event);
    if (!latest || latest === askedFor || (cache.newest && !newer(latest, cache.newest)) || passiveTimer) return;
    askedFor = latest;
    passiveTimer = setTimeout(() => {
        passiveTimer = undefined;
        void syncSoon();
    }, 300 + Math.random() * PASSIVE_SPREAD);
}

/**
 * Loads the cached profiles, and with `read`, keeps them up to date from the channel. Once Discord is connected, the
 * signed-in account's profile is shared if it changed since it last was: saved before joining the server, saved on
 * another account, or saved while sharing failed
 */
export async function startSharing(options: { changed: (userIds: string[]) => void; read: boolean; mine: typeof getMine; adopt?: typeof adoptMine; logger?: Logger; }) {
    onChange = options.changed;
    getMine = options.mine;
    adoptMine = options.adopt ?? (() => false);
    logger = options.logger ?? console;
    stops.push(subscribe("CONNECTION_OPEN", sharePendingSoon));
    sharePendingSoon();

    await loaded();
    cache = emptyCache();
    const stored = saved.cache;
    if (stored?.profiles && stored.channel === PROFILES_CHANNEL_ID) {
        // What was cached was checked when it came in, but it's checked again: the cache is a file anyone can edit
        cache = { ...emptyCache(), newest: typeof stored.newest === "string" ? stored.newest : null, fullAt: Number(stored.fullAt) || 0 };
        for (const [id, entry] of Object.entries(plain(stored.profiles))) {
            const data = sanitizeShared(entry?.d);
            if (data && SNOWFLAKE.test(id) && typeof entry.m === "string" && SNOWFLAKE.test(entry.m)) cache.profiles[id] = { m: entry.m, d: data };
        }
        if (Object.keys(cache.profiles).length) onChange(Object.keys(cache.profiles));
    }
    if (!options.read) return;

    stops.push(
        subscribe("MESSAGE_CREATE", onMessage),
        subscribe("MESSAGE_UPDATE", onMessage),
        subscribe("MESSAGE_DELETE", onMessageDelete),
        subscribe("PASSIVE_UPDATE_V2", onPassiveUpdate),
    );
    syncTimer = setInterval(syncSoon, SYNC_EVERY);
    firstSyncTimer = setTimeout(syncSoon, FIRST_SYNC_AFTER);
}

export function stopSharing() {
    for (const stop of stops.splice(0)) stop();
    for (const timer of [firstSyncTimer, passiveTimer, pendingTimer, retryTimer]) clearTimeout(timer);
    clearInterval(syncTimer);
    passiveTimer = undefined;
    askedFor = null;
    retryAt = 0;
    getMine = () => null;
    adoptMine = () => false;
    const ids = Object.keys(cache.profiles);
    cache = { ...cache, profiles: {} };
    if (ids.length) onChange(ids);
    onChange = () => { };
}

// ---- Publishing ----------------------------------------------------------------------------------------------------

/** Short fingerprint of what was shared, so no copy of it has to be kept */
function fingerprint(data: CustomProfileData | null) {
    // A picture sent as a file is only named in the text, so its size counts too
    const text = data ? `${writeProfileMessage(data).content}${data.avatar?.length ?? 0}:${data.banner?.length ?? 0}` : "";
    let hash = 2166136261;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
    return `${(hash >>> 0).toString(36)}.${text.length}`;
}

function sharePendingSoon() {
    clearTimeout(pendingTimer);
    pendingTimer = setTimeout(() => sharePending().catch(e => logger.warn("Couldn't share the profile", e)), PENDING_AFTER);
}

async function sharePending() {
    const mine = getMine();
    if (!mine || !isInProfilesServer()) return;
    await loaded();
    const last = saved.published?.[mine.id];
    // Nothing was ever shared and there's nothing to share: nothing to do
    if (!mine.data && last === undefined) return;
    // Shared already, to this channel. After the channel changed, every profile goes to the new one once
    if (last?.f === fingerprint(mine.data) && last.c === PROFILES_CHANNEL_ID) return;
    await publishProfile(mine.id, mine.data);
}

/** Uploads a profile's pictures the way Discord uploads attachments, for the message that names them */
async function upload(files: ProfileFile[]) {
    if (!files.length) return [];
    const pictures = files.map(file => ({ ...file, bytes: base64ToBytes(file.base64) }));
    const slots: any[] = (await api("post", `/channels/${PROFILES_CHANNEL_ID}/attachments`, {
        files: pictures.map((file, index) => ({ id: String(index), filename: file.name, file_size: file.bytes.byteLength })),
    }))?.attachments ?? [];
    return Promise.all(pictures.map(async (file, index) => {
        const slot = slots.find(candidate => String(candidate?.id) === String(index)) ?? slots[index];
        if (!slot?.upload_url || !slot.upload_filename) throw new Error("Discord didn't give a place to upload the picture");
        // A copy of exactly the file's bytes, since React Native sends the whole buffer behind a view
        const uploaded = await fetch(slot.upload_url, { method: "PUT", headers: { "Content-Type": file.type }, body: file.bytes.slice() as any });
        if (!uploaded.ok) throw new Error(`Uploading ${file.name} failed (${uploaded.status})`);
        return { id: String(index), filename: file.name, uploaded_filename: slot.upload_filename };
    }));
}

export type PublishResult = "published" | "not-member" | "too-long" | "later" | "failed";

/**
 * Shares this account's profile: posts the new message, then deletes the ones it replaces. With null, the profile is
 * taken back. The channel's slow mode can turn a quick second save away; the newest one is sent again once it may be
 * (sharingRetryAt says when)
 */
export async function publishProfile(myId: string, data: CustomProfileData | null): Promise<PublishResult> {
    clearTimeout(retryTimer);
    retryAt = 0;
    if (!isInProfilesServer()) return "not-member";
    await loaded();

    // The message the channel shows for this account, and the one this phone last posted, when that's another:
    // posted while the channel wasn't being read, or before a newer one from another device
    const previous = new Set([cache.profiles[myId]?.m, saved.published?.[myId]?.m].filter(Boolean) as string[]);
    let posted: string | undefined;
    try {
        if (data) {
            const { content, files, fits } = writeProfileMessage(data);
            if (!fits) return "too-long";
            const attachments = await upload(files);
            const body = await api("post", `/channels/${PROFILES_CHANNEL_ID}/messages`, {
                content,
                // No pings, no link previews
                flags: (1 << 2) | (1 << 12),
                allowed_mentions: { parse: [] },
                ...attachments.length ? { attachments } : {},
            });
            if (body?.id) {
                posted = String(body.id);
                takeMessage({ ...body, id: posted, content, author: { id: myId } });
            }
        } else {
            delete cache.profiles[myId];
        }
        for (const id of previous) {
            if (id !== posted) await api("del", `/channels/${PROFILES_CHANNEL_ID}/messages/${id}`).catch(e => logger.warn("Couldn't delete an old profile message", e));
        }
        onChange([myId]);
        save();
        remember(myId, data, posted);
        return "published";
    } catch (e: any) {
        const wait = Number(e?.body?.retry_after);
        if (e?.status === 429 && Number.isFinite(wait)) {
            const delay = (Math.max(0, wait) + 2) * 1000;
            retryAt = Date.now() + delay;
            retryTimer = setTimeout(() => void publishProfile(myId, data), delay);
            return "later";
        }
        logger.error("Couldn't share the profile", e);
        return "failed";
    }
}
