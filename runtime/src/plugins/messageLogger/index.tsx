/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Deleted and edited messages stay in the chat. The approach (turning a delete into an update and restyling the row
 * Discord generates for it) follows PalmDevs' message-logger for Revenge (GPL-3.0).
 */

import { t, tx } from "@core/i18n";
import { awaitStorage, createMMKVBackend, createStorage, wrapSync } from "@core/vendetta/storage";
import { findAssetId } from "@lib/api/assets";
import { instead } from "@lib/api/patcher";
import { showToast } from "@lib/ui/toasts";
import { findByName } from "@metro";
import { tokens } from "@metro/common";
import { Button, Text } from "@metro/common/components";
import { useEffect, useState } from "react";
import { processColor, View } from "react-native";

import { definePlugin } from "../api";
import { currentUserId, dispatchSoon, getStore, onAction, subscribe } from "../common";
import { addMessageAction, displayName, getChannel, getGuild, jumpTo } from "../hooks";
import { preview } from "../shared/messages";
import LogList from "../ui/LogList";

interface MessageRecord {
    id: string;
    channel_id: string;
    content: string;
    state: string;
    flags: number;
    author: { id: string; bot?: boolean; };
    mentions?: Array<{ id: string; } | string>;
    mentionEveryone?: boolean;
    mention_everyone?: boolean;
}

/** A message Discord delivered, kept so it can still be logged in chats that aren't open */
interface SeenMessage extends MessageRecord {
    guildId?: string;
    authorName: string;
}

interface Log {
    channelId: string;
    guildId?: string;
    deleted: boolean;
    /** Earlier versions, oldest first */
    edits: MessageRecord[];
}

/** A line of the list on the settings page */
interface Entry {
    key: string;
    id: string;
    channelId: string;
    guildId?: string;
    author: string;
    deleted: boolean;
    content: string;
    before?: string;
    at: number;
    /** Found when Discord reloaded the chat, because Discord wasn't connected when it happened */
    offline?: boolean;
}

const EPHEMERAL = 1 << 6;
const MESSAGE_ROW = 1;
const ROW_CHANGED = 2;
const MAX_LOGS = 1000;
const MAX_EDITS = 25;
const MAX_SEEN = 4000;
const MAX_TEXT = 2000;
const MAX_ENTRIES = 500;
const MAX_SAVED_TEXT = 1000;

const logs = new Map<string, Log>();
/** Rows to send to native again although Discord sees the same record */
const changed = new Set<string>();
/** Messages whose actions go through untouched, while their log is removed */
const bypassed = new Set<string>();
/** Recent messages from every chat, oldest first. Discord's own store only holds the chats that were opened. */
const seen = new Map<string, SeenMessage>();
let entries: Entry[] = [];
let entryKey = 0;
const watchers = new Set<() => void>();
const notify = () => watchers.forEach(watch => watch());
/** The list is kept on the device across restarts; the message copies above stay in memory */
const saved = wrapSync(createStorage<{ items: Entry[]; }>(createMMKVBackend("MOGGCORD_MESSAGE_LOGGER_LIST", { items: [] })));
let saving = false;
/** Nothing is saved before the saved list is read back, which would overwrite it */
let restored = false;

