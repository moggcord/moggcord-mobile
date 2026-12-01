/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * Community sharing in Moggcord Mobile: sharing your config or Custom Profile in the Moggcord server, copying a
 * config to send it anywhere, and importing one. Shared posts work from any chat: long-press one to preview a profile
 * or import a config. Importing always shows what changes and waits for a tap.
 */

import { t } from "@core/i18n";
import { mergePluginSettings, readPluginSettings } from "@core/backup";
import { dismissAlert, openAlert } from "@lib/ui/alerts";
import { AlertActionButton, AlertModal, Button, Stack } from "@metro/common/components";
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

/** Opens Custom Profile's sharing with the profile of the account that's logged in */
async function shareProfile() {
    const { shareProfile } = await import("@plugins/customProfile/share");
    const { accountData, loadSaved, myId, syncFromStorage } = await import("@plugins/customProfile/store");
    await loadSaved();
    syncFromStorage();
    const me = myId();
    if (!me) throw new Error(t("No account is logged in"));
    shareProfile(accountData(me));
}

/** Adds the long-press actions for shared posts, and returns what the Moggcord Mobile panel offers */
export function startCommunity(host: CommunityHost) {
    addMessageAction({
        key: "community-profile",
        icon: "UserCircleIcon",
        label: () => t("Preview Custom Profile"),
        visible: message => parseShare(message?.content)?.kind === "profile",
        onPress: message => {
            const share = parseShare(message?.content);
            if (!share) return;
            import("@plugins/customProfile/share")
                .then(({ previewSharedProfile }) => previewSharedProfile(share.title, share.payload, () => {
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
        importConfig: safely(() => importConfigText(host)),
    };
}
