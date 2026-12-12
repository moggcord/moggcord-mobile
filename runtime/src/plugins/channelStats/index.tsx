/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * How many messages, images and videos a channel has, or each channel of a category, counted by Discord's search.
 * PC shows the open channel's counts in the title bar and a category's in a table; here both open from the channel's
 * long-press sheet.
 */

import { t, tx } from "@core/i18n";
import { Button, Stack, TableRow, TableRowGroup, TableRowTrailingText, Text } from "@metro/common/components";
import { useEffect, useState } from "react";
import { ScrollView } from "react-native";

import { definePlugin } from "../api";
import { getStore, subscribe } from "../common";
import { api, describeError } from "../hooks";
import { addChannelAction } from "../sheetActions";
import { channelLabel } from "../shared/navigation";
import { canHere } from "../shared/servers";
import { sleep } from "../shared/tools";
import { openPage } from "../ui/pages";

const CATEGORY = 4;
// Text, DMs, voice, group DMs, announcements, threads, stages, forums and media channels: what the search covers
const SEARCHABLE = new Set([0, 1, 2, 3, 5, 10, 11, 12, 13, 15, 16]);
const CACHE_FOR = 5 * 60_000;
const TRIES = 4;

interface Stats { messages: number; images: number; videos: number; }

const searchable = (channel: any) => !!channel && SEARCHABLE.has(channel.type)
    && (!channel.guild_id || canHere("VIEW_CHANNEL", channel) && canHere("READ_MESSAGE_HISTORY", channel));

/** The channels of a category that can be counted, in the order the channel list shows them */
export const channelsIn = (category: any): any[] => Object.values<any>(getStore("ChannelStore")?.getMutableGuildChannelsForGuild?.(category.guild_id) ?? {})
    .filter(channel => channel.parent_id === category.id && searchable(channel))
    .sort((a, b) => a.position - b.position || String(a.name).localeCompare(String(b.name)));

function searchUrl(channel: any, has?: "image" | "video") {
    const query = [channel.guild_id && `channel_id=${channel.id}`, "include_nsfw=true", has && `has=${has}`].filter(Boolean).join("&");
    return `${channel.guild_id ? `/guilds/${channel.guild_id}` : `/channels/${channel.id}`}/messages/search?${query}`;
}

/** The number of results, waiting as long as Discord asks while it indexes the channel */
async function searchTotal(channel: any, has?: "image" | "video"): Promise<number> {
    for (let attempt = 1; ; attempt++) {
        const body = await api("get", searchUrl(channel, has));
        if (typeof body?.total_results === "number") return body.total_results;
        const retryAfter = Number(body?.retry_after);
        const indexing = !!body?.doing_deep_historical_index || Number.isFinite(retryAfter);
        if (!indexing) throw new Error(body?.message || t("Discord sent no statistics for this channel."));
        if (attempt === TRIES) throw new Error(t("Discord's search hasn't finished indexing this channel yet."));
        await sleep(Math.min(Math.max((retryAfter || 1) * 1000, 500), 5000));
    }
}

const cache = new Map<string, { until: number; stats: Stats; }>();
const pending = new Map<string, Promise<Stats>>();

/** A channel's counts, kept for five minutes or until a message in it changes */
export function channelStats(channel: any, fresh = false): Promise<Stats> {
    const cached = cache.get(channel.id);
    if (!fresh && cached && cached.until > Date.now()) return Promise.resolve(cached.stats);
    const running = pending.get(channel.id);
    if (running) return running;
    const task = Promise.all([searchTotal(channel), searchTotal(channel, "image"), searchTotal(channel, "video")])
        .then(([messages, images, videos]) => {
            const stats = { messages, images, videos };
            cache.set(channel.id, { until: Date.now() + CACHE_FOR, stats });
            return stats;
        })
        .finally(() => pending.delete(channel.id));
    pending.set(channel.id, task);
    return task;
}

type Result = Stats | Error | undefined;

/** Counts the channels two at a time, as PC does, handing on each result as it comes */
export async function countAll(channels: any[], fresh: boolean, done: (index: number, result: Stats | Error) => void, active = () => true) {
    let next = 0;
    const worker = async () => {
        while (active() && next < channels.length) {
            const index = next++;
            try {
                done(index, await channelStats(channels[index], fresh));
            } catch (e) {
                done(index, e instanceof Error ? e : new Error(describeError(e)));
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(2, channels.length) }, worker));
}

