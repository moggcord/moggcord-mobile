/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * Ask an AI something with /ai. Google Gemini is the default: its key is free from Google AI Studio and needs
 * no payment details. OpenAI, OpenRouter or any other OpenAI-compatible service work as well.
 */

import { t, tx } from "@core/i18n";

import { definePlugin } from "../api";
import { botMessage, command, type CommandArgs, type CommandOption, send as sendMessage } from "../hooks";
import { prompt } from "../ui/dialogs";

export const PROVIDERS: Record<string, { url: string; model: string; keyPage: string; }> = {
    gemini: { url: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-flash-latest", keyPage: "https://aistudio.google.com/apikey" },
    openai: { url: "https://api.openai.com/v1", model: "gpt-4o-mini", keyPage: "https://platform.openai.com/api-keys" },
    openrouter: { url: "https://openrouter.ai/api/v1", model: "openrouter/auto", keyPage: "https://openrouter.ai/keys" },
};

export const MAX_QUESTION = 4000;
const MAX_MESSAGE = 2000;

interface Settings {
    provider: string;
    apiKey: string;
    customUrl: string;
    model: string;
    system: string;
}

class AskError extends Error { }

/** Where the question goes and which model answers it, from the settings */
export function endpoint(store: Settings) {
    const preset = PROVIDERS[store.provider];
    const url = (preset ? preset.url : store.customUrl.trim()).replace(/\/+$/, "");
    return { url: `${url}/chat/completions`, model: store.model.trim() || preset?.model || "" };
}

/** Asks the AI and gives back its answer */
export async function ask(question: string, store: Settings): Promise<string> {
    const { url, model } = endpoint(store);
    const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${store.apiKey.trim()}` },
        body: JSON.stringify({
            ...model ? { model } : {},
            messages: [...store.system.trim() ? [{ role: "system", content: store.system.trim() }] : [], { role: "user", content: question }],
        }),
    });
    const data = await res.json().catch(() => undefined);
    if (!res.ok) {
        // Gemini wraps its error in a list
        const error = (Array.isArray(data) ? data[0] : data)?.error;
        if (res.status === 429) throw new AskError(t("The AI is getting too many questions right now. Wait a moment and ask again."));
        throw new AskError(t("The AI answered with an error: {error}", { error: error?.message ?? res.status }));
    }
    return String(data?.choices?.[0]?.message?.content ?? "").trim();
}

/** The message that goes to the chat: the question quoted, then the answer, within Discord's limit */
export function chatMessage(question: string, answer: string) {
    const quote = question.slice(0, 300).split("\n").map(line => `> ${line}`).join("\n");
    return `${quote}\n${answer}`.slice(0, MAX_MESSAGE);
}

export default definePlugin({
    id: "moggcord.ask-ai",
    name: "AskAI",
    description: tx("Ask an AI anything with /ai, with a free Google Gemini key or your own service"),
    icon: "SparklesIcon",
    tags: ["Utility", "Fun"],
    settings: {
        provider: {
            type: "select", label: tx("Service"), default: "gemini", options: [
                { label: tx("Google Gemini (free key)"), value: "gemini" },
                { label: "OpenAI", value: "openai" },
                { label: "OpenRouter", value: "openrouter" },
                { label: tx("Other (OpenAI-compatible)"), value: "custom" },
            ],
        },
        apiKey: { type: "string", label: tx("API key"), description: tx("For Gemini, get one for free at aistudio.google.com/apikey. It stays on this phone."), default: "", placeholder: "AIza… / sk-…" },
        model: { type: "string", label: tx("Model"), description: tx("Leave it empty for the service's usual model"), default: "" },
        customUrl: { type: "string", label: tx("API address"), description: tx("Only for \"Other\""), placeholder: "https://…/v1", default: "" },
        system: { type: "string", label: tx("Instructions"), description: tx("How it should answer"), default: "Answer briefly, in the language of the question. Discord markdown is supported.", multiline: true },
    },
    start({ store, cleanup }) {
        const respond = async (text: string, toChat: boolean, channelId: string) => {
            botMessage(channelId, t("Thinking…"));
            let answer: string;
            try {
                answer = await ask(text, store);
            } catch (e) {
                if (e instanceof AskError) return botMessage(channelId, e.message);
                return botMessage(channelId, t("Couldn't reach the AI. Check your connection and try again."));
            }
            if (!answer) return botMessage(channelId, t("The AI gave no answer. Try asking differently."));
            if (toChat) sendMessage(channelId, chatMessage(text, answer));
            else botMessage(channelId, answer.slice(0, MAX_MESSAGE));
        };
        const run = async ({ question, send }: CommandArgs, ctx: { channel: { id: string; }; }) => {
            const text = String(question ?? "").trim();
            const channelId = ctx.channel.id;
            if (!text) return;
            if (text.length > MAX_QUESTION) return botMessage(channelId, t("That question is too long. Keep it under {count} characters.", { count: MAX_QUESTION }));
            if (store.provider === "custom" && !/^https?:\/\//.test(store.customUrl.trim())) return botMessage(channelId, t("Add the service's API address in AskAI's settings first."));
            if (store.apiKey.trim()) return respond(text, Boolean(send), channelId);
            // No key yet: asked for right here, so it can't end up in another plugin's settings, then the question is answered
            const page = PROVIDERS[store.provider]?.keyPage ?? PROVIDERS.gemini.keyPage;
            prompt({
                title: t("Paste your API key"),
                description: t("AskAI needs a key once; it's saved in AskAI's settings and stays on this phone. A Gemini key is free: {link}", { link: page }),
                placeholder: "AIza… / sk-…",
                confirm: t("Save and ask"),
                onSubmit(key) {
                    store.apiKey = key.trim();
                    void respond(text, Boolean(send), channelId);
                },
            });
        };
        const options: CommandOption[] = [
            { name: "question", description: tx("Your question"), required: true },
            { name: "send", description: tx("Send the question and answer to the chat instead of only showing them to you"), type: "boolean" },
        ];
        cleanup(
            command({ name: "ai", description: tx("Ask an AI something"), options, run }),
        );
    },
});
