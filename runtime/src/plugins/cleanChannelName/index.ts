/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Moggcord PC's CleanChannelName, the same way: each channel ChannelStore.getChannel hands out gets a name that reads
 * cleaned, and the original while Discord's channel settings are open for it (CHANNEL_SETTINGS_INIT to
 * CHANNEL_SETTINGS_CLOSE). In case the phone's channel settings open without telling, a cleaned name is never sent
 * to Discord as the channel's new name unless those settings were opened for it.
 */

import { tx } from "@core/i18n";
import { after, before } from "@lib/api/patcher";

import { definePlugin } from "../api";
import { getStore, subscribe } from "../common";
import { HTTP } from "../hooks";

const SMALL_CAPS: Record<string, string> = {
    "ᴀ": "a", "ʙ": "b", "ᴄ": "c", "ᴅ": "d", "ᴇ": "e", "ꜰ": "f", "ɢ": "g", "ʜ": "h", "ɪ": "i", "ᴊ": "j",
    "ᴋ": "k", "ʟ": "l", "ᴍ": "m", "ɴ": "n", "ᴏ": "o", "ᴘ": "p", "ǫ": "q", "ʀ": "r", "ꜱ": "s", "ᴛ": "t",
    "ᴜ": "u", "ᴠ": "v", "ᴡ": "w", "x": "x", "ʏ": "y", "ᴢ": "z",
};

// Voice channels and categories are written with spaces, the rest with dashes
const SPACED_TYPES = [2, 4];

// PC's patterns; Hermes may not know every Unicode property, so without them the emoji blocks and common alphabets
const PATTERNS = (() => {
    try {
        return {
            emoji: new RegExp("[^ -~]?\\p{Extended_Pictographic}[^ -~]?", "gu"),
            decoration: new RegExp("-?[^\\p{Letter} -~]-?", "gu"),
        };
    } catch {
        const letters = "A-Za-z\\u00C0-\\u024F\\u0370-\\u03FF\\u0400-\\u04FF\\u0590-\\u05FF\\u0600-\\u06FF\\u0E00-\\u0E7F\\u3040-\\u30FF\\u3400-\\u9FFF\\uAC00-\\uD7AF";
        return {
            emoji: /[^ -~]?(?:[☀-➿]|[\uD83C-\uD83E][\uDC00-\uDFFF])[^ -~]?/g,
            decoration: new RegExp(`-?[^${letters} -~]-?`, "g"),
        };
    }
})();

/** The name without emoji and decoration, or as it was when nothing would be left */
export function computeClean(name: string, type: number): string {
    if (typeof name !== "string") return name;
    const normalized = typeof name.normalize === "function" ? name.normalize("NFKC") : name;
    const cleaned = normalized
        .replace(/[ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘǫʀꜱᴛᴜᴠᴡxʏᴢ]/g, m => SMALL_CAPS[m])
        .replace(PATTERNS.emoji, "")
        .replace(PATTERNS.decoration, SPACED_TYPES.includes(type) ? " " : "-")
        .replace(/(^-|-$)/g, "")
        .replace(/-+/g, "-");
    return cleaned || name;
}

const ORIGINAL_NAME = Symbol("cleanChannelName.original");

export default definePlugin({
    id: "moggcord.clean-channel-name",
    name: "CleanChannelName",
    description: tx("Remove emoji and decoration from channel names. Reverts to the original while you're editing the channel."),
    icon: "TextIcon",
    tags: ["Appearance", "Customisation", "Chat", "Emotes", "Servers"],
    start({ cleanup }) {
        const channels = getStore("ChannelStore");
        if (typeof channels?.getChannel !== "function") throw new Error("Discord's channels weren't found");

        let editingChannelId: string | null = null;
        // The latest record of each channel given a cleaned name, to give back its own when the plugin stops
        const cleaned = new Map<string, any>();

        const clean = (channel: any) => {
            if (channel == null || typeof channel !== "object" || typeof channel.name !== "string") return;
            if (channel[ORIGINAL_NAME] !== undefined) return;
            try {
                channel[ORIGINAL_NAME] = channel.name;
                Object.defineProperty(channel, "name", {
                    configurable: true,
                    enumerable: true,
                    get() {
                        if (editingChannelId === channel.id) return channel[ORIGINAL_NAME];
                        return computeClean(channel[ORIGINAL_NAME], channel.type);
                    },
                    set(value: string) {
                        channel[ORIGINAL_NAME] = value;
                    },
                });
                cleaned.set(channel.id, channel);
            } catch {
                // A frozen record keeps its name
                delete channel[ORIGINAL_NAME];
            }
        };

        const refresh = () => channels.emitChange?.();

        cleanup(
            () => {
                for (const channel of cleaned.values()) {
                    try {
                        const original = channel[ORIGINAL_NAME];
                        delete channel.name;
                        channel.name = original;
                        delete channel[ORIGINAL_NAME];
                    } catch { }
                }
                cleaned.clear();
                editingChannelId = null;
                refresh();
            },
            after("getChannel", channels, (_args, channel) => void clean(channel)),
            subscribe("CHANNEL_SETTINGS_INIT", ({ channelId }) => {
                editingChannelId = channelId;
                refresh();
            }),
            subscribe("CHANNEL_SETTINGS_CLOSE", () => {
                editingChannelId = null;
                refresh();
            }),
        );

        const http = HTTP();
        if (typeof http?.patch === "function") cleanup(before("patch", http, ([request, ...rest]) => {
            const channelId = typeof request?.url === "string" ? /^\/channels\/(\d+)$/.exec(request.url)?.[1] : undefined;
            const channel = channelId && cleaned.get(channelId);
            const name = request?.body?.name;
            if (!channel || typeof name !== "string" || editingChannelId === channelId) return undefined;
            const original = channel[ORIGINAL_NAME];
            if (typeof original !== "string" || original === name || computeClean(original, channel.type) !== name) return undefined;
            return [{ ...request, body: { ...request.body, name: original } }, ...rest];
        }));

        refresh();
    },
});
