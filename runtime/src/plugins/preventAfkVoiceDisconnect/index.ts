/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Keeps a voice call connected: it stops Discord's AFK idle timer from kicking you, and when the connection drops on
 * its own — a bandwidth or connection timeout, not a tap on Disconnect — it rejoins the same channel.
 */

import { tx } from "@core/i18n";
import { instead } from "@lib/api/patcher";
import { findByProps } from "@metro";

import { definePlugin } from "../api";
import { getStore, subscribe } from "../common";
import { join, myVoiceChannel } from "../shared/voice";

/** Discord's call idle timer, the one DisableCallIdle stops, by the props it carries across versions */
const idleManager = () => {
    const found = findByProps("idleTimeout", "handleVoiceStateUpdates");
    return found?.idleTimeout ? found : found?.default?.idleTimeout ? found.default : undefined;
};

/** Whether anyone other than you is in a channel, so an unanswered outgoing DM call isn't re-rung */
function someoneElseIn(channelId: string): boolean {
    const states = getStore("VoiceStateStore")?.getVoiceStatesForChannel?.(channelId);
    const myId = getStore("UserStore")?.getCurrentUser?.()?.id;
    if (!states) return true; // Unknown: don't block a rejoin on missing data
    return Object.values(states).some((state: any) => state?.userId && state.userId !== myId);
}

export default definePlugin({
    id: "moggcord.prevent-afk-voice-disconnect",
    name: "PreventAFKVoiceDisconnect",
    description: tx("Keep your voice call connected instead of automatically disconnecting after prolonged idle or bandwidth timeouts."),
    icon: "VoiceNormalIcon",
    tags: ["Voice", "Utility"],
    settings: {
        rejoinDelay: {
            type: "number",
            label: tx("Rejoin delay (seconds)"),
            description: tx("How long to wait before rejoining after the connection drops"),
            default: 2,
            min: 0,
            max: 60,
        },
        maxAttempts: {
            type: "number",
            label: tx("Rejoin attempts"),
            description: tx("Stop trying to reconnect after this many failed attempts in a row"),
            default: 10,
            min: 1,
            max: 100,
        },
    },
    start({ store, cleanup }) {
        // Stop the AFK idle timer, the same one DisableCallIdle stops, so a quiet call isn't kicked after a few minutes
        const idle = idleManager();
        if (typeof idle?.idleTimeout?.start === "function") {
            idle.idleTimeout.stop?.();
            cleanup(instead("start", idle.idleTimeout, () => { }));
        }

        // The channel to come back to, and whether the last leave was yours. A tap on Disconnect fires
        // VOICE_CHANNEL_SELECT with no channel; a bandwidth or connection timeout doesn't, so those two are told apart.
        let target: string | undefined = myVoiceChannel();
        let attempts = 0;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const clear = () => { if (timer) { clearTimeout(timer); timer = undefined; } };

        const rejoin = () => {
            clear();
            if (!target || myVoiceChannel()) { attempts = 0; return; }
            if (attempts >= store.maxAttempts) { attempts = 0; return; }
            if (!someoneElseIn(target)) { target = undefined; attempts = 0; return; }
            attempts++;
            try { join(target); } catch { }
            // If the rejoin didn't take, try again on the same backoff until the attempts run out
            timer = setTimeout(rejoin, Math.max(1000, store.rejoinDelay * 1000));
        };

        cleanup(
            clear,
            // You chose the channel, or you left it: either way the reconnecting stops and the target follows you
            subscribe("VOICE_CHANNEL_SELECT", (payload: any) => {
                clear();
                attempts = 0;
                target = payload?.channelId || undefined;
            }),
            // The connection changed. If you're out of voice but never pressed Disconnect, the target is still set: rejoin
            subscribe("VOICE_STATE_UPDATES", () => {
                if (target && !myVoiceChannel() && !timer) timer = setTimeout(rejoin, Math.max(0, store.rejoinDelay * 1000));
            }),
        );
    },
});
