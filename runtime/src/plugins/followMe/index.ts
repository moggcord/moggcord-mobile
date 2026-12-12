/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * PullUserIntoVoice brings someone into your channel once; this keeps moving them along to every voice channel you
 * switch to, and back to yours when they leave it.
 */

import { t, tx } from "@core/i18n";
import { awaitStorage, createMMKVBackend, createStorage, wrapSync } from "@core/vendetta/storage";
import { findAssetId } from "@lib/api/assets";
import { showToast } from "@lib/ui/toasts";

import { definePlugin } from "../api";
import { addToolboxAction, currentUserId, getStore, subscribe } from "../common";
import { api, describeError, displayName, getChannel } from "../hooks";
import { permission } from "../shared/calls";
import { addUserAction } from "../userActions";

// Kept across restarts, like on Moggcord PC
const followed = wrapSync(createStorage<{ id: string; name: string; }>(createMMKVBackend("MOGGCORD_FOLLOW_ME", { id: "", name: "" })));

/** The voice channel someone is in, from whichever of their devices */
const voiceChannelOf = (userId?: string): string | undefined =>
    userId ? getStore("VoiceStateStore")?.getVoiceStateForUser?.(userId)?.channelId ?? undefined : undefined;

export default definePlugin({
    id: "moggcord.follow-me",
    name: "FollowMe",
    description: tx("Forces a user to follow you in voice channels (if you have permissions). Right-click a user -> Follow Me."),
    icon: "VoiceNormalIcon",
    tags: ["Voice", "Servers"],
    async start({ cleanup, logger }) {
        await awaitStorage(followed);
        let removeStopEntry: (() => void) | undefined;

        /** Moves the followed user into a voice channel, when they're in voice in its server and you may move them */
        function moveTo(channelId?: string) {
            const channel = getChannel(channelId);
            const theirs = voiceChannelOf(followed.id);
            if (!followed.id || !channel?.guild_id || !theirs || theirs === channel.id) return;
            if (getChannel(theirs)?.guild_id !== channel.guild_id || !permission("MOVE_MEMBERS", channel)) return;
            const name = followed.name;
            api("patch", `/guilds/${channel.guild_id}/members/${followed.id}`, { channel_id: channel.id })
                .catch(e => logger.warn(`Couldn't move ${name}:`, describeError(e)));
        }

        // Like the header button Moggcord PC shows while someone follows you
        function showStopEntry() {
            removeStopEntry?.();
            removeStopEntry = followed.id
                ? addToolboxAction("follow-me", { label: () => t("Stop Follow Me: {user}", { user: followed.name }), icon: "VoiceNormalIcon", run: unfollow })
                : undefined;
        }

        function follow(user: any) {
            followed.id = user.id;
            followed.name = displayName(user);
            moveTo(voiceChannelOf(currentUserId()));
            showStopEntry();
            showToast(t("Following Me: {user} 🏃‍♂️", { user: followed.name }), findAssetId("VoiceNormalIcon"));
        }

        function unfollow() {
            const name = followed.name;
            followed.id = "";
            followed.name = "";
            showStopEntry();
            showToast(t("Stopped forcing {user} to follow", { user: name }), findAssetId("VoiceNormalIcon"));
        }

        showStopEntry();
        cleanup(
            () => removeStopEntry?.(),
            // You moved, so they come along; they moved away from you, so they're brought back. Once for both, when one
            // update has you and them.
            subscribe("VOICE_STATE_UPDATES", ({ voiceStates }) => {
                const me = currentUserId();
                if (followed.id && (voiceStates ?? []).some((state: any) => state.userId === me || state.userId === followed.id)) moveTo(voiceChannelOf(me));
            }),
            addUserAction({
                key: "follow-me",
                icon: "VoiceNormalIcon",
                label: user => followed.id === user.id ? t("Stop Follow Me") : t("Follow Me"),
                visible: user => !!user?.id && user.id !== currentUserId(),
                onPress: user => followed.id === user.id ? unfollow() : follow(user),
            }),
        );
    },
});
