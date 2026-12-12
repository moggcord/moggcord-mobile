/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { t, tx } from "@core/i18n";

import { definePlugin } from "../api";
import { addChatButton } from "../common";
import { onSend } from "../hooks";
import { chatButtonSetting, ToggleButton } from "../shared/compose";
import { pick } from "../shared/text";

// Letters added to links, code, mentions or custom emoji (<@id>, <:name:id>) would break them
const UNTOUCHED = /https?:\/\/[^\s]+\.[^\s]+|```[\s\S]*?```|`[^`\n]*`|<[^<>\s]+>/g;

/** Words that can get the suffix: not "I", and not ending in a vowel or y */
export function candidates(text: string) {
    const untouched = [...text.matchAll(UNTOUCHED)].map(m => [m.index!, m.index! + m[0].length]);
    return [...text.matchAll(/\p{L}+/gu)]
        .map(m => ({ word: m[0], index: m.index! }))
        .filter(({ word, index }) => word.toLowerCase() !== "i" && !/[aeouy]$/i.test(word)
            && !untouched.some(([start, end]) => index >= start && index < end));
}

/** What completes the word's ending to "ington", in capitals */
export function ington(word: string) {
    for (const ending of ["INGTON", "INGTO", "INGT", "ING", "IN", "I"]) {
        if (word.endsWith(ending)) return "INGTON".slice(ending.length);
    }
    return "INGTON";
}

/** The text with "ington" after one of its words, at random; nothing when no word can take it */
export function ingtonize(text: string): string | undefined {
    const choice = pick(candidates(text));
    if (!choice) return;
    const upper = choice.word.toUpperCase();
    const suffix = choice.word === upper ? ington(upper) : ington(upper).toLowerCase();
    const end = choice.index + choice.word.length;
    return text.slice(0, end) + suffix + text.slice(end);
}

export default definePlugin({
    id: "moggcord.ingtoninator",
    name: "Ingtoninator",
    description: tx("Suffixes 'ington' to a random word in your message"),
    icon: "StickerIcon",
    tags: ["Fun"],
    settings: {
        isEnabled: { type: "boolean", label: tx("Enable or disable the Ingtoninator"), default: true },
        button: { ...chatButtonSetting, description: tx("Show a button to toggle the Ingtoninator plugin"), default: "left" },
    },
    start({ store, cleanup }) {
        cleanup(
            onSend("ingtoninator", (content, { editing }) => {
                if (!editing && store.isEnabled && content.trim()) return ingtonize(content);
            }, 18),
            addChatButton({
                key: "ingtoninator",
                side: () => store.button as "left" | "right" | "none",
                render: () => <ToggleButton store={store} field="isEnabled" icon="StickerIcon" label="Ingtoninator" on={t("{name} is on", { name: "Ingtoninator" })} off={t("{plugin} is off", { plugin: "Ingtoninator" })} />,
            }),
        );
    },
});
