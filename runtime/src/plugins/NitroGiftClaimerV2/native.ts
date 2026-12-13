/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Subsavr and Martiin
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

const allowedWebhookHosts = new Set([
    "discord.com", "ptb.discord.com", "canary.discord.com",
    "discordapp.com", "ptb.discordapp.com", "canary.discordapp.com"
]);

function parseWebhookUrl(value: unknown): URL {
    if (typeof value !== "string") throw new Error("An explicit Discord webhook URL is required.");
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port
        || !allowedWebhookHosts.has(url.hostname)
        || !/^\/api(?:\/v\d+)?\/webhooks\/\d{17,20}\/[^/?#]+\/?$/.test(url.pathname)) {
        throw new Error("Only valid Discord webhook URLs are allowed.");
    }
    url.search = "";
    url.hash = "";
    return url;
}

export async function postWebhookMessage(
    _: unknown,
    webhookUrl: string,
    content: string,
    allowedUserIds: string[] = [],
    allowedRoleIds: string[] = []
): Promise<string | null> {
    const url = parseWebhookUrl(webhookUrl);
    if (typeof content !== "string") throw new Error("Webhook content must be text.");
    url.searchParams.set("wait", "true");
    try {
        const response = await fetch(url, {
            method: "POST",
            redirect: "error",
            signal: AbortSignal.timeout(10000),
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                content: content.slice(0, 2000),
                allowed_mentions: {
                    parse: [],
                    users: (Array.isArray(allowedUserIds) ? allowedUserIds : []).filter(id => /^\d{17,20}$/.test(id)).slice(0, 100),
                    roles: (Array.isArray(allowedRoleIds) ? allowedRoleIds : []).filter(id => /^\d{17,20}$/.test(id)).slice(0, 100)
                }
            })
        });
        if (!response.ok) throw new Error(`Discord webhook request failed with status ${response.status}.`);
        return (await response.json().catch(() => null))?.id ?? null;
    } catch {
        throw new Error("Discord webhook request failed. Check the configured destination and network connection.");
    }
}
