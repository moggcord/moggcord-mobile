/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
import { t, tx } from "@core/i18n";
import { isPluginEnabled } from "@lib/addons/plugins";
import { findAssetId } from "@lib/api/assets";
import { after } from "@lib/api/patcher";
import { showToast } from "@lib/ui/toasts";

import { definePlugin } from "../api";
import { dispatchSoon, getStore, moduleAt, onAction } from "../common";

const VIDEO_ENABLED = "MEDIA_ENGINE_SET_VIDEO_ENABLED";
/** Fake Deafen puts its own button in the camera's place */
const FAKE_DEAFEN = "moggcord.fake-mute";

/** The call controls without the camera, unless Fake Deafen uses that place for its button */
export function withoutCamera(buttons: unknown, keepPlace: boolean) {
    if (!Array.isArray(buttons) || keepPlace) return buttons;
    return buttons.filter(button => button?.key !== "connected-video");
}

export default definePlugin({
    id: "moggcord.no-camera",
    name: "NoCamera",
    description: tx("Hides the camera button in voice calls and stops your camera from turning on by accident."),
    icon: "VideoIcon",
    tags: ["Voice", "Privacy"],
    start({ cleanup }) {
        // Every way to turn the camera on ends in this action, so blocking it also covers menus and video calls
        cleanup(onAction<{ enabled?: boolean; }>(VIDEO_ENABLED, ({ enabled }) => {
            if (enabled !== true) return;
            showToast(t("NoCamera kept your camera off"), findAssetId("VideoIcon"));
            return false;
        }, { first: true }));

        const hooks = moduleAt<any>("modules/voice_panel/native/controls/useControlsButtons.tsx");
        const key = typeof hooks?.useControlsButtons === "function" ? "useControlsButtons" : "default";
        if (typeof hooks?.[key] === "function") {
            cleanup(after(key, hooks, (_args: unknown[], buttons: unknown) => withoutCamera(buttons, isPluginEnabled(FAKE_DEAFEN))));
        }

        // A camera that is already on goes off
        if (getStore("MediaEngineStore")?.isVideoEnabled?.() === true) dispatchSoon({ type: VIDEO_ENABLED, enabled: false });
    },
});
