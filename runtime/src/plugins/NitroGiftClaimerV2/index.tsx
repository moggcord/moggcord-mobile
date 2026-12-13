/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Subsavr and Martiin
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

// NitroGiftClaimer attribution-preservation terms are described in LICENSE and NOTICE.

import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import { Switch } from "@components/Switch";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType, PluginNative } from "@utils/types";
import { findByProps } from "@webpack";
import { ChannelStore, GuildStore, showToast, MessageStore, RestAPI, TextInput, Toasts, UserStore, useState } from "@webpack/common";

const logger = new Logger("NitroGiftClaimer");
const giftRegex = /(?<![a-z\d_.\/:@?&#=%-])(?:[a-z][a-z\d+.-]*:\/\/[^\s<>\x22\x60]+|(?:www\.)?(?:discord\.gift|discord(?:app)?\.com)\/[^\s<>\x22\x60]+)/gi;
const giftCodeRegex = /^[a-z\d_-]{8,128}$/i;
const snowflakeRegex = /^\d{17,20}$/;
const webhookHosts = new Set([
    "discord.com",
    "ptb.discord.com",
    "canary.discord.com",
    "discordapp.com",
    "ptb.discordapp.com",
    "canary.discordapp.com"
]);

interface ClaimStatistics {
    successful: number;
    failed: number;
    promos: number;
}

type ClaimResult = "failed" | "skipped" | "success";
type GiftType = "Avatar Decoration" | "Nitro Basic Monthly" | "Nitro Basic Yearly" | "Nitro Monthly" | "Nitro Yearly" | "Unknown Nitro Gift";

interface ClaimHistoryEntry {
    channelId: string;
    channelName: string;
    durationMs: number;
    giftType: GiftType;
    guildId?: string;
    guildName: string;
    id: string;
    reason?: string;
    result: ClaimResult;
    timestamp: number;
}

interface WebhookTarget {
    emoji: string;
    label: string;
    pingRoleId: string;
    webhookUrl: string;
}

interface SavedWebhook {
    id: string;
    label: string;
    pingRoleId: string;
    url: string;
}

const emptyStatistics = (): ClaimStatistics => ({ successful: 0, failed: 0, promos: 0 });
const legacyWebhookSettingKeys = [
    "supportWebhookEnabled",
    "primaryWebhookEnabled",
    "primaryWebhookUrl",
    "primaryPingRoleId",
    "primaryEmoji",
    "secondaryWebhookEnabled",
    "secondaryWebhookUrl",
    "secondaryPingRoleId",
    "secondaryEmoji",
    "webhookOnSuccess",
    "webhookDelaySeconds"
] as const;

function splitIds(value: string): string[] {
    return value.split(/[\s,;]+/).map(id => id.trim()).filter(Boolean);
}

function validateIdList(value: string): boolean | string {
    return splitIds(value).every(id => snowflakeRegex.test(id))
        || "Only Discord IDs separated by commas, spaces, semicolons, or new lines are allowed.";
}

function removeLegacyWebhookSettings(): void {
    const store = settings.store as unknown as Record<string, unknown>;
    for (const key of legacyWebhookSettingKeys) delete store[key];
}

const settings = definePluginSettings({
    customWebhooks: {
        type: OptionType.CUSTOM,
        default: [] as SavedWebhook[]
    },
    webhookManager: {
        type: OptionType.COMPONENT,
        component: WebhookManagerPanel
    },
    webhookOnFailure: {
        type: OptionType.CUSTOM,
        displayName: "Webhook on failure",
        description: "Send a privacy-safe webhook notification when claiming failed. Gift codes are never included.",
        default: false
    },
    includeSource: {
        type: OptionType.CUSTOM,
        displayName: "Include message source",
        description: "Include the sender and channel IDs in webhook notifications.",
        default: false
    },
    showLocalToasts: {
        type: OptionType.CUSTOM,
        displayName: "Show local notifications",
        description: "Show a Moggcord toast after successful and failed claim attempts.",
        default: true
    },
    nativeDesktopNotifications: {
        type: OptionType.CUSTOM,
        displayName: "Native desktop notification on claim",
        description: "Show an operating-system notification immediately after a successful claim.",
        default: true,
        target: "DESKTOP"
    },
    claimMode: {
        type: OptionType.SELECT,
        displayName: "Claim mode",
        description: "Fastest claims immediately. Type Filtered checks the gift type first, which adds one Discord request.",
        options: [
            { label: "Fastest (recommended)", value: "fastest", default: true },
            { label: "Type Filtered", value: "filtered" }
        ]
    },
    booleanControls: {
        type: OptionType.COMPONENT,
        component: BooleanControlsPanel
    },
    claimNitroMonthly: {
        type: OptionType.CUSTOM,
        displayName: "Claim Nitro Monthly",
        description: "Claim monthly full Nitro gifts in Type Filtered mode.",
        default: true
    },
    claimNitroYearly: {
        type: OptionType.CUSTOM,
        displayName: "Claim Nitro Yearly",
        description: "Claim yearly full Nitro gifts in Type Filtered mode.",
        default: true
    },
    claimNitroBasicMonthly: {
        type: OptionType.CUSTOM,
        displayName: "Claim Nitro Basic Monthly",
        description: "Claim monthly Nitro Basic gifts in Type Filtered mode.",
        default: false
    },
    claimNitroBasicYearly: {
        type: OptionType.CUSTOM,
        displayName: "Claim Nitro Basic Yearly",
        description: "Claim yearly Nitro Basic gifts in Type Filtered mode.",
        default: false
    },
    claimAvatarDecorations: {
        type: OptionType.CUSTOM,
        displayName: "Claim Avatar Decorations",
        description: "Claim Discord Shop avatar decoration gifts in Type Filtered mode.",
        default: true
    },
    claimUnknownGifts: {
        type: OptionType.CUSTOM,
        displayName: "Claim unknown gift types",
        description: "Claim gifts whose type Discord did not return. Disabling this is stricter but can miss valid gifts.",
        default: true
    },
    claimFromGuilds: {
        type: OptionType.CUSTOM,
        displayName: "Claim gifts from servers",
        description: "Process gift links received in server channels.",
        default: true
    },
    claimFromDirectMessages: {
        type: OptionType.CUSTOM,
        displayName: "Claim gifts from direct messages (DMs)",
        description: "On: claim gifts from direct messages and group DMs. Off: ignore gifts from these messages.",
        default: true
    },
    ignoreBots: {
        type: OptionType.CUSTOM,
        displayName: "Ignore bot messages",
        description: "Do not claim gift links sent by bot accounts or webhooks.",
        default: false
    },
    ignoredChannelIds: {
        type: OptionType.STRING,
        displayName: "Ignored channel IDs",
        description: "Channel IDs to ignore, separated by commas, spaces, semicolons, or new lines.",
        default: "",
        multiline: true,
        isValid: validateIdList
    },
    ignoredUserIds: {
        type: OptionType.STRING,
        displayName: "Ignored user IDs",
        description: "Sender IDs to ignore, separated by commas, spaces, semicolons, or new lines.",
        default: "",
        multiline: true,
        isValid: validateIdList
    },
    dedupeSeconds: {
        type: OptionType.SLIDER,
        displayName: "Duplicate protection (seconds)",
        description: "Ignore repeated events for the same gift code during this period.",
        markers: [30, 60, 120, 300, 600],
        default: 120,
        stickToMarkers: true
    },
    historyLimit: {
        type: OptionType.SLIDER,
        displayName: "Claim history size",
        description: "Maximum number of privacy-safe Discord gift results stored in Moggcord settings. Gift codes are never stored.",
        markers: [10, 25, 50, 100],
        default: 50,
        stickToMarkers: true
    },
    statistics: {
        type: OptionType.CUSTOM,
        default: emptyStatistics()
    },
    claimHistory: {
        type: OptionType.CUSTOM,
        default: [] as ClaimHistoryEntry[]
    },
    historyPanel: {
        type: OptionType.COMPONENT,
        component: ClaimHistoryPanel
    }
}, {
    claimNitroMonthly: { disabled() { return this.store.claimMode !== "filtered"; } },
    claimNitroYearly: { disabled() { return this.store.claimMode !== "filtered"; } },
    claimNitroBasicMonthly: { disabled() { return this.store.claimMode !== "filtered"; } },
    claimNitroBasicYearly: { disabled() { return this.store.claimMode !== "filtered"; } },
    claimAvatarDecorations: { disabled() { return this.store.claimMode !== "filtered"; } },
    claimUnknownGifts: { disabled() { return this.store.claimMode !== "filtered"; } }
});

const booleanSettingKeys = [
    "webhookOnFailure", "includeSource", "showLocalToasts", "nativeDesktopNotifications",
    "claimFromGuilds", "claimFromDirectMessages", "ignoreBots",
    "claimNitroMonthly", "claimNitroYearly", "claimNitroBasicMonthly", "claimNitroBasicYearly",
    "claimAvatarDecorations", "claimUnknownGifts"
] as const;

const typeFilterSettingKeys = new Set<string>([
    "claimNitroMonthly", "claimNitroYearly", "claimNitroBasicMonthly", "claimNitroBasicYearly",
    "claimAvatarDecorations", "claimUnknownGifts"
]);

function BooleanControlsPanel() {
    const store = settings.use();
    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 16, width: "100%", color: "var(--text-normal)" }}>
            <strong>Claim options and notifications</strong>
            {booleanSettingKeys.map(key => {
                const option = settings.def[key];
                const disabled = typeFilterSettingKeys.has(key) && store.claimMode !== "filtered";
                const id = `nitrogiftclaimerv2-${key}`;
                return (
                    <div key={key} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16 }}>
                        <div style={{ flex: 1 }}>
                            <label id={`${id}-label`} htmlFor={id}>{option.displayName}</label>
                            <div id={`${id}-description`} style={{ color: "var(--text-muted)" }}>
                                {option.description}
                                {disabled && " Select Type Filtered mode to change this option."}
                            </div>
                        </div>
                        <Switch
                            id={id}
                            checked={store[key]}
                            disabled={disabled}
                            aria-labelledby={`${id}-label`}
                            aria-describedby={`${id}-description`}
                            onChange={value => { if (!disabled) settings.store[key] = value; }}
                        />
                    </div>
                );
            })}
        </div>
    );
}

