/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import { NativeCacheModule } from "@lib/api/native/modules";
import { instead } from "@lib/api/patcher";
import { settings } from "@lib/api/settings";
import { findByProps, findByStoreName } from "@metro";
import chroma from "chroma-js";

import { readableOn, tone, type Tone } from "./contrast";
import { legacyRawColor, legacySemanticColor } from "./legacy";
import { mobileColorManifest } from "./mobile-manifest";
import type { InternalColorDefinition } from "./types";

const activeKey = "cc.moggcord.mobile.theme.v1";
type Selection = { id: string; checking: boolean; } | null;
/** `tone` is the look the theme made the palette for, from its main background or else its text */
type Palette = InternalColorDefinition & { tone?: Tone; };
type PalettePair = { dark: Palette; light: Palette; };

/** The theme's main background, under its current or older names */
const BACKGROUNDS = ["BACKGROUND_BASE_LOW", "BACKGROUND_PRIMARY", "BG_BASE_PRIMARY", "CHAT_BACKGROUND", "BACKGROUND_MOBILE_PRIMARY"];
/** Text the theme puts on that background, with the contrast it is lifted to when a theme makes it hard to read */
const MAIN_TEXT: Record<string, number> = {
    TEXT_DEFAULT: 4.5, TEXT_NORMAL: 4.5, TEXT_STRONG: 4.5, HEADER_PRIMARY: 4.5, INTERACTIVE_ACTIVE: 4.5, INTERACTIVE_TEXT_ACTIVE: 4.5,
    TEXT_MUTED: 3, TEXT_SUBTLE: 3, HEADER_SECONDARY: 3, INTERACTIVE_NORMAL: 3, INTERACTIVE_TEXT_DEFAULT: 3, CHANNELS_DEFAULT: 3,
};
/** Text and icons on filled, colored controls such as buttons, next to the name of the control's own color */
const ON_CONTROL = /^(CONTROL_[A-Z_]+?)_TEXT_DEFAULT$/;

/**
 * Discord's ThemeStore, looked up only once Discord has started (see `confirmMobileTheme`). The color resolver already
 * runs in Discord's first render, and a Metro search from there loads Discord's modules out of order, which crashed
 * Discord at startup whenever a theme was on. Until the store is known, the theme simply applies everywhere.
 */
let themeStore: { theme?: unknown; } | undefined;

/** The look Discord's appearance setting picked for the whole app, once the store is known */
function appTheme() {
    try {
        const theme = themeStore?.theme;
        return typeof theme === "string" ? theme : undefined;
    } catch {
        return undefined;
    }
}

function findAppTheme() {
    try {
        themeStore ??= findByStoreName("ThemeStore") ?? undefined;
    } catch (error) {
        console.warn("[Moggcord] Could not find Discord's appearance setting", error);
    }
}

let selection: Selection = null;
let active: PalettePair | null = null;
let writes = Promise.resolve();

function persist(next: Selection) {
    const operation = writes.then(async () => {
        await NativeCacheModule.setItem(activeKey, JSON.stringify(next));
        selection = next;
    });
    writes = operation.then(() => {}, () => {});
    return operation;
}

export const saveMobileTheme = (id: string | null) => persist(id ? { id, checking: false } : null);

export async function confirmMobileTheme() {
    const started = selection;
    if (!started?.checking) return;
    // Discord is up now. The lookup comes before the theme counts as safe, so the startup check still turns the theme
    // off if it ever takes Discord down.
    if (active) findAppTheme();
    const operation = writes.then(async () => {
        if (selection !== started) return;
        const ready = { id: started.id, checking: false };
        await NativeCacheModule.setItem(activeKey, JSON.stringify(ready));
        selection = ready;
    });
    writes = operation.then(() => {}, () => {});
    return operation;
}

