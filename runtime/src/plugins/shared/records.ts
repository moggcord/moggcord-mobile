/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */

/**
 * A copy of one of Discord's records, like a message or user, with some fields replaced. The record itself stays as it
 * is: only what's given the copy, like the chat drawing a message, sees the change.
 */
export function copyRecord(source: any, changes: Record<string, unknown>) {
    const out = Object.create(Object.getPrototypeOf(source));
    for (const key of Reflect.ownKeys(source)) {
        const desc = Object.getOwnPropertyDescriptor(source, key);
        if (desc) Object.defineProperty(out, key, { ...desc, configurable: true });
    }
    for (const [key, value] of Object.entries(changes)) Object.defineProperty(out, key, { value, writable: true, configurable: true, enumerable: true });
    return out;
}

/** A message that shows only these embeds or buttons, as Discord makes its own record of what its API sends */
export const recordWith = (createMessageRecord: (raw: object) => any, message: any, parts: { embeds?: object[]; components?: object[]; }) =>
    createMessageRecord({
        id: message.id, channel_id: message.channel_id, type: 0, flags: 0, content: "", author: message.author,
        timestamp: new Date().toISOString(), edited_timestamp: null, attachments: [], embeds: [], mentions: [],
        mention_roles: [], mention_everyone: false, pinned: false, tts: false, components: [], reactions: [], ...parts,
    });