const Native = IS_WEB
    ? null
    : VencordNative.pluginHelpers.NitroGiftClaimerV2 as PluginNative<typeof import("./native")>;

const seenCodes = new Map<string, number>();

let cachedGiftActions: any;
let cachedRedeemGiftCode: ((options: { code: string; }) => Promise<any>) | undefined;
let ignoredChannelIdsCache = { source: "", values: new Set<string>() };
let ignoredUserIdsCache = { source: "", values: new Set<string>() };

function getGiftActions(): any {
    return cachedGiftActions ??= findByProps("redeemGiftCode");
}

function getRedeemGiftCode(): typeof cachedRedeemGiftCode {
    if (cachedRedeemGiftCode) return cachedRedeemGiftCode;

    const giftActions = getGiftActions();
    return cachedRedeemGiftCode = giftActions?.redeemGiftCode;
}

function getCurrentUser(): any {
    return UserStore.getCurrentUser?.();
}

function getCurrentUserId(): string | undefined {
    return getCurrentUser()?.id;
}

function getCurrentUserLabel(): string {
    const user = getCurrentUser();
    const username = sanitizeWebhookText(user?.globalName || user?.global_name || user?.username || "Unknown user");
    return user?.id ? `<@${user.id}>` : username;
}

function sanitizeWebhookText(value: string): string {
    return value.replace(/[\r\n`]/g, " ").slice(0, 100);
}

function getWebhookTargets(): WebhookTarget[] {
    return getSavedWebhooks().filter(webhook => isDiscordWebhookUrl(webhook?.url)).map(webhook => ({
        emoji: "<a:a_nitro:1578580907210707058>",
        label: webhook.label,
        pingRoleId: snowflakeRegex.test(webhook.pingRoleId) ? webhook.pingRoleId : "",
        webhookUrl: webhook.url
    }));
}

function isDiscordWebhookUrl(value: unknown): value is string {
    if (typeof value !== "string") return false;
    try {
        const url = new URL(value.trim());
        return url.protocol === "https:"
            && !url.username && !url.password && !url.port
            && webhookHosts.has(url.hostname)
            && /^\/api(?:\/v\d+)?\/webhooks\/\d{17,20}\/[^/?#]+\/?$/.test(url.pathname);
    } catch { return false; }
}

function getSavedWebhooks(): SavedWebhook[] {
    return Array.isArray(settings.store.customWebhooks)
        ? settings.store.customWebhooks.map(webhook => ({ ...webhook })) : [];
}

function getWebhookSafeLabel(webhook: SavedWebhook): string {
    try {
        const webhookId = new URL(webhook.url).pathname.split("/").filter(Boolean).at(-2);
        return webhookId ? `${webhook.label} · ID ${webhookId}` : webhook.label;
    } catch {
        return webhook.label;
    }
}

function removeSavedWebhook(id: string): void {
    settings.store.customWebhooks = getSavedWebhooks().filter(webhook => webhook.id !== id);
}

function WebhookManagerPanel() {
    const { customWebhooks } = settings.use(["customWebhooks"]);
    const webhooks = Array.isArray(customWebhooks) ? customWebhooks.map(webhook => ({ ...webhook })) : [];
    const [label, setLabel] = useState("");
    const [url, setUrl] = useState("");
    const [pingRoleId, setPingRoleId] = useState("");

    function addWebhook(): void {
        const normalizedUrl = url.trim();
        const normalizedRoleId = pingRoleId.trim();

        if (!isDiscordWebhookUrl(normalizedUrl)) {
            showToast("Enter a valid Discord webhook URL.", Toasts.Type.FAILURE);
            return;
        }
        if (normalizedRoleId && !snowflakeRegex.test(normalizedRoleId)) {
            showToast("The optional ping role ID is invalid.", Toasts.Type.FAILURE);
            return;
        }
        if (webhooks.some(webhook => webhook.url === normalizedUrl)) {
            showToast("This webhook is already saved.", Toasts.Type.FAILURE);
            return;
        }

        const nextWebhook: SavedWebhook = {
            id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
            label: sanitizeWebhookText(label.trim() || `Webhook ${webhooks.length + 1}`),
            pingRoleId: normalizedRoleId,
            url: normalizedUrl
        };
        settings.store.customWebhooks = [...webhooks, nextWebhook];
        setLabel("");
        setUrl("");
        setPingRoleId("");
        showToast(`${nextWebhook.label} saved.`, Toasts.Type.SUCCESS);
    }

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 10, width: "100%" }}>
            <strong>Additional webhooks</strong>
            <div style={{ color: "var(--text-muted)" }}>
                These Discord webhooks are saved in your local Moggcord settings. The role ID is optional and should belong to the webhook's server.
            </div>

            {webhooks.map(webhook => (
                <div
                    key={webhook.id}
                    style={{
                        alignItems: "center",
                        background: "var(--background-secondary)",
                        borderRadius: 8,
                        display: "flex",
                        gap: 8,
                        justifyContent: "space-between",
                        padding: 10
                    }}
                >
                    <div style={{ minWidth: 0 }}>
                        <strong>{getWebhookSafeLabel(webhook)}</strong>
                        <div style={{ color: "var(--text-muted)" }}>
                            {webhook.pingRoleId ? `Ping role: ${webhook.pingRoleId}` : "No role ping"}
                        </div>
                    </div>
                    <Button onClick={() => removeSavedWebhook(webhook.id)} size="small" variant="dangerSecondary">
                        Remove
                    </Button>
                </div>
            ))}

            <TextInput onChange={setLabel} placeholder="Name (for example My Server)" value={label} />
            <TextInput onChange={setUrl} placeholder="Discord webhook URL" type="password" value={url} />
            <TextInput onChange={setPingRoleId} placeholder="Ping role ID (optional)" value={pingRoleId} />
            <Button onClick={addWebhook}>Add Webhook</Button>
            <Button
                disabled={!webhooks.some(webhook => isDiscordWebhookUrl(webhook.url))}
                onClick={() => void testConfiguredWebhooks()}
            >
                Send test message
            </Button>
        </div>
    );
}

function getClaimHistory(): ClaimHistoryEntry[] {
    return Array.isArray(settings.store.claimHistory)
        ? settings.store.claimHistory.map(entry => ({ ...entry })) : [];
}

function clearClaimHistory(): void {
    settings.store.claimHistory = [];
    showToast("Discord gift claim history cleared.", Toasts.Type.SUCCESS);
}

function ClaimHistoryPanel() {
    const { claimHistory } = settings.use(["claimHistory"]);
    const entries = Array.isArray(claimHistory) ? claimHistory : [];

    return (
        <div style={{ display: "flex", flexDirection: "column", gap: 12, width: "100%" }}>
            <div style={{ alignItems: "center", display: "flex", justifyContent: "space-between" }}>
                <strong>Discord Gift Claim History ({entries.length})</strong>
                <Button disabled={!entries.length} onClick={clearClaimHistory} size="small" variant="dangerSecondary">
                    Clear history
                </Button>
            </div>

            {!entries.length
                ? <div style={{ color: "var(--text-muted)" }}>No claim attempts recorded yet.</div>
                : (
                    <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: 380, overflowY: "auto" }}>
                        {entries.map(entry => {
                            const resultColor = entry.result === "success"
                                ? "var(--status-positive)"
                                : entry.result === "skipped" ? "var(--status-warning)" : "var(--status-danger)";

                            return (
                                <div
                                    key={entry.id}
                                    style={{
                                        background: "var(--background-secondary)",
                                        borderRadius: 8,
                                        display: "grid",
                                        gap: 4,
                                        padding: 10
                                    }}
                                >
                                    <div style={{ alignItems: "center", display: "flex", justifyContent: "space-between" }}>
                                        <strong>{entry.giftType}</strong>
                                        <strong style={{ color: resultColor, textTransform: "capitalize" }}>{entry.result}</strong>
                                    </div>
                                    <div>{entry.durationMs} ms · {new Date(entry.timestamp).toLocaleString()}</div>
                                    <div title={entry.guildId}>{entry.guildName}</div>
                                    <div title={entry.channelId}>#{entry.channelName} ({entry.channelId})</div>
                                    {entry.reason && <div style={{ color: "var(--text-muted)" }}>{entry.reason}</div>}
                                </div>
                            );
                        })}
                    </div>
                )}
        </div>
    );
}

function addHistoryEntry(
    message: any,
    giftType: GiftType,
    durationMs: number,
    result: ClaimResult,
    reason?: string
): void {
    const channel = ChannelStore.getChannel(message.channel_id);
    const guildId = message.guild_id || channel?.guild_id;
    const guild = guildId ? GuildStore.getGuild(guildId) : undefined;
    const entry: ClaimHistoryEntry = {
        channelId: message.channel_id || "unknown",
        channelName: channel?.name || (guildId ? "unknown-channel" : "direct-message"),
        durationMs,
        giftType,
        guildId,
        guildName: guild?.name || (guildId ? "Unknown Server" : "Direct Message"),
        id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        reason,
        result,
        timestamp: Date.now()
    };

    settings.store.claimHistory = [entry, ...getClaimHistory()].slice(0, settings.store.historyLimit);
}

function getStatistics(): ClaimStatistics {
    const { statistics } = settings.store;
    return {
        successful: Number.isFinite(statistics?.successful) ? statistics.successful : 0,
        failed: Number.isFinite(statistics?.failed) ? statistics.failed : 0,
        promos: Number.isFinite(statistics?.promos) ? statistics.promos : 0
    };
}

function updateStatistics(kind: keyof ClaimStatistics): void {
    const statistics = getStatistics();
    settings.store.statistics = { ...statistics, [kind]: statistics[kind] + 1 };
}

function resetStatistics(): void {
    settings.store.statistics = emptyStatistics();
    showToast("Discord gift claim statistics reset.", Toasts.Type.SUCCESS);
}

function showStatistics(): void {
    const statistics = getStatistics();
    showToast(
        `Discord gift claims: ${statistics.successful} successful, ${statistics.failed} failed, ${statistics.promos} promos.`,
        Toasts.Type.MESSAGE,
        { duration: 7000 }
    );
}

function shouldProcessCode(code: string): boolean {
    const now = Date.now();
    const ttl = settings.store.dedupeSeconds * 1000;
    const previousTimestamp = seenCodes.get(code);
    if (previousTimestamp != null && now - previousTimestamp <= ttl) return false;
    seenCodes.set(code, now);

    if (seenCodes.size > 100) {
        for (const [seenCode, timestamp] of seenCodes) {
            if (now - timestamp > ttl) seenCodes.delete(seenCode);
        }
    }
    return true;
}

function getErrorMessages(error: unknown, depth = 0, seen = new WeakSet<object>()): string[] {
    if (typeof error === "string") return [error];
    if (!error || typeof error !== "object" || depth > 8 || seen.has(error)) return [];
    seen.add(error);
    const value = error as Record<string, unknown>;
    const ownMessage = typeof value.message === "string" ? [value.message] : [];
    return [...ownMessage, ...Object.entries(value).flatMap(([key, child]) =>
        /^(?:message|error|body|response|errors|_errors|payment_source_id|\d+)$/i.test(key)
            ? getErrorMessages(child, depth + 1, seen) : [])];
}

function isPaymentRequired(error: unknown): boolean {
    return getErrorMessages(error).some(message => /payment source (?:is )?required/i.test(message));
}

function getFailureReason(error: any): string {
    const message = [
        error?.message,
        typeof error?.error === "string" ? error.error : error?.error?.message,
        error?.body?.message,
        error?.response?.message,
        error?.response?.body?.message,
        error?.statusText
    ].filter(Boolean).join(" ").toLowerCase();
    const code = Number(error?.code ?? error?.body?.code ?? error?.response?.body?.code ?? error?.status);

    if (isPaymentRequired(error)) return "Payment source required (promotion code)";
    if (
        code === 10038
        || code === 50050
        || message.includes("unknown gift")
        || message.includes("invalid gift")
        || message.includes("expired")
    ) return "Invalid or expired gift";
    if (message.includes("already redeemed")) return "Gift was already redeemed";
    if (code === 429 || message.includes("rate limit")) return "Discord rate limit reached";
    if (message.includes("network") || message.includes("fetch")) return "Network error";
    return "Discord rejected the gift";
}

function flattenGiftMetadata(value: any, depth = 0, seen = new WeakSet<object>()): string[] {
    if (typeof value === "string") return [value];
    if (typeof value === "number" || typeof value === "boolean") return [String(value)];
    if (!value || typeof value !== "object" || depth > 4 || seen.has(value)) return [];

    seen.add(value);
    const parts: string[] = [];
    for (const [key, child] of Object.entries(value)) {
        parts.push(key);
        parts.push(...flattenGiftMetadata(child, depth + 1, seen));
    }
    return parts;
}

function getGiftType(data: any): GiftType {
    const relevantMetadata = {
        collectiblesProduct: data?.collectibles_product || data?.collectiblesProduct,
        entitlementSku: data?.entitlement_sku || data?.entitlementSku,
        giftCode: data?.gift_code || data?.giftCode,
        giftInfo: data?.giftInfo,
        items: data?.items,
        messageEmbeds: data?.embeds,
        name: data?.name,
        product: data?.product,
        sku: data?.sku,
        slug: data?.slug,
        storeListing: data?.store_listing || data?.storeListing,
        subscriptionPlan: data?.subscription_plan || data?.subscriptionPlan
    };
    const text = flattenGiftMetadata(relevantMetadata).join(" ").replace(/[_-]+/g, " ").toLowerCase();

    if (
        data?.collectibles_product
        || data?.collectiblesProduct
        || text.includes("avatar decoration")
        || text.includes("avatardecoration")
        || text.includes("collectibles product")
    ) return "Avatar Decoration";
    if (text.includes("basic")) {
        return text.includes("year") || text.includes("annual") ? "Nitro Basic Yearly" : "Nitro Basic Monthly";
    }
    if (text.includes("year") || text.includes("annual")) return "Nitro Yearly";
    if (text.includes("nitro")) return "Nitro Monthly";
    return "Unknown Nitro Gift";
}

const METADATA_TIMEOUT_MS = 2000;

async function getGiftMetadataForCode(code: string): Promise<any | undefined> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            (async () => {
                const response = await fetch(
                    `https://discord.com/api/v10/entitlements/gift-codes/${encodeURIComponent(code)}?with_application=false&with_subscription_plan=true`,
                    {
                        signal: controller.signal,
                        headers: { "Accept-Language": "en-US", "X-Discord-Locale": "en-US" }
                    }
                );
                return response.ok ? await response.json() : undefined;
            })().catch(() => undefined),
            new Promise<undefined>(resolve => {
                timer = setTimeout(() => { controller.abort(); resolve(undefined); }, METADATA_TIMEOUT_MS);
            })
        ]);
    } finally {
        if (timer !== undefined) clearTimeout(timer);
        controller.abort();
    }
}