export async function initMobileColors(findTheme: (id: string) => unknown) {
    if (typeof NativeCacheModule?.getItem !== "function" || typeof NativeCacheModule?.setItem !== "function") return null;
    const tokens = findByProps("SemanticColor");
    const resolver = [tokens?.default?.meta, tokens?.default?.internal]
        .find(candidate => typeof candidate?.resolveSemanticColor === "function");
    if (!tokens?.SemanticColor || !resolver) return null;
    selection = null;
    active = null;
    const raw = tokens.RawColor ?? {};
    const names = new WeakMap<object, string>();
    for (const [name, token] of Object.entries(tokens.SemanticColor)) {
        if (token && typeof token === "object") names.set(token, name);
    }

    let saved: Selection = null;
    try {
        const parsed = JSON.parse(await NativeCacheModule.getItem(activeKey) ?? "null");
        if (typeof parsed?.id === "string" && typeof parsed.checking === "boolean") saved = parsed;
    } catch (error) {
        console.warn("[Moggcord] Could not read the active mobile theme", error);
    }

    const theme = saved && !saved.checking ? mobileColorManifest(findTheme(saved.id)) : null;
    if (saved && !theme) await persist(null);
    if (saved && theme && settings.safeMode?.enabled) selection = saved;
    if (saved && theme && !settings.safeMode?.enabled) {
        const buildPalette = (light: boolean): Palette => {
            const semantic: InternalColorDefinition["semantic"] = {};
            for (const [name, colors] of Object.entries(theme.semanticColors ?? {})) {
                const color = colors[light ? 1 : 0];
                if (color) semantic[name] = { value: color, opacity: 1 };
            }
            // Text a theme made nearly invisible on its own background is lifted until it reads again
            const background = BACKGROUNDS.map(name => semantic[name]?.value).find(Boolean);
            if (background) {
                for (const [name, target] of Object.entries(MAIN_TEXT)) {
                    if (semantic[name]) semantic[name].value = readableOn(semantic[name].value, background, 2.5, target);
                }
            }
            const text = ["TEXT_DEFAULT", "TEXT_NORMAL", "HEADER_PRIMARY"].map(name => semantic[name]?.value).find(Boolean);
            const textTone = text ? tone(text) : undefined;
            return {
                spec: 2, reference: light ? "light" : "darker", raw: theme.rawColors ?? {}, semantic,
                tone: background ? tone(background) : textTone && (textTone === "light" ? "dark" : "light"),
            };
        };
        await persist({ id: saved.id, checking: true });
        active = { dark: buildPalette(false), light: buildPalette(true) };
    }

    /** The theme's color for a semantic color, or undefined where Discord's own applies */
    function themed(palette: Palette, themeName: string, name: string): string | undefined {
        const definition = tokens.SemanticColor[name]?.[themeName];
        const color = palette.semantic[name] ?? legacySemanticColor(palette, name, definition, raw);
        if (color?.value) return color.opacity === 1 ? color.value : chroma(color.value).alpha(color.opacity).hex();
        if (typeof definition?.raw === "string") {
            const replacement = palette.raw[definition.raw] ?? legacyRawColor(palette, definition.raw, raw);
            const opacity = definition.opacity;
            if (replacement) {
                return typeof opacity === "number" && opacity >= 0 && opacity < 1
                    ? chroma(replacement).alpha(opacity).hex() : replacement;
            }
        }
        return undefined;
    }

    /** The color the theme gives a token, or undefined where Discord's own applies */
    function resolveThemed(args: unknown[], original: (...args: unknown[]) => unknown): unknown {
        const [themeName, token] = args;
        if (!active || settings.safeMode?.enabled || typeof themeName !== "string" || !token || typeof token !== "object") {
            return undefined;
        }
        const name = names.get(token) ?? Object.getOwnPropertySymbols(token)
            .map(symbol => (token as Record<symbol, unknown>)[symbol])
            .find(value => typeof value === "string" && Object.prototype.hasOwnProperty.call(tokens.SemanticColor, value));
        if (typeof name !== "string") return undefined;

        const palette = themeName === "light" ? active.light : active.dark;
        // Discord draws some areas in a fixed light or dark look apart from the app's, such as profiles with their own
        // colors. Where that look is the opposite of the one the theme was made for, its text would land on the wrong
        // background, so those areas keep Discord's colors.
        const app = appTheme();
        if (palette.tone && palette.tone !== (themeName === "light" ? "light" : "dark") && app !== undefined && themeName !== app) {
            return undefined;
        }

        const color = themed(palette, themeName, name);
        const control = ON_CONTROL.exec(name);
        const backgroundToken = control && tokens.SemanticColor[control[1] + "_BACKGROUND_DEFAULT"];
        if (backgroundToken) {
            // A button's label stays readable on the button's color, such as white on a pastel accent
            const label = color ?? original(...args);
            const background = themed(palette, themeName, control[1] + "_BACKGROUND_DEFAULT") ?? original(themeName, backgroundToken);
            if (typeof label === "string" && typeof background === "string") return readableOn(label, background, 3, 4.5);
        }
        return color;
    }

    let failed = false;
    const unpatch = instead("resolveSemanticColor", resolver, (args: unknown[], original: (...args: unknown[]) => unknown) => {
        let color: unknown;
        try {
            color = resolveThemed(args, original);
        } catch (error) {
            // Discord resolves colors while it renders, so a theme color that fails falls back to Discord's own
            if (!failed) console.error("[Moggcord] A theme color failed, so Discord's own is used", error);
            failed = true;
        }
        return color ?? original(...args);
    });
    return { selected: selection?.id ?? null, dispose: () => {
        active = null;
        unpatch();
    } };
}
