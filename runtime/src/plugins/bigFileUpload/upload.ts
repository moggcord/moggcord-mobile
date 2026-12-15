/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Moggcord PC's BigFileUpload uploads, with React Native's fetch: the file goes into the form as `{ uri, name, type }`,
 * which React Native streams from disk, so a big video is never read into memory.
 */

import { t } from "@core/i18n";
import { getNativeModule } from "@lib/api/native/modules";

/** A file the picker returned */
export interface PickedFile {
    uri: string;
    name: string;
    type: string;
    /** In bytes; 0 when the picker didn't say */
    size: number;
}

/** The settings the uploads read, under Moggcord PC's keys */
export interface UploadSettings {
    fileUploader: string;
    gofileToken: string;
    catboxUserHash: string;
    litterboxTime: string;
    customUploaderRequestURL: string;
    customUploaderFileFormName: string;
    customUploaderResponseType: string;
    customUploaderURL: string;
    customUploaderHeaders: string;
    customUploaderArgs: string;
}

export const UPLOADERS = ["Custom", "Catbox", "Litterbox", "GoFile"];

/**
 * Every option the native picker reads, as CustomProfile passes them: it reads each one without a default. Photos and
 * videos, at full quality and size (so the original file is uploaded), and no base64, which would load the whole file.
 */
export const PICKER_OPTIONS = {
    mediaType: "mixed",
    videoQuality: "high",
    quality: 1,
    maxWidth: 0,
    maxHeight: 0,
    includeBase64: false,
    cameraType: "back",
    selectionLimit: 1,
    saveToPhotos: false,
    durationLimit: 0,
    includeExtra: false,
    presentationStyle: "pageSheet",
};

/** Asks the app's photo and video picker for a file, or only for videos or photos; undefined when the user backs out */
export function pickFile(mediaType: "mixed" | "video" | "photo" = "mixed"): Promise<PickedFile | undefined> {
    const picker = getNativeModule("ImagePickerManager");
    if (typeof picker?.launchImageLibrary !== "function") return Promise.reject(new Error(t("Couldn't open the photo picker")));
    return new Promise((resolve, reject) => picker.launchImageLibrary({ ...PICKER_OPTIONS, mediaType }, (res: any) => {
        if (res?.didCancel) return resolve(undefined);
        const asset = res?.assets?.[0];
        if (res?.errorCode || !asset?.uri) return reject(new Error(res?.errorMessage || t("Couldn't open the photo picker")));
        const name = asset.fileName || String(asset.uri).split(/[/\\]/).pop()?.split("?")[0] || "file";
        resolve({ uri: asset.uri, name, type: asset.type || "application/octet-stream", size: Number(asset.fileSize) || 0 });
    }));
}

/** The form part React Native uploads straight from the file */
const filePart = (file: PickedFile) => ({ uri: file.uri, name: file.name, type: file.type }) as any;

const VIDEO_EXTS = [".mp4", ".mkv", ".webm", ".avi", ".mov", ".flv", ".wmv", ".m4v", ".mpg", ".mpeg", ".3gp", ".ogv"];

/** Like PC: big videos go through embeds.video, which Discord plays where it wouldn't play the file host's link */
function embedVideo(url: string, always: boolean, size: number) {
    const sizeMB = size / (1024 * 1024);
    return (always || sizeMB >= 150) && VIDEO_EXTS.some(ext => url.endsWith(ext)) ? `https://embeds.video/${url}` : url;
}

const isLink = (text: unknown): text is string => typeof text === "string" && (text.startsWith("https://") || text.startsWith("http://"));

