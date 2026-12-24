/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Moggcord PC's BigFileUpload: pick a photo or video, upload it to a file host and put the link in the chat, which
 * Discord embeds, so files over Discord's upload limit can be shared without Nitro.
 */

import { t, tx } from "@core/i18n";
import { findAssetId } from "@lib/api/assets";
import { showToast } from "@lib/ui/toasts";
import { Button } from "@metro/common/components";

import { definePlugin } from "../api";
import { addChatButton, addToolboxAction, getChatInputActionButton, getStore } from "../common";
import { command, copy, currentChannelId, describeError, generatedIcon, getChannel, insertText, send } from "../hooks";
import { BUTTON_OPTIONS } from "../shared/navigation";
import { prompt } from "../ui/dialogs";
import { pickFile, UPLOADERS, uploadFile, type UploadSettings } from "./upload";

const ICON = "CloudIcon";
/** The chat bar button's icon: the first of these Discord has */
const BUTTON_ICONS = ["UploadIcon", "CloudIcon", "AttachmentIcon"];
const CUSTOM_ONLY = tx("Only used by the custom uploader");
const SEND_MESSAGES = 1 << 11;

/** Like PC, which only offers the upload where you can post; true when that can't be checked, since Discord refuses anyway */
function canSend(channelId: string) {
    const channel = getChannel(channelId);
    if (!channel?.guild_id) return true;
    try {
        const permissions = getStore("PermissionStore");
        if (typeof permissions?.can !== "function") return true;
        return permissions.can(typeof BigInt === "function" ? BigInt(SEND_MESSAGES) : SEND_MESSAGES, channel) !== false;
    } catch {
        return true;
    }
}

type Store = UploadSettings & { autoSend: string; [key: string]: any; };
type Log = { error(...args: unknown[]): void; };

/** PC's sendTextToChat: into the chat box, or sent right away with Auto-Send */
async function deliver(channelId: string, text: string, store: Store) {
    if (store.autoSend === "No") {
        // The chat was left while the file uploaded: the link isn't lost
        if (!insertText(channelId, text)) return copy(text.trim());
    } else {
        await send(channelId, text.trim());
    }
    showToast(t("Uploaded to {host}", { host: store.fileUploader }), findAssetId(ICON));
}

/** Picks a file, uploads it and puts the link in the chat */
export async function uploadBigFile(channelId: string | undefined, store: Store, logger: Log) {
    if (!channelId) return void showToast(t("Open a chat first"), findAssetId("CircleXIcon-primary"));
    if (!canSend(channelId)) return void showToast(t("You can't send messages in this channel"), findAssetId("CircleXIcon-primary"));
    if (!UPLOADERS.includes(store.fileUploader)) return void showToast(t("Error: Unknown uploader selected."), findAssetId("CircleXIcon-primary"));

    let file;
    try {
        file = await pickFile();
    } catch (e) {
        return void showToast(describeError(e), findAssetId("CircleXIcon-primary"));
    }
    if (!file) return;

    showToast(t("Uploading {file}…", { file: file.name }), findAssetId(ICON));
    let text: string;
    try {
        text = await uploadFile(file, store);
    } catch (e) {
        logger.error(`Uploading ${file.name} to ${store.fileUploader} failed`, e);
        return void showToast(store.fileUploader === "Custom"
            ? t("Error uploading file: {error}.", { error: describeError(e) })
            : t("Error uploading file. Check the console for more info."), findAssetId("CircleXIcon-primary"));
    }
    try {
        await deliver(channelId, text, store);
    } catch (e) {
        logger.error("Sending the link failed", e);
        copy(text.trim());
    }
}

/** PC's ShareX import, from the .sxcu file's text since there's no file picker for it */
export function importShareX(store: Store, json: string) {
    let config: any;
    try {
        config = JSON.parse(json);
        if (!config || typeof config !== "object") throw new Error("not an object");
    } catch {
        throw new Error(t("Error importing ShareX config. Check console for details."));
    }
    store.customUploaderName = config.Name || "";
    store.customUploaderRequestURL = config.RequestURL || "";
    store.customUploaderFileFormName = config.FileFormName || "";
    store.customUploaderResponseType = config.ResponseType || "Text";
    store.customUploaderURL = config.URL || "";
    store.customUploaderThumbnailURL = config.ThumbnailURL || "";
    store.customUploaderHeaders = JSON.stringify(config.Headers || { "": "" });
    store.customUploaderArgs = JSON.stringify(config.Arguments || { "": "" });
    store.fileUploader = "Custom";
    showToast(t("ShareX config imported successfully!"), findAssetId(ICON));
}

