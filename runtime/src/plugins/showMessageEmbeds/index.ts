/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Moggcord PC's ShowMessageEmbeds: asks Discord's unfurler for the embed of a link that has none, or takes away the
 * embed of a link. PC does it from a link's right-click menu; here it's in the message's long-press sheet, with a
 * choice of link when the message has several. The message gets the embeds the way the server sends them, as a
 * MESSAGE_UPDATE, and keeps them when the chat loads it again, until the app restarts.
 */

import { t, tx } from "@core/i18n";
import { findAssetId } from "@lib/api/assets";
import { showToast } from "@lib/ui/toasts";
import { findByProps } from "@metro";

import { definePlugin } from "../api";
import { dispatchSoon } from "../common";
import { addMessageAction, api, onIncomingMessage } from "../hooks";
import { pickOne } from "../shared/actions";

const UNFURL_FALLBACK = "/unfurler/embed-urls";
const unfurlRoute = (): string => findByProps("Endpoints", "Permissions")?.Endpoints?.UNFURL_EMBED_URLS ?? UNFURL_FALLBACK;

const failure = (message: string) => void showToast(message, findAssetId("CircleXIcon-primary"));

/** A query parameter, read without URL: React Native's URL doesn't implement searchParams */
function param(url: string, name: string): string | undefined {
    const match = url.match(new RegExp(`[?&]${name}=([^&#]*)`));
    return match ? decodeURIComponent(match[1]) : undefined;
}

/**
 * PC's special cases where the unfurler answers with another URL than the one asked for: youtu.be and shorts become
 * youtube.com/watch, x.com becomes twitter.com, TikTok gets its webview flag
 */
export function normaliseUrl(url: string): string {
    const youtube = /(https?:\/\/)?(?:m\.|www\.)?(youtu\.be|youtube\.com)\/(embed\/|v\/|watch\?v=|watch\?.+&v=|shorts\/)?((\w|-){11})(?:\S+)?/;
    if (youtube.test(url)) {
        let start = 0;
        const startParam = param(url, "start") || param(url, "t");
        if (startParam && /^(?:(\d+h)?(\d+m)?(\d+s)?(\d+)?)?$/.test(startParam)) {
            const hours = startParam.match(/(\d+)h/);
            const minutes = startParam.match(/(\d+)m/);
            const seconds = startParam.match(/(\d+)s/);
            const plain = startParam.match(/(\d+)$/);
            if (hours) start += parseInt(hours[1]) * 3600;
            if (minutes) start += parseInt(minutes[1]) * 60;
            if (seconds) start += parseInt(seconds[1]);
            if (plain) start += parseInt(plain[1]);
        }
        url = url.replace(youtube, `https://www.youtube.com/watch?v=$4${start ? "&start=" + start : ""}`);
    }

    url = url.replace(/(https?:\/\/(?:www\.)?)x\.com(\/.*)?/, (_, prefix, path) => `${prefix}twitter.com${path ?? ""}`);

    if (/(https?:\/\/(?:www\.)?)tiktok\.com(\/.*)?/.test(url) && param(url, "enable_tiktok_webview") === undefined) {
        const [base, query] = url.split("?");
        url = `${base}?${query ? `${query}&` : ""}enable_tiktok_webview=true`;
    }
    return url;
}

/** The links written in the message, each once */
export const linksIn = (content: string): string[] => [...new Set(content.match(/https?:\/\/[^\s<>]+/g) ?? [])];

/** Whether the message already shows an embed or attachment for the link */
export function hasEmbed(message: any, url: string): boolean {
    const wanted = normaliseUrl(url);
    return (message.embeds ?? []).some((e: any) => e?.url && (e.url === url || normaliseUrl(e.url) === wanted))
        || (message.attachments ?? []).some((a: any) => a?.url === url);
}

/** Embeds whose link is written in the message, so whoever removes one can add it back */
export function removableUrls(message: any): string[] {
    const written = new Set(linksIn(message.content ?? "").map(normaliseUrl));
    const urls: string[] = [];
    for (const embed of message.embeds ?? []) {
        if (!embed?.url) continue;
        const inText = written.has(normaliseUrl(embed.url))
            || (message.embeds ?? []).some((other: any) => other !== embed && (other.rawDescription?.includes(embed.url)
                || (other.fields ?? []).some((f: any) => (f.rawValue ?? f.value ?? "").includes(embed.url))));
        if (inText && !urls.includes(embed.url)) urls.push(embed.url);
    }
    return urls;
}

/** The links of the message that show no embed */
export const missingUrls = (message: any) => linksIn(message.content ?? "").filter(url => !hasEmbed(message, url));

