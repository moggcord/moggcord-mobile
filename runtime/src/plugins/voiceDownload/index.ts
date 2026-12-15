/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Moggcord changes: voice messages and sound files are saved as files where the user picks, as MP3 (converted on the
 * phone, so it plays everywhere), as MP4 (the voice message's own sound, repackaged), or as the original file.
 */

import { t, tx } from "@core/i18n";
import { isCancelled, saveBinaryFile } from "@core/files";
import { findAssetId } from "@lib/api/assets";
import { showToast } from "@lib/ui/toasts";

import { definePlugin } from "../api";
import { addMessageAction, describeError } from "../hooks";
import { base64ToBytes, bytesToBase64, extractMp4Audio, isOggOpus, oggOpusToMp4, sniffAudio } from "../shared/audio";
import { toMp3 } from "../shared/transcode";
import { choose } from "../ui/dialogs";

const IS_VOICE_MESSAGE = 1 << 13;
const SOUND_FILE = /\.(ogg|opus|oga|mp3|wav|m4a|aac|mp4a|flac|weba)$/i;

export type Format = "mp3" | "mp4" | "original";

/** The message's sound: a voice message's file, or the first sound file attached */
export function soundAttachment(message: any): any {
    const files: any[] = message?.attachments ?? [];
    if (message?.flags & IS_VOICE_MESSAGE && files[0]?.url) return files[0];
    return files.find(file => file?.url && (String(file.content_type ?? "").startsWith("audio/") || SOUND_FILE.test(String(file.filename ?? ""))));
}

const extensionOf = (name: string) => /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";

/** What a sound file can be saved as, judged by its name before it is downloaded */
export function formatsFor(file: any): Format[] {
    const ext = extensionOf(String(file?.filename ?? ""));
    if (ext === "mp3") return ["original"];
    if (ext === "ogg" || ext === "opus" || ext === "oga") return ["mp3", "mp4", "original"];
    if (ext === "wav" || ext === "m4a" || ext === "aac" || ext === "mp4a") return ["mp3", "original"];
    return ["original"];
}

/** The file's bytes, through React Native's fetch */
async function download(url: string): Promise<Uint8Array> {
    const res = await fetch(url);
    if (!res.ok) throw new Error(t("Downloading failed ({status})", { status: res.status }));
    if (typeof res.arrayBuffer === "function") {
        try {
            return new Uint8Array(await res.arrayBuffer());
        } catch {
            // Older React Native can't read a response as an ArrayBuffer: read it as a data URL below
        }
    }
    const blob = await res.blob();
    const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error ?? new Error(t("Downloading failed")));
        reader.readAsDataURL(blob);
    });
    return base64ToBytes(dataUrl.slice(dataUrl.indexOf(",") + 1));
}

const MIME: Record<string, string> = {
    mp3: "audio/mpeg", mp4: "audio/mp4", m4a: "audio/mp4", ogg: "audio/ogg", opus: "audio/ogg", oga: "audio/ogg",
    wav: "audio/wav", aac: "audio/aac", flac: "audio/flac", weba: "audio/webm",
};

/** The name to save under: the file's own, with the message's ID for voice messages, which are all "voice-message" */
export function saveName(message: any, file: any, ext: string) {
    const base = String(file?.filename ?? "audio").replace(/\.[^.]+$/, "").replace(/[/\\:*?"<>|]/g, "_") || "audio";
    return `${base === "voice-message" ? `voice-message-${message?.id ?? Date.now()}` : base}.${ext}`;
}

/** The file in the format picked, and the extension it gets */
export async function convert(bytes: Uint8Array, format: Format, originalExt: string): Promise<{ bytes: Uint8Array; ext: string; }> {
    if (format === "mp3") return { bytes: await toMp3(bytes), ext: "mp3" };
    if (format === "mp4") {
        if (isOggOpus(bytes)) return { bytes: oggOpusToMp4(bytes), ext: "mp4" };
        if (sniffAudio(bytes) === "mp4") return { bytes: extractMp4Audio(bytes) ?? bytes, ext: "mp4" };
        throw new Error(t("This sound can't be saved as MP4"));
    }
    return { bytes, ext: originalExt || { ogg: "ogg", mp3: "mp3", wav: "wav", mp4: "m4a", flac: "flac", webm: "weba", unknown: "bin" }[sniffAudio(bytes)] };
}

/** Downloads, converts and saves where the user picks */
export async function saveSound(message: any, file: any, format: Format) {
    const original = extensionOf(String(file.filename ?? ""));
    showToast(format === "mp3" && original !== "mp3" ? t("Converting to MP3…") : t("Downloading…"), findAssetId("DownloadIcon"));
    try {
        const out = await convert(await download(file.url), format, original);
        const result = await saveBinaryFile(saveName(message, file, out.ext), bytesToBase64(out.bytes), MIME[out.ext] ?? "application/octet-stream");
        if (result === "saved") showToast(t("Saved"), findAssetId("CheckmarkLargeIcon"));
    } catch (e) {
        if (isCancelled(e)) return;
        console.error("[Moggcord] Saving a voice message failed", e);
        showToast(describeError(e), findAssetId("CircleXIcon-primary"));
    }
}

/** Asks for the format where there is more than one */
export function downloadSound(message: any) {
    const file = soundAttachment(message);
    if (!file) return;
    const formats = formatsFor(file);
    if (formats.length === 1) return void saveSound(message, file, formats[0]);
    const original = extensionOf(String(file.filename ?? "")).toUpperCase() || t("file");
    const labels: Record<Format, { label: string; subLabel: string; }> = {
        mp3: { label: "MP3", subLabel: t("Plays everywhere") },
        mp4: { label: "MP4", subLabel: t("The same sound, without converting") },
        original: { label: t("Original ({format})", { format: original }), subLabel: t("The file as Discord has it") },
    };
    choose<Format>(t("Download as"), formats.map(value => ({ ...labels[value], value, icon: "DownloadIcon" })),
        format => void saveSound(message, file, format));
}

export default definePlugin({
    id: "moggcord.voice-download",
    name: "VoiceDownload",
    description: tx("Download voice messages and sound files from the message menu, as MP3, MP4 or the original file"),
    icon: "DownloadIcon",
    tags: ["Voice", "Media"],
    start({ cleanup }) {
        cleanup(addMessageAction({
            key: "voice-download",
            icon: "DownloadIcon",
            label: message => message?.flags & IS_VOICE_MESSAGE ? t("Download Voice Message") : t("Download Audio"),
            visible: message => !!soundAttachment(message),
            onPress: message => downloadSound(message),
        }));
    },
});