function ImportShareX({ store }: { store: Store; }) {
    return <Button
        size="md"
        variant="secondary"
        text={t("Import ShareX Config")}
        icon={findAssetId("DownloadIcon")}
        onPress={() => prompt({
            title: t("Import ShareX Config"),
            description: t("Paste the contents of the .sxcu file"),
            placeholder: "{ \"RequestURL\": … }",
            multiline: true,
            onSubmit: value => importShareX(store, value),
        })}
    />;
}

const plugin = definePlugin({
    id: "moggcord.big-file-upload",
    name: "BigFileUpload",
    description: tx("Bypasses Discord's upload limit via GoFile, Catbox, or a custom uploader. Button in the right-click menu or /fileupload command."),
    icon: ICON,
    tags: ["Media", "Utility"],
    settings: {
        fileUploader: {
            type: "select",
            sensitive: true,
            label: tx("Select the file uploader service"),
            default: "Catbox",
            options: [
                { label: tx("Custom Uploader"), value: "Custom" },
                { label: "Catbox", value: "Catbox" },
                { label: "Litterbox", value: "Litterbox" },
                { label: "GoFile", value: "GoFile" },
            ],
        },
        autoSend: {
            type: "select",
            label: tx("Auto-Send Link In Chat"),
            default: "No",
            options: [{ label: tx("Yes"), value: "Yes" }, { label: tx("No"), value: "No" }],
        },
        button: { type: "select", label: tx("Chat bar button"), default: "left", options: BUTTON_OPTIONS },
        gofileToken: { type: "string", sensitive: true, label: tx("GoFile Token (optional)"), default: "", placeholder: tx("Insert GoFile Token") },
        catboxUserHash: { type: "string", sensitive: true, label: tx("User hash for Catbox (optional)"), default: "", placeholder: tx("Insert User Hash") },
        litterboxTime: {
            type: "select",
            label: tx("Duration for files on Litterbox"),
            default: "1h",
            options: [
                { label: tx("1 hour"), value: "1h" },
                { label: tx("12 hours"), value: "12h" },
                { label: tx("24 hours"), value: "24h" },
                { label: tx("72 hours"), value: "72h" },
            ],
        },
        customUploaderName: { type: "string", label: tx("Name of the custom uploader"), description: CUSTOM_ONLY, default: "" },
        customUploaderRequestURL: { type: "string", sensitive: true, label: tx("Request URL"), description: CUSTOM_ONLY, default: "", placeholder: "https://" },
        customUploaderFileFormName: { type: "string", label: tx("File form name"), description: CUSTOM_ONLY, default: "", placeholder: "file[]" },
        customUploaderResponseType: {
            type: "select",
            label: tx("Response type"),
            description: CUSTOM_ONLY,
            default: "Text",
            options: [{ label: tx("Text"), value: "Text" }, { label: "JSON", value: "JSON" }],
        },
        customUploaderURL: { type: "string", label: tx("URL (JSON path)"), description: CUSTOM_ONLY, default: "" },
        customUploaderThumbnailURL: { type: "string", label: tx("Thumbnail URL (JSON path)"), description: CUSTOM_ONLY, default: "" },
        customUploaderHeaders: { type: "string", sensitive: true, label: tx("Headers (JSON string)"), description: CUSTOM_ONLY, default: JSON.stringify({}), multiline: true },
        customUploaderArgs: { type: "string", sensitive: true, label: tx("Arguments (JSON string)"), description: CUSTOM_ONLY, default: JSON.stringify({}), multiline: true },
    },
    SettingsComponent: ImportShareX as any,
    start({ store, cleanup, logger }) {
        const run = (channelId: string | undefined) => uploadBigFile(channelId, store as unknown as Store, logger);
        cleanup(
            command({
                name: "fileupload",
                description: tx("Upload a file"),
                run: (_, ctx) => void run(ctx.channel.id),
            }),
            addChatButton({
                key: "big-file-upload",
                side: () => store.button as "left" | "right" | "none",
                render: () => {
                    const ActionButton = getChatInputActionButton();
                    const Icon = BUTTON_ICONS.map(name => generatedIcon(name)).find(Boolean);
                    return ActionButton && Icon
                        ? <ActionButton accessibilityLabel={t("Upload a Big File")} IconComponent={Icon} onPress={() => void run(currentChannelId())} />
                        : null;
                },
            }),
            addToolboxAction("big-file-upload", { label: () => t("Upload a Big File"), icon: "AttachmentIcon", run: () => run(currentChannelId()) }),
        );
    },
});

export default plugin;
