/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { t, tx } from "@core/i18n";
import { findAssetId } from "@lib/api/assets";
import { showToast } from "@lib/ui/toasts";

import { definePlugin } from "../api";
import { currentUserId, getStore } from "../common";
import { api, botMessage, command, getChannel, toastError } from "../hooks";
import { addChannelAction } from "../sheetActions";
import { myVoiceChannel, permission, statesIn } from "../shared/calls";
import { choose } from "../ui/dialogs";

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

const VOICE_ACTIONS = ["disconnect", "mute", "unmute", "deafen", "undeafen", "move"] as const;
type VoiceAction = typeof VOICE_ACTIONS[number];

const NEEDED: Record<VoiceAction, string> = {
    disconnect: "MOVE_MEMBERS", move: "MOVE_MEMBERS", mute: "MUTE_MEMBERS", unmute: "MUTE_MEMBERS",
    deafen: "DEAFEN_MEMBERS", undeafen: "DEAFEN_MEMBERS",
};

// The Voice Tools entries of Moggcord PC's voice channel context menu
const LABELS: Record<VoiceAction, string> = {
    disconnect: tx("Disconnect all"), move: tx("Move all"), mute: tx("Mute all"), unmute: tx("Unmute all"),
    deafen: tx("Deafen all"), undeafen: tx("Undeafen all"),
};

const ICONS: Record<VoiceAction, string> = {
    disconnect: "PhoneHangUpIcon", move: "VoiceNormalIcon", mute: "MicrophoneSlashIcon", unmute: "MicrophoneIcon",
    deafen: "HeadphonesSlashIcon", undeafen: "HeadphonesIcon",
};

// Voice and stage channels
const VOICE = new Set([2, 13]);

/** Tries again when Discord says it was too fast, so nobody is skipped */
async function patchMember(url: string, body: unknown, attempt = 1): Promise<void> {
    try {
        await api("patch", url, body);
    } catch (e: any) {
        if (e?.status !== 429 || attempt === 3) throw e;
        await sleep((Number(e.body?.retry_after) || 5) * 1000);
        await patchMember(url, body, attempt + 1);
    }
}

const others = (channelId: string) => Object.keys(statesIn(channelId)).filter(id => id !== currentUserId());

/** The server's other voice channels, to move everyone to */
function moveTargets(channel: any): any[] {
    const vocal: any[] = getStore("GuildChannelStore")?.getChannels?.(channel.guild_id)?.VOCAL ?? [];
    return vocal.map(c => c?.channel ?? c).filter(c => c?.id && c.id !== channel.id);
}

export default definePlugin({
    id: "moggcord.voice-chat-utilities",
    name: "VoiceChatUtilities",
    description: tx("Disconnect, move, mute or deafen everyone in your voice channel at once with /voiceall"),
    icon: "VoiceNormalIcon",
    tags: ["Voice", "Servers"],
    settings: {
        waitAfter: { type: "number", label: tx("Actions before a pause"), description: tx("Amount of API actions to perform before waiting (to avoid rate limits)"), default: 5, min: 1, max: 50 },
        waitSeconds: { type: "number", label: tx("Pause (seconds)"), description: tx("Time to wait between each action (in seconds)"), default: 2, min: 0, max: 30 },
    },
    start({ store, cleanup }) {
        let busy = false;

        /** Acts on everyone but you in a server voice channel, pausing between requests; how many it managed */
        async function actOnEveryone(channel: any, action: VoiceAction, to?: string) {
            busy = true;
            const users = others(channel.id);
            const body = {
                disconnect: { channel_id: null }, move: { channel_id: to }, mute: { mute: true }, unmute: { mute: false },
                deafen: { deaf: true }, undeafen: { deaf: false },
            }[action];
            let done = 0;
            try {
                for (const [i, userId] of users.entries()) {
                    await patchMember(`/guilds/${channel.guild_id}/members/${userId}`, body).then(() => done++).catch(() => { });
                    if ((i + 1) % store.waitAfter === 0) await sleep(store.waitSeconds * 1000);
                }
            } finally {
                busy = false;
            }
            return { done, total: users.length };
        }

        const toast = (text: string) => showToast(text, findAssetId("VoiceNormalIcon"));

        /** From the voice channel's long-press sheet: everyone in that channel, not only in yours */
        async function fromSheet(channel: any, action: VoiceAction, to?: string) {
            if (busy) return toast(t("Still working on the last one."));
            if (!permission(NEEDED[action], channel)) return toast(t("You don't have permission to do that here."));
            const { done, total } = await actOnEveryone(channel, action, to);
            toast(t("Done for {count} of {total} members.", { count: done, total }));
        }

        cleanup(
            command({
                name: "voiceall",
                description: tx("Act on everyone in your voice channel"),
                options: [
                    { name: "action", description: tx("What to do"), required: true, choices: VOICE_ACTIONS.map(a => ({ name: a, value: a })) },
                    { name: "to", description: tx("The voice channel to move them to"), type: "channel" },
                ],
                run: async ({ action, to }, ctx) => {
                    const mine = myVoiceChannel();
                    const channel = getChannel(mine);
                    if (!channel?.guild_id) {
                        botMessage(ctx.channel.id, t("Join a server voice channel first."));
                        return;
                    }
                    if (action === "move" && !to) {
                        botMessage(ctx.channel.id, t("Pick a voice channel to move them to."));
                        return;
                    }
                    if (busy) {
                        botMessage(ctx.channel.id, t("Still working on the last one."));
                        return;
                    }
                    if (!permission(NEEDED[action as VoiceAction], channel)) {
                        botMessage(ctx.channel.id, t("You don't have permission to do that here."));
                        return;
                    }
                    const { done, total } = await actOnEveryone(channel, action as VoiceAction, to);
                    botMessage(ctx.channel.id, t("Done for {count} of {total} members.", { count: done, total }));
                },
            }),
            // Like Moggcord PC's Voice Tools in a voice channel's context menu
            addChannelAction({
                key: "voice-chat-utilities",
                icon: "VoiceNormalIcon",
                label: () => t("Voice Tools"),
                visible: channel => !!channel.guild_id && VOICE.has(channel.type) && others(channel.id).length > 0
                    && VOICE_ACTIONS.some(action => permission(NEEDED[action], channel)),
                onPress: channel => {
                    const allowed = VOICE_ACTIONS.filter(action => permission(NEEDED[action], channel)
                        && (action !== "move" || moveTargets(channel).length > 0));
                    choose(t("Voice Tools"), allowed.map(action => ({ label: t(LABELS[action]), value: action, icon: ICONS[action], danger: action === "disconnect" })), action => {
                        if (action !== "move") return void fromSheet(channel, action).catch(toastError);
                        choose(t(LABELS.move), moveTargets(channel).map(target => ({ label: target.name, value: target.id, icon: "VoiceNormalIcon" })),
                            to => void fromSheet(channel, "move", to).catch(toastError));
                    });
                },
            }),
        );
    },
});
