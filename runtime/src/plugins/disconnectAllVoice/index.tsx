/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * "Disconnect All Voice" in the sheet of a server you long-press, where Moggcord PC has it in the server's right-click
 * menu: everyone except you out of the server's voice channels. It asks first, sends as many requests at once as Discord
 * takes, and the same row stops it.
 */

import { t, tx } from "@core/i18n";
import { findAssetId } from "@lib/api/assets";
import { openAlert } from "@lib/ui/alerts";
import { showToast } from "@lib/ui/toasts";
import type { Logger } from "@lib/utils/logger";
import { AlertActionButton, AlertActions, AlertModal } from "@metro/common/components";

import { definePlugin } from "../api";
import { currentUserId, getStore } from "../common";
import { describeError, getChannel, HTTP, toastError } from "../hooks";
import { permission } from "../shared/calls";
import { addGuildAction } from "../sheetActions";

/** People go out in groups of this size, as long as Discord takes that many */
const AT_ONCE = 10;
/** Discord's code for someone who left in the meantime */
const NOT_IN_VOICE = 40032;
const MAX_REFUSED_IN_A_ROW = 3;
/** After a longer break nobody expects people to be disconnected anymore */
const LONGEST_BREAK_MS = 60_000;
const BREAK_MARGIN_MS = 250;
const SECOND_ROUND_AFTER_MS = 1000;

interface Run {
    accountId: string;
    logger: Logger;
    disconnected: Set<string>;
    refused: Set<string>;
    /** The voice states Discord has answered for. It may go on showing them for a while after people are out. */
    handled: WeakSet<object>;
    refusedInARow: number;
    /** Why Discord refused last */
    reason?: string;
    /** How many requests Discord took since its last break, and how many it takes in a row */
    taken: number;
    limit: number;
    /** When Discord accepts the next request */
    nextAt: number;
    toldAboutLimit: boolean;
    stopped: boolean;
    problem?: string;
    wake?(): void;
}

interface Answer {
    status?: number;
    headers?: Record<string, string>;
    body?: { code?: number; message?: string; retry_after?: number; };
}

interface Result {
    userId: string;
    state?: object;
    done: boolean;
    answer?: Answer;
}

/** One at a time for each server, by its id */
const runs = new Map<string, Run>();

const voiceStates = (guildId: string): Record<string, any> => getStore("VoiceStateStore")?.getVoiceStates?.(guildId) ?? {};

/** Everyone else in the voice channels of this server where you may move people */
function othersInVoice(guildId: string): string[] {
    const allowed = new Map<string, boolean>();
    const mayMove = (channelId: string) => {
        if (!allowed.has(channelId)) allowed.set(channelId, permission("MOVE_MEMBERS", getChannel(channelId)));
        return allowed.get(channelId);
    };
    return Object.entries(voiceStates(guildId))
        .filter(([userId, state]) => userId !== currentUserId() && state?.channelId && mayMove(state.channelId))
        .map(([userId]) => userId);
}

function leftToDisconnect(run: Run, guildId: string): string[] {
    const states = voiceStates(guildId);
    return othersInVoice(guildId).filter(userId => !run.handled.has(states[userId]));
}

function stopRun(run: Run, problem?: string) {
    run.stopped = true;
    run.problem = problem;
    run.wake?.();
}

async function pause(run: Run, ms: number) {
    const until = Date.now() + ms;
    await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, ms);
        run.wake = () => {
            clearTimeout(timer);
            resolve();
        };
    });
    // Discord was in the background, and by now other people may be in the calls
    if (Date.now() - until > LONGEST_BREAK_MS) stopRun(run);
}

const toast = (text: string, icon = "PhoneHangUpIcon") => showToast(text, findAssetId(icon));

async function waitForTurn(run: Run) {
    const ms = run.nextAt - Date.now();
    if (ms > LONGEST_BREAK_MS) return stopRun(run, t("Discord wants a longer break"));

    if (ms > 1000 && !run.toldAboutLimit) {
        run.toldAboutLimit = true;
        toast(t("Discord limits how fast this goes. Long-press the server to see how many are left or to stop."));
    }
    if (ms > 0) await pause(run, ms);
    if (currentUserId() !== run.accountId) stopRun(run);
}

function breakSeconds({ status, headers, body }: Answer): number {
    if (status === 429) return Number(body?.retry_after ?? headers?.["retry-after"]) || 5;
    return Number(headers?.["x-ratelimit-remaining"]) === 0 ? Number(headers?.["x-ratelimit-reset-after"]) || 0 : 0;
}

async function disconnect(guildId: string, userId: string): Promise<Result> {
    const state = voiceStates(guildId)[userId];
    try {
        // Not through api(), which leaves out the headers that say how many more requests Discord takes
        const answer = await HTTP().patch({ url: `/guilds/${guildId}/members/${userId}`, body: { channel_id: null }, oldFormErrors: true, retries: 0 });
        return { userId, state, done: true, answer };
    } catch (e) {
        return { userId, state, done: false, answer: e as Answer };
    }
}

