/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * Posting community shares: finds the Moggcord server's #profiles or #configs channel, shows exactly what will be
 * posted, and sends it as a message from the user's own account only once they tap Share.
 */

import { t } from "@core/i18n";
import { findAssetId } from "@lib/api/assets";
import { dismissAlert, openAlert } from "@lib/ui/alerts";
import { showToast } from "@lib/ui/toasts";
import { findByProps } from "@metro";
import { AlertActionButton, AlertModal, Button, Stack, Text } from "@metro/common/components";
import { useState } from "react";
import { ScrollView } from "react-native";

import { openInvite } from "../../moggcord/invite";
import { getStore } from "../common";
import { getGuild, send, toastError } from "../hooks";
import { formatShare, MAX_MESSAGE_LENGTH, SHARE_CHANNELS, type ShareKind } from "./shareFormat";

/** The Moggcord server, discord.gg/moggcord */
export const MOGGCORD_GUILD_ID = "1508856416138694686";
const MOGGCORD_INVITE = "https://discord.gg/moggcord";

const GUILD_TEXT = 0;
const SEND_MESSAGES = 1 << 11;
let alertCount = 0;

/** Whether Discord lets the user post in a channel; true when that can't be checked, since Discord refuses anyway */
function canSend(channel: any) {
    try {
        const permissions = getStore("PermissionStore");
        if (typeof permissions?.can !== "function") return true;
        return permissions.can(typeof BigInt === "function" ? BigInt(SEND_MESSAGES) : SEND_MESSAGES, channel) !== false;
    } catch {
        return true;
    }
}

type Target = { channel: any; } | { problem: "not-member" | "no-channel" | "no-permission"; };

/** The channel a kind of share goes to, or why there's none */
export function shareChannel(kind: ShareKind): Target {
    if (!getGuild(MOGGCORD_GUILD_ID)) return { problem: "not-member" };
    const channels = Object.values(getStore("ChannelStore")?.getMutableGuildChannelsForGuild?.(MOGGCORD_GUILD_ID) ?? {}) as any[];
    const text = channels.filter(channel => channel?.type === GUILD_TEXT && typeof channel.name === "string");
    const names = SHARE_CHANNELS[kind];
    const channel = names.map(name => text.find(c => c.name.toLowerCase() === name)).find(Boolean)
        ?? text.find(c => names.some(name => c.name.toLowerCase().includes(name)));
    if (!channel) return { problem: "no-channel" };
    if (!canSend(channel)) return { problem: "no-permission" };
    return { channel };
}

function openChannel(channel: any) {
    try {
        findByProps("transitionToGuild")?.transitionToGuild?.(channel.guild_id, channel.id);
    } catch (e) {
        console.warn("[Moggcord] couldn't open the channel", e);
    }
}

function JoinAlert({ id }: { id: string; }) {
    return <AlertModal
        title={t("Join the Moggcord server first")}
        content={t("Shares are posted in the Moggcord server. Join it, then share again.")}
        actions={<Stack>
            <Button text={t("Join server")} variant="primary" onPress={() => {
                dismissAlert(id);
                openInvite(MOGGCORD_INVITE).catch(toastError);
            }} />
            <AlertActionButton text={t("Cancel")} variant="secondary" />
        </Stack>}
    />;
}

function ShareAlert({ id, channel, content, notes }: { id: string; channel: any; content: string; notes: string[]; }) {
    const [busy, setBusy] = useState(false);
    const share = () => {
        setBusy(true);
        Promise.resolve(send(channel.id, content))
            .then(() => {
                dismissAlert(id);
                showToast(t("Shared in #{channel}", { channel: channel.name }), findAssetId("CheckmarkLargeIcon"));
                openChannel(channel);
            })
            .catch((e: unknown) => {
                setBusy(false);
                toastError(e);
            });
    };
    return <AlertModal
        title={t("Share in #{channel}?", { channel: channel.name })}
        content={t("This posts the message below from your account in the Moggcord server. Everyone there can see it.")}
        extraContent={<Stack spacing={8}>
            {notes.map(note => <Text key={note} variant="text-xs/medium" color="text-muted">{note}</Text>)}
            <ScrollView style={{ maxHeight: 260 }}>
                <Text variant="text-xs/medium" color="text-default" selectable={true}>{content}</Text>
            </ScrollView>
        </Stack>}
        actions={<Stack>
            <Button loading={busy} text={t("Share")} variant="primary" icon={findAssetId("ShareIcon")} onPress={share} />
            <AlertActionButton disabled={busy} text={t("Cancel")} variant="secondary" />
        </Stack>}
    />;
}

/** Offers to join the Moggcord server, where profiles and configs are shared */
export function askToJoin() {
    const id = `moggcord-share-${++alertCount}`;
    openAlert(id, <JoinAlert id={id} />);
}

/**
 * Asks before posting a share in the Moggcord server, showing the message as it will be posted. `notes` say what
 * was left out. Throws, with a message to show, when the share is too long for a message.
 */
export function shareInCommunity(kind: ShareKind, title: string, payload: unknown, notes: string[] = []) {
    const content = formatShare(kind, title, payload);
    if (content.length > MAX_MESSAGE_LENGTH) {
        throw new Error(t("This is too long for one message ({size} of {max} characters). Copy it and send it as a file instead.",
            { size: content.length, max: MAX_MESSAGE_LENGTH }));
    }
    const id = `moggcord-share-${++alertCount}`;
    const target = shareChannel(kind);
    if ("channel" in target) return openAlert(id, <ShareAlert id={id} channel={target.channel} content={content} notes={notes} />);
    if (target.problem === "not-member") return askToJoin();
    const channel = SHARE_CHANNELS[kind][0];
    showToast(target.problem === "no-channel"
        ? t("The Moggcord server has no #{channel} channel yet", { channel })
        : t("You can't post in #{channel}", { channel }), findAssetId("CircleXIcon-primary"));
}
