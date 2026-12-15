/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * Saving a text file where the user picks, and opening one they pick, on Android and iOS.
 *
 * Both go through Discord's @react-native-documents/picker: Android's "Save to" and "Open" screens, and the Files
 * app's on iOS. Where a Discord build can't save that way, iOS shares the file itself, so "Save to Files" and AirDrop
 * still get a real .json file; Android without the picker shares the text, the only thing its share sheet takes.
 */

import { t } from "@core/i18n";
import { NativeFileModule } from "@lib/api/native/modules";
import { findByProps } from "@metro";
import { Platform, Share } from "react-native";

/** Discord's @react-native-documents/picker */
const documents = () => findByProps("saveDocuments", "keepLocalCopy", "pick");

/** Whether the user backed out of the save or open screen, which isn't an error to show */
export function isCancelled(e: any): boolean {
    const picker = documents();
    if (picker?.isErrorWithCode?.(e) && e.code === picker.errorCodes?.OPERATION_CANCELED) return true;
    return e?.code === "OPERATION_CANCELED";
}

const cachePath = (fileName: string) => `${NativeFileModule.getConstants().CacheDirPath}/${fileName}`;
const removeCached = (fileName: string) => void NativeFileModule.removeFile?.("cache", fileName)?.catch?.(() => { });

/** How a file was handed over: saved where the user picked, or shared as a file or as text */
export type SaveResult = "saved" | "shared-file" | "shared-text";

/** Lets the user keep `text` as a file named `fileName`; rejects with a cancelled error when they back out */
export async function saveTextFile(fileName: string, text: string, mimeType = "application/json"): Promise<SaveResult> {
    const picker = documents();
    if (!picker?.saveDocuments && Platform.OS !== "ios") {
        await Share.share({ message: text, title: fileName });
        return "shared-text";
    }
    return saveCached(fileName, text, "utf8", mimeType);
}

/** Lets the user keep a file of any kind, given as base64, like a sound or video; rejects when they back out */
export async function saveBinaryFile(fileName: string, base64: string, mimeType: string): Promise<SaveResult> {
    if (!documents()?.saveDocuments && Platform.OS !== "ios") throw new Error(t("This version of Discord can't save files"));
    return saveCached(fileName, base64, "base64", mimeType);
}

async function saveCached(fileName: string, data: string, encoding: "utf8" | "base64", mimeType: string): Promise<SaveResult> {
    const picker = documents();
    const ios = Platform.OS === "ios";
    await NativeFileModule.writeFile("cache", fileName, data, encoding);
    const uri = `file://${cachePath(fileName)}`;
    try {
        if (picker?.saveDocuments) {
            try {
                const [result] = await picker.saveDocuments({ sourceUris: [uri], copy: true, mimeType, fileName });
                if (result?.error) throw new Error(result.error);
                return "saved";
            } catch (e) {
                // An iOS build without the save screen still has the share sheet's "Save to Files"
                if (isCancelled(e) || !ios) throw e;
                console.warn("[Moggcord] Saving through the Files app failed, sharing the file", e);
            }
        }
        const shared = await Share.share({ url: uri, title: fileName });
        // The share sheet closed without anything picked
        if (shared?.action === Share.dismissedAction) throw Object.assign(new Error("Cancelled"), { code: "OPERATION_CANCELED" });
        return "shared-file";
    } finally {
        removeCached(fileName);
    }
}

/** A file the user picked, copied into the app's cache so it can be read; `remove` deletes the copy */
export interface OpenedFile {
    /** A path for NativeFileModule, without file:// */
    path: string;
    uri: string;
    name: string;
    type: string;
    /** In bytes; 0 when the picker didn't say */
    size: number;
    remove(): void;
}

/**
 * A file the user picks from the Files app or Android's file screen, limited to `types` (MIME types like "audio/*")
 * where the picker can; files over `maxSize` bytes are refused with `tooLarge`
 */
export async function openFile(types: string[], maxSize: number, tooLarge: string): Promise<OpenedFile> {
    const picker = documents();
    if (!picker?.pick || !picker.keepLocalCopy) throw new Error(t("This version of Discord can't open files"));
    // The picker's own names for kinds of files: MIME types on Android, but types the Files app knows on iOS
    const known: Record<string, string | undefined> = { "audio/*": picker.types?.audio, "video/*": picker.types?.video };
    const wanted = types.map(type => known[type] ?? type);
    const [file] = await picker.pick({ type: wanted.length ? wanted : [picker.types?.allFiles ?? "*/*"] });
    if (typeof file?.size === "number" && file.size > maxSize) throw new Error(tooLarge);
    const name = String(file?.name || "file").replace(/[/\\]/g, "_");
    const copy = await copyToCache(file.uri, name);
    return { ...copy, name, type: String(file?.type || ""), size: Number(file?.size) || 0 };
}

/**
 * Copies what a link points at into the app's cache, where it can be read as a file: also Android's content:// links,
 * which the gallery gives for videos and which aren't files. `remove` deletes the copy.
 */
export async function copyToCache(uri: string, name: string): Promise<{ path: string; uri: string; remove(): void; }> {
    const picker = documents();
    if (!picker?.keepLocalCopy) throw new Error(t("This version of Discord can't open files"));
    const fileName = `moggcord-${Date.now()}-${name.replace(/[/\\]/g, "_")}`;
    const [copy] = await picker.keepLocalCopy({ files: [{ uri, fileName }], destination: "cachesDirectory" });
    if (copy?.status !== "success") throw new Error(copy?.copyError ?? t("The file couldn't be opened"));
    const path = decodeURIComponent(String(copy.localUri).replace(/^file:\/\//, ""));
    const cache = `${NativeFileModule.getConstants().CacheDirPath}/`;
    return { path, uri: `file://${path}`, remove: () => { if (path.startsWith(cache)) removeCached(path.slice(cache.length)); } };
}

/** The text of a file the user picks; files over `maxSize` bytes are refused with `tooLarge` */
export async function openTextFile(maxSize: number, tooLarge: string): Promise<string> {
    const picker = documents();
    if (!picker?.pick || !picker.keepLocalCopy) throw new Error(t("This version of Discord can't open files"));

    const [file] = await picker.pick({ type: [picker.types?.allFiles ?? "*/*"] });
    if (typeof file?.size === "number" && file.size > maxSize) throw new Error(tooLarge);
    const [copy] = await picker.keepLocalCopy({
        files: [{ uri: file.uri, fileName: "moggcord-open.json" }],
        destination: "cachesDirectory",
    });
    if (copy?.status !== "success") throw new Error(copy?.copyError ?? t("The file couldn't be opened"));

    const path = decodeURIComponent(String(copy.localUri).replace(/^file:\/\//, ""));
    try {
        const text = await NativeFileModule.readFile(path, "utf8");
        if (text.length > maxSize) throw new Error(tooLarge);
        // Files saved by Windows' Notepad start with a byte order mark, which JSON.parse refuses
        return text.replace(/^﻿/, "");
    } finally {
        const cache = `${NativeFileModule.getConstants().CacheDirPath}/`;
        if (path.startsWith(cache)) removeCached(path.slice(cache.length));
    }
}
