/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */

import { t, tx } from "@core/i18n";
import { findByProps } from "@metro";

import { definePlugin } from "../api";
import { currentUserId, getStore } from "../common";
import { api, displayName, getChannel } from "../hooks";
import { permission } from "../shared/calls";
import { addUserAction } from "../userActions";

/** Discord's voice controls: muting and deafening yourself, and muting others only for you */
function audioActions(needed: string) {
    const actions = findByProps("toggleLocalMute", "toggleSelfMute") ?? findByProps("toggleSelfMute", "toggleSelfDeaf");
    if (typeof actions?.[needed] !== "function") throw new Error("Discord's voice controls weren't found");
    return actions;
}

const voiceState = (userId: string) => getStore("VoiceStateStore")?.getVoiceStateForUser?.(userId);
const media = () => getStore("MediaEngineStore");

export default definePlugin({
    id: "moggcord.voice-buttons",
    name: "VoiceButtons",
    description: tx("Quickly DM, mute, or deafen any user right from the voice-call panel."),
    icon: "MicrophoneSlashIcon",
    tags: ["Servers", "Utility", "Voice"],
    settings: {
        showChatButton: { type: "boolean", label: tx("Whether you want to display the chat button"), default: true },
        showMuteButton: { type: "boolean", label: tx("Whether you want to display the mute button"), default: true },
        showDeafenButton: { type: "boolean", label: tx("Whether you want to display the deafen button"), default: true },
        muteSoundboard: { type: "boolean", label: tx("Toggles their soundboard upon clicking deafen button."), default: true },
        disableVideo: { type: "boolean", label: tx("Toggles their video upon clicking deafen button."), default: true },
        useServer: { type: "boolean", label: tx("Use server mute/deafen instead of local when you have permission."), default: false },
        serverSelf: { type: "boolean", label: tx("Deafen / Mute yourself on the server when using mute/deafen."), default: false },
        showButtonsSelf: {
            type: "select",
            label: tx("Whether you want to display buttons for your own user. Same functionality as other button(s) except it'll open DMs panel and mute/deafen for yourself upon clicking button(s)."),
            default: "display",
            options: [{ label: tx("Display"), value: "display" }, { label: tx("Hide"), value: "hide" }],
        },
    },
    start({ store, cleanup }) {
        const isSelf = (user: any) => user?.id === currentUserId();
        /** Only for people in a voice channel or call, like the buttons in the voice panel on Moggcord PC */
        const shown = (user: any, setting: boolean) => setting && !!user?.id && !!voiceState(user.id)?.channelId && (!isSelf(user) || store.showButtonsSelf !== "hide");
        const nameOf = (user: any) => isSelf(user) ? t("yourself") : displayName(user);

        /** The server whose voice channel they're in, when the server's mute or deafen is used for them */
        function serverOf(user: any, needed: "MUTE_MEMBERS" | "DEAFEN_MEMBERS"): string | undefined {
            if (!store.useServer || isSelf(user) && !store.serverSelf) return;
            const channel = getChannel(voiceState(user.id)?.channelId);
            if (!channel?.guild_id || !permission(needed, channel)) return;
            return channel.guild_id;
        }

        /** Whether muting them for you also turns off their soundboard and video, as the deafen button does */
        function localDeafened(userId: string) {
            const engine = media();
            if (!engine?.isLocalMute?.(userId)) return false;
            const soundboardMuted = !!getStore("SoundboardStore")?.isLocalSoundboardMuted?.(userId);
            const videoDisabled = !!engine.isLocalVideoDisabled?.(userId);
            return (!store.muteSoundboard || soundboardMuted) && (!store.disableVideo || videoDisabled);
        }

        cleanup(
            addUserAction({
                key: "voice-buttons-chat",
                icon: "ChatIcon",
                label: user => t("Open DMs with {name}", { name: displayName(user) }),
                // Your own DMs are a tap away on the phone; the button is for others
                visible: user => shown(user, store.showChatButton) && !isSelf(user),
                async onPress(user) {
                    let channelId: string | undefined = getStore("ChannelStore")?.getDMFromUserId?.(user.id);
                    if (!channelId) channelId = (await api("post", "/users/@me/channels", { recipient_id: user.id }))?.id;
                    const router = findByProps("transitionToGuild");
                    if (!channelId || typeof router?.transitionToGuild !== "function") throw new Error("Discord's navigation wasn't found");
                    router.transitionToGuild("@me", channelId);
                },
            }),
            addUserAction({
                key: "voice-buttons-mute",
                icon: "MicrophoneSlashIcon",
                label(user) {
                    const name = nameOf(user);
                    if (serverOf(user, "MUTE_MEMBERS")) return voiceState(user.id)?.mute ? t("Unserver Mute {name}", { name }) : t("Server Mute {name}", { name });
                    const muted = isSelf(user) ? !!media()?.isSelfMute?.() : !!media()?.isLocalMute?.(user.id);
                    return muted ? t("Unmute {name}", { name }) : t("Mute {name}", { name });
                },
                visible: user => shown(user, store.showMuteButton),
                async onPress(user) {
                    const guildId = serverOf(user, "MUTE_MEMBERS");
                    if (guildId) return void await api("patch", `/guilds/${guildId}/members/${user.id}`, { mute: !voiceState(user.id)?.mute });
                    if (isSelf(user)) audioActions("toggleSelfMute").toggleSelfMute();
                    else audioActions("toggleLocalMute").toggleLocalMute(user.id);
                },
            }),
            addUserAction({
                key: "voice-buttons-deafen",
                icon: "HeadphonesSlashIcon",
                label(user) {
                    const name = nameOf(user);
                    if (serverOf(user, "DEAFEN_MEMBERS")) return voiceState(user.id)?.deaf ? t("Unserver Deafen {name}", { name }) : t("Server Deafen {name}", { name });
                    const deafened = isSelf(user) ? !!media()?.isSelfDeaf?.() : localDeafened(user.id);
                    return deafened ? t("Undeafen {name}", { name }) : t("Deafen {name}", { name });
                },
                visible: user => shown(user, store.showDeafenButton),
                async onPress(user) {
                    const guildId = serverOf(user, "DEAFEN_MEMBERS");
                    if (guildId) return void await api("patch", `/guilds/${guildId}/members/${user.id}`, { deaf: !voiceState(user.id)?.deaf });
                    if (isSelf(user)) return void audioActions("toggleSelfDeaf").toggleSelfDeaf();

                    // Deafening someone else: muting them for you, with their soundboard and video
                    const actions = audioActions("toggleLocalMute");
                    const engine = media();
                    const muted = !!engine?.isLocalMute?.(user.id);
                    const soundboardMuted = !!getStore("SoundboardStore")?.isLocalSoundboardMuted?.(user.id);
                    const videoDisabled = !!engine?.isLocalVideoDisabled?.(user.id);
                    actions.toggleLocalMute(user.id);
                    // Undeafening turns back on what deafening turned off; deafening turns off what's still on
                    if (store.muteSoundboard && soundboardMuted === muted) actions.toggleLocalSoundboardMute?.(user.id);
                    if (store.disableVideo && videoDisabled === muted) actions.setDisableLocalVideo?.(user.id, muted ? "ENABLED" : "DISABLED", "default");
                },
            }),
        );
    },
});
