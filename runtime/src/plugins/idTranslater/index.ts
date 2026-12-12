/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * IDs in messages shown as the mentions and links they stand for, like Moggcord PC's ID Translater. Only what is
 * drawn changes, not the message: the message's row gets the content Discord draws for its text with the IDs
 * translated, made the way MessageLogger draws a message's earlier versions. Row decorators can't do this, as only
 * Discord's row generator turns text into mentions you can tap.
 */

import { tx } from "@core/i18n";
import { instead } from "@lib/api/patcher";
import { findByName } from "@metro";

import { definePlugin } from "../api";
import { currentUserId, dispatchSoon, guildRoles } from "../common";
import { currentChannelId, getChannel, getUser, loadedMessages, messageLink } from "../hooks";

const MESSAGE_ROW = 1;
// Tells native the row changed, though Discord thinks it's the same message
const ROW_CHANGED = 2;

interface Options {
    translateUserIds: boolean;
    translateChannelIds: boolean;
    translateRoleIds: boolean;
    translateMessageIds: boolean;
    translateOwnMessages: boolean;
    minIdLength: number;
    maxIdLength: number;
}

// Roles are looked up in the current channel's server
function isRoleId(id: string, channelId: string) {
    const guildId = getChannel(channelId)?.guild_id;
    return !!guildId && guildRoles(guildId)[id] !== undefined;
}

// Already inside a mention or a URL?
function isIdInContext(content: string, id: string, index: number): boolean {
    const before = content.substring(Math.max(0, index - 5), index);
    const after = content.substring(index + id.length, Math.min(content.length, index + id.length + 5));

    // Part of a mention
    if (before.includes("<@") || before.includes("<#") || before.includes("<@&")) return true;
    // Part of a URL
    if (/[:/.]/.test(before) || /[:/.]/.test(after)) return true;
    // Right next to @ or #
    return before.endsWith("@") || before.endsWith("#") || after.startsWith("@") || after.startsWith("#");
}

const idPatterns = new Map<string, RegExp>();

// Snowflakes are 17-19 digits
function idPattern(min: number, max: number) {
    // Lengths the wrong way round would make the pattern invalid
    const [low, high] = [Math.min(min, max), Math.max(min, max)];
    const key = `${low},${high}`;
    let pattern = idPatterns.get(key);
    if (!pattern) idPatterns.set(key, pattern = new RegExp(`\\b\\d{${low},${high}}\\b`, "g"));
    pattern.lastIndex = 0;
    return pattern;
}

export function translateIds(content: string, channelId: string | undefined, options: Options): string {
    if (!content) return content;
    const { translateUserIds, translateChannelIds, translateRoleIds, translateMessageIds } = options;
    if (!translateUserIds && !translateChannelIds && !translateRoleIds && !translateMessageIds) return content;

    const idRegex = idPattern(options.minIdLength, options.maxIdLength);
    const replacements = new Map<string, string>();
    const matches: Array<{ id: string; index: number; }> = [];

    for (let match = idRegex.exec(content); match; match = idRegex.exec(content)) {
        const id = match[0];
        if (isIdInContext(content, id, match.index) || replacements.has(id)) continue;

        let replacement: string | null = null;
        if (translateUserIds && getUser(id)) replacement = `<@${id}>`;
        else if (translateChannelIds && getChannel(id)) replacement = `<#${id}>`;
        else if (translateRoleIds && channelId && isRoleId(id, channelId)) replacement = `<@&${id}>`;
        else if (translateMessageIds && channelId) replacement = messageLink(channelId, id);

        if (replacement) {
            replacements.set(id, replacement);
            matches.push({ id, index: match.index });
        }
    }

    // Back to front, so the indices stay valid
    let translated = content;
    for (const { id, index } of matches.reverse()) {
        translated = translated.substring(0, index) + replacements.get(id) + translated.substring(index + id.length);
    }
    return translated;
}

/** The text a message is drawn with */
export function shownContent(message: any, options: Options): string {
    const content: string = message.content ?? "";
    if (!content) return content;
    // Own messages only with that option on
    if (!options.translateOwnMessages && message.author?.id === currentUserId()) return content;
    // Skip messages that already have mentions, so nothing is doubled (a lone message link is fine)
    if (content.includes("<@") || content.includes("<#")) return content;
    return translateIds(content, message.channel_id, options);
}

export default definePlugin({
    id: "moggcord.id-translater",
    name: "ID Translater",
    description: tx("Automatically translates Discord IDs to clickable @ mentions or # references"),
    icon: "IdIcon",
    tags: ["Chat", "Utility"],
    settings: {
        translateUserIds: { type: "boolean", label: tx("User IDs"), description: tx("Convert user IDs to clickable @ mentions"), default: true },
        translateChannelIds: { type: "boolean", label: tx("Channel IDs"), description: tx("Convert channel IDs to clickable # references"), default: true },
        translateRoleIds: { type: "boolean", label: tx("Role IDs"), description: tx("Convert role IDs to clickable @& mentions"), default: true },
        translateMessageIds: { type: "boolean", label: tx("Message IDs"), description: tx("Convert message IDs to clickable links"), default: false },
        translateOwnMessages: { type: "boolean", label: tx("My own messages"), description: tx("Translate IDs in your own sent messages"), default: false },
        minIdLength: { type: "number", label: tx("Shortest ID"), description: tx("Minimum ID length to convert (Discord: 17-19 digits)"), default: 17, min: 15, max: 22 },
        maxIdLength: { type: "number", label: tx("Longest ID"), description: tx("Maximum ID length to convert"), default: 19, min: 15, max: 22 },
    },
    start({ store, cleanup }) {
        const RowManager = findByName("RowManager");
        if (typeof RowManager?.prototype?.generate !== "function") throw new Error("Discord's message rows weren't found");

        let translating = true;
        const changed = new Set<string>();
        // The open chat's messages with IDs in them, drawn again
        const redraw = () => {
            const channelId = currentChannelId();
            if (!channelId) return;
            for (const message of loadedMessages(channelId).slice(-60)) {
                if (!/\d{15,}/.test(message.content ?? "")) continue;
                changed.add(message.id);
                dispatchSoon({ type: "MESSAGE_UPDATE", message: { id: message.id, channel_id: channelId } });
            }
        };

        const unpatch = instead("generate", RowManager.prototype, function (this: any, args: any[], original: Function) {
            const row = original.apply(this, args);
            const record = args[0]?.message;
            if (row?.type !== MESSAGE_ROW || !row.message || !record) return row;
            if (changed.delete(record.id)) row.changeType = ROW_CHANGED;
            if (!translating) return row;

            const content = shownContent(record, store);
            if (content === record.content) return row;
            // Discord's own record with the translated text, so Discord makes the mentions
            const translated = Object.create(Object.getPrototypeOf(record), {
                ...Object.getOwnPropertyDescriptors(record),
                content: { value: content, enumerable: true, writable: false, configurable: true }
            });
            const nodes = original.call(this, { ...args[0], message: translated })?.message?.content;
            if (Array.isArray(nodes)) row.message.content = nodes;
            return row;
        });
        redraw();

        cleanup(() => {
            translating = false;
            redraw();
            // Once those redraws have gone through, as they need the patch to tell native the rows changed
            setTimeout(unpatch, 1000);
        });
    },
});
