/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * GIF search from Tenor or Giphy instead of Klipy. Discord's GIF picker asks Discord's API for GIFs; PC changes the
 * code that asks, here the requests themselves are answered from the providers picked, shaped like Discord's own
 * answers. With several providers their results take turns, as on PC.
 */

import { tx } from "@core/i18n";
import { instead } from "@lib/api/patcher";

import { definePlugin, onSettingChange } from "../api";
import { getStore } from "../common";
import { HTTP } from "../hooks";

type Provider = "tenor" | "giphy" | "klipy";

interface DiscordGif { id: string; title: string; url: string; src: string; gif_src: string; width: number; height: number; preview: string; }
interface Categories { trendingCategories: Array<{ name: string; src: string; }>; preview: string; }

// Taken from the GBoard app on iOS, as on PC
const TENOR_KEY = "3Z0688EVWYKH";
// Taken from the giphy.com website, as on PC
const GIPHY_KEY = "Gc7131jiJuvI7IdN0HZ1D7nh0ow5BU6g";
const PAGE = 50;

/** What the picker asked for: the language and the kind of file it plays, mp4 on phones */
interface Asked { locale: string; format: string; }

const queryString = (params: Record<string, string>) => Object.entries(params).map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join("&");

async function getJson(url: string) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`GIF request failed with status ${res.status}`);
    return res.json();
}

const tenor = {
    api: (path: string, asked: Asked, params: Record<string, string>) =>
        getJson(`https://api.tenor.com/v1${path}?${queryString({ key: TENOR_KEY, locale: asked.locale.replace("-", "_").toLowerCase(), ...params })}`),

    /** Tenor's file for the format Discord asked for. It has no tiny webp, only a full-size one */
    media: (format: string) => format.includes("webp") ? "webp" : format.includes("webm") ? "tinywebm" : format.includes("gif") ? "tinygif" : "tinymp4",

    toGif(item: any, asked: Asked): DiscordGif | null {
        const media = item?.media?.[0];
        const shown = media?.[tenor.media(asked.format)];
        if (!media?.gif?.url || !shown?.url) return null;
        return { id: item.id, title: item.title || item.h1_title, url: item.itemurl, gif_src: media.gif.url, src: shown.url, width: shown.dims[0], height: shown.dims[1], preview: shown.preview };
    },

    /** Pages through the results until there are enough, as Tenor gives at most 50 at a time */
    async results(path: string, limit: number, asked: Asked, extra: Record<string, string> = {}) {
        const items: any[] = [];
        const seen = new Set<string>();
        let pos = "";
        while (items.length < limit) {
            const { next, results: page } = await tenor.api(path, asked, { ...extra, limit: String(Math.min(limit - items.length, PAGE)), ...(pos ? { pos } : {}) });
            const before = items.length;
            for (const item of page ?? []) {
                if (seen.has(item.id) || items.length >= limit) continue;
                seen.add(item.id);
                items.push(item);
            }
            if (items.length === before || !next || next === pos) break;
            pos = next;
        }
        return items.map(item => tenor.toGif(item, asked)).filter((gif): gif is DiscordGif => !!gif);
    },

    search: (q: string, limit: number, asked: Asked) => tenor.results("/search", limit, asked, { q }),
    trending: (limit: number, asked: Asked) => tenor.results("/trending", limit, asked),
    suggestions: async (q: string, asked: Asked): Promise<string[]> => (await tenor.api("/search_suggestions", asked, { q, limit: "5" })).results ?? [],
    async categories(asked: Asked): Promise<Categories | null> {
        const tags: any[] = (await tenor.api("/categories", asked, { type: "featured" }))?.tags ?? [];
        return tags.length ? { trendingCategories: tags.map(tag => ({ name: tag.searchterm, src: tag.image })), preview: tags[0].image } : null;
    },
    share: (id: string, q: string, asked: Asked) => tenor.api("/registershare", asked, { id, q }),
};

const giphy = {
    /** Giphy takes two-letter languages, and Chinese as zh-CN or zh-TW */
    lang(locale: string) {
        const lower = locale.toLowerCase();
        if (lower.startsWith("zh")) return lower.includes("tw") || lower.includes("hant") ? "zh-TW" : "zh-CN";
        return lower.split("-")[0];
    },

    api: (path: string, asked: Asked, params: Record<string, string> = {}) =>
        getJson(`https://api.giphy.com/v1${path}?${queryString({ api_key: GIPHY_KEY, lang: giphy.lang(asked.locale), ...params })}`),

    toGif(item: any, asked: Asked): DiscordGif | null {
        const { original, fixed_height: shown, fixed_height_still: still } = item?.images ?? {};
        // Giphy has no webm: mp4 instead, like PC
        const src = asked.format.includes("webp") ? shown?.webp : asked.format.includes("gif") ? shown?.url : shown?.mp4;
        if (!original?.url || !src) return null;
        return { id: item.id, title: item.title, url: item.url, gif_src: original.url, src, width: Number(shown.width), height: Number(shown.height), preview: still?.url ?? original.url };
    },

    /** Giphy pages by offset, so the pages are asked for at once and anything that shifted between them is dropped */
    async results(path: string, limit: number, asked: Asked, extra: Record<string, string> = {}) {
        const pages = await Promise.all(Array.from({ length: Math.ceil(limit / PAGE) }, (_, i) =>
            giphy.api(path, asked, { ...extra, limit: String(Math.min(PAGE, limit - i * PAGE)), offset: String(i * PAGE) })));
        const unique = new Map(pages.flatMap(page => page?.data ?? []).map((item: any) => [item.id, item]));
        return [...unique.values()].slice(0, limit).map(item => giphy.toGif(item, asked)).filter((gif): gif is DiscordGif => !!gif);
    },

    search: (q: string, limit: number, asked: Asked) => giphy.results("/gifs/search", limit, asked, { q }),
    trending: (limit: number, asked: Asked) => giphy.results("/gifs/trending", limit, asked),
    suggestions: async (q: string, asked: Asked): Promise<string[]> => ((await giphy.api("/gifs/search/tags", asked, { q, limit: "5" })).data ?? []).map((tag: any) => tag.name),
    async categories(asked: Asked): Promise<Categories | null> {
        const list = ((await giphy.api("/gifs/categories", asked))?.data ?? [])
            .map((category: any) => ({ name: category.name, src: category.gif?.images?.fixed_height?.url }))
            .filter((category: any) => !!category.src);
        return list.length ? { trendingCategories: list, preview: list[0].src } : null;
    },
    // Giphy has nothing to be told about a sent GIF
    share: async (_id: string, _q: string, _asked: Asked) => { },
};