const plugin = definePlugin({
    id: "moggcord.message-logger",
    name: "MessageLogger",
    description: tx("Keeps deleted messages in the chat, shows earlier versions of edited ones and lists them from every chat."),
    popular: 2,
    icon: "TrashIcon",
    tags: ["Chat", "Utility"],
    settings: {
        logDeletes: { type: "boolean", label: tx("Log deleted messages"), default: true },
        logEdits: { type: "boolean", label: tx("Log edited messages"), default: true },
        ignoreBots: { type: "boolean", label: tx("Ignore bots"), description: tx("Don't log messages from bots"), default: false },
        ignoreSelf: { type: "boolean", label: tx("Ignore yourself"), description: tx("Don't log your own messages"), default: false },
        ghostPings: {
            type: "boolean",
            label: tx("Ghost ping alerts"),
            description: tx("Show a notice when someone deletes a message that mentioned you"),
            default: true,
        },
        ignoredUsers: {
            type: "string",
            label: tx("Ignored users"),
            description: tx("User IDs whose messages aren't logged, separated by commas"),
            placeholder: tx("e.g. 123456789012345678, 234567890123456789"),
            default: "",
        },
        ignoredChannels: {
            type: "string",
            label: tx("Ignored channels and servers"),
            description: tx("Channel or server IDs where nothing is logged, separated by commas"),
            placeholder: tx("e.g. 123456789012345678"),
            default: "",
        },
    },
    start({ store, cleanup }) {
        const RowManager = findByName("RowManager");
        if (typeof RowManager?.prototype?.generate !== "function") throw new Error("Discord's message rows weren't found");

        let running = true;
        restored = false;
        void awaitStorage(saved).then(() => { if (running) restore(); }, () => {});

        cleanup(
            () => { running = false; },
            // First, so the copies match what Discord sent before other plugins hide or change anything
            onAction<{ message?: any; guildId?: string; optimistic?: boolean; }>("MESSAGE_CREATE", payload => {
                remember(payload.message, payload.guildId, payload.optimistic === true);
            }, { first: true }),
            onAction("LOAD_MESSAGES_SUCCESS", payload => { reconcile(payload); }, { first: true }),
            subscribe("LOGOUT", forgetAll),
            onAction<{ id: string; channelId: string; guildId?: string; moggcordLocal?: boolean; }>("MESSAGE_DELETE", payload => {
                // Messages other plugins hide from your chat weren't deleted
                if (payload.moggcordLocal || !store.logDeletes) return;
                if (!keepDeleted(payload.channelId, payload.id, payload.guildId)) {
                    logUnopened(payload.channelId, payload.id, payload.guildId);
                    return;
                }
                // Turned into an update, so Discord keeps the message and redraws it
                return { type: "MESSAGE_UPDATE", message: { id: payload.id, channel_id: payload.channelId }, guildId: payload.guildId };
            }),
            onAction<{ ids: string[]; channelId: string; guildId?: string; }>("MESSAGE_DELETE_BULK", payload => {
                if (!store.logDeletes) return;
                const kept = new Set(payload.ids.filter(id => keepDeleted(payload.channelId, id, payload.guildId, true)));
                for (const id of payload.ids) if (!kept.has(id)) logUnopened(payload.channelId, id, payload.guildId, true);
                if (!kept.size) return;
                for (const id of kept) dispatchSoon(redraw(payload.channelId, id, payload.guildId));
                const rest = payload.ids.filter(id => !kept.has(id));
                return rest.length ? { ids: rest } : false;
            }),
            onAction<{ message?: { id: string; channel_id: string; content?: string; }; guildId?: string; }>("MESSAGE_UPDATE", payload => {
                const update = payload.message;
                if (!update?.id || bypassed.has(update.id)) return;
                const kept = seen.get(update.id);
                const record = getMessage(update.channel_id, update.id);
                const source = record ?? kept;
                const edited = !!source?.content && update.content !== undefined && update.content !== source.content;
                if (store.logEdits && source && edited && shouldLog(source, payload.guildId ?? kept?.guildId)) {
                    if (record) {
                        const log = logOf(record, payload.guildId);
                        const snapshot = Object.create(Object.getPrototypeOf(record), {
                            ...Object.getOwnPropertyDescriptors(record),
                            content: { value: record.content, enumerable: true, writable: false, configurable: true }
                        });
                        log.edits.push(snapshot);
                        if (log.edits.length > MAX_EDITS) log.edits.shift();
                    }
                    addEntry(source, payload.guildId ?? kept?.guildId, false, update.content);
                }
                if (kept && typeof update.content === "string") kept.content = update.content.slice(0, MAX_TEXT);
            }),
            addMessageAction({
                key: "message-logger-remove-history",
                icon: "TrashIcon",
                danger: true,
                label: () => t("Remove Message History"),
                visible: message => logs.has(message.id),
                onPress: message => removeHistory(message.id),
            }),
            instead("generate", RowManager.prototype, function (this: any, args: any[], original: Function) {
                const row = original.apply(this, args);
                try {
                    styleRow(row, args[0], (a: any) => original.call(this, a));
                } catch (e) {
                    console.error("[Moggcord] MessageLogger couldn't style a message", e);
                }
                return row;
            }),
            () => {
                const toRestore = [...logs.entries()];
                logs.clear();
                changed.clear();
                forgetAll();
                // Messages deleted while logged are really removed now
                for (const [id, log] of toRestore) if (log.deleted) dispatchSoon({ type: "MESSAGE_DELETE", id, channelId: log.channelId, guildId: log.guildId });
            },
        );
    },
    SettingsComponent: () => <View style={{ gap: 16 }}>
        <Text variant="text-sm/medium" color="text-muted">{t("Messages deleted or edited in any chat Discord receives are listed below, even in chats you haven't opened, and the list is kept after restarts. If your phone paused Discord when a message was deleted, it shows up once Discord reloads that chat, as long as Discord had received the message before. After force-closing, notifications do not keep Message Logger running.")}</Text>
        <Button
            text={t("Clear logged messages")}
            variant="secondary"
            size="md"
            icon={findAssetId("TrashIcon")}
            onPress={() => {
                clearLogs();
                showToast(t("Logged messages cleared"), findAssetId("CheckmarkLargeIcon"));
            }}
        />
        <LoggedMessages />
    </View>,
});

