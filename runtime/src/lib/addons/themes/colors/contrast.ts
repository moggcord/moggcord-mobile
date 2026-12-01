/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Readable theme colors. Contrast follows WCAG 2: 4.5 is comfortable body text, 3 large or secondary text.
 */

export type Tone = "light" | "dark";

/** Opaque #rrggbb colors; anything translucent or unknown is left alone, since what lies beneath is unknown */
function parse(color: string) {
    const match = /^#([0-9a-f]{6})(ff)?$/i.exec(color);
    if (!match) return null;
    const value = parseInt(match[1], 16);
    return { r: value >> 16 & 255, g: value >> 8 & 255, b: value & 255 };
}

const linear = (channel: number) => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};

/** WCAG relative luminance, from 0 for black to 1 for white */
export function luminance(color: string) {
    const rgb = parse(color);
    return rgb ? 0.2126 * linear(rgb.r) + 0.7152 * linear(rgb.g) + 0.0722 * linear(rgb.b) : undefined;
}

/** WCAG contrast ratio, from 1 for none to 21 */
export function contrast(first: string, second: string) {
    const a = luminance(first), b = luminance(second);
    if (a === undefined || b === undefined) return undefined;
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** Whether a background is light, so dark text belongs on it, or dark. At 0.179 white and black contrast equally. */
export function tone(background: string): Tone | undefined {
    const value = luminance(background);
    return value === undefined ? undefined : value > 0.179 ? "light" : "dark";
}

/**
 * Text that stays readable on a background: unchanged while its contrast is at least `minimum`, otherwise mixed toward
 * white or black, whichever the background needs, just until it reaches `target`, so it keeps some of its color.
 */
export function readableOn(text: string, background: string, minimum = 2.5, target = 4.5) {
    const color = parse(text);
    const current = contrast(text, background);
    if (!color || current === undefined || current >= minimum) return text;
    const end = contrast("#ffffff", background)! >= contrast("#000000", background)! ? 255 : 0;
    for (let step = 1; step <= 20; step++) {
        const mix = (channel: number) => Math.round(channel + (end - channel) * step / 20).toString(16).padStart(2, "0");
        const candidate = "#" + mix(color.r) + mix(color.g) + mix(color.b);
        if (contrast(candidate, background)! >= target) return candidate;
    }
    return end ? "#ffffff" : "#000000";
}