function getGiftTypeFromMessage(message: any): GiftType {
    return getGiftType({
        embeds: message?.embeds,
        giftInfo: message?.giftInfo || message?.gift_info
    });
}

function getGiftDisplayName(result: any, message: any, giftType: GiftType, metadata?: any, englishProduct?: any): string {
    if (giftType !== "Avatar Decoration" && giftType !== "Unknown Nitro Gift") return giftType;
    const giftInfo = message?.giftInfo || message?.gift_info;
    // Only the en-US catalog response and explicitly English localization fields are authoritative.
    const products = [
        metadata, metadata?.collectibles_product, metadata?.sku, metadata?.store_listing?.sku,
        result?.entitlement?.body, result?.collectibles_product, result?.sku, giftInfo
    ];
    const names = [englishProduct?.name, ...products.flatMap(product =>
        [product?.name_localizations, product?.nameLocalizations].flatMap(localizations =>
            [localizations?.["en-US"], localizations?.["en-GB"], localizations?.en]))];
    const name = names.find(value => typeof value === "string" && value.trim());
    return name ? name.trim() : giftType === "Unknown Nitro Gift" ? "Discord Gift" : "Avatar Decoration";
}

function getCollectiblesSkuId(result: any, message: any, metadata?: any): string | undefined {
    return [result?.entitlement?.body?.sku_id, message?.giftInfo?.sku_id, message?.gift_info?.sku_id,
        metadata?.sku_id, metadata?.store_listing?.sku?.id]
        .find((value): value is string => typeof value === "string" && snowflakeRegex.test(value));
}