function parseObject(json: string): Record<string, string> {
    try {
        const parsed = JSON.parse(json || "{}");
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

export async function uploadToGofile(file: PickedFile, settings: UploadSettings): Promise<string> {
    const serverData = await (await fetch("https://api.gofile.io/servers")).json();
    const servers = serverData.data.servers;
    const server = servers[Math.floor(Math.random() * servers.length)].name;
    const form = new FormData();
    form.append("file", filePart(file));
    if (settings.gofileToken) form.append("token", settings.gofileToken);
    const result = await (await fetch(`https://${server}.gofile.io/uploadFile`, { method: "POST", body: form })).json();
    if (result?.status !== "ok" || !isLink(result?.data?.downloadPage)) throw new Error(`GoFile: ${result?.status ?? "no answer"}`);
    return `${result.data.downloadPage} `;
}

export async function uploadToCatbox(file: PickedFile, settings: UploadSettings): Promise<string> {
    const form = new FormData();
    form.append("reqtype", "fileupload");
    form.append("fileToUpload", filePart(file));
    form.append("userhash", settings.catboxUserHash);
    const result = (await (await fetch("https://catbox.moe/user/api.php", { method: "POST", body: form })).text()).trim();
    if (!isLink(result)) throw new Error(`Catbox: ${result.slice(0, 200)}`);
    return `${embedVideo(result, false, file.size)} `;
}

export async function uploadToLitterbox(file: PickedFile, settings: UploadSettings): Promise<string> {
    const form = new FormData();
    form.append("reqtype", "fileupload");
    form.append("fileToUpload", filePart(file));
    form.append("time", settings.litterboxTime);
    const result = (await (await fetch("https://litterbox.catbox.moe/resources/internals/api.php", { method: "POST", body: form })).text()).trim();
    if (!isLink(result)) throw new Error(`Litterbox: ${result.slice(0, 200)}`);
    return embedVideo(result, false, file.size);
}

/**
 * PC's JSON path, `data.url`, also written the way ShareX configs write it, `{json:data.files[0].url}`, since those can
 * be imported
 */
export function jsonPath(url: string): { path: string[]; sharex: boolean; } {
    const sharex = /^\{json:(.+)\}$/.exec(url.trim());
    if (!sharex) return { path: url.split("."), sharex: false };
    return { path: sharex[1].replace(/\[(\d+)\]/g, ".$1").split(".").filter(Boolean), sharex: true };
}

export async function uploadCustom(file: PickedFile, settings: UploadSettings): Promise<string> {
    const form = new FormData();
    form.append(settings.customUploaderFileFormName || "file[]", filePart(file));
    for (const [key, value] of Object.entries(parseObject(settings.customUploaderArgs))) {
        // The settings keep an empty row to type the next one into
        if (key) form.append(key, String(value));
    }
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(parseObject(settings.customUploaderHeaders))) {
        // The form sets its own, with the boundary
        if (key && key.toLowerCase() !== "content-type") headers[key] = String(value);
    }
    const response = await fetch(settings.customUploaderRequestURL, { method: "POST", body: form, headers });
    if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
    const { path, sharex } = jsonPath(settings.customUploaderURL);
    let finalUrl: any;
    if (settings.customUploaderResponseType === "JSON" || sharex) {
        finalUrl = await response.json();
        for (const key of path) {
            if (finalUrl?.[key] === undefined) throw new Error(`Invalid URL path: ${path.join(".")}`);
            finalUrl = finalUrl[key];
        }
    } else {
        finalUrl = (await response.text()).trim();
    }
    if (!isLink(finalUrl)) throw new Error(`Not a link: ${String(finalUrl).slice(0, 200)}`);
    return `${embedVideo(finalUrl, true, file.size)} `;
}

/** Uploads to the host chosen in the settings and returns the text to put in the chat, like PC */
export function uploadFile(file: PickedFile, settings: UploadSettings): Promise<string> {
    switch (settings.fileUploader) {
        case "GoFile": return uploadToGofile(file, settings);
        case "Catbox": return uploadToCatbox(file, settings);
        case "Litterbox": return uploadToLitterbox(file, settings);
        case "Custom": return uploadCustom(file, settings);
        default: return Promise.reject(new Error("Error: Unknown uploader selected."));
    }
}