/** Learns from the answers how fast Discord lets this go. Returns whoever has to be tried again. */
function takeStock(run: Run, results: Result[]): string[] {
    const tooFast = results.filter(({ answer }) => answer?.status === 429);
    const refused = results.filter(({ done, answer }) => !done && answer?.status !== 429 && answer?.body?.code !== NOT_IN_VOICE);
    const disconnected = results.filter(({ done }) => done);

    for (const { state, answer } of results) if (state && answer?.status !== 429) run.handled.add(state);
    for (const { userId } of disconnected) {
        run.disconnected.add(userId);
        run.refused.delete(userId);
    }
    for (const { userId, answer } of refused) {
        run.logger.warn("Couldn't disconnect someone", describeError(answer));
        run.refused.add(userId);
        run.reason = answer?.body?.message ?? t("Discord doesn't answer");
    }
    run.refusedInARow = disconnected.length ? 0 : run.refusedInARow + refused.length;
    if (run.refusedInARow >= MAX_REFUSED_IN_A_ROW) stopRun(run, run.reason);

    run.taken += results.length - tooFast.length;
    const left = Math.min(...results.map(({ answer }) => Number(answer?.headers?.["x-ratelimit-remaining"] ?? Infinity)));
    if (tooFast.length) run.limit = run.taken || run.limit;
    else if (left !== Infinity) run.limit = run.taken + left;
    else if (run.taken > run.limit) run.limit = run.taken * 2;

    const seconds = Math.max(...results.map(({ answer }) => breakSeconds(answer ?? {})));
    if (seconds > 0) {
        run.nextAt = Date.now() + seconds * 1000 + BREAK_MARGIN_MS;
        run.taken = 0;
    }
    return tooFast.map(({ userId }) => userId);
}

async function emptyVoiceChannels(run: Run, guildId: string) {
    let waiting = leftToDisconnect(run, guildId);

    while (waiting.length && !run.stopped) {
        await waitForTurn(run);
        if (run.stopped) return;

        waiting = waiting.filter(userId => voiceStates(guildId)[userId]?.channelId);
        const group = waiting.splice(0, Math.min(AT_ONCE, Math.max(1, run.limit - run.taken)));
        if (group.length) waiting.unshift(...takeStock(run, await Promise.all(group.map(userId => disconnect(guildId, userId)))));
    }
}

function report({ disconnected, refused, reason, stopped, problem = disconnected.size ? undefined : reason }: Run) {
    const numbers = { count: disconnected.size, refused: refused.size };

    if (problem) toast(`${t("Stopped. Disconnected: {count}", numbers)} (${problem})`, "CircleXIcon-primary");
    else if (stopped) toast(t("Stopped. Disconnected: {count}", numbers));
    else if (refused.size) toast(t("Disconnected: {count}, not possible: {refused}", numbers));
    else toast(t("Disconnected: {count}", numbers), "CheckmarkLargeIcon");
}

async function disconnectEveryone(guildId: string, logger: Logger) {
    const accountId = currentUserId();
    if (runs.has(guildId) || !accountId) return;

    const run: Run = {
        accountId, logger,
        disconnected: new Set(), refused: new Set(), handled: new WeakSet(), refusedInARow: 0,
        taken: 0, limit: AT_ONCE, nextAt: 0,
        toldAboutLimit: false, stopped: false,
    };
    runs.set(guildId, run);

    try {
        await emptyVoiceChannels(run, guildId);
        // Once more for everyone who joined in the meantime or came right back
        if (!run.stopped) await pause(run, SECOND_ROUND_AFTER_MS);
        await emptyVoiceChannels(run, guildId);
    } finally {
        runs.delete(guildId);
    }
    report(run);
}

function askFirst(guild: any, logger: Logger) {
    const count = othersInVoice(guild.id).length;
    if (!count) return toast(t("Nobody else is in a voice channel"));

    openAlert("moggcord-disconnect-all-voice", <AlertModal
        title={t("Disconnect everyone from voice?")}
        content={t("This removes everyone except you from the voice channels in {server}. Connected right now: {count}", { server: guild.name, count })}
        actions={<AlertActions>
            <AlertActionButton text={t("Disconnect")} variant="destructive" onPress={() => void disconnectEveryone(guild.id, logger).catch(toastError)} />
            <AlertActionButton text={t("Cancel")} variant="secondary" />
        </AlertActions>}
    />);
}

export default definePlugin({
    id: "moggcord.disconnect-all-voice",
    name: "DisconnectAllVoice",
    description: tx("Long-press a server and choose Disconnect All Voice to remove everyone from its voice channels at once. You need the permission to move members."),
    icon: "PhoneHangUpIcon",
    tags: ["Servers", "Voice"],
    enabledByDefault: true,
    start({ cleanup, logger }) {
        cleanup(
            () => runs.forEach(run => stopRun(run)),
            addGuildAction({
                key: "disconnect-all-voice",
                icon: "PhoneHangUpIcon",
                danger: true,
                // The same words in every language
                label: guild => {
                    const run = runs.get(guild.id);
                    return run ? t("Stop disconnecting ({count} left)", { count: leftToDisconnect(run, guild.id).length }) : "Disconnect All Voice";
                },
                visible: guild => runs.has(guild.id) || othersInVoice(guild.id).length > 0 || permission("MOVE_MEMBERS", guild),
                onPress: guild => {
                    const run = runs.get(guild.id);
                    if (run) stopRun(run);
                    else askFirst(guild, logger);
                },
            }),
        );
    },
});
