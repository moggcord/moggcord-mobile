/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * Community sharing in Moggcord Mobile.
 *
 * Configs: posting yours in #configs on the Moggcord server, keeping it as a file or text, and using someone else's,
 * from its button in the chat, a file or pasted text. Using one always shows what changes and waits for a tap, and
 * keeps a copy of the settings to go back to.
 *
 * Custom Profiles are shared whenever they're saved, as on Moggcord PC; long-press a shared one to preview or copy it.
 */

import { isNewer, MAX_BACKUP_SIZE, savedWithin } from "@core/backup";
import { isSafeMode } from "@core/debug/safeMode";
import { isCancelled, openTextFile, saveTextFile } from "@core/files";
import { t } from "@core/i18n";
import { takeSnapshot } from "@core/snapshots";
import { awaitStorage, flushStorage } from "@core/vendetta/storage";
import { findAssetId } from "@lib/api/assets";
import { dismissAlert, openAlert } from "@lib/ui/alerts";
import { showToast } from "@lib/ui/toasts";
import { AlertActionButton, AlertModal, Button, Stack, Text } from "@metro/common/components";
import { loadMoggcordPlugin } from "@plugins";
import type { SettingsSchema } from "@plugins/api";
import { banRiskOf } from "@plugins/banRisk";
import { readLook } from "@plugins/customProfile/look";
import { isProfileMessage, readProfileMessage } from "@plugins/customProfile/profileMessage";
import { request } from "@plugins/fileUpload/transfer";
import { addMessageAction, api, copy, toastError } from "@plugins/hooks";
import { manifest } from "@plugins/manifest";
import { findConfigs, openConfigs, shareInConfigs } from "@plugins/shared/community";
import {
    CONFIG_FILE, type ConfigDraft, configFile, configText, draftConfig, MAX_CONFIG_SIZE, MAX_MESSAGE_LENGTH, parseConfig, parseShare, readSharedConfig,
    type Settings, shortId
} from "@plugins/shared/shareFormat";
import { choose, prompt } from "@plugins/ui/dialogs";
import { version } from "bunny-build-info";
import { ScrollView } from "react-native";

import { type ConfigFile, configIn, startConfigCards } from "./configCards";

export interface CommunityHost {
    currentEnabled(): string[];
    setEnabled(ids: (enabled: string[]) => string[]): Promise<boolean>;
    /** Shows the Restart Discord bar, and restarts when `now` */
    restart(now: boolean): void;
}

const CUSTOM_PROFILE = "moggcord.custom-profile";
let alertCount = 0;
/** Runs once the sheet or alert that led here has closed */
const later = (run: () => void | Promise<void>) => setTimeout(() => Promise.resolve().then(run).catch(e => {
    if (!isCancelled(e)) toastError(e);
}), 350);

// ---------------------------------------------------------------------------------------------------------------------
// Plugins and their settings
// ---------------------------------------------------------------------------------------------------------------------

const infoOf = (id: string) => manifest.find(plugin => plugin.id === id);
const known = (id: string) => infoOf(id) !== undefined;
const nameOf = (id: string) => infoOf(id)?.name ?? shortId(id);

/** A plugin's settings as its code describes them; undefined when it has none, or its code can't be loaded */
function schemaOf(id: string): SettingsSchema | undefined {
    if (!infoOf(id)?.hasSettings) return undefined;
    try {
        return loadMoggcordPlugin(id).settings;
    } catch (e) {
        console.error(`[Moggcord] Couldn't read the settings of ${id}`, e);
        return undefined;
    }
}

/** Where a plugin keeps its settings, once that has loaded. What's written here also reaches the plugin while it runs */
async function storeOf(id: string): Promise<Record<string, unknown>> {
    const { store } = loadMoggcordPlugin(id);
    await awaitStorage(store);
    return store;
}

/** A plugin's settings as they are now, with the default for those that were never saved */
async function settingsNow(id: string): Promise<Record<string, unknown>> {
    const schema = schemaOf(id);
    if (!schema) return {};
    const store = await storeOf(id);
    return Object.fromEntries(Object.entries(schema).map(([key, def]) => [key, store[key] ?? def.default]));
}

