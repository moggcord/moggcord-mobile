/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { tx } from "@core/i18n";

import { definePlugin } from "../api";
import { command } from "../hooks";

// Discord colors the text of an "ansi" code block with these escape codes, the only colored text it shows
const COLORS: Record<string, number> = { gray: 30, red: 31, green: 32, yellow: 33, blue: 34, pink: 35, cyan: 36, white: 37 };
const BACKGROUNDS: Record<string, number> = { navy: 40, orange: 41, slate: 42, teal: 43, gray: 44, indigo: 45, silver: 46, white: 47 };
const STYLES: Record<string, number> = { bold: 1, underline: 4 };

const choices = (names: Record<string, number>) => Object.keys(names).map(name => ({ name, value: name }));

export function colorize(text: string, color: string, background = "", style = "") {
    const codes = [STYLES[style] ?? 0, COLORS[color] ?? COLORS.white];
    if (BACKGROUNDS[background]) codes.push(BACKGROUNDS[background]);
    // Three backticks would end the block early, so they get a zero width space between them
    const safe = text.replace(/`(?=``)/g, "`​");
    const lines = safe.split("\n").map(line => `\u001b[${codes.join(";")}m${line}\u001b[0m`);
    return `\`\`\`ansi\n${lines.join("\n")}\n\`\`\``;
}

export default definePlugin({
    id: "moggcord.color-text",
    name: "ColorText",
    description: tx("/color writes your message in color, using the colored code blocks Discord can show."),
    icon: "PaintPaletteIcon",
    tags: ["Chat", "Fun"],
    start({ cleanup }) {
        cleanup(command({
            name: "color",
            description: tx("Send your message in color"),
            options: [
                { name: "message", description: tx("What to write"), required: true },
                { name: "color", description: tx("The color of the text"), required: true, choices: choices(COLORS) },
                { name: "background", description: tx("A color behind the text"), choices: choices(BACKGROUNDS) },
                { name: "style", description: tx("Bold or underlined"), choices: choices(STYLES) },
            ],
            run: ({ message, color, background, style }) => colorize(String(message ?? ""), color, background, style),
        }));
    },
});
