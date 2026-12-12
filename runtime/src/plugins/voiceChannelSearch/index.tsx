/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Moggcord PC's search window opens from a header button; here it opens from MoggcordToolbox or a chat bar button,
 * and the plugin's settings page has the same search.
 */

import { t, tx } from "@core/i18n";
import { findAssetId } from "@lib/api/assets";
import { showToast } from "@lib/ui/toasts";
import { findByProps } from "@metro";
import { Stack, Text } from "@metro/common/components";
import { Search } from "@ui/components";
import { useMemo, useState } from "react";
import { ScrollView } from "react-native";

import { definePlugin } from "../api";
import { addToolboxAction, getStore } from "../common";
import { displayName, getUser, toastError } from "../hooks";
import { statesIn } from "../shared/calls";
import { BUTTON_OPTIONS, chatButton } from "../shared/navigation";
import { join } from "../shared/voice";
import LogList from "../ui/LogList";
import { openPage } from "../ui/pages";

export interface VoiceChannel {
    id: string;
    name: string;
    guildName: string;
    /** The IDs of the people in it */
    members: string[];
    canJoin: boolean;
    /** The channel's and its server's names in lower case, which the search looks in */
    search: string;
}

// Few enough rows to draw at once; the search finds the others
const SHOWN = 100;

/** Every voice and stage channel of your servers, the busiest first */
export function voiceChannels(): VoiceChannel[] {
    const guildChannels = getStore("GuildChannelStore"), permissions = getStore("PermissionStore");
    // Joinable when Discord's permissions aren't found: Discord checks again when you join
    const CONNECT = findByProps("Permissions", "ChannelTypes")?.Permissions?.CONNECT;
    const channels: VoiceChannel[] = [];
    for (const guild of Object.values<any>(getStore("GuildStore")?.getGuilds?.() ?? {})) {
        const guildName: string = guild?.name ?? "";
        for (const item of guildChannels?.getChannels?.(guild?.id)?.VOCAL ?? []) {
            const channel = item?.channel ?? item;
            if (!channel?.id) continue;
            const name: string = channel.name ?? "";
            channels.push({
                id: channel.id,
                name,
                guildName,
                members: Object.keys(statesIn(channel.id)),
                canJoin: CONNECT == null || permissions?.can?.(CONNECT, channel) !== false,
                search: `${name.toLowerCase()} ${guildName.toLowerCase()}`,
            });
        }
    }
    return channels.sort((a, b) => b.members.length - a.members.length || a.guildName.localeCompare(b.guildName));
}

/** The channels whose name, or their server's, has the query in it */
export function filterChannels(channels: VoiceChannel[], query: string) {
    const q = query.trim().toLowerCase();
    return q ? channels.filter(channel => channel.search.includes(q)) : channels;
}

/** The server, and who's in the channel, as Moggcord PC shows with their avatars */
function details(channel: VoiceChannel) {
    if (!channel.canJoin) return `${channel.guildName} · ${t("Private")}`;
    const count = channel.members.length;
    if (!count) return channel.guildName;
    const names = channel.members.slice(0, 3).map(id => displayName(getUser(id) ?? { id })).join(", ");
    return `${channel.guildName} · ${count} · ${names}${count > 3 ? "…" : ""}`;
}

/** The search and the channels it finds; joining one closes the page it's on */
export function ChannelSearch({ close }: { close?: () => void; }) {
    const channels = useMemo(voiceChannels, []);
    const [query, setQuery] = useState("");
    const found = filterChannels(channels, query);
    return <Stack spacing={8}>
        <Search placeholder={t("Channel or server...")} onChangeText={setQuery} />
        <LogList
            title={t("Voice Channels")}
            empty={query.trim() ? t("No channel found") : t("No voice channels")}
            entries={found.slice(0, SHOWN).map(channel => ({
                key: channel.id,
                label: channel.name,
                subLabel: details(channel),
                icon: channel.canJoin ? "VoiceNormalIcon" : "LockIcon",
                onPress: () => {
                    if (!channel.canJoin) return showToast(t("No permission to join this channel"), findAssetId("LockIcon"));
                    try {
                        join(channel.id);
                        close?.();
                    } catch (e) {
                        toastError(e);
                    }
                },
            }))}
        />
        {found.length > SHOWN && <Text variant="text-sm/medium" color="text-muted">
            {t("{count} more channels — use search", { count: found.length - SHOWN })}
        </Text>}
    </Stack>;
}

function SearchPage({ close }: { close: () => void; }) {
    return <ScrollView contentContainerStyle={{ padding: 12, paddingBottom: 38 }} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
        <ChannelSearch close={close} />
    </ScrollView>;
}

const openSearch = () => openPage(t("Voice Channels"), SearchPage);

export default definePlugin({
    id: "moggcord.voice-channel-search",
    name: "VoiceChannelSearch",
    description: tx("Search and join any voice channel across all your servers."),
    icon: "MagnifyingGlassIcon",
    tags: ["Voice", "Utility"],
    settings: {
        button: { type: "select", label: tx("Chat bar button"), default: "none", options: BUTTON_OPTIONS },
    },
    SettingsComponent: () => <ChannelSearch />,
    start({ store, cleanup }) {
        cleanup(
            addToolboxAction("voice-channel-search", { label: () => t("Search voice channel"), icon: "MagnifyingGlassIcon", run: openSearch }),
            chatButton("voice-channel-search", store, "MagnifyingGlassIcon", () => t("Search voice channel"), openSearch),
        );
    },
});
