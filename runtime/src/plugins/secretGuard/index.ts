/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { t, tx } from "@core/i18n";
import { findAssetId } from "@lib/api/assets";
import { showToast } from "@lib/ui/toasts";

import { definePlugin } from "../api";
import { insertText, onSend } from "../hooks";

/** How soon the same message has to be sent again to go through */
const SEND_AGAIN_MS = 10_000;

interface Secret {
    /** What the user is told the message has in it */
    name: string;
    /** The setting that switches this check off, for the checks that can be */
    setting?: "cards" | "passwords";
    test(text: string): boolean;
}

const pattern = (re: RegExp) => (text: string) => re.test(text);

function luhn(digits: string) {
    let sum = 0;
    for (let i = 0; i < digits.length; i++) {
        let d = digits.charCodeAt(digits.length - 1 - i) - 48;
        if (i % 2 === 1 && (d *= 2) > 9) d -= 9;
        sum += d;
    }
    return sum % 10 === 0;
}

const SECRETS: Secret[] = [
    // A Discord token is the account's id in base64, a timestamp and a signature, joined by dots
    { name: tx("a Discord token"), test: pattern(/\b[MNO][\w-]{23,27}\.[\w-]{6}\.[\w-]{27,40}\b|\bmfa\.[\w-]{80,}/) },
    { name: tx("a webhook link"), test: pattern(/discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/[\w-]{50,}/i) },
    { name: tx("a private key"), test: pattern(/-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/) },
    { name: tx("a GitHub token"), test: pattern(/\b(?:gh[pousr]_[A-Za-z\d]{36,}|github_pat_\w{60,})\b/) },
    { name: tx("an API key"), test: pattern(/\b(?:sk-(?:ant-|proj-)?[\w-]{32,}|sk_live_[A-Za-z\d]{24,}|AKIA[A-Z\d]{16}|AIza[\w-]{35}|xox[abprs]-[A-Za-z\d-]{20,})\b/) },
    { name: tx("a login token"), test: pattern(/\beyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{20,}/) },
    {
        name: tx("a card number"),
        setting: "cards",
        // Only the lengths and first digits cards have: Discord's ids are 17 to 19 digits, so they never match
        test: text => [...text.matchAll(/(?<![\d.,])(?:\d[ -]?){14,15}\d(?![\d.,])/g)].some(m => {
            const digits = m[0].replace(/\D/g, "");
            const issuer = digits.length === 16 ? /^(?:4|5[1-5]|2[2-7]|6)/ : /^3[47]/;
            return issuer.test(digits) && luhn(digits);
        }),
    },
    {
        name: tx("a password"),
        setting: "passwords",
        // \b doesn't see letters outside English, so the start of the word is checked by hand
        test: pattern(/(?<![\wÀ-ɏЀ-ӿ])(?:password|passwd|pwd|şifre|parola|contraseña|mot de passe|пароль)\s*[:=]\s*\S{4,}/i),
    },
];

/** The first kind of secret the text seems to have, of the kinds the settings check for */
export const findSecret = (text: string, settings: { cards: boolean; passwords: boolean; }) =>
    SECRETS.find(secret => (!secret.setting || settings[secret.setting]) && secret.test(text));

export default definePlugin({
    id: "moggcord.secret-guard",
    name: "SecretGuard",
    description: tx("Stops a message that looks like it has a token, key, password or card number in it. Press Enter again to send it anyway."),
    icon: "ShieldIcon",
    tags: ["Privacy", "Chat"],
    settings: {
        cards: { type: "boolean", label: tx("Also stop messages with a card number in them"), default: true },
        passwords: { type: "boolean", label: tx("Also stop messages that write out a password, like \"password: hunter2\""), default: true },
    },
    start({ store, cleanup }) {
        // The message stopped last, so sending it again soon after lets it through
        let stopped: { channelId: string; content: string; at: number; } | null = null;
        // First of all, before any other plugin changes the text or acts on it
        cleanup(onSend("secret-guard", (content, { channelId, editing }) => {
            if (editing || !content) return;
            const found = findSecret(content, store);
            if (!found) return;
            if (stopped?.channelId === channelId && stopped.content === content && Date.now() - stopped.at < SEND_AGAIN_MS) {
                stopped = null;
                return;
            }
            stopped = { channelId, content, at: Date.now() };
            showToast(t("This message looks like it has {what} in it, so it wasn't sent. Send it again to send it anyway.", { what: t(found.name) }), findAssetId("ShieldIcon"));
            // Discord empties the chat box as the message goes out; the text goes back once it has, so it isn't lost
            setTimeout(() => insertText(channelId, content), 300);
            return null;
        }, -50));
    },
});
