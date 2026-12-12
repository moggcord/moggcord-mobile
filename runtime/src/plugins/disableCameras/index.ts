/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */

import { tx } from "@core/i18n";

import { definePlugin } from "../api";
import { dispatchSoon, getStore, onAction, subscribe } from "../common";

const VIDEO_ENABLED = "MEDIA_ENGINE_SET_VIDEO_ENABLED";

export default definePlugin({
    id: "moggcord.disable-cameras",
    name: "DisableCameras",
    description: tx("Disables cameras in a call by default"),
    icon: "VideoIcon",
    tags: ["Appearance", "Customisation", "Media", "Privacy"],
    start({ cleanup }) {
        cleanup(
            // Starting a video call joins with the camera on; the call starts with it off instead. Unlike NoCamera, the
            // camera can still be turned on once you're in the call.
            onAction<{ channelId?: string | null; video?: boolean; }>("VOICE_CHANNEL_SELECT", ({ channelId, video }) => {
                if (channelId && video) return { video: false };
            }, { first: true }),
            // A camera left on from the last call goes off when you join another
            subscribe("VOICE_CHANNEL_SELECT", ({ channelId, currentVoiceChannelId }) => {
                if (!channelId || channelId === currentVoiceChannelId) return;
                if (getStore("MediaEngineStore")?.isVideoEnabled?.() === true) dispatchSoon({ type: VIDEO_ENABLED, enabled: false });
            }),
        );
    },
});