async function getEnglishCollectiblesProduct(skuId: string): Promise<any | undefined> {
    if (!snowflakeRegex.test(skuId)) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            (async () => {
                const response = await RestAPI.get({
                    url: `/collectibles-products/${encodeURIComponent(skuId)}`,
                    query: { locale: "en-US" },
                    retries: 0
                });
                const product = response?.body;
                if (typeof product?.name !== "string" || !product.name.trim()) return undefined;
                if (product.sku_id != null && product.sku_id !== skuId) return undefined;
                return product;
            })().catch(() => undefined),
            new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), METADATA_TIMEOUT_MS); })
        ]);
    } finally {
        if (timer !== undefined) clearTimeout(timer);
    }
}

async function notifySuccessWebhooks(
    result: any,
    message: any,
    giftType: GiftType,
    durationMs: number,
    metadataPromise?: Promise<any | undefined>
): Promise<void> {
    const targets = getWebhookTargets();
    if (!targets.length) return;
    let name = getGiftDisplayName(result, message, giftType);
    if (giftType === "Avatar Decoration" || giftType === "Unknown Nitro Gift") {
        try {
            let metadata: any;
            let skuId = getCollectiblesSkuId(result, message);
            if (!skuId) {
                metadata = await metadataPromise;
                skuId = getCollectiblesSkuId(result, message, metadata);
            }
            const englishProduct = skuId ? await getEnglishCollectiblesProduct(skuId) : undefined;
            const resolvedType = giftType === "Unknown Nitro Gift" ? getGiftType(metadata) : giftType;
            name = getGiftDisplayName(result, message, resolvedType, metadata, englishProduct);
        } catch { /* Optional naming must still produce exactly one fallback notification. */ }
    }
    sendSuccessWebhooks(name, durationMs, message, targets);
}

