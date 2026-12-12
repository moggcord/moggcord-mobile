/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { tx } from "@core/i18n";

import { definePlugin } from "../api";
import { onSend, outsideCode } from "../hooks";

interface Abbreviation {
    abbrev: string;
    phrase: string;
}

/** "abbreviation = phrase" lines; the phrase may have = in it */
export function parseAbbreviations(text: string): Abbreviation[] {
    return text.split("\n").flatMap(line => {
        const index = line.indexOf("=");
        const abbrev = line.slice(0, index).trim();
        const phrase = line.slice(index + 1).trim();
        return index > 0 && abbrev && phrase ? [{ abbrev, phrase }] : [];
    });
}

/** The message with its abbreviations written out: the whole message when it is one, or every word that is one */
export function expand(content: string, entries: Abbreviation[], mode: string, caseSensitive: boolean): string {
    const normal = (text: string) => caseSensitive ? text : text.toLowerCase();
    const phraseFor = (text: string) => entries.find(e => normal(e.abbrev) === normal(text))?.phrase;
    if (mode === "exact") return phraseFor(content.trim()) ?? content;
    return outsideCode(content, text => text.split(/(\s+)/).map(word => phraseFor(word) ?? word).join(""));
}

export default definePlugin({
    id: "moggcord.abbreviation",
    name: "Abbreviation",
    description: tx("Automatically replaces abbreviations with full sentences before sending the message."),
    icon: "TextIcon",
    tags: ["Chat", "Utility"],
    settings: {
        abbreviations: {
            type: "string",
            label: tx("Abbreviations"),
            description: tx("One per line: abbreviation = phrase"),
            placeholder: "lol = laughing out loud",
            multiline: true,
            default: "",
        },
        matchMode: {
            type: "select",
            label: tx("Match mode"),
            default: "word",
            options: [
                { label: tx("Whole message only (e.g. 'mdr' alone)"), value: "exact" },
                { label: tx("Every word in the message"), value: "word" },
            ],
        },
        caseSensitive: { type: "boolean", label: tx("Case sensitive"), description: tx("Case sensitive matching (if disabled, 'MDR' = 'mdr')"), default: false },
    },
    start({ store, cleanup }) {
        // A text change, so it runs early; before AutoCorrect, which then sees the words written out
        cleanup(onSend("abbreviation", (content, { editing }) => {
            if (editing || !content) return;
            const entries = parseAbbreviations(store.abbreviations);
            if (entries.length) return expand(content, entries, store.matchMode, store.caseSensitive);
        }, 1));
    },
});
