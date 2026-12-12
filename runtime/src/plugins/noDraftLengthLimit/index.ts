/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * Discord's DraftStore cuts a saved draft to its first 4500 characters. PC raises that number in the store's code; on
 * the phone it can't be reached, so the whole text of a longer draft is kept aside as it is saved, and handed back
 * wherever Discord reads the cut one. It is kept across restarts, as Discord keeps its drafts.
 */

import { tx } from "@core/i18n";
import { awaitStorage, createMMKVBackend, createStorage, wrapSync } from "@core/vendetta/storage";
import { instead } from "@lib/api/patcher";

import { definePlugin } from "../api";
import { getStore, onAction } from "../common";

// Discord's longest message: a draft up to this length is never cut, so only longer ones are kept aside
const NEVER_CUT = 4000;

const keyOf = (channelId: string, draftType: unknown) => `${channelId}:${Number(draftType) || 0}`;

export default definePlugin({
    id: "moggcord.no-draft-length-limit",
    name: "NoDraftLengthLimit",
    description: tx("Removes the 4500 character saved draft message truncation"),
    icon: "PencilIcon",
    tags: ["Chat", "Utility"],
    async start({ cleanup }) {
        const drafts = getStore("DraftStore");
        if (typeof drafts?.getDraft !== "function") throw new Error("Discord's drafts weren't found");

        const kept = wrapSync(createStorage<{ drafts: Record<string, string>; }>(createMMKVBackend("MOGGCORD_LONG_DRAFTS", { drafts: {} })));
        await awaitStorage(kept);
        const keep = (key: string, text?: string) => {
            const next = { ...(kept.drafts ?? {}) };
            if (text === undefined) {
                if (!(key in next)) return;
                delete next[key];
            } else if (next[key] === text) return;
            else next[key] = text;
            kept.drafts = next;
        };
        // Turned off, Discord's own cut drafts show again, and nothing kept goes stale until it's turned back on
        cleanup(() => void (kept.drafts = {}));

        /** The whole draft where Discord has its first part, or Discord's own as it is */
        const whole = (channelId: string, draftType: unknown, cut: unknown) => {
            const text = kept.drafts?.[keyOf(channelId, draftType)];
            return typeof cut === "string" && cut && typeof text === "string" && text.length > cut.length && text.startsWith(cut) ? text : cut;
        };

        cleanup(
            // Before the store cuts it
            onAction<{ channelId: string; draft?: unknown; draftType?: number; }>("DRAFT_SAVE", ({ channelId, draft, draftType }) => {
                if (typeof channelId !== "string") return;
                const key = keyOf(channelId, draftType);
                keep(key, typeof draft === "string" && draft.length > NEVER_CUT ? draft : undefined);
            }),
            onAction<{ channelId: string; draftType?: number; }>("DRAFT_CLEAR", ({ channelId, draftType }) => {
                if (typeof channelId === "string") keep(keyOf(channelId, draftType));
            }),
            instead("getDraft", drafts, (args, original) => whole(args[0], args[1], original(...args))),
        );
        if (typeof drafts.getRecentlyEditedDrafts === "function") {
            cleanup(instead("getRecentlyEditedDrafts", drafts, (args, original) => {
                const list = original(...args);
                if (!Array.isArray(list)) return list;
                return list.map(draft => {
                    const text = whole(draft?.channelId, args[0], draft?.draft);
                    return text === draft?.draft ? draft : { ...draft, draft: text };
                });
            }));
        }
    },
});