const format = (value: number) => value.toLocaleString();

function StatRows({ stats }: { stats: Stats; }) {
    const rows: Array<[string, number]> = [
        [t("Messages"), stats.messages],
        [t("Images"), stats.images],
        [t("Videos"), stats.videos],
        [t("Media"), stats.images + stats.videos],
    ];
    return <>{rows.map(([label, value]) => <TableRow key={label} label={label} trailing={<TableRowTrailingText text={format(value)} />} />)}</>;
}

const summary = (result: Result) => result instanceof Error ? result.message
    : result ? `${t("Messages")}: ${format(result.messages)} · ${t("Images")}: ${format(result.images)} · ${t("Videos")}: ${format(result.videos)}`
    : t("Counting…");

function StatsPage({ target }: { target: any; }) {
    const isCategory = target.type === CATEGORY;
    const [channels] = useState(() => isCategory ? channelsIn(target) : [target]);
    const [results, setResults] = useState<Result[]>(() => channels.map(() => undefined));
    const [round, setRound] = useState(0);

    useEffect(() => {
        let active = true;
        setResults(channels.map(() => undefined));
        void countAll(channels, round > 0, (index, result) => {
            if (active) setResults(current => current.map((old, i) => i === index ? result : old));
        }, () => active);
        return () => void (active = false);
    }, [round]);

    const ready = results.filter((result): result is Stats => !!result && !(result instanceof Error));
    const total = ready.reduce((sum, stats) => ({
        messages: sum.messages + stats.messages,
        images: sum.images + stats.images,
        videos: sum.videos + stats.videos,
    }), { messages: 0, images: 0, videos: 0 });
    const counting = results.some(result => !result);

    return <ScrollView contentContainerStyle={{ padding: 16 }}>
        <Stack spacing={12}>
            {isCategory && !channels.length && <Text variant="text-md/medium" color="text-muted">{t("This category has no channels to count.")}</Text>}
            {isCategory && channels.length > 0 && <>
                <TableRowGroup title={t("Total")}><StatRows stats={total} /></TableRowGroup>
                <TableRowGroup title={`${t("Channels")} (${ready.length}/${channels.length})`}>
                    {channels.map((channel, index) => <TableRow key={channel.id} label={`#${channel.name}`} subLabel={summary(results[index])} />)}
                </TableRowGroup>
            </>}
            {!isCategory && <TableRowGroup title={channelLabel(target.id)}>
                {results[0] && !(results[0] instanceof Error) ? <StatRows stats={results[0]} /> : <TableRow label={summary(results[0])} />}
            </TableRowGroup>}
            <Text variant="text-sm/medium" color="text-muted">
                {t("Images and videos are Discord search results: a message with several files of one kind counts once.")}
            </Text>
            <Button variant="secondary" text={t("Refresh")} disabled={counting} onPress={() => setRound(n => n + 1)} />
        </Stack>
    </ScrollView>;
}

export default definePlugin({
    id: "moggcord.channel-stats",
    name: "ChannelStats",
    description: tx("Shows message and media statistics for channels and complete categories."),
    icon: "AnalyticsIcon",
    tags: ["Servers", "Utility"],
    start({ cleanup }) {
        // A changed message changes the counts: the next look counts again rather than show old ones
        const forget = (event: any) => void cache.delete(event?.message?.channel_id ?? event?.channelId ?? event?.channel_id);
        cleanup(
            () => {
                cache.clear();
                pending.clear();
            },
            ...["MESSAGE_CREATE", "MESSAGE_UPDATE", "MESSAGE_DELETE", "MESSAGE_DELETE_BULK"].map(type => subscribe(type, forget)),
            addChannelAction({
                key: "channel-stats",
                icon: "AnalyticsIcon",
                label: channel => channel.type === CATEGORY ? t("Category statistics") : t("Channel statistics"),
                visible: channel => channel?.type === CATEGORY || searchable(channel),
                onPress: channel => openPage(channel.type === CATEGORY ? channel.name : channelLabel(channel.id), () => <StatsPage target={channel} />),
            }),
        );
    },
});