const getMessage = (channelId: string, id: string): MessageRecord | undefined => getStore("MessageStore")?.getMessage?.(channelId, id);

/** Keeps a copy of a delivered message, so a later delete or edit can be logged although its chat isn't open */
function remember(message: any, guildId?: string, optimistic = false) {
    if (typeof message?.id !== "string" || typeof message.channel_id !== "string" || typeof message.content !== "string") return;
    const author = message.author ?? {};
    seen.delete(message.id);
    seen.set(message.id, {
        id: message.id,
        channel_id: message.channel_id,
        guildId: guildId ?? message.guild_id ?? undefined,
        content: message.content.slice(0, MAX_TEXT),
        state: optimistic ? "SENDING" : "SENT",
        flags: Number(message.flags) || 0,
        author: { id: String(author.id ?? ""), bot: author.bot === true },
        authorName: displayName(author),
        mentions: Array.isArray(message.mentions) ? message.mentions.map((m: any) => typeof m === "string" ? m : m?.id).filter(Boolean) : undefined,
        mention_everyone: message.mention_everyone === true || message.mentionEveryone === true,
    });
    if (seen.size > MAX_SEEN) seen.delete(seen.keys().next().value!);
}

/** Logs a delete in a chat Discord hasn't loaded, from the copy kept when the message arrived */
function logUnopened(channelId: string, id: string, guildId?: string, bulk = false) {
    if (bypassed.has(id) || getMessage(channelId, id)) return;
    const message = seen.get(id);
    if (!message || message.state !== "SENT" || message.flags & EPHEMERAL) return;
    if (!shouldLog(message, guildId ?? message.guildId)) return;
    if (entries.some(entry => entry.deleted && entry.id === id)) return;
    addEntry(message, guildId ?? message.guildId, true);
    if (!bulk) alertGhostPing(message);
}

const compareIds = (a: string, b: string) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);

/**
 * Compares a chat Discord loads with the copies kept earlier. Discord loads a gapless stretch of messages, so a copy
 * from inside that stretch that is missing was deleted, and different text was edited, while Discord wasn't connected.
 */
function reconcile(payload: any) {
    const messages: any[] = Array.isArray(payload?.messages) ? payload.messages : [];
    const channelId = payload?.channelId;
    // Copies from Discord's own cache on the phone can be out of date
    const fresh = typeof channelId === "string" && !payload.cached && !payload.isCached && !payload.isStale && !payload.fromCache;
    const ids = messages.map(message => message?.id).filter((id): id is string => typeof id === "string").sort(compareIds);
    if (fresh && ids.length) {
        const { store } = plugin;
        const loaded = new Set(ids);
        const oldest = ids[0], newest = ids[ids.length - 1];
        for (const message of [...seen.values()]) {
            if (message.channel_id !== channelId || message.state !== "SENT" || loaded.has(message.id)) continue;
            if (compareIds(message.id, oldest) < 0 || compareIds(message.id, newest) > 0) continue;
            seen.delete(message.id);
            if (store.logDeletes) logGone(message);
        }
        if (store.logEdits) for (const message of messages) {
            const kept = seen.get(message?.id);
            if (kept?.content && typeof message.content === "string" && message.content !== kept.content && shouldLog(kept, kept.guildId))
                addEntry(kept, kept.guildId, false, message.content, true);
        }
    }
    for (const message of messages) remember(message, payload?.guildId);
}

