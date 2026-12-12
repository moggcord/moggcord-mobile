/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * Community sharing in Moggcord Mobile: sharing your config or Custom Profile in the Moggcord server, copying a
 * config to send it anywhere, and importing one. Shared posts work from any chat: long-press one to preview a profile
 * or import a config. Importing always shows what changes and waits for a tap; a config is only posted after the
 * user saw the message, while a Custom Profile is shared whenever it's saved, as on Moggcord PC.
 */

import { t } from "@core/i18n";
import { MAX_BACKUP_SIZE, mergePluginSettings, readPluginSettings } from "@core/backup";
import { isCancelled, openTextFile } from "@core/files";
import { dismissAlert, openAlert } from "@lib/ui/alerts";
import { AlertActionButton, AlertModal, Button, Stack } from "@metro/common/components";
import { readLook } from "@plugins/customProfile/look";
import { isProfileMessage, readProfileMessage } from "@plugins/customProfile/profileMessage";
import { addMessageAction, copy, toastError } from "@plugins/hooks";
import { manifest } from "@plugins/manifest";
import { shareInCommunity } from "@plugins/shared/community";
import { buildSharedConfig, formatShare, parseShare, readSharedConfig, type Settings } from "@plugins/shared/shareFormat";
import { choose, prompt } from "@plugins/ui/dialogs";

export interface CommunityHost {
    currentEnabled(): string[];
    setEnabled(ids: (enabled: string[]) => string[]): Promise<boolean>;
    /** Shows the Restart Discord bar, and restarts when `now` */
    restart(now: boolean): void;
}

const CUSTOM_PROFILE = "moggcord.custom-profile";
let alertCount = 0;
const later = (run: () => void | Promise<void>) => setTimeout(() => Promise.resolve().then(run).catch(toastError), 350);

async function buildConfig(host: CommunityHost, title: string) {
    const enabled = host.currentEnabled();
    if (!enabled.length) throw new Error(t("Turn on some plugins first"));
    const stores: Record<string, Settings | undefined> = {};
    await Promise.all(enabled.filter(id => manifest.some(p => p.id === id && p.hasSettings)).map(async id => {
        stores[id] = await readPluginSettings(id) as Settings | undefined;
    }));
    return buildSharedConfig(title, enabled, id => stores[id]);
}

function shareConfig(host: CommunityHost) {
    prompt({
        title: t("Name your config"),
        description: t("Everyone in #configs sees this name."),
        placeholder: t("My daily setup"),
        confirm: t("Next"),
        onSubmit: name => later(async () => {
            const { config, settingsLeftOut } = await buildConfig(host, name);
            const notes = [t("Shares which plugins are on and their simple settings. Lists, links and IDs stay on your phone.")];
            if (settingsLeftOut) notes.push(t("Settings are left out because the message would be too long."));
            shareInCommunity("config", name, config, notes);
        }),
    });
}

async function copyConfig(host: CommunityHost) {
    const { config } = await buildConfig(host, t("My config"));
    copy(formatShare("config", t("My config"), config), t("Config copied. Paste it in any chat or send it to a friend."));
}

function RestartAlert({ id, host, plugins }: { id: string; host: CommunityHost; plugins: boolean; }) {
    return <AlertModal
        title={t("Config imported")}
        content={plugins ? t("Restart Discord to use the new plugins and settings.") : t("Some plugins couldn't be turned on. Restart Discord to use the rest.")}
        actions={<Stack>
            <Button text={t("Restart Discord")} variant="primary" onPress={() => {
                dismissAlert(id);
                host.restart(true);
            }} />
            <AlertActionButton text={t("Later")} variant="secondary" />
        </Stack>}
    />;
}

/** Shows what a shared config changes and imports it once the user picks how */
function importConfig(host: CommunityHost, title: string, payload: Record<string, unknown>) {
    const known = (id: string) => manifest.some(p => p.id === id);
    const { on, settings } = readSharedConfig(payload, known);
    if (!on.length) throw new Error(t("This config doesn't turn on any plugins this app has"));
    const current = new Set(host.currentEnabled());
    const added = on.filter(id => !current.has(id)).length;
    const removed = [...current].filter(id => !on.includes(id)).length;
    const changed = Object.keys(settings).length;
    const settingsNote = changed ? " " + t("Changes the settings of {count} plugins.", { count: changed }) : "";
    const apply = async (exact: boolean) => {
        await Promise.all(Object.entries(settings).map(([id, store]) => mergePluginSettings(id, store as any)));
        const ok = await host.setEnabled(enabled => exact ? on : [...new Set([...enabled, ...on])]);
        host.restart(false);
        const id = `moggcord-config-import-${++alertCount}`;
        later(() => openAlert(id, <RestartAlert id={id} host={host} plugins={ok} />));
    };
    choose(title ? t("Import {name}", { name: title }) : t("Import this config"), [
        {
            label: t("Add these plugins"),
            subLabel: t("Turns on {count} plugins and keeps yours.", { count: added }) + settingsNote,
            icon: "CirclePlusIcon",
            value: false,
        },
        {
            label: t("Use exactly this setup"),
            subLabel: t("Turns on {added} plugins and turns off {removed}.", { added, removed }) + settingsNote,
            icon: "RefreshIcon",
            value: true,
        },
    ], exact => void apply(exact).catch(toastError));
}