function shouldClaimGiftType(giftType: GiftType): boolean {
    switch (giftType) {
        case "Nitro Monthly": return settings.store.claimNitroMonthly;
        case "Nitro Yearly": return settings.store.claimNitroYearly;
        case "Nitro Basic Monthly": return settings.store.claimNitroBasicMonthly;
        case "Nitro Basic Yearly": return settings.store.claimNitroBasicYearly;
        case "Avatar Decoration": return settings.store.claimAvatarDecorations;
        case "Unknown Nitro Gift": return settings.store.claimUnknownGifts;
    }
}

function formatSource(message: any): string {
    if (!settings.store.includeSource) return "";

    const authorName = sanitizeWebhookText(message.author?.global_name || message.author?.username || "Unknown sender");
    const authorId = message.author?.id || "unknown";
    const channelId = message.channel_id || "unknown";
    return `\nSource: ${authorName} (${authorId}) in channel ${channelId}`;
}

function formatDuration(durationMs: number): string {
    return `${(durationMs / 1000).toFixed(2)}s`;
}

async function postWebhook(
    webhookUrl: string,
    content: string,
    allowedUserIds: string[] = [],
    allowedRoleIds: string[] = []
): Promise<void> {
    if (!Native) throw new Error("Native webhook helper is unavailable in the web build.");
    await Native.postWebhookMessage(webhookUrl, content, allowedUserIds, allowedRoleIds);
}

