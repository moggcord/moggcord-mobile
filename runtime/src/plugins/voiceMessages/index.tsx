/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * Moggcord PC's VoiceMessages, for files: pick a video from the gallery, or a sound or video file, and it is sent as a
 * Discord voice message, with the waveform and length Discord shows. Unlike PC, which sends the file as it is, the sound
 * is turned into Ogg Opus first (shared/transcode.ts), so the message plays in every Discord app, the iPhone app too.
 *
 * The upload is Discord's own for voice messages: an upload slot from /attachments, the file PUT there, then the
 * message with the voice message flag and the file's length and waveform.
 */

import { t, tx } from "@core/i18n";
import { openFile } from "@core/files";
import { findAssetId } from "@lib/api/assets";
import { NativeFileModule } from "@lib/api/native/modules";
import { showToast } from "@lib/ui/toasts";
import { AlertActionButton, AlertActions, AlertModal } from "@metro/common/components";
import { openAlert } from "@lib/ui/alerts";

import { definePlugin } from "../api";
import { pickFile } from "../bigFileUpload/upload";
import { addChatButton, addToolboxAction, dispatchSoon, getChatInputActionButton, getStore } from "../common";
import { api, command, currentChannelId, describeError, generatedIcon, getChannel, isAndroid, localSnowflake } from "../hooks";
import { base64ToBytes } from "../shared/audio";
import { BUTTON_OPTIONS } from "../shared/navigation";
import { soundLength, toVoiceMessage, type VoiceFile } from "../shared/transcode";
import { choose } from "../ui/dialogs";

const ICON = "MicrophoneIcon";
/** The chat bar button's icon: the first of these Discord has */
const BUTTON_ICONS = ["MicrophoneIcon", "VoiceNormalIcon"];
const IS_VOICE_MESSAGE = 1 << 13;
const SUPPRESS_NOTIFICATIONS = 1 << 12;
const SEND_MESSAGES = 1 << 11;
/** Discord's permission bit 46, past what plain numbers can shift */
const SEND_VOICE_MESSAGES = 2 ** 46;
/** Bigger files would be read into memory whole, which phones don't have room for; videos this big are many minutes long */
export const MAX_FILE_SIZE = 100 * 1024 * 1024;
const FILE_NAME = "voice-message.ogg";

type Source = "gallery" | "file";

/** Like PC, which only offers voice messages where you may send them; true when that can't be checked */
export function canSendVoice(channelId: string) {
    const channel = getChannel(channelId);
    if (!channel?.guild_id) return true;
    try {
        const permissions = getStore("PermissionStore");
        if (typeof permissions?.can !== "function" || typeof BigInt !== "function") return true;
        return permissions.can(BigInt(SEND_MESSAGES), channel) !== false && permissions.can(BigInt(SEND_VOICE_MESSAGES), channel) !== false;
    } catch {
        return true;
    }
}

/** The message being replied to, as Discord's chat box set it, and whether the reply pings its author */
function pendingReply(channelId: string) {
    try {
        const reply = getStore("PendingReplyStore")?.getPendingReply?.(channelId);
        return reply?.message ? reply as { message: any; channel?: any; shouldMention?: boolean; } : undefined;
    } catch {
        return undefined;
    }
}

const fail = (text: string) => void showToast(text, findAssetId("CircleXIcon-primary"));