/** The message's embeds as the API gives them, with what the user added and without what they removed */
export function adjustEmbeds(content: string, embeds: any[], added: any[] = [], removed: Set<string> = new Set()): any[] {
    const isRemoved = (e: any) => !!e?.url && (removed.has(e.url) || removed.has(normaliseUrl(e.url)));
    const urlsOf = (list: any[]) => new Set(list.map(e => e?.url && normaliseUrl(e.url)).filter(Boolean));
    const existing = urlsOf(embeds);
    const result = [...embeds, ...added.filter(e => !e?.url || !existing.has(normaliseUrl(e.url)))].filter(e => !isRemoved(e));
    // In the order their links are written, as on PC, also when the unfurler wrote the link another way; embeds of
    // links that aren't written keep their place after them
    const links = linksIn(content).map(normaliseUrl);
    const position = (e: any) => {
        const index = e?.url ? links.indexOf(normaliseUrl(e.url)) : -1;
        return index === -1 ? links.length : index;
    };
    return result.map((e, i) => [e, i] as const).sort(([a, i], [b, j]) => position(a) - position(b) || i - j).map(([e]) => e);
}

export default definePlugin({
    id: "moggcord.show-message-embeds",
    name: "ShowMessageEmbeds",
    description: tx("Adds a context menu option to show embeds for links that don't have one"),
    icon: "EmbedIcon",
    tags: ["Appearance", "Chat"],
    start({ cleanup, logger }) {
        // Message ID to the embeds the user asked for, and to the links whose embeds they removed
        const added = new Map<string, any[]>();
        const removed = new Map<string, Set<string>>();

        const changed = (message: any) => added.has(message.id) || removed.has(message.id);

        /** The message as the server has it, with this plugin's changes, sent through Discord's update */
        const update = async (message: any) => {
            const [raw] = await api("get", `/channels/${message.channel_id}/messages?limit=1&around=${message.id}`);
            if (raw?.id !== message.id) throw new Error(t("Failed to get embed"));
            const embeds = adjustEmbeds(raw.content ?? "", raw.embeds ?? [], added.get(message.id), removed.get(message.id));
            dispatchSoon({ type: "MESSAGE_UPDATE", message: { id: message.id, channel_id: message.channel_id, embeds } });
        };

        const show = async (message: any, url: string) => {
            const target = normaliseUrl(url);
            if (!/^https?:\/\/\S+$/.test(target)) return;
            let body: any;
            try {
                body = await api("post", unfurlRoute(), { urls: [target] });
            } catch (e) {
                logger.error("Failed to get embed", e);
                return failure(t("Failed to get embed"));
            }
            const embeds: any[] = Array.isArray(body?.embeds) ? body.embeds.filter((e: any) => e && typeof e === "object") : [];
            if (!embeds.length) return failure(t("No embeds found"));
            const list = added.get(message.id) ?? [];
            added.set(message.id, [...list, ...embeds]);
            removed.get(message.id)?.delete(target);
            removed.get(message.id)?.delete(url);
            await update(message).catch(e => {
                logger.error("Failed to get embed", e);
                failure(t("Failed to get embed"));
            });
        };

        const remove = async (message: any, url: string) => {
            const set = removed.get(message.id) ?? new Set<string>();
            set.add(url);
            set.add(normaliseUrl(url));
            removed.set(message.id, set);
            const kept = (added.get(message.id) ?? []).filter(e => !set.has(e?.url) && !set.has(normaliseUrl(e?.url ?? "")));
            if (kept.length) added.set(message.id, kept);
            else added.delete(message.id);
            await update(message).catch(e => {
                logger.error("Failed to remove embed", e);
                failure(t("Failed to get embed"));
            });
        };

        cleanup(
            () => added.clear(),
            () => removed.clear(),
            addMessageAction({
                key: "show-message-embeds-show",
                icon: "EyeIcon",
                label: () => t("Show Embed"),
                visible: message => missingUrls(message).length > 0,
                onPress: message => pickOne(t("Show Embed"), missingUrls(message), url => url, url => void show(message, url)),
            }),
            addMessageAction({
                key: "show-message-embeds-remove",
                icon: "EyeSlashIcon",
                label: () => t("Remove Embed"),
                visible: message => removableUrls(message).length > 0,
                onPress: message => pickOne(t("Remove Embed"), removableUrls(message), url => url, url => void remove(message, url)),
            }),
        );

        // Chats load their messages again from the server or the cache: the user's choice stays
        cleanup(onIncomingMessage("show-message-embeds", message => {
            if (!message?.id || !changed(message) || !Array.isArray(message.embeds)) return;
            return { ...message, embeds: adjustEmbeds(message.content ?? "", message.embeds, added.get(message.id), removed.get(message.id)) };
        }));
    },
});
