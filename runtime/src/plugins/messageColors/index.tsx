/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Moggcord PC draws color codes like #FF0042 in their color inside messages. The phone's chat is native and draws a
 * message's text in a single color, so here a message's colors show as swatches from its long-press menu, and beside
 * each code as the colored square emoji closest to it (squares.ts): only emoji bring color into the native chat.
 */

import { t, tx } from "@core/i18n";
import { openAlert } from "@lib/ui/alerts";
import { AlertActionButton, AlertActions, AlertModal, Text } from "@metro/common/components";
import { ScrollView, View } from "react-native";

import { definePlugin, onSettingChange } from "../api";
import { addMessageAction, nativeColor, onMessageRow, redrawChannel, RowOrder } from "../hooks";
import { type BlockSide, mapText, withSquares } from "./squares";

// PC's patterns, from their parts: a whole number with spaces around it, a separator, a decimal number
const VALUE = String.raw`\s*?\d+?\s*?`;
const SEPARATOR = String.raw`(?:,|\s)`;
const DECIMAL = String.raw`[+-]?(?:[0-9]*[.])?[0-9]+`;
const FUNCTIONS = [
    String.raw`rgb\(${VALUE}${SEPARATOR}${VALUE}${SEPARATOR}${VALUE}\)`,
    String.raw`rgba\(${VALUE}${SEPARATOR}${VALUE}${SEPARATOR}${VALUE}(?:${SEPARATOR}|\/?)\s*${DECIMAL}\)`,
    String.raw`hsl\(${VALUE}°?${SEPARATOR}\s*?\d+%?\s*?${SEPARATOR}\s*?\d+%?\s*?\)`,
];
// Code, links and mentions like <#123…> show as they're written, as on PC
const IGNORED = /```[\s\S]*?```|`[^`\n]*`|\[[^\]\n]*\]\([^)\n]*\)|https?:\/\/\S+|<[^>\s]+>/g;

const patterns = new Map<boolean, RegExp>();

/** Hex codes of 3 digits too, or only of 6; a hex code ends where the word does, so "#cafe" isn't "#caf" */
function colorPattern(shortHex: boolean) {
    let pattern = patterns.get(shortHex);
    if (!pattern) patterns.set(shortHex, pattern = new RegExp([...FUNCTIONS, `#(?:[0-9a-f]{3})${shortHex ? "{1,2}" : "{2}"}(?!\\w)`].join("|"), "gi"));
    pattern.lastIndex = 0;
    return pattern;
}

/** A color React Native draws, from a color code as written */
function toColor(code: string): string | undefined {
    const lower = code.toLowerCase();
    const numbers = lower.startsWith("#") ? [] : lower.match(/[+-]?(?:\d*\.)?\d+/g) ?? [];
    const color = lower.startsWith("#") ? lower
        : lower.startsWith("rgba") ? `rgba(${numbers.slice(0, 3).join(", ")}, ${numbers[3]})`
            : lower.startsWith("rgb") ? `rgb(${numbers.join(", ")})`
                : `hsl(${numbers[0]}, ${numbers[1]}%, ${numbers[2]}%)`;
    return nativeColor(color) === undefined ? undefined : color;
}

export interface FoundColor {
    /** As written in the message */
    text: string;
    color: string;
}

/** The color codes in a message's text, like #FF0042, rgb(255, 0, 66) or hsl(345, 100%, 50%) */
export function colorsIn(content: string, shortHex: boolean): FoundColor[] {
    if (!/[#(]/.test(content)) return [];
    const text = content.replace(IGNORED, m => " ".repeat(m.length));
    const pattern = colorPattern(shortHex);
    const found: FoundColor[] = [];
    for (let m = pattern.exec(text); m; m = pattern.exec(text)) {
        const color = toColor(m[0]);
        if (color && !found.some(f => f.color === color)) found.push({ text: m[0], color });
    }
    return found;
}

function Swatches({ colors }: { colors: FoundColor[]; }) {
    return <ScrollView style={{ maxHeight: 360 }}>
        <View style={{ gap: 12 }}>
            {colors.map(c => <View key={c.color} style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                {/* Outlined, so black and white show on either theme */}
                <View style={{ width: 36, height: 36, borderRadius: 8, backgroundColor: c.color, borderWidth: 1, borderColor: "rgba(128, 128, 128, 0.5)" }} />
                <Text variant="text-md/medium" color="text-default" selectable={true}>{c.text}</Text>
            </View>)}
        </View>
    </ScrollView>;
}

export default definePlugin({
    id: "moggcord.message-colors",
    name: "MessageColors",
    description: tx("Shows a colored square beside color codes like #FF0042 in messages, and their exact colors from the long-press menu"),
    icon: "PaintPaletteIcon",
    tags: ["Appearance", "Chat"],
    settings: {
        enableShortHexCodes: { type: "boolean", label: tx("Short hex codes"), description: tx("Enable 3 char hex-code like #39f"), default: true },
        blockView: {
            type: "select",
            label: tx("Where to display colored block"),
            default: "right",
            options: [
                { label: tx("Right side"), value: "right" },
                { label: tx("Left side"), value: "left" },
                { label: tx("Both sides"), value: "both" },
                { label: tx("Hidden"), value: "none" },
            ],
        },
    },
    start({ store, cleanup }) {
        const colorsOf = (message: any) => colorsIn(message.content ?? "", store.enableShortHexCodes);
        cleanup(onMessageRow("message-colors", (row, message) => {
            if (store.blockView === "none" || !Array.isArray(row.content) || typeof message.content !== "string" || !/#|rgb|hsl/i.test(message.content)) return;
            const side = (["right", "left", "both"].includes(store.blockView) ? store.blockView : "right") as BlockSide;
            row.content = mapText(row.content, text => withSquares(text, store.enableShortHexCodes, side));
        }, RowOrder.ADJUST), onSettingChange(store, () => redrawChannel()), addMessageAction({
            key: "message-colors",
            icon: "PaintPaletteIcon",
            label: () => t("View Colors"),
            visible: message => colorsOf(message).length > 0,
            onPress: message => openAlert("moggcord-message-colors", <AlertModal
                title={t("Colors")}
                extraContent={<Swatches colors={colorsOf(message)} />}
                actions={<AlertActions>
                    <AlertActionButton text={t("Close")} variant="secondary" />
                </AlertActions>}
            />),
        }));
    },
});
