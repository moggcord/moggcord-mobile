/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * The chats where something was left written in the message box, to go back and send it or throw it away. PC opens
 * the list from the Moggcord Toolbox; here it's there too, and in the plugin's settings.
 */

import { t, tx } from "@core/i18n";
import formatDate from "@lib/utils/formatDate";
import { findByProps } from "@metro";
import { Stack, Text } from "@metro/common/components";
import { useEffect, useState } from "react";
import { ScrollView } from "react-native";

import { definePlugin } from "../api";
import { addToolboxAction, getStore } from "../common";
import { displayName, getChannel, getGuild, getUser } from "../hooks";
import { preview } from "../shared/notify";
import { choose } from "../ui/dialogs";
import LogList from "../ui/LogList";
import { openPage } from "../ui/pages";

// What is written in a chat's message box, rather than a thread's settings or a reply
const CHANNEL_MESSAGE = 0;

interface Draft { channelId: string; timestamp: number; draft: string; }

/** The chats with something unsent in their message box, last edited first */
export const unsentDrafts = (): Draft[] => (getStore("DraftStore")?.getRecentlyEditedDrafts?.(CHANNEL_MESSAGE) ?? [])
    .filter((draft: Draft) => draft.draft?.trim() && getChannel(draft.channelId));

/** A chat as PC names it: the channel and its server, the group, or the person you DM */
export function placeOf(channel: any) {
    if (channel.guild_id) return { name: `#${channel.name}`, where: getGuild(channel.guild_id)?.name ?? "" };
    if (channel.name) return { name: channel.name, where: t("Group DM") };
    const user = getUser(channel.recipients?.[0] ?? channel.getRecipientId?.());
    const name = user ? getStore("RelationshipStore")?.getNickname?.(user.id) || displayName(user) : t("Unknown user");
    return { name, where: t("Direct Message") };
}

const discard = (channelId: string) => findByProps("clearDraft", "saveDraft")?.clearDraft?.(channelId, CHANNEL_MESSAGE);

function useDrafts() {
    const [, redraw] = useState(0);
    useEffect(() => {
        const store = getStore("DraftStore");
        const watch = () => redraw(n => n + 1);
        store?.addChangeListener?.(watch);
        return () => store?.removeChangeListener?.(watch);
    }, []);
    return unsentDrafts();
}

function Drafts({ close }: { close?: () => void; }) {
    const drafts = useDrafts();
    const entries = drafts.map(draft => {
        const channel = getChannel(draft.channelId);
        const { name, where } = placeOf(channel);
        return {
            key: draft.channelId,
            label: where ? `${name} · ${where}` : name,
            subLabel: `${formatDate(draft.timestamp, { dateStyle: "medium", timeStyle: "short" })} · ${preview(draft.draft, 80)}`,
            onPress: () => choose(name, [
                { label: t("Open"), value: "open", icon: "ChatIcon" },
                { label: t("Discard"), value: "discard", icon: "TrashIcon", danger: true },
            ], action => {
                if (action === "discard") return void discard(draft.channelId);
                close?.();
                findByProps("transitionToGuild")?.transitionToGuild?.(channel.guild_id ?? "@me", channel.id);
            }),
        };
    });
    return <Stack spacing={12}>
        {drafts.length > 0 && <Text variant="text-md/medium" color="text-muted">
            {drafts.length === 1
                ? t("1 chat has something written in the message box that wasn't sent.")
                : t("{count} chats have something written in the message box that wasn't sent.", { count: drafts.length })}
        </Text>}
        <LogList title={t("Unsent messages")} entries={entries} empty={t("When you leave a chat with something written in its message box, it shows up here.")} />
    </Stack>;
}

export default definePlugin({
    id: "moggcord.draft-list",
    name: "DraftList",
    description: tx("Lists every chat where you left a message unsent, so you can go back and finish it. Open it from the Moggcord Toolbox in the title bar."),
    icon: "PencilIcon",
    tags: ["Chat", "Utility"],
    SettingsComponent: () => <Drafts />,
    start({ cleanup }) {
        if (typeof getStore("DraftStore")?.getRecentlyEditedDrafts !== "function") throw new Error("Discord's drafts weren't found");
        cleanup(addToolboxAction("draft-list", {
            label: () => t("Unsent messages"),
            icon: "PencilIcon",
            run: () => openPage(t("Unsent messages"), ({ close }) => <ScrollView contentContainerStyle={{ padding: 16 }}>
                <Drafts close={close} />
            </ScrollView>),
        }));
    },
});
