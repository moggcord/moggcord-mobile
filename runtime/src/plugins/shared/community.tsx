/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * Sharing a config in #configs on the Moggcord server. Nothing goes out before the user has seen it: the question shows
 * the post and all of the file that comes with it, and only its Share button posts them, from the user's own account.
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
import { utf8 } from "../crypto";
import { postWithAttachments, uploadToDiscord } from "../fileUpload/transfer";
import { api, getChannel, getGuild, toastError } from "../hooks";
import { CONFIG_FILE, type ConfigDraft, configFile, configPost, configText, MAX_MESSAGE_LENGTH } from "./shareFormat";

/** The Moggcord server, discord.gg/moggcord, and its #configs */
export const MOGGCORD_GUILD_ID = "1508856416138694686";
export const CONFIGS_CHANNEL_ID = "1582505250156445747";
const MOGGCORD_INVITE = "https://discord.gg/moggcord";

/** Discord's channel types where every message is a post of its own: forums and media channels */
const POST_CHANNELS = [15, 16];
/** The flag of one that wants a tag on every post */
const REQUIRES_TAG = 1 << 4;
const THREE_DAYS = 3 * 24 * 60;

const Permission = { VIEW_CHANNEL: 1 << 10, SEND_MESSAGES: 1 << 11, ATTACH_FILES: 1 << 15 };
let alertCount = 0;

/** Whether the user has a permission in a channel; true when that can't be checked, since Discord refuses anyway */
function can(permission: number, channel: any) {
    try {
        const permissions = getStore("PermissionStore");
        if (typeof permissions?.can !== "function") return true;
        return permissions.can(typeof BigInt === "function" ? BigInt(permission) : permission, channel) !== false;
    } catch {
        return true;
    }
}

function JoinAlert({ id, text }: { id: string; text: string; }) {
    return <AlertModal
        title={t("Join the Moggcord server first")}
        content={text}
        actions={<Stack>
            <Button text={t("Join server")} variant="primary" onPress={() => {
                dismissAlert(id);
                openInvite(MOGGCORD_INVITE).catch(toastError);
            }} />
            <AlertActionButton text={t("Cancel")} variant="secondary" />
        </Stack>}
    />;
}

/** Offers to join the Moggcord server, where profiles and configs are shared */
export function askToJoin(text = t("Shares are posted in the Moggcord server. Join it, then share again.")) {
    const id = `moggcord-share-${++alertCount}`;
    openAlert(id, <JoinAlert id={id} text={text} />);
}

/** #configs, or undefined once the user was told why they can't use it */
export function findConfigs(toPost: boolean): any {
    if (!getGuild(MOGGCORD_GUILD_ID)) {
        return void askToJoin(toPost ? undefined : t("Configs are shared in the Moggcord server. Join it, then try again."));
    }
    const channel = getChannel(CONFIGS_CHANNEL_ID);
    const problem = !channel || !can(Permission.VIEW_CHANNEL, channel)
        ? t("You can't open #configs yet. The Moggcord server may want you to finish joining first.")
        : toPost && !can(Permission.SEND_MESSAGES, channel) ? t("You can't post in #{channel}", { channel: channel.name }) : undefined;
    return problem ? void showToast(problem, findAssetId("CircleXIcon-primary")) : channel;
}

function openChannel(channel: any) {
    try {
        findByProps("transitionToGuild")?.transitionToGuild?.(channel.guild_id ?? MOGGCORD_GUILD_ID, channel.id);
    } catch (e) {
        console.warn("[Moggcord] couldn't open the channel", e);
    }
}

/** Opens #configs, with everyone's configs in it */
export function openConfigs() {
    const channel = findConfigs(false);
    if (channel) openChannel(channel);
}

/** What goes to #configs: a post and its file, or one text with everything where files aren't allowed */
export interface ConfigMessage {
    title: string;
    content: string;
    file?: string;
    settingsLeftOut: boolean;
}

export function configMessage(draft: ConfigDraft, channel: any): ConfigMessage {
    if (can(Permission.ATTACH_FILES, channel)) return { title: draft.title, content: configPost(draft), file: configFile(draft), settingsLeftOut: false };
    const { text, settingsLeftOut } = configText(draft);
    return { title: draft.title, content: text, settingsLeftOut };
}