/** Imports a config from a file someone sent, like a .txt or .json with a copied config in it */
async function importConfigFile(host: CommunityHost) {
    const text = await openTextFile(MAX_BACKUP_SIZE, t("This isn't a Moggcord config"));
    const share = parseShare(text);
    if (share?.kind === "config") return importConfig(host, share.title, share.payload);
    if (/"format"\s*:\s*"moggcord-settings"/.test(text) || /"settings"\s*:\s*\{\s*"/.test(text)) {
        throw new Error(t("This is a backup, not a config. Open it in Settings → Backup & Restore → Import Settings."));
    }
    throw new Error(t("This isn't a Moggcord config"));
}

/** Asks what to share: the config in #configs, a copy of it to send anywhere, or the Custom Profile in #profiles */
function shareChoice(host: CommunityHost) {
    choose(t("Share"), [
        { label: t("Share my config"), subLabel: t("Your plugins and simple settings in #configs"), icon: "ChatIcon", value: "config" as const },
        { label: t("Copy my config"), subLabel: t("To send it to a friend or keep it"), icon: "CopyIcon", value: "copy" as const },
        { label: t("Share my Custom Profile"), subLabel: t("Saving shares it in #profiles. Email and phone stay private."), icon: "UserCircleIcon", value: "profile" as const },
    ], what => later(() => what === "config" ? shareConfig(host) : what === "copy" ? copyConfig(host) : shareProfile()));
}

/** Asks whether the config is pasted or in a file */
function importConfigChoice(host: CommunityHost) {
    choose(t("Import a config"), [
        { label: t("Paste the text"), subLabel: t("A config someone posted or sent you"), icon: "CopyIcon", value: "text" as const },
        { label: t("Open a file"), subLabel: t("A config saved as a file"), icon: "AttachmentIcon", value: "file" as const },
    ], how => {
        if (how === "text") return later(() => importConfigText(host));
        later(() => importConfigFile(host).catch(e => {
            if (!isCancelled(e)) throw e;
        }));
    });
}

function importConfigText(host: CommunityHost) {
    prompt({
        title: t("Import a config"),
        description: t("Paste a config someone shared. You see what it changes before anything happens."),
        placeholder: "🧩 **Moggcord config: …**",
        confirm: t("Next"),
        multiline: true,
        onSubmit: text => {
            const share = parseShare(text);
            if (share?.kind !== "config") throw new Error(t("This isn't a Moggcord config"));
            later(() => importConfig(host, share.title, share.payload));
        },
    });
}

/** Shares the Custom Profile of the account that's logged in, as it's saved */
async function shareProfile() {
    const { shareMyProfile } = await import("@plugins/customProfile/share");
    const { loadSaved, syncFromStorage } = await import("@plugins/customProfile/store");
    await loadSaved();
    syncFromStorage();
    await shareMyProfile(true);
}

/** The look in a long-pressed message: a profile shared on Moggcord PC or by saving (mcp1), or an older post's look */
function sharedLook(message: any) {
    const name = message?.author?.globalName || message?.author?.username || "";
    if (isProfileMessage(message?.content)) {
        const data = readProfileMessage(message.content, message.attachments);
        return data && { title: data.globalName || name, look: readLook(data as Record<string, unknown>) };
    }
    const share = parseShare(message?.content);
    const raw = share?.kind === "profile" ? share.payload.look : undefined;
    return raw && typeof raw === "object" && !Array.isArray(raw) ? { title: share!.title, look: readLook(raw as Record<string, unknown>) } : null;
}

/** Adds the long-press actions for shared posts, and returns what the Moggcord Mobile panel offers */
export function startCommunity(host: CommunityHost) {
    addMessageAction({
        key: "community-profile-copy",
        icon: "CopyIcon",
        label: () => t("Copy profile"),
        visible: message => isProfileMessage(message?.content) || parseShare(message?.content)?.kind === "profile",
        onPress: message => {
            const shared = sharedLook(message);
            if (!shared) return toastError(new Error(t("This shared profile is empty or damaged")));
            import("@plugins/customProfile/share")
                .then(({ applySharedProfile }) => applySharedProfile(shared.look, String(message?.author?.id ?? ""), () => {
                    if (!host.currentEnabled().includes(CUSTOM_PROFILE)) void host.setEnabled(enabled => [...enabled, CUSTOM_PROFILE]);
                }))
                .catch(toastError);
        },
    });
    addMessageAction({
        key: "community-profile",
        icon: "UserCircleIcon",
        label: () => t("Preview Custom Profile"),
        visible: message => isProfileMessage(message?.content) || parseShare(message?.content)?.kind === "profile",
        onPress: message => {
            const shared = sharedLook(message);
            if (!shared) return toastError(new Error(t("This shared profile is empty or damaged")));
            import("@plugins/customProfile/share")
                .then(({ previewSharedProfile }) => previewSharedProfile(shared.title, shared.look, String(message?.author?.id ?? ""), () => {
                    if (!host.currentEnabled().includes(CUSTOM_PROFILE)) void host.setEnabled(enabled => [...enabled, CUSTOM_PROFILE]);
                }))
                .catch(toastError);
        },
    });
    addMessageAction({
        key: "community-config",
        icon: "DownloadIcon",
        label: () => t("Import Moggcord config"),
        visible: message => parseShare(message?.content)?.kind === "config",
        onPress: message => {
            const share = parseShare(message?.content);
            if (!share) return;
            try {
                importConfig(host, share.title, share.payload);
            } catch (e) {
                toastError(e);
            }
        },
    });
    const safely = (run: () => unknown) => () => {
        Promise.resolve().then(run).catch(toastError);
    };
    return {
        shareProfile: safely(shareProfile),
        shareConfig: safely(() => shareConfig(host)),
        copyConfig: safely(() => copyConfig(host)),
        importConfig: safely(() => importConfigChoice(host)),
        share: safely(() => shareChoice(host)),
    };
}
