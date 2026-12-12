/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */

import { tx } from "@core/i18n";
import { awaitStorage, createMMKVBackend, createStorage, wrapSync } from "@core/vendetta/storage";
import { findByProps } from "@metro";

import { definePlugin } from "../api";
import { getStore, subscribe } from "../common";

interface PreviousChannel {
    guildId: string | null;
    channelId: string | null;
}

const previous = wrapSync(createStorage<{ last: PreviousChannel | null; }>(createMMKVBackend("MOGGCORD_KEEP_CURRENT_CHANNEL", { last: null })));

/** Opens a channel the way the app's own links do; to the DM list when the channel is gone */
function openChannel(channelId: string) {
    const router = findByProps("transitionToGuild");
    if (typeof router?.transitionToGuild !== "function") throw new Error("Discord's navigation wasn't found");
    const channel = getStore("ChannelStore")?.getChannel?.(channelId);
    if (channel) router.transitionToGuild(channel.guild_id ?? "@me", channelId);
    else router.transitionToGuild("@me");
}

export default definePlugin({
    id: "moggcord.keep-current-channel",
    name: "KeepCurrentChannel",
    description: tx("Attempt to navigate to the channel you were in before switching accounts or loading Discord."),
    icon: "HashmarkIcon",
    tags: ["Utility"],
    async start({ cleanup, logger }) {
        await awaitStorage(previous);
        let isSwitchingAccount = false;
        let cache: PreviousChannel | null = previous.last ?? null;

        /** Goes back once Discord has loaded the channels, which it hasn't yet while the app is starting */
        function goBack() {
            const channelId = cache?.channelId;
            if (!channelId) return;
            if (getStore("ChannelStore")?.getChannel?.(channelId)) {
                try {
                    openChannel(channelId);
                } catch (e) {
                    logger.warn("Couldn't open the channel you were in", e);
                }
                return;
            }
            const stop = subscribe("CONNECTION_OPEN", () => {
                stop();
                openChannel(channelId);
            });
            cleanup(stop);
        }

        cleanup(
            subscribe("LOGOUT", (e: { isSwitchingAccount?: boolean; }) => {
                isSwitchingAccount = !!e?.isSwitchingAccount;
            }),
            subscribe("CONNECTION_OPEN", () => {
                if (!isSwitchingAccount) return;
                isSwitchingAccount = false;
                if (cache?.channelId) openChannel(cache.channelId);
            }),
            subscribe("CHANNEL_SELECT", ({ guildId, channelId }: { guildId?: string | null; channelId?: string | null; }) => {
                if (isSwitchingAccount) return;
                cache = { guildId: guildId ?? null, channelId: channelId ?? null };
                previous.last = cache;
            }),
        );

        if (!cache) {
            cache = {
                guildId: getStore("SelectedGuildStore")?.getGuildId?.() ?? null,
                channelId: getStore("SelectedChannelStore")?.getChannelId?.() ?? null
            };
            previous.last = cache;
        } else {
            goBack();
        }
    },
});
