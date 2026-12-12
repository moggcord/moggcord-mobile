/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Groq's chat API, which AutoCorrect and AutoResponder call with the user's own key, like Moggcord PC's groqManager.
 */

import { t } from "@core/i18n";
import { findAssetId } from "@lib/api/assets";
import { showToast } from "@lib/ui/toasts";

import { onSettingChange } from "../api";

const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";

export interface GroqRequest {
    /** Tried in order: the next one when Groq says the one before is at its rate limit */
    models: string[];
    messages: Array<{ role: "system" | "user" | "assistant"; content: string; }>;
    temperature: number;
    maxTokens: number;
    /** Given up on after this many ms in all, since a message can be waiting on the answer */
    timeout: number;
}

/** Groq's answer, "" when it gave none; throws when the request fails */
export async function groqChat(apiKey: string, request: GroqRequest): Promise<string> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeout);
    try {
        for (const model of request.models) {
            const res = await fetch(GROQ_URL, {
                method: "POST",
                headers: { "Content-Type": "application/json", "Authorization": `Bearer ${apiKey}` },
                body: JSON.stringify({ model, temperature: request.temperature, max_tokens: request.maxTokens, messages: request.messages }),
                signal: controller.signal,
            });
            if (res.status === 429) continue;
            if (!res.ok) throw new Error(`Groq API ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
            const data = await res.json();
            return String(data?.choices?.[0]?.message?.content ?? "").trim();
        }
        throw new Error(t("Groq rate limit. Try again in a few moments."));
    } finally {
        clearTimeout(timer);
    }
}

export const missingKey = () => showToast(t("Add a Groq API key before using this feature."), findAssetId("CircleXIcon-primary"));

/**
 * Moggcord PC asks for the key before `field` is switched on: switched on without one, from the settings or the chat
 * bar, it goes back off. Afterwards, so the chat bar button's own toast doesn't cover the reason.
 */
export function requireKey(store: { apiKey: string; [key: string]: any; }, field: string) {
    const turnOff = () => {
        if (!store[field] || store.apiKey.trim()) return;
        store[field] = false;
        missingKey();
    };
    return onSettingChange(store, key => {
        if (key === field) setTimeout(turnOff, 0);
    });
}
