/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * Pinning asks first through Discord's confirmPin and confirmUnpin. PC makes the places that call them pin straight
 * away; here the two themselves pin and unpin, as PC's replacement does, so every place that asks stops asking.
 */

import { tx } from "@core/i18n";
import { instead } from "@lib/api/patcher";
import { findByProps } from "@metro";

import { definePlugin } from "../api";

export default definePlugin({
    id: "moggcord.bypass-pin-prompt",
    name: "BypassPinPrompt",
    description: tx("Bypass the pin prompt when using the pin functions"),
    icon: "PinIcon",
    tags: ["Chat", "Utility"],
    start({ cleanup }) {
        const pins = findByProps("pinMessage", "unpinMessage");
        const prompts = findByProps("confirmPin", "confirmUnpin");
        if (typeof pins?.pinMessage !== "function" || typeof pins.unpinMessage !== "function"
            || typeof prompts?.confirmPin !== "function" || typeof prompts.confirmUnpin !== "function") {
            throw new Error("Discord's pin actions weren't found");
        }
        cleanup(
            instead("confirmPin", prompts, ([channel, message]) => pins.pinMessage(channel, message?.id)),
            instead("confirmUnpin", prompts, ([channel, message]) => pins.unpinMessage(channel, message?.id)),
        );
    },
});