// ---------------------------------------------------------------------------------------------------------------------
// Sharing a config
// ---------------------------------------------------------------------------------------------------------------------

async function myConfig(host: CommunityHost, title: string): Promise<ConfigDraft> {
    const enabled = host.currentEnabled().filter(known);
    if (!enabled.length) throw new Error(t("Turn on some plugins first"));
    return draftConfig(title, version, await Promise.all(enabled.map(async id => {
        const { name, popular } = infoOf(id)!;
        return { id, name, popular, schema: schemaOf(id), store: await settingsNow(id) };
    })));
}

function shareConfig(host: CommunityHost) {
    // Before the name, so nobody thinks one up for a config they can't post
    if (!findConfigs(true)) return;
    prompt({
        title: t("Name your config"),
        description: t("Everyone in #configs sees this name."),
        placeholder: t("My daily setup"),
        confirm: t("Next"),
        onSubmit: name => void later(async () => shareInConfigs(await myConfig(host, name))),
    });
}

/** Asks how to keep the config: as a file, which has room for everything, or as text to paste in any chat */
function keepConfig(host: CommunityHost) {
    choose(t("Copy or save my config"), [
        { label: t("Save a file"), subLabel: t("With the settings of every plugin"), icon: "DownloadIcon", value: "file" as const },
        { label: t("Copy the text"), subLabel: t("To paste in any chat"), icon: "CopyIcon", value: "text" as const },
    ], how => void later(async () => {
        const draft = await myConfig(host, t("My config"));
        if (how === "file") {
            if (await saveTextFile(CONFIG_FILE, configFile(draft)) === "saved") showToast(t("Config saved"), findAssetId("CircleCheckIcon-primary"));
            return;
        }
        const { text, settingsLeftOut } = configText(draft);
        copy(text, text.length > MAX_MESSAGE_LENGTH ? t("Copied, but it's too long for one message. Save a file to send it.")
            : settingsLeftOut ? t("Copied without settings, which don't fit in one message. Save a file to keep them.")
            : t("Config copied. Paste it in any chat or send it to a friend."));
    }));
}

// ---------------------------------------------------------------------------------------------------------------------
// Using one from someone else
// ---------------------------------------------------------------------------------------------------------------------

/** What a config changes, compared with the plugins and settings of now */
interface ConfigPlan {
    /** Every plugin it turns on */
    on: string[];
    added: string[];
    /** The plugins that are on now and not in it */
    others: string[];
    /** Only the settings that are different now, by plugin */
    settings: Record<string, Settings>;
    /** Plugins this Moggcord doesn't have, and whether a newer one may */
    missing: string[];
    fromNewer: boolean;
}

async function planConfig(host: CommunityHost, payload: Record<string, unknown>): Promise<ConfigPlan> {
    const { on, settings: wanted, missing, moggcord } = readSharedConfig(payload, known, schemaOf);
    if (!on.length) throw new Error(t("This config doesn't turn on any plugins this app has"));
    const settings: Record<string, Settings> = {};
    await Promise.all(Object.entries(wanted).map(async ([id, values]) => {
        const now = await settingsNow(id);
        const different = Object.entries(values).filter(([key, value]) => now[key] !== value);
        if (different.length) settings[id] = Object.fromEntries(different);
    }));
    const enabled = host.currentEnabled();
    return {
        on, added: on.filter(id => !enabled.includes(id)), others: enabled.filter(id => !on.includes(id)), settings,
        missing, fromNewer: moggcord !== undefined && isNewer(moggcord, version),
    };
}

function RestartAlert({ id, host, ok }: { id: string; host: CommunityHost; ok: boolean; }) {
    return <AlertModal
        title={t("Config applied")}
        content={ok ? t("Restart Discord to use the new plugins and settings.") : t("Some plugins couldn't be turned on. Restart Discord to use the rest.")}
        actions={<Stack>
            <Button text={t("Restart Discord")} variant="primary" onPress={() => {
                dismissAlert(id);
                host.restart(true);
            }} />
            <AlertActionButton text={t("Later")} variant="secondary" />
        </Stack>}
    />;
}

