/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */

import { tx } from "@core/i18n";
import { awaitStorage, createMMKVBackend, createStorage, wrapSync } from "@core/vendetta/storage";
import { findByProps } from "@metro";

import { definePlugin } from "../api";
import { getStore, subscribe } from "../common";
import { findLyrics, type Line, type Song } from "./lyrics";

interface CustomStatus {
    text?: string;
    emojiId?: string;
    emojiName?: string;
    expiresAtMs?: string;
    createdAtMs?: string;
}

interface SpotifyTrack {
    id: string | null;
    name: string;
    duration: number;
    album?: { name?: string; };
    artists?: { name: string; }[];
}

/** Discord cuts custom statuses at 128 characters */
const MAX_LENGTH = 128;
/** Lines go up this much early, since others see a status change a moment after it's made */
const LEAD = 400;
/** A lyric status clears itself this long after its last change, in case Discord closes while it's up */
const EXPIRES_AFTER = 10 * 60 * 1000;
/** A pause shorter than this, like the gap between two songs, keeps the lyrics up */
const PAUSE_GRACE = 4000;

// The status from before the lyrics, kept so it comes back even after Discord closed mid-song
const saved = wrapSync(createStorage<{ status: { status: CustomStatus | null; } | null; }>(createMMKVBackend("MOGGCORD_SPOTIFY_LYRICS_STATUS", { status: null })));

/** Discord's custom status setting, the one the app's own status sheet changes */
const customStatusSetting = () => findByProps("CustomStatusSetting", "StatusSetting")?.CustomStatusSetting ?? findByProps("CustomStatusSetting")?.CustomStatusSetting;

