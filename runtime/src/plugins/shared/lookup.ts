/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Commands that look something up, on Discord or the web, and Translate.
 *
 * What more than one of the AvatarGrabber, ServerInfo, FriendInvites and Translate plugins uses.
 */

import { t } from "@core/i18n";

export const CDN = "https://cdn.discordapp.com";

export const unix = (ms: number) => Math.floor(ms / 1000);

export function avatarUrl(user: any, size = 1024): string {
    if (user?.avatar) {
        const ext = user.avatar.startsWith("a_") ? "gif" : "png";
        return `${CDN}/avatars/${user.id}/${user.avatar}.${ext}?size=${size}`;
    }
    const index = user?.discriminator && user.discriminator !== "0"
        ? Number(user.discriminator) % 5
        : Math.floor(Number(user?.id ?? 0) / 4194304) % 6;
    return `${CDN}/embed/avatars/${index}.png`;
}

export interface Translation {
    from: string;
    text: string;
}

// Moggcord's DeepL key, put in by the release build from an Actions secret so it isn't in the source. Translations go
// to DeepL first; Google Translate takes over when there's no key, DeepL lacks the language, or its monthly quota is used up.
const DEEPL_KEY = typeof __DEEPL_KEY__ === "string" ? __DEEPL_KEY__ : "";
const DEEPL_URL = DEEPL_KEY.endsWith(":fx") ? "https://api-free.deepl.com/v2/translate" : "https://api.deepl.com/v2/translate";
// DeepL wants a variant for these, or calls them differently
const DEEPL_TARGETS: Record<string, string> = {
    en: "EN-US", "en-us": "EN-US", "en-gb": "EN-GB", pt: "PT-BR", "pt-br": "PT-BR", "pt-pt": "PT-PT",
    zh: "ZH-HANS", "zh-cn": "ZH-HANS", "zh-tw": "ZH-HANT", no: "NB",
};
let deeplPausedUntil = 0;

/** DeepL's translation, or undefined when Google should do it */
export async function translateWithDeepL(text: string, to: string, from = "auto", now = Date.now()): Promise<Translation | undefined> {
    if (!DEEPL_KEY || now < deeplPausedUntil) return;
    const target = to.toLowerCase();
    const source = from.toLowerCase().split("-")[0];
    let res: Response;
    try {
        res = await fetch(DEEPL_URL, {
            method: "POST",
            headers: { "Authorization": `DeepL-Auth-Key ${DEEPL_KEY}`, "Content-Type": "application/json" },
            body: JSON.stringify({
                text: [text],
                target_lang: DEEPL_TARGETS[target] ?? target.split("-")[0].toUpperCase(),
                ...source && source !== "auto" ? { source_lang: source.toUpperCase() } : {},
            }),
        });
    } catch {
        return;
    }
    // The quota is used up or the key was turned off: Google translates for a while before DeepL is tried again
    if (res.status === 456 || res.status === 403) deeplPausedUntil = now + 60 * 60_000;
    if (!res.ok) return;
    const data = await res.json().catch(() => undefined);
    const translation = data?.translations?.[0];
    if (typeof translation?.text !== "string") return;
    return { from: String(translation.detected_source_language ?? from).toLowerCase(), text: translation.text };
}

export async function translate(text: string, to: string, from = "auto"): Promise<Translation> {
    const deepl = await translateWithDeepL(text, to, from);
    if (deepl) return deepl;
    const query = [
        ["params.client", "gtx"],
        ["dataTypes", "TRANSLATION"],
        ["key", "AIzaSyDLEeFI5OtFBwYBIoK_jj5m32rZK5CkCXA"],
        ["query.sourceLanguage", from],
        ["query.targetLanguage", to],
        ["query.text", text],
    ].map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&");
    const res = await fetch(`https://translate-pa.googleapis.com/v1/translate?${query}`);
    if (!res.ok) throw new Error(t("Couldn't translate this ({status})", { status: res.status }));
    const data = await res.json();
    return { from: data.sourceLanguage ?? from, text: data.translation ?? "" };
}