function sendWebhook(
    target: WebhookTarget,
    content: string,
    allowedUserIds: string[] = [],
    allowedRoleIds: string[] = []
): void {
    void postWebhook(target.webhookUrl, content, allowedUserIds, allowedRoleIds)
        .then(() => logger.log(`Successfully sent the ${target.label} webhook.`))
        .catch(error => {
            logger.error(`Failed to send the ${target.label} webhook:`, error);
            showToast("Gift claimed, but sending the webhook failed. Check the console for details.", Toasts.Type.FAILURE);
        });
}

function sendSuccessWebhooks(giftName: string, durationMs: number, message: any, targets = getWebhookTargets()): void {
    for (const target of targets) {
        const prefix = target.emoji ? `${target.emoji} ` : "";
        const ping = target.pingRoleId ? ` <@&${target.pingRoleId}>` : "";
        const currentUserId = getCurrentUserId();
        sendWebhook(
            target,
            `${prefix}Successfully claimed \`${sanitizeWebhookText(giftName)}\` in \`${formatDuration(durationMs)}\` for ${getCurrentUserLabel()}${ping}${formatSource(message)}`,
            currentUserId ? [currentUserId] : [],
            target.pingRoleId ? [target.pingRoleId] : []
        );
    }
}

function showNativeClaimNotification(giftType: GiftType, durationMs: number, message: any): void {
    if (!settings.store.nativeDesktopNotifications || typeof Notification === "undefined" || Notification.permission !== "granted") return;
    const channel = ChannelStore.getChannel(message.channel_id);
    const guildId = message.guild_id || channel?.guild_id;
    const guildName = guildId ? GuildStore.getGuild(guildId)?.name || "Unknown Server" : "Direct Message";
    const channelName = channel?.name || (guildId ? "unknown-channel" : "direct-message");
    try {
        new Notification("Discord gift successfully claimed!", {
            body: `${giftType === "Unknown Nitro Gift" ? "Discord gift" : giftType} in ${formatDuration(durationMs)} · ${guildName} / #${channelName}`
        });
    } catch { logger.warn("The operating-system notification could not be displayed."); }
}