const PROVIDERS = { tenor, giphy };

/** Answers a request like Discord's HTTP module does */
const respond = (body: unknown) => ({ ok: true, status: 200, headers: {}, body, text: "" });

export default definePlugin({
    id: "moggcord.gif-provider-switcher",
    name: "GifProviderSwitcher",
    description: tx("Allows you to use Tenor or Giphy GIF search instead of Klipy"),
    icon: "GifIcon",
    tags: ["Media", "Chat", "Emotes"],
    settings: {
        tenor: { type: "boolean", label: tx("Tenor"), default: true },
        giphy: { type: "boolean", label: tx("Giphy"), default: false },
        klipy: { type: "boolean", label: tx("Klipy"), default: false },
    },
    start({ store, cleanup }) {
        const http = HTTP();
        if (typeof http?.get !== "function" || typeof http?.post !== "function") throw new Error("Discord's HTTP module wasn't found");

        // None picked is Discord's own, Klipy
        const picked = (): Provider[] => {
            const list = (["tenor", "giphy", "klipy"] as const).filter(provider => store[provider]);
            return list.length ? list : ["klipy"];
        };
        const primary = () => picked().find((provider): provider is "tenor" | "giphy" => provider !== "klipy");
        let categories: Promise<Categories | null> | undefined;
        cleanup(onSettingChange(store, () => void (categories = undefined)));

        cleanup(instead("get", http, (args, original) => {
            const request = args[0];
            const path = typeof request?.url === "string" ? request.url.split("?")[0] : "";
            const main = primary();
            if (!main || !path.startsWith("/gifs/")) return original(...args);
            const query = request.query ?? {};
            const asked: Asked = { locale: query.locale ?? getStore("LocaleStore")?.locale ?? "en-US", format: String(query.media_format ?? "mp4") };

            /** The providers' GIFs taking turns, with ids that say where each came from */
            const load = async (q: string | null, limit: number) => {
                const pages = await Promise.allSettled(picked().map(async provider => {
                    const items: DiscordGif[] = provider === "klipy"
                        ? (await original({ ...request, query: { ...query, limit } }))?.body ?? []
                        : await (q === null ? PROVIDERS[provider].trending(limit, asked) : PROVIDERS[provider].search(q, limit, asked));
                    return items.map(item => ({ ...item, id: `${provider}:${item.id}` }));
                }));
                const lists = pages.flatMap(page => page.status === "fulfilled" ? [page.value] : []);
                // Discord shows its error when no provider answered
                if (!lists.length) throw (pages[0] as PromiseRejectedResult).reason;
                const items: DiscordGif[] = [];
                for (let i = 0; i < limit; i++) for (const list of lists) if (list[i]) items.push(list[i]);
                return items;
            };

            switch (path) {
                case "/gifs/search": return load(String(query.q ?? ""), 100).then(respond);
                case "/gifs/trending-gifs": return load(null, 50).then(respond);
                case "/gifs/suggest": return PROVIDERS[main].suggestions(String(query.q ?? ""), asked).then(respond);
                case "/gifs/trending": {
                    categories ??= PROVIDERS[main].categories(asked).catch(() => null);
                    return categories.then(found => found
                        ? respond({ categories: found.trendingCategories, gifs: [{ src: found.preview }] })
                        : original(...args));
                }
                default: return original(...args);
            }
        }));

        // Sending a GIF tells where it came from; Tenor's and Giphy's never go to Discord
        cleanup(instead("post", http, (args, original) => {
            const request = args[0];
            const id = request?.body?.id;
            if (request?.url !== "/gifs/select" || typeof id !== "string") return original(...args);
            const at = id.indexOf(":");
            const provider = id.slice(0, at);
            const ownId = id.slice(at + 1);
            if (provider === "klipy") return original({ ...request, body: { ...request.body, id: ownId } }, ...args.slice(1));
            if (provider !== "tenor" && provider !== "giphy") return original(...args);
            const asked: Asked = { locale: getStore("LocaleStore")?.locale ?? "en-US", format: "mp4" };
            void PROVIDERS[provider].share(ownId, String(request.body.q ?? ""), asked).catch(() => { });
            return Promise.resolve(respond(null));
        }));
    },
});
