import { settings } from "@lib/api/settings";
import { findByNameLazy, findByStoreName } from "@metro/wrappers";
import { PrimitiveType } from "intl-messageformat";
import { NativeModules } from "react-native";

import langDefault from "./default.json";

const IntlMessageFormat = findByNameLazy("MessageFormat") as typeof import("intl-messageformat").default;

// Built from Moggcord PC's translations by scripts/i18n-sync.mjs. Only the language in use is loaded: the others stay
// unparsed in the bundle, which matters on slower phones.
const loaders = {
    bg: () => require("./compiled/bg.json"),
    cs: () => require("./compiled/cs.json"),
    da: () => require("./compiled/da.json"),
    de: () => require("./compiled/de.json"),
    el: () => require("./compiled/el.json"),
    es: () => require("./compiled/es.json"),
    fi: () => require("./compiled/fi.json"),
    fr: () => require("./compiled/fr.json"),
    hi: () => require("./compiled/hi.json"),
    hr: () => require("./compiled/hr.json"),
    hu: () => require("./compiled/hu.json"),
    id: () => require("./compiled/id.json"),
    it: () => require("./compiled/it.json"),
    ja: () => require("./compiled/ja.json"),
    ko: () => require("./compiled/ko.json"),
    lt: () => require("./compiled/lt.json"),
    nl: () => require("./compiled/nl.json"),
    no: () => require("./compiled/no.json"),
    pl: () => require("./compiled/pl.json"),
    "pt-BR": () => require("./compiled/pt-BR.json"),
    ro: () => require("./compiled/ro.json"),
    ru: () => require("./compiled/ru.json"),
    "sv-SE": () => require("./compiled/sv-SE.json"),
    th: () => require("./compiled/th.json"),
    tr: () => require("./compiled/tr.json"),
    uk: () => require("./compiled/uk.json"),
    vi: () => require("./compiled/vi.json"),
    "zh-CN": () => require("./compiled/zh-CN.json"),
    "zh-TW": () => require("./compiled/zh-TW.json"),
} satisfies Record<string, () => Record<string, string>>;

type Translated = keyof typeof loaders;
export type MoggcordLanguage = "en" | Translated;

/** Every language Discord offers, as Moggcord PC; Discord's codes, except Spanish, which covers both of Discord's */
export const LANGUAGES: { code: MoggcordLanguage; nativeName: string; }[] = [
    { code: "en", nativeName: "English" },
    { code: "bg", nativeName: "Български" },
    { code: "cs", nativeName: "Čeština" },
    { code: "da", nativeName: "Dansk" },
    { code: "de", nativeName: "Deutsch" },
    { code: "el", nativeName: "Ελληνικά" },
    { code: "es", nativeName: "Español" },
    { code: "fi", nativeName: "Suomi" },
    { code: "fr", nativeName: "Français" },
    { code: "hi", nativeName: "हिन्दी" },
    { code: "hr", nativeName: "Hrvatski" },
    { code: "hu", nativeName: "Magyar" },
    { code: "id", nativeName: "Bahasa Indonesia" },
    { code: "it", nativeName: "Italiano" },
    { code: "ja", nativeName: "日本語" },
    { code: "ko", nativeName: "한국어" },
    { code: "lt", nativeName: "Lietuvių" },
    { code: "nl", nativeName: "Nederlands" },
    { code: "no", nativeName: "Norsk" },
    { code: "pl", nativeName: "Polski" },
    { code: "pt-BR", nativeName: "Português do Brasil" },
    { code: "ro", nativeName: "Română" },
    { code: "ru", nativeName: "Русский" },
    { code: "sv-SE", nativeName: "Svenska" },
    { code: "th", nativeName: "ไทย" },
    { code: "tr", nativeName: "Türkçe" },
    { code: "uk", nativeName: "Українська" },
    { code: "vi", nativeName: "Tiếng Việt" },
    { code: "zh-CN", nativeName: "中文（简体）" },
    { code: "zh-TW", nativeName: "中文（繁體）" },
];
const tables: Partial<Record<Translated, Record<string, string>>> = {};

/** FNV-1a of the English text, the key of the compiled tables; must match textHash in scripts/i18n-sync.mjs */
function textHash(text: string) {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
    return (h >>> 0).toString(36);
}

const translated = new Map<string, string>();
let translatedLang: MoggcordLanguage = "en";

function lookup(lang: Translated, text: string) {
    if (translatedLang !== lang) {
        translated.clear();
        translatedLang = lang;
    }
    let out = translated.get(text);
    if (out === undefined) {
        out = (tables[lang] ??= loaders[lang]())[textHash(text)] ?? text;
        translated.set(text, out);
    }
    return out;
}

type I18nKey = keyof typeof langDefault;

let localeStore: any = null;
let lastLookup = 0;

/** Discord's language, which follows the phone's unless the user picked another in Discord's settings */
function discordLocale(): string | undefined {
    // Looked up again now and then until Discord has created the store, without searching on every call
    if (!localeStore && Date.now() - lastLookup > 5000) {
        lastLookup = Date.now();
        try {
            localeStore = findByStoreName("LocaleStore") ?? null;
        } catch {
            localeStore = null;
        }
    }
    try {
        const locale = localeStore?.locale ?? localeStore?.getLocale?.();
        if (typeof locale === "string" && locale) return locale;
    } catch { }
    return NativeModules.I18nManager?.localeIdentifier;
}

export function normalizeLanguage(locale?: string | null): MoggcordLanguage {
    const code = locale?.toLowerCase().trim().replace("_", "-") ?? "";
    const base = code.split("-")[0];
    return LANGUAGES.find(lang => lang.code.toLowerCase() === code)?.code
        ?? LANGUAGES.find(lang => lang.code.toLowerCase().split("-")[0] === base)?.code
        ?? "en";
}

/** The language Moggcord is shown in: the one picked in Moggcord's settings, or Discord's own */
export function getLanguage(): MoggcordLanguage {
    const picked = settings.language;
    return picked && picked !== "auto" ? picked : normalizeLanguage(discordLocale());
}

/**
 * Translates English text into the current language. `{name}` placeholders are replaced with `vars`.
 * Every literal passed here is picked up by scripts/i18n-sync.mjs, so pass the text itself, not a variable.
 */
export function t(text: string, vars?: Record<string, PrimitiveType>): string {
    const lang = getLanguage();
    let out = lang === "en" ? text : lookup(lang, text);
    if (vars) out = out.replace(/\{(\w+)\}/g, (match, key) => key in vars ? String(vars[key]) : match);
    return out;
}

/** Marks English text for translation without translating it yet, for values that are translated where shown */
export const tx = (text: string) => text;

export const Strings = new Proxy({}, {
    get: (_t, prop: I18nKey) => t(langDefault[prop] ?? String(prop))
}) as Record<I18nKey, string>;

type FormatStringRet<T> = T extends PrimitiveType ? string : string | T | (string | T)[];

export function formatString<T = void>(key: I18nKey, val: Record<string, T>): FormatStringRet<T> {
    const str = Strings[key];
    // @ts-ignore
    return new IntlMessageFormat(str).format(val);
}

/** @internal */
export function initFetchI18nStrings() {
    // Translations ship in the bundle and the language is read when needed, so there is nothing to load
}