/** The tags a config gets where posts have tags: the one for phones, or any if the channel insists on one */
function tagsFor(channel: any): string[] {
    const tags = (Array.isArray(channel.availableTags) ? channel.availableTags : []).filter((tag: any) => tag?.id && !tag.moderated);
    const tag = tags.find((tag: any) => /mobile|phone|handy/i.test(String(tag.name))) ?? (channel.flags & REQUIRES_TAG ? tags[0] : undefined);
    return tag ? [tag.id] : [];
}

/** Posts it from the user's account */
export async function postConfig(channel: any, { title, content, file }: ConfigMessage) {
    const body = file === undefined ? undefined : utf8(file);
    const attachments = body ? await uploadToDiscord(channel.id, [{ name: CONFIG_FILE, size: body.length, mime: "application/json", body }]) : [];
    if (!POST_CHANNELS.includes(channel.type)) return postWithAttachments(channel.id, content, attachments);
    return api("post", `/channels/${channel.id}/threads?use_nested_fields=true`, {
        name: title,
        auto_archive_duration: channel.defaultAutoArchiveDuration ?? THREE_DAYS,
        applied_tags: tagsFor(channel),
        message: { content, attachments, allowed_mentions: { parse: [] } },
    });
}

/** Why Discord didn't take the post; in a channel with slow mode, when it will */
function postError(e: any, channel: any) {
    const seconds = Math.ceil(Number(e?.body?.retry_after));
    if (e?.status !== 429 || !(seconds > 0)) return e;
    return new Error(seconds > 90
        ? t("You can post in #{channel} again in {count} minutes.", { channel: channel.name, count: Math.ceil(seconds / 60) })
        : t("You can post in #{channel} again in {count} seconds.", { channel: channel.name, count: seconds }));
}

/** A text in pieces of a screen or so: iPhones leave a very long one blank */
function pieces(text: string, lines = 40) {
    const all = text.split("\n");
    return Array.from({ length: Math.ceil(all.length / lines) }, (_, i) => all.slice(i * lines, (i + 1) * lines).join("\n"));
}

/** A line of the post, close to how Discord shows it */
function PostLine({ line }: { line: string; }) {
    if (line.startsWith("### ")) return <Text variant="text-md/bold" color="text-strong">{line.slice(4)}</Text>;
    if (line.startsWith("-# ")) return <Text variant="text-xs/medium" color="text-muted">{line.slice(3)}</Text>;
    return <Text variant="text-sm/medium" color="text-default">{line}</Text>;
}

function ShareAlert({ id, channel, message }: { id: string; channel: any; message: ConfigMessage; }) {
    const [busy, setBusy] = useState(false);
    const share = () => {
        setBusy(true);
        postConfig(channel, message)
            .then(() => {
                dismissAlert(id);
                showToast(t("Shared in #{channel}", { channel: channel.name }), findAssetId("CheckmarkLargeIcon"));
                openChannel(channel);
            })
            .catch((e: unknown) => {
                setBusy(false);
                toastError(postError(e, channel));
            });
    };
    return <AlertModal
        title={t("Share in #{channel}?", { channel: channel.name })}
        content={t("This is posted from your account, and everyone in the Moggcord server can see it. Lists, keys and private text, like blocked words, stay on your phone.")}
        extraContent={<ScrollView style={{ maxHeight: 280 }}>
            <Stack spacing={6}>
                {message.content.split("\n").map((line, i) => <PostLine key={i} line={line} />)}
                {message.settingsLeftOut ? <Text variant="text-xs/medium" color="text-muted">{t("Settings are left out because the message would be too long.")}</Text> : null}
                {message.file ? <Text variant="text-xs/bold" color="text-muted">{CONFIG_FILE}</Text> : null}
            </Stack>
            {message.file ? pieces(message.file).map((piece, i) => <Text key={i} variant="text-xs/medium" color="text-muted">{piece}</Text>) : null}
        </ScrollView>}
        actions={<Stack>
            <Button loading={busy} text={t("Share")} variant="primary" icon={findAssetId("ShareIcon")} onPress={share} />
            <AlertActionButton disabled={busy} text={t("Cancel")} variant="secondary" />
        </Stack>}
    />;
}

/** Shows a config as #configs will get it, and posts it when the user taps Share */
export function shareInConfigs(draft: ConfigDraft) {
    const channel = findConfigs(true);
    if (!channel) return;
    const message = configMessage(draft, channel);
    if (!message.file && message.content.length > MAX_MESSAGE_LENGTH) {
        throw new Error(t("Your config is too long for one message, and #{channel} doesn't take files", { channel: channel.name }));
    }
    const id = `moggcord-share-${++alertCount}`;
    openAlert(id, <ShareAlert id={id} channel={channel} message={message} />);
}