function logGone(message: SeenMessage) {
    if (bypassed.has(message.id) || message.flags & EPHEMERAL || !shouldLog(message, message.guildId)) return;
    if (entries.some(entry => entry.deleted && entry.id === message.id)) return;
    addEntry(message, message.guildId, true, undefined, true);
}

function addEntry(message: MessageRecord | SeenMessage, guildId: string | undefined, deleted: boolean, after?: string, offline = false) {
    const author = "authorName" in message ? message.authorName : displayName(message.author);
    entries = [{
        // Unique across restarts, because the list is kept
        key: Date.now().toString(36) + "-" + ++entryKey, id: message.id, channelId: message.channel_id, guildId, author, deleted,
        content: deleted ? message.content : after ?? "", before: deleted ? undefined : message.content, at: Date.now(),
        ...(offline && { offline: true }),
    }, ...entries].slice(0, MAX_ENTRIES);
    notify();
    persist();
}

/** Saves the list shortly after it changes, so quick bursts of deletes write once */
function persist() {
    if (saving || !restored) return;
    saving = true;
    setTimeout(() => {
        saving = false;
        saved.items = entries.map(entry => ({
            ...entry, content: entry.content.slice(0, MAX_SAVED_TEXT), ...(entry.before !== undefined && { before: entry.before.slice(0, MAX_SAVED_TEXT) }),
        }));
    }, 800);
}

const isEntry = (value: any): value is Entry => typeof value?.key === "string" && typeof value.id === "string"
    && typeof value.channelId === "string" && typeof value.author === "string" && typeof value.content === "string"
    && typeof value.deleted === "boolean" && typeof value.at === "number";

/** Puts the saved list back after a restart, next to anything logged since */
function restore() {
    restored = true;
    const stored = Array.isArray(saved.items) ? saved.items.filter(isEntry) : [];
    if (stored.length) {
        const known = new Set(entries.map(entry => entry.key));
        entries = [...entries, ...stored.filter(entry => !known.has(entry.key))].sort((a, b) => b.at - a.at).slice(0, MAX_ENTRIES);
        notify();
    }
    // Saves what was logged before the list came back, together with it
    if (entries.length) persist();
}

function forgetAll() {
    seen.clear();
    entries = [];
    saved.items = [];
    notify();
}

function place(entry: Entry) {
    const channel = getChannel(entry.channelId);
    const guildId = channel?.guild_id ?? entry.guildId;
    if (!guildId) return channel?.name || t("Direct Message");
    const name = channel?.name ? "#" + channel.name : t("Unknown channel");
    const guild = getGuild(guildId)?.name;
    return guild ? `${name} · ${guild}` : name;
}

/** Everything logged while Discord was running, newest first, at the bottom of the settings page */
function LoggedMessages() {
    const [, setVersion] = useState(0);
    useEffect(() => {
        const update = () => setVersion(version => version + 1);
        watchers.add(update);
        return () => void watchers.delete(update);
    }, []);
    return <LogList
        title={t("Deleted and edited messages")}
        empty={t("Deleted and edited messages from your chats appear here")}
        entries={entries.map(entry => ({
            key: entry.key,
            icon: entry.deleted ? "TrashIcon" : "PencilIcon",
            label: `${entry.author}: ${entry.deleted ? preview(entry.content || t("No text")) : preview(`${entry.before} → ${entry.content}`)}`,
            subLabel: `${entry.deleted ? entry.offline ? t("Deleted while offline") : t("Deleted")
                : entry.offline ? t("Edited while offline") : t("Edited")} · ${place(entry)} · ${new Date(entry.at).toLocaleString()}`,
            onPress: () => jumpTo(entry.channelId, entry.id),
        }))}
    />;
}

const idList = (value: string) => value.split(/[\s,]+/).filter(Boolean);

function shouldLog(record: MessageRecord, guildId?: string) {
    const { store } = plugin;
    if (store.ignoreBots && record.author?.bot) return false;
    if (store.ignoreSelf && record.author?.id === currentUserId()) return false;
    if (idList(store.ignoredUsers).includes(record.author?.id)) return false;
    const places = idList(store.ignoredChannels);
    if (places.length) {
        const channel = getStore("ChannelStore")?.getChannel?.(record.channel_id);
        if (places.includes(record.channel_id) || (channel?.parent_id && places.includes(channel.parent_id))) return false;
        if (places.includes(guildId ?? channel?.guild_id)) return false;
    }
    return true;
}