/** The most saving the settings may take: a phone that never finishes would leave the user waiting for good */
const SAVE_TIME = 20_000;

async function applyConfig(host: CommunityHost, { on, settings }: ConfigPlan, exact: boolean) {
    // The way back. Without it nothing is changed
    await takeSnapshot("before-config");
    await savedWithin(Promise.all(Object.entries(settings).map(async ([id, values]) => {
        const store = await storeOf(id);
        Object.assign(store, values);
        await flushStorage(store);
    })), SAVE_TIME);
    const ok = await host.setEnabled(enabled => exact ? on : [...new Set([...enabled, ...on])]);
    host.restart(false);
    const id = `moggcord-config-${++alertCount}`;
    openAlert(id, <RestartAlert id={id} host={host} ok={ok} />);
}

/** One kind of change and what it's about, or nothing when there's none of it. Warnings get a line each */
function Section({ title, items, critical }: { title: string; items: string[]; critical?: boolean; }) {
    if (!items.length) return null;
    return <Stack spacing={2}>
        <Text variant="text-sm/bold" color={critical ? "text-feedback-critical" : "text-default"}>{title} ({items.length})</Text>
        <Text variant="text-sm/medium" color="text-muted">{items.join(critical ? "\n" : ", ")}</Text>
    </Stack>;
}

function UseConfigAlert({ id, host, title, plan }: { id: string; host: CommunityHost; title: string; plan: ConfigPlan; }) {
    const { added, others, settings, missing, fromNewer } = plan;
    const changed = Object.keys(settings);
    const adds = added.length > 0 || changed.length > 0;
    const names = (ids: string[]) => ids.map(nameOf).sort((a, b) => a.localeCompare(b));
    const risks = added.flatMap(id => {
        const risk = banRiskOf({ name: nameOf(id), moggcord: true });
        return risk ? `${nameOf(id)}: ${t(risk)}` : [];
    });
    const use = (exact: boolean) => () => {
        dismissAlert(id);
        later(() => applyConfig(host, plan, exact));
    };
    return <AlertModal
        title={title ? t("Use {name}?", { name: title }) : t("Use this config?")}
        content={t("Your current setup is saved first. You can go back to it with Earlier settings in Moggcord's settings.")}
        extraContent={<ScrollView style={{ maxHeight: 280 }}>
            <Stack spacing={12}>
                <Section title={t("Turns on")} items={names(added)} />
                <Section title={t("Discord can suspend accounts for these")} items={risks} critical={true} />
                <Section title={t("Changes settings of")} items={names(changed)} />
                <Section title={t("On now, but not in it")} items={names(others)} />
                <Section title={fromNewer ? t("Only in a newer Moggcord") : t("Not in your Moggcord")} items={missing} />
            </Stack>
        </ScrollView>}
        actions={<Stack>
            {adds ? <Button text={others.length ? t("Add to my setup") : t("Use this config")} variant="primary" onPress={use(false)} /> : null}
            {others.length
                ? <Button text={t("Use only this (turns off {count})", { count: others.length })} variant={adds ? "secondary" : "primary"} onPress={use(true)} />
                : null}
            <AlertActionButton text={t("Cancel")} variant="secondary" />
        </Stack>}
    />;
}

/** Shows what a config changes, and uses it once the user picks how */
async function useConfig(host: CommunityHost, { title, payload }: { title: string; payload: Record<string, unknown>; }) {
    const plan = await planConfig(host, payload);
    if (!plan.added.length && !plan.others.length && !Object.keys(plan.settings).length) {
        return void showToast(t("You already use this setup"), findAssetId("CheckmarkLargeIcon"));
    }
    const id = `moggcord-config-${++alertCount}`;
    openAlert(id, <UseConfigAlert id={id} host={host} title={title} plan={plan} />);
}