function sendFailureWebhooks(reason: string, message: any): void {
    if (!settings.store.webhookOnFailure) return;

    for (const target of getWebhookTargets()) {
        const prefix = target.emoji ? `${target.emoji} ` : "";
        sendWebhook(target, `${prefix}Failed to claim a Discord gift: \`${reason}\`${formatSource(message)}`);
    }
}

async function testConfiguredWebhooks(): Promise<void> {
    const targets = getWebhookTargets();

    const results = await Promise.allSettled(targets.map(target =>
        postWebhook(
            target.webhookUrl,
            `${target.emoji} Test message from NitroGiftClaimerV2. No gift was claimed.`
        )
    ));
    const successful = results.filter(result => result.status === "fulfilled").length;

    showToast(
        targets.length ? `${successful}/${targets.length} configured Nitro webhooks passed the test.` : "No Nitro webhooks are enabled.",
        successful === targets.length ? Toasts.Type.SUCCESS : Toasts.Type.FAILURE
    );
}

function getIgnoredChannelIds(): Set<string> {
    const source = settings.store.ignoredChannelIds;
    if (ignoredChannelIdsCache.source !== source) {
        ignoredChannelIdsCache = { source, values: new Set(splitIds(source)) };
    }
    return ignoredChannelIdsCache.values;
}

function getIgnoredUserIds(): Set<string> {
    const source = settings.store.ignoredUserIds;
    if (ignoredUserIdsCache.source !== source) {
        ignoredUserIdsCache = { source, values: new Set(splitIds(source)) };
    }
    return ignoredUserIdsCache.values;
}

function extractGiftCodes(message: any): Set<string> {
    const codes = new Set<string>();
    const directCodes = message.giftCodes || message.gift_codes;
    if (Array.isArray(directCodes)) {
        for (const code of directCodes) if (typeof code === "string" && giftCodeRegex.test(code)) codes.add(code);
    }
    const addCodesFromText = (text: unknown) => {
        if (typeof text !== "string") return;
        for (const match of text.matchAll(giftRegex)) {
            try {
                const candidate = match[0].replace(/[)\]},.!;:]+$/, "");
                const url = new URL(candidate.includes("://") ? candidate : `https://${candidate}`);
                if (!/^(?:https?:)$/.test(url.protocol) || url.username || url.password || url.port) continue;
                const host = url.hostname.replace(/^www\./, "");
                const pattern = host === "discord.gift" ? /^\/([a-z\d_-]{8,128})\/?$/i
                    : host === "discord.com" || host === "discordapp.com" ? /^\/gifts?\/([a-z\d_-]{8,128})\/?$/i : null;
                const code = pattern?.exec(url.pathname)?.[1];
                if (code && giftCodeRegex.test(code)) codes.add(code);
            } catch { /* Non-URL text cannot identify a gift. */ }
        }
    };
    addCodesFromText(message.content);
    if (Array.isArray(message.embeds)) for (const embed of message.embeds) addCodesFromText(embed?.url);
    return codes;
}

function messageIsAllowed(message: any): boolean {
    const authorId = message.author?.id;
    if (!authorId || authorId === getCurrentUserId()) return false;
    if (settings.store.ignoreBots && (message.author?.bot || message.webhook_id)) return false;
    if (getIgnoredUserIds().has(authorId)) return false;
    if (getIgnoredChannelIds().has(message.channel_id)) return false;

    if (settings.store.claimFromGuilds && settings.store.claimFromDirectMessages) return true;

    const guildId = message.guild_id || ChannelStore.getChannel(message.channel_id)?.guild_id;
    return guildId ? settings.store.claimFromGuilds : settings.store.claimFromDirectMessages;
}

