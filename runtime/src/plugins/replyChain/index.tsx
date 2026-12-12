/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Moggcord PC's ReplyChain: the whole conversation a reply answers, from the first message down. PC opens it from a
 * reply's right-click menu; here it opens from the reply's long-press sheet, and tapping a message jumps to it.
 */

import { t, tx } from "@core/i18n";
import formatDate from "@lib/utils/formatDate";
import { Stack, TableRow, TableRowGroup, Text } from "@metro/common/components";
import { useEffect, useState } from "react";
import { Image, ScrollView } from "react-native";

import { definePlugin } from "../api";
import { getStore } from "../common";
import { addMessageAction, api, displayName, getChannel, getUser, jumpTo } from "../hooks";
import { preview } from "../shared/messages";
import { timeOf } from "../shared/rows";
import { openPage } from "../ui/pages";

/** Discord's message type for a reply, and the reference type that is a reply rather than a forward */
const REPLY = 19;
const REFERENCE_DEFAULT = 0;
// Far enough to see how a conversation started, without fetching a whole channel
const MAX_DEPTH = 25;

interface Reference { channel_id: string; message_id: string; type?: number; }

export interface ChainMessage {
    id: string;
    channelId: string;
    name: string;
    avatar?: string;
    content: string;
    timestamp: number;
    reference?: Reference;
}

/** How the chain ends: at its first message, at a deleted one, or at the most it shows */
export type ChainEnd = "done" | "missing" | "long";

/** The message a reply answers. Discord's records and the API's messages name it differently. */
function answered(message: any): Reference | undefined {
    const reference = message.messageReference ?? message.message_reference;
    return message.type === REPLY && reference?.message_id && (reference.type ?? REFERENCE_DEFAULT) === REFERENCE_DEFAULT ? reference : undefined;
}

function avatarOf(author: any, guildId?: string): string | undefined {
    const user = getUser(author.id) ?? author;
    if (typeof user.getAvatarURL === "function") return user.getAvatarURL(guildId, 40);
    return author.avatar ? `https://cdn.discordapp.com/avatars/${author.id}/${author.avatar}.png?size=40` : undefined;
}

function toChainMessage(message: any, guildId?: string): ChainMessage {
    const author = message.author ?? {};
    return {
        id: message.id,
        channelId: message.channel_id,
        name: (guildId && getStore("GuildMemberStore")?.getNick?.(guildId, author.id)) || displayName(author),
        avatar: avatarOf(author, guildId),
        content: message.content ?? "",
        timestamp: timeOf(message),
        reference: answered(message),
    };
}

/** A message from those Discord has, or else fetched on its own, the way Discord fetches a reply it hasn't seen */
async function load(reference: Reference, guildId?: string): Promise<ChainMessage | null> {
    const known = getStore("MessageStore")?.getMessage?.(reference.channel_id, reference.message_id)
        ?? getStore("ReferencedMessageStore")?.getMessageByReference?.(reference)?.message;
    if (known) return toChainMessage(known, guildId);

    const messages = await api("get", `/channels/${reference.channel_id}/messages?limit=1&around=${reference.message_id}`).catch(() => null);
    const found = Array.isArray(messages) ? messages.find((m: any) => m.id === reference.message_id) : undefined;
    return found ? toChainMessage(found, guildId) : null;
}

/** Follows the replies back from a message, handing on the chain, the first message first, each time it grows */
export async function loadChain(start: any, update: (chain: ChainMessage[]) => void, active = () => true): Promise<ChainEnd | undefined> {
    const guildId = getChannel(start.channel_id)?.guild_id;
    let chain = [toChainMessage(start, guildId)];
    while (chain[0].reference) {
        if (chain.length >= MAX_DEPTH) return "long";
        const next = await load(chain[0].reference, guildId);
        if (!active()) return;
        if (!next) return "missing";
        chain = [next, ...chain];
        update(chain);
    }
    return "done";
}

function ChainPage({ start, close }: { start: any; close(): void; }) {
    const [chain, setChain] = useState(() => [toChainMessage(start, getChannel(start.channel_id)?.guild_id)]);
    const [end, setEnd] = useState<ChainEnd>();

    useEffect(() => {
        let active = true;
        loadChain(start, setChain, () => active).then(
            result => active && result && setEnd(result),
            () => active && setEnd("missing"),
        );
        return () => void (active = false);
    }, []);

    const jump = (m: ChainMessage) => {
        close();
        jumpTo(m.channelId, m.id);
    };

    return <ScrollView contentContainerStyle={{ padding: 16 }}>
        <Stack spacing={12}>
            <Text variant="text-md/medium" color="text-muted">
                {end ? t("{count} messages, the first one at the top.", { count: chain.length }) : t("Finding the messages this one replies to…")}
            </Text>
            {end === "missing" && <Text variant="text-sm/medium" color="text-muted">{t("The message before this one was deleted.")}</Text>}
            {end === "long" && <Text variant="text-sm/medium" color="text-muted">{t("The chain goes back further than this.")}</Text>}
            <TableRowGroup>
                {chain.map(m => <TableRow
                    key={m.id}
                    label={`${m.name} · ${formatDate(m.timestamp, { dateStyle: "medium", timeStyle: "short" })}`}
                    subLabel={m.content ? preview(m.content, 300) : t("(no text)")}
                    icon={m.avatar ? <Image source={{ uri: m.avatar }} style={{ width: 32, height: 32, borderRadius: 16 }} /> : undefined}
                    arrow={true}
                    onPress={() => jump(m)}
                />)}
            </TableRowGroup>
        </Stack>
    </ScrollView>;
}

export default definePlugin({
    id: "moggcord.reply-chain",
    name: "ReplyChain",
    description: tx("Long-press a reply to see the whole conversation it answers, from the first message down."),
    icon: "ArrowAngleLeftUpIcon",
    tags: ["Chat", "Utility"],
    start({ cleanup }) {
        cleanup(addMessageAction({
            key: "reply-chain",
            icon: "ArrowAngleLeftUpIcon",
            label: () => t("Show Reply Chain"),
            visible: message => !!answered(message),
            onPress: message => openPage(t("Reply chain"), ({ close }) => <ChainPage start={message} close={close} />),
        }));
    },
});