const notAConfig = () => new Error(t("This isn't a Moggcord config"));

function configFrom(text: string) {
    const config = parseConfig(text);
    if (config) return config;
    if (/"format"\s*:\s*"moggcord-settings"/.test(text) || /"settings"\s*:\s*\{\s*"/.test(text)) {
        throw new Error(t("This is a backup, not a config. Open it in Settings → Backup & Restore → Import Settings."));
    }
    throw notAConfig();
}

const DISCORD_FILE = /^https:\/\/(?:cdn\.discordapp\.com|media\.discordapp\.net)\/(?:ephemeral-)?attachments\//;
const LOAD_TIME = 15_000;

/** The text of a config's file on Discord, and nowhere else */
async function loadFile({ url, size }: ConfigFile): Promise<string> {
    if (!DISCORD_FILE.test(url) || size > MAX_CONFIG_SIZE) throw notAConfig();
    const get = (link: string) => request({ method: "GET", url: link, timeoutMs: LOAD_TIME });
    let reply = await get(url).catch(() => undefined);
    if (reply && reply.status >= 400) {
        // Discord's links to files run out after a while; it gives a new one for a message that's still there
        const link = (await api("post", "/attachments/refresh-urls", { attachment_urls: [url] }).catch(() => undefined))?.refreshed_urls?.[0]?.refreshed;
        if (typeof link === "string" && DISCORD_FILE.test(link)) reply = await get(link).catch(() => undefined);
    }
    if (reply?.status !== 200) throw new Error(t("The config couldn't be loaded. Check your connection, then try again."));
    return reply.text;
}

let opening = false;

/** Uses the config in a message, from its button or its long-press action. One at a time: a file takes a moment to load */
async function useMessage(host: CommunityHost, message: any) {
    const found = configIn(message);
    if (!found || opening) return;
    opening = true;
    try {
        await useConfig(host, "share" in found ? found.share : configFrom(await loadFile(found.file)));
    } finally {
        opening = false;
    }
}

/** Asks whether the config is pasted or in a file */
function importConfig(host: CommunityHost) {
    choose(t("Import a config"), [
        { label: t("Paste the text"), subLabel: t("A config someone posted or sent you"), icon: "CopyIcon", value: "text" as const },
        { label: t("Open a file"), subLabel: t("A config saved as a file"), icon: "AttachmentIcon", value: "file" as const },
    ], how => void later(async () => {
        if (how === "file") return useConfig(host, configFrom(await openTextFile(MAX_BACKUP_SIZE, t("This isn't a Moggcord config"))));
        prompt({
            title: t("Import a config"),
            description: t("Paste a config someone shared. You see what it changes before anything happens."),
            placeholder: "🧩 **Moggcord config: …**",
            confirm: t("Next"),
            multiline: true,
            onSubmit(text) {
                const config = configFrom(text);
                later(() => useConfig(host, config));
            },
        });
    }));
}

// ---------------------------------------------------------------------------------------------------------------------
// Custom Profiles
// ---------------------------------------------------------------------------------------------------------------------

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

/** Adds the button and long-press actions for shared posts, and returns what the Moggcord Mobile panel offers */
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
        label: () => t("Use this config"),
        visible: message => configIn(message) !== null,
        onPress: message => void later(() => useMessage(host, message)),
    });
    // Safe Mode leaves Discord's chat alone, and so does a Discord whose chat works differently; long-pressing still works
    if (!isSafeMode()) {
        try {
            startConfigCards(message => void useMessage(host, message).catch(toastError));
        } catch (e) {
            console.error("[Moggcord] Configs in the chat have no button", e);
        }
    }
    const safely = (run: () => unknown) => () => {
        Promise.resolve().then(run).catch(toastError);
    };
    return {
        shareProfile: safely(shareProfile),
        shareConfig: safely(() => shareConfig(host)),
        browseConfigs: safely(openConfigs),
        keepConfig: safely(() => keepConfig(host)),
        importConfig: safely(() => importConfig(host)),
    };
}