async function claimGift(code: string, message: any, eventReceivedAt: number): Promise<void> {
    const attemptStartedAt = performance.now();
    const redeemGiftCode = getRedeemGiftCode();
    if (!redeemGiftCode) {
        seenCodes.delete(code);
        logger.error("Could not find Discord's gift redemption module.");
        addHistoryEntry(message, "Unknown Nitro Gift", Math.round(performance.now() - attemptStartedAt), "failed", "Gift redemption module unavailable");
        return;
    }
    let giftType: GiftType = "Unknown Nitro Gift";
    let giftMetadata: any;
    let giftMetadataPromise: Promise<any | undefined> | undefined;
    let redeemStartedAt: number | undefined;
    let result: any;
    try {
        if (settings.store.claimMode === "filtered") {
            giftType = getGiftTypeFromMessage(message);
            if (giftType === "Unknown Nitro Gift") {
                giftMetadataPromise = getGiftMetadataForCode(code);
                giftMetadata = await giftMetadataPromise;
                giftType = getGiftType(giftMetadata);
            }
            if (!shouldClaimGiftType(giftType)) {
                addHistoryEntry(message, giftType, Math.round(performance.now() - attemptStartedAt), "skipped", "Excluded by gift type settings");
                if (settings.store.showLocalToasts) showToast(`Skipped ${giftType}: disabled by the gift type filter.`, Toasts.Type.MESSAGE);
                return;
            }
        }
        redeemStartedAt = performance.now();
        const redeemPromise = redeemGiftCode({ code });
        // Optional enrichment never holds up a successful claim or starts a second lookup.
        giftMetadataPromise ??= getGiftMetadataForCode(code);
        void giftMetadataPromise.then(data => { giftMetadata = data; });
        result = await redeemPromise;
    } catch (error) {
        const durationMs = Math.max(0, Math.round(performance.now() - (redeemStartedAt ?? attemptStartedAt)));
        const reason = getFailureReason(error);
        updateStatistics("failed");
        if (isPaymentRequired(error)) updateStatistics("promos");
        addHistoryEntry(message, giftType, durationMs, "failed", reason);
        logger.error(`Failed to redeem a Discord gift (${reason}).`);
        if (settings.store.showLocalToasts) showToast(`Discord gift claim failed: ${reason}.`, Toasts.Type.FAILURE);
        sendFailureWebhooks(reason, message);
        return;
    }
    const durationMs = Math.max(0, Math.round(performance.now() - redeemStartedAt!));
    for (const type of [getGiftType(result), getGiftTypeFromMessage(message), getGiftType(giftMetadata)]) {
        if (type !== "Unknown Nitro Gift") { giftType = type; break; }
    }
    const giftDisplayName = getGiftDisplayName(result, message, giftType, giftMetadata);
    void notifySuccessWebhooks(result, message, giftType, durationMs, giftMetadataPromise);
    updateStatistics("successful");
    addHistoryEntry(message, giftType, durationMs, "success");
    showNativeClaimNotification(giftType, durationMs, message);
    logger.log(`Successfully redeemed a ${giftType} gift; Discord responded after ${durationMs}ms.`);
    if (settings.store.showLocalToasts) showToast(`Successfully claimed ${giftDisplayName} in ${formatDuration(durationMs)}.`, Toasts.Type.SUCCESS);
}

function processMessage(message: any): void {
    if (!message) return;
    const receivedAt = performance.now();
    const codes = extractGiftCodes(message);
    if (!codes.size || !messageIsAllowed(message)) return;
    for (const code of codes) if (shouldProcessCode(code)) void claimGift(code, message, receivedAt);
}

export default definePlugin({
    name: "NitroGiftClaimerV2",
    version: "1.0.4",
    description: "Automatically redeems Nitro and Discord Shop gifts with configurable filters, notifications, and statistics.",
    authors: [
        { name: "Subsavr", id: 0n },
        { name: "Martiin", id: 0n }
    ],
    settings,
    toolboxActions: {
        "Test Nitro webhooks": () => void testConfiguredWebhooks(),
        "Show Discord gift statistics": showStatistics,
        "Reset Discord gift statistics": resetStatistics
    },

    start() {
        removeLegacyWebhookSettings();
        seenCodes.clear();
        cachedGiftActions = findByProps("redeemGiftCode");
        cachedRedeemGiftCode = cachedGiftActions?.redeemGiftCode;
        if (!cachedGiftActions) logger.warn("Gift redemption module was not available during startup; it will be retried on demand.");
        logger.log("Started.");
    },

    stop() {
        seenCodes.clear();
        cachedGiftActions = undefined;
        cachedRedeemGiftCode = undefined;
    },

    flux: {
        MESSAGE_CREATE({ message }: any) { processMessage(message); },
        MESSAGE_UPDATE({ message }: any) {
            if (!message) return;
            const cached = MessageStore.getMessage(message.channel_id, message.id);
            processMessage({ ...cached, ...message, author: message.author ?? cached?.author });
        }
    }
});