/** Discord's own upload for voice messages; resolves with the sent message */
export async function sendVoiceMessage(channelId: string, voice: VoiceFile, silent = false) {
    const [slot] = (await api("post", `/channels/${channelId}/attachments`, {
        files: [{ id: "0", filename: FILE_NAME, file_size: voice.bytes.byteLength, is_clip: false }],
    }))?.attachments ?? [];
    if (!slot?.upload_url || !slot.upload_filename) throw new Error(t("Discord didn't give a place to upload the voice message"));

    // A copy of exactly the file's bytes, since React Native sends the whole buffer behind a view
    const body = voice.bytes.slice();
    const uploaded = await fetch(slot.upload_url, { method: "PUT", headers: { "Content-Type": "audio/ogg" }, body: body as any });
    if (!uploaded.ok) throw new Error(t("Uploading the voice message failed ({status})", { status: uploaded.status }));

    const reply = pendingReply(channelId);
    const channel = getChannel(channelId);
    const message = await api("post", `/channels/${channelId}/messages`, {
        flags: IS_VOICE_MESSAGE | (silent ? SUPPRESS_NOTIFICATIONS : 0),
        channel_id: channelId,
        content: "",
        nonce: localSnowflake(),
        sticker_ids: [],
        type: 0,
        attachments: [{
            id: "0",
            filename: FILE_NAME,
            uploaded_filename: slot.upload_filename,
            duration_secs: Math.round(voice.duration * 100) / 100,
            waveform: voice.waveform,
        }],
        ...reply ? {
            message_reference: { channel_id: channelId, message_id: reply.message.id, guild_id: channel?.guild_id ?? undefined },
            allowed_mentions: reply.shouldMention === false ? { parse: ["users", "roles", "everyone"], replied_user: false } : undefined,
        } : {},
    });
    if (reply) dispatchSoon({ type: "DELETE_PENDING_REPLY", channelId });
    return message;
}

/**
 * A gallery item's contents as base64. Android's gallery hands over videos as content:// links, which aren't files and
 * only Android's content resolver opens: React Native's fetch reads them into a blob through it.
 */
async function readContent(uri: string): Promise<string> {
    const blob = await fetch(uri).then(res => res.blob());
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? "").split(",")[1] ?? "");
        reader.onerror = () => reject(reader.error ?? new Error(t("The file couldn't be opened")));
        reader.readAsDataURL(blob);
    });
}