function logOf(record: MessageRecord, guildId?: string) {
    let log = logs.get(record.id);
    if (!log) {
        log = { channelId: record.channel_id, guildId, deleted: false, edits: [] };
        logs.set(record.id, log);
        // The oldest log goes first; its message is really deleted if it was
        if (logs.size > MAX_LOGS) {
            const [oldestId, oldest] = logs.entries().next().value!;
            logs.delete(oldestId);
            if (oldest.deleted) dispatchSoon({ type: "MESSAGE_DELETE", id: oldestId, channelId: oldest.channelId, guildId: oldest.guildId });
        }
    }
    return log;
}

function keepDeleted(channelId: string, id: string, guildId?: string, bulk = false) {
    if (bypassed.has(id)) return false;
    const record = getMessage(channelId, id);
    if (!record) return false;
    // Your own deletes are dispatched again once the server confirms them
    if (logs.get(id)?.deleted) return true;
    // Unsent and ephemeral messages are dismissed, not deleted
    if (record.state !== "SENT" || record.flags & EPHEMERAL) return false;
    if (!shouldLog(record, guildId)) return false;

    logOf(record, guildId).deleted = true;
    changed.add(id);
    addEntry(record, guildId, true);
    if (!bulk) alertGhostPing(record);
    return true;
}

function alertGhostPing(record: MessageRecord) {
    if (!plugin.store.ghostPings) return;
    const me = currentUserId();
    if (!me || record.author?.id === me) return;
    const mentioned = record.mentions?.some(m => (typeof m === "string" ? m : m?.id) === me)
        || record.mentionEveryone || record.mention_everyone;
    if (!mentioned) return;
    const author = getStore("UserStore")?.getUser?.(record.author.id);
    showToast(t("{user} mentioned you and deleted the message", { user: author?.globalName ?? author?.username ?? record.author.id }), findAssetId("AtIcon"));
}

const redraw = (channelId: string, id: string, guildId?: string) => ({ type: "MESSAGE_UPDATE", guildId, message: { id, channel_id: channelId } });

/** Forgets a message's log: a deleted message goes from the chat, an edited one loses its earlier versions */
export function removeHistory(id: string) {
    const log = logs.get(id);
    if (!log) return;
    logs.delete(id);
    changed.add(id);
    bypassed.add(id);
    dispatchSoon(log.deleted
        ? { type: "MESSAGE_DELETE", id, channelId: log.channelId, guildId: log.guildId }
        : redraw(log.channelId, id, log.guildId));
    setTimeout(() => bypassed.delete(id), 50);
}

export function clearLogs() {
    for (const id of [...logs.keys()]) removeHistory(id);
    entries = [];
    saved.items = [];
    notify();
}

let criticalColor: number | undefined;
function deletedColor() {
    if (criticalColor !== undefined) return criticalColor;
    try {
        const theme = getStore("ThemeStore")?.theme;
        const resolved = tokens.internal?.resolveSemanticColor?.(theme, tokens.colors.TEXT_FEEDBACK_CRITICAL ?? tokens.colors.TEXT_DANGER);
        criticalColor = processColor(resolved ?? "#F23F43") as number;
    } catch {
        criticalColor = processColor("#F23F43") as number;
    }
    return criticalColor;
}

const text = (content: string) => ({ type: "text", content });

function styleRow(row: any, args: { message: MessageRecord; }, generate: (args: any) => any) {
    const message = row?.type === MESSAGE_ROW ? row.message : undefined;
    if (!message) return;

    // Discord sees the same record, so it wouldn't send the row to native again on its own
    if (changed.delete(message.id)) row.changeType = ROW_CHANGED;

    const log = logs.get(message.id);
    if (!log) return;

    if (log.edits.length && Array.isArray(message.content)) {
        const history = log.edits.flatMap(record => {
            const old = generate({ ...args, message: record })?.message?.content ?? [text(record.content)];
            return [...old, text(` (${t("edited")})\n`)];
        });
        message.content = [...history, ...message.content];
    }

    if (log.deleted) {
        criticalColor = undefined;
        const color = deletedColor();
        message.textColor = color;
        message.timestampColor = color;
        // Shown where Discord puts "(edited)"
        message.edited = t("deleted");
        message.editedColor = color;
    }
}

export default plugin;
