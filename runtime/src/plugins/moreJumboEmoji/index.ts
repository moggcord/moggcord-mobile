/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * How many emojis a message may have and still show them big. Discord's message parser, which the phone's chat shares,
 * compares the count with its exported MAX_EMOJI_TO_BE_JUMBO; PC swaps the comparison for its own, here the constant
 * itself is set to the same limit while the plugin runs. Messages already open are drawn again with it.
 */

import { tx } from "@core/i18n";
import { findByProps } from "@metro";

import { definePlugin, onSettingChange } from "../api";
import { redrawChannel } from "../hooks";

const LIMIT = "MAX_EMOJI_TO_BE_JUMBO";

export default definePlugin({
    id: "moggcord.more-jumbo-emoji",
    name: "MoreJumboEmoji",
    description: tx("Unlock the maximum amount of jumbo emoji"),
    icon: "EmojiSmilingFaceWithHeartsIcon",
    tags: ["Emotes", "Customisation"],
    settings: {
        threshold: { type: "number", label: tx("Number of emojis that are allowed to be jumbo"), default: 50, min: 0, max: 200 },
        unlimited: { type: "boolean", label: tx("Unlimited jumbo emojis"), default: false },
    },
    start({ store, cleanup }) {
        const constants = findByProps(LIMIT);
        if (typeof constants?.[LIMIT] !== "number") throw new Error("Discord's jumbo emoji limit wasn't found");
        const original = Object.getOwnPropertyDescriptor(constants, LIMIT);

        const set = (value: number) => {
            try {
                if (!original || original.writable) constants[LIMIT] = value;
                else if (original.configurable) Object.defineProperty(constants, LIMIT, { value, writable: true, enumerable: original.enumerable, configurable: true });
            } catch { }
            return constants[LIMIT] === value;
        };
        // The count PC compares with: as many as you like, or the number picked
        const limit = () => store.unlimited ? Number.MAX_SAFE_INTEGER : Math.max(0, Math.round(Number(store.threshold) || 0));

        if (!set(limit())) throw new Error("Discord's jumbo emoji limit can't be changed");
        cleanup(() => {
            if (!original) delete constants[LIMIT];
            else if (!original.writable && original.configurable) Object.defineProperty(constants, LIMIT, original);
            else constants[LIMIT] = original.value;
            redrawChannel();
        });
        cleanup(onSettingChange(store, () => {
            set(limit());
            redrawChannel();
        }));
        redrawChannel();
    },
});