/** A file from the gallery or the file picker, read into memory; undefined when the user backs out */
export async function pickSound(source: Source): Promise<{ name: string; bytes: Uint8Array; } | undefined> {
    const tooLarge = t("That file is too big for a voice message. Pick one under {size} MB.", { size: MAX_FILE_SIZE / 1024 / 1024 });
    let path: string, name: string, size: number, remove = () => { }, content = false;
    if (source === "gallery") {
        const picked = await pickFile("video");
        if (!picked) return undefined;
        if (picked.size > MAX_FILE_SIZE) throw new Error(tooLarge);
        content = picked.uri.startsWith("content://");
        path = content ? picked.uri : decodeURIComponent(picked.uri.replace(/^file:\/\//, ""));
        name = picked.name;
        size = picked.size;
    } else {
        // Android's picker shows only sound and video; the Files app is asked for everything, since it doesn't count
        // OGG files as sound
        let file;
        try {
            file = await openFile(isAndroid() ? ["audio/*", "video/*", "application/ogg"] : [], MAX_FILE_SIZE, tooLarge);
        } catch (e: any) {
            if (e?.code === "OPERATION_CANCELED") return undefined;
            throw e;
        }
        path = file.path;
        name = file.name;
        size = file.size;
        remove = file.remove;
    }
    try {
        const base64 = content ? await readContent(path) : await NativeFileModule.readFile(path, "base64");
        const bytes = base64ToBytes(base64);
        if (!bytes.length) throw new Error(t("The file couldn't be opened"));
        if (!size && bytes.length > MAX_FILE_SIZE) throw new Error(tooLarge);
        return { name, bytes };
    } finally {
        remove();
    }
}

const formatLength = (seconds: number) => {
    const s = Math.max(1, Math.round(seconds));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** Converts and sends, telling the user how it goes */
export async function convertAndSend(channelId: string, file: { name: string; bytes: Uint8Array; }, silent: boolean) {
    let shown = -1;
    showToast(t("Turning {file} into a voice message…", { file: file.name }), findAssetId(ICON));
    let voice: VoiceFile;
    try {
        voice = await toVoiceMessage(file.bytes, done => {
            // A toast at each quarter, for files that take a while
            const quarter = Math.floor(done * 4);
            if (quarter > shown && quarter > 0 && quarter < 4) {
                shown = quarter;
                showToast(t("Converting… {percent}%", { percent: quarter * 25 }), findAssetId(ICON));
            }
        });
    } catch (e) {
        return void fail(describeError(e));
    }
    showToast(t("Sending the voice message…"), findAssetId(ICON));
    try {
        await sendVoiceMessage(channelId, voice, silent);
        showToast(t("Voice message sent"), findAssetId("CheckmarkLargeIcon"));
    } catch (e) {
        console.error("[Moggcord] Sending a voice message failed", e);
        fail(t("Sending the voice message failed: {error}", { error: describeError(e) }));
    }
}

/** Asks before sending, with the file's name and length */
function confirmSend(channelId: string, file: { name: string; bytes: Uint8Array; }, silent: boolean) {
    const length = soundLength(file.bytes);
    openAlert("moggcord-voice-messages", <AlertModal
        title={t("Send as a voice message?")}
        content={length
            ? t("{file} ({length}) is sent as a voice message that every Discord app plays.", { file: file.name, length: formatLength(length) })
            : t("{file} is sent as a voice message that every Discord app plays.", { file: file.name })}
        actions={<AlertActions>
            <AlertActionButton text={t("Send")} variant="primary" onPress={() => void convertAndSend(channelId, file, silent)} />
            <AlertActionButton text={t("Cancel")} variant="secondary" />
        </AlertActions>}
    />);
}

async function sendFrom(channelId: string, source: Source, silent: boolean) {
    let file;
    try {
        file = await pickSound(source);
    } catch (e) {
        return void fail(describeError(e));
    }
    if (file) confirmSend(channelId, file, silent);
}

/** Asks where the file comes from, then picks, converts and sends it */
export function startVoiceMessage(channelId: string | undefined, silent: boolean) {
    if (!channelId) return void fail(t("Open a chat first"));
    if (!canSendVoice(channelId)) return void fail(t("You can't send voice messages in this channel"));
    choose<Source>(t("Send a voice message"), [
        { label: t("Video from the gallery"), subLabel: t("Sends the video's sound"), value: "gallery", icon: "VideoIcon" },
        { label: t("Sound or video file"), subLabel: "MP3, WAV, OGG, M4A, MP4, MOV", value: "file", icon: "AttachmentIcon" },
    ], source => void sendFrom(channelId, source, silent));
}

const plugin = definePlugin({
    id: "moggcord.voice-messages",
    name: "VoiceMessages",
    description: tx("Send videos and MP3, WAV, OGG or M4A files as voice messages, turned into OGG so everyone can play them. Button at the right of the chat bar or /voicemessage."),
    icon: ICON,
    tags: ["Voice", "Media"],
    settings: {
        button: { type: "select", label: tx("Chat bar button"), default: "right", options: BUTTON_OPTIONS },
        silent: { type: "boolean", label: tx("Send silently"), description: tx("Sends voice messages without notifying anyone, like @silent"), default: false },
    },
    start({ store, cleanup }) {
        const run = (channelId: string | undefined) => startVoiceMessage(channelId, !!store.silent);
        cleanup(
            command({
                name: "voicemessage",
                description: tx("Send a video or sound file as a voice message"),
                run: (_, ctx) => void run(ctx.channel.id),
            }),
            addChatButton({
                key: "voice-messages",
                side: () => store.button as "left" | "right" | "none",
                last: true,
                render: () => {
                    const ActionButton = getChatInputActionButton();
                    const Icon = BUTTON_ICONS.map(name => generatedIcon(name)).find(Boolean);
                    return ActionButton && Icon
                        ? <ActionButton accessibilityLabel={t("Send a voice message")} IconComponent={Icon} onPress={() => run(currentChannelId())} />
                        : null;
                },
            }),
            addToolboxAction("voice-messages", { label: () => t("Send a voice message"), icon: ICON, run: () => run(currentChannelId()) }),
        );
    },
});

export default plugin;