const clip = (text: string) => text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH - 1)}…` : text;

function songLabel(s: Song) {
    return s.artists.length ? `${s.name} — ${s.artists.join(", ")}` : s.name;
}

export function songFromTrack(track: SpotifyTrack | null | undefined): Song | null {
    if (!track?.name) return null;
    const artists = (track.artists ?? []).map(a => a.name).filter(Boolean);
    return {
        // Local files have no id
        id: track.id ?? `${track.name}|${artists.join(",")}`,
        name: track.name,
        artists,
        album: track.album?.name ?? "",
        duration: track.duration
    };
}

export default definePlugin({
    id: "moggcord.spotify-lyrics-status",
    name: "SpotifyLyricsStatus",
    description: tx("Shows the line of the Spotify song you're listening to as your custom status, in time with the song. Needs Spotify connected to Discord"),
    icon: "MusicIcon",
    tags: ["Fun", "Media"],
    settings: {
        emoji: { type: "string", label: tx("Emoji in front of each line. Leave empty for none"), default: "🎵", shareable: true },
        songBetweenLines: { type: "boolean", label: tx("Show the song's name between lines, and for songs without lyrics"), default: true },
        minGap: { type: "number", label: tx("Least time between two status changes, in seconds. Too low and Discord starts refusing them"), default: 3, min: 2, max: 8 },
    },
    async start({ store, cleanup, logger }) {
        await awaitStorage(saved);
        const setting = customStatusSetting();
        if (typeof setting?.updateSetting !== "function") throw new Error("Discord's status settings weren't found");

        let running = true;
        let song: Song | null = null;
        let playing = false;
        /** Where the song was, in ms, and when that was read */
        let position = 0;
        let positionAt = 0;
        let lines: Line[] | null = null;
        let shown: string | null = null;
        let lastWrite = 0;
        let lineTimer: ReturnType<typeof setTimeout> | undefined;
        let pauseTimer: ReturnType<typeof setTimeout> | undefined;
        /** Set when the user changes their status while lyrics are up: the lyrics leave it alone until the next song */
        let userTookOver = false;

        const now = () => Date.now();
        const songPosition = () => playing ? position + (now() - positionAt) : position;

        /** What the status should say right now, or null for the user's own status */
        function currentText(): string | null {
            if (!song || !playing) return null;
            const at = songPosition() + LEAD;
            let line: Line | undefined;
            for (const l of lines ?? []) {
                if (l.at > at) break;
                line = l;
            }
            if (line?.text) return line.text;
            return store.songBetweenLines ? songLabel(song) : null;
        }

        /** When the line after the current one starts, in ms from now */
        function untilNextLine() {
            if (!lines || !playing) return undefined;
            const at = songPosition() + LEAD;
            const next = lines.find(l => l.at > at);
            return next ? next.at - at : undefined;
        }

        function readStatus(): CustomStatus | null {
            const status: CustomStatus | undefined = setting.getSetting?.();
            return status?.text || status?.emojiName || status?.emojiId && status.emojiId !== "0" ? { ...status } : null;
        }

        async function writeStatus(status: CustomStatus | null) {
            lastWrite = now();
            try {
                await setting.updateSetting(status ?? undefined);
            } catch (e) {
                logger.warn("Discord didn't take the status change", e);
            }
        }

        function show(text: string) {
            if (text === shown) return;
            // The user's own status, kept once, before the first line goes up
            if (!saved.status) saved.status = { status: readStatus() };
            shown = text;
            writeStatus({
                text: clip(text),
                emojiId: "0",
                emojiName: String(store.emoji ?? "").trim(),
                expiresAtMs: String(now() + EXPIRES_AFTER),
                createdAtMs: String(now())
            });
        }

        /** Puts the user's own status back */
        function restore() {
            const previous = saved.status;
            shown = null;
            if (!previous) return;
            saved.status = null;
            const { status } = previous;
            // One that ran out while the lyrics were up stays gone
            if (status?.expiresAtMs && status.expiresAtMs !== "0" && Number(status.expiresAtMs) < now()) return void writeStatus(null);
            writeStatus(status);
        }

        /** Notices the user changing their status by hand while a line is up */
        function userChangedStatus() {
            if (shown == null) return false;
            return (setting.getSetting?.()?.text ?? "") !== clip(shown);
        }

        function update() {
            clearTimeout(lineTimer);
            lineTimer = undefined;
            if (!running) return;

            if (shown != null && userChangedStatus()) {
                // Their new status is the one to keep; the lyrics wait for the next song
                userTookOver = true;
                shown = null;
                saved.status = null;
            }
            if (userTookOver) return;

            const text = currentText();
            if (text == null) {
                if (shown != null) restore();
            } else {
                const wait = lastWrite + store.minGap * 1000 - now();
                if (text !== shown && wait > 0) {
                    // Too soon after the last change: try again when allowed, with whatever line is current then
                    lineTimer = setTimeout(update, wait);
                    return;
                }
                show(text);
            }

            const next = untilNextLine();
            if (next != null) lineTimer = setTimeout(update, Math.max(next, 50));
        }

        async function setSong(next: Song | null) {
            if (next?.id === song?.id) return;
            song = next;
            lines = null;
            userTookOver = false;
            if (!next) return;
            try {
                const found = await findLyrics(next);
                // Another song may have started while this one's lyrics loaded
                if (song?.id === next.id) lines = found;
            } catch (e) {
                logger.warn("Couldn't load lyrics for", next.name, e);
            }
        }

        function setPlaying(isPlaying: boolean) {
            clearTimeout(pauseTimer);
            pauseTimer = undefined;
            if (isPlaying) {
                playing = true;
                return;
            }
            // Paused: the line stays a moment, since a new song often starts with a short pause
            position = songPosition();
            positionAt = now();
            pauseTimer = setTimeout(() => {
                playing = false;
                update();
            }, PAUSE_GRACE);
        }

        /** The Spotify activity Discord shows, turned into a song and position, for when the plugin starts mid-song */
        function readCurrentActivity() {
            let activity: any;
            try {
                activity = getStore("SpotifyStore")?.getActivity?.();
            } catch {
                return;
            }
            const { start, end } = activity?.timestamps ?? {};
            if (!activity?.details || !start || !end) return;
            return {
                song: {
                    id: activity.sync_id ?? activity.details,
                    name: activity.details,
                    artists: String(activity.state ?? "").split("; ").filter(Boolean),
                    album: activity.assets?.large_text ?? "",
                    duration: end - start
                } satisfies Song,
                position: now() - start
            };
        }

        cleanup(
            subscribe("SPOTIFY_PLAYER_STATE", async (e: { track: SpotifyTrack | null; isPlaying: boolean; position?: number; }) => {
                if (!running) return;
                const next = songFromTrack(e.track);
                position = e.position ?? 0;
                positionAt = now();
                setPlaying(!!e.isPlaying && !!next);
                if (next?.id !== song?.id) await setSong(next);
                update();
            }),
            () => {
                running = false;
                clearTimeout(lineTimer);
                clearTimeout(pauseTimer);
                lineTimer = pauseTimer = undefined;
                if (saved.status) restore();
                song = null;
                lines = null;
                playing = false;
                userTookOver = false;
            },
        );

        const current = readCurrentActivity();
        if (current) {
            position = current.position;
            positionAt = now();
            playing = true;
            await setSong(current.song);
            update();
        } else if (saved.status) {
            // Discord closed mid-song last time; nothing is playing now, so the user's status comes back
            restore();
        }
    },
});
