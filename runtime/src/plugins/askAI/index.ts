/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * Ask an AI something with /ai. It answers right away through Moggcord's free Groq key, which release builds get from
 * an Actions secret so it isn't in the source; everyone shares its daily limit. With a key of your own (Groq and Gemini
 * give them for free; OpenAI, OpenRouter or any OpenAI-compatible service work too) you have your own limit.
 */

import { t, tx } from "@core/i18n";

import { definePlugin } from "../api";
import { botMessage, command, type CommandArgs, type CommandOption, send as sendMessage } from "../hooks";
import { prompt } from "../ui/dialogs";

export const PROVIDERS: Record<string, { url: string; model: string; keyPage: string; }> = {
    gemini: { url: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-flash-latest", keyPage: "https://aistudio.google.com/apikey" },
    groq: { url: "https://api.groq.com/openai/v1", model: "openai/gpt-oss-120b", keyPage: "https://console.groq.com/keys" },
    openai: { url: "https://api.openai.com/v1", model: "gpt-4o-mini", keyPage: "https://platform.openai.com/api-keys" },
    openrouter: { url: "https://openrouter.ai/api/v1", model: "openrouter/auto", keyPage: "https://openrouter.ai/keys" },
};

const FREE_KEY = typeof __GROQ_KEY__ === "string" ? __GROQ_KEY__ : "";
// Each model has its own daily limit on Groq's free plan; when one runs out the next answers
export const FREE_MODELS = ["openai/gpt-oss-120b", "qwen/qwen3.8-27b", "openai/gpt-oss-20b"];
const resting = new Map<string, number>();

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

/** Whether /ai answers without a key of your own */
export const hasFreeAI = () => Boolean(FREE_KEY);

/** Where the question goes and which model answers it, from the settings */
export function endpoint(store: Settings) {
    const preset = PROVIDERS[store.provider];
    const url = (preset ? preset.url : store.customUrl.trim()).replace(/\/+$/, "");
    return { url: `${url}/chat/completions`, model: store.model.trim() || preset?.model || "" };
}

const messages = (question: string, system: string) =>
    [...system.trim() ? [{ role: "system", content: system.trim() }] : [], { role: "user", content: question }];

async function post(url: string, key: string, body: object) {
    const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${key}` },
        body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => undefined);
    // Gemini wraps its error in a list
    const error = (Array.isArray(data) ? data[0] : data)?.error;
    return { res, data, error: error?.message ?? res.status };
}

/** Asks Moggcord's free AI, moving on to the next model while one has used up its limit */
export async function askFree(question: string, system: string, now = Date.now()): Promise<string> {
    for (const model of FREE_MODELS) {
        if ((resting.get(model) ?? 0) > now) continue;
        const { res, data } = await post(`${PROVIDERS.groq.url}/chat/completions`, FREE_KEY, {
            model,
            // Thinks a little: answers come faster and use less of the shared limit
            ...model.startsWith("openai/gpt-oss") ? { reasoning_effort: "low" } : {},
            max_completion_tokens: 1500,
            messages: messages(question, system),
        });
        if (res.ok) return String(data?.choices?.[0]?.message?.content ?? "").trim();
        // Out of answers for now: Groq says when there are more; a model it no longer has is left for the day
        const wait = Number(res.headers?.get?.("retry-after"));
        resting.set(model, now + (res.status === 429 ? (wait > 0 ? wait * 1000 : 60_000) : 24 * 60 * 60_000));
    }
    throw new AskError(t("Moggcord's free AI has no answers left right now. Try again later, or add your own free key in AskAI's settings: {link}", { link: PROVIDERS.groq.keyPage }));
}

/** Asks the service of your own key and gives back its answer */
export async function ask(question: string, store: Settings): Promise<string> {
    const { url, model } = endpoint(store);
    const { res, data, error } = await post(url, store.apiKey.trim(), { ...model ? { model } : {}, messages: messages(question, store.system) });
    if (!res.ok) {
        if (res.status === 429) throw new AskError(t("The AI is getting too many questions right now. Wait a moment and ask again."));
        throw new AskError(t("The AI answered with an error: {error}", { error }));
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
    description: tx("Ask an AI anything with /ai. It answers right away for free; questions are sent to Groq, or to the service of your own key"),
    icon: "SparklesIcon",
    tags: ["Utility", "Fun"],
    settings: {
        provider: {
            type: "select", label: tx("Service"), description: tx("Only used with your own API key"), default: "gemini", options: [
                { label: tx("Google Gemini (free key)"), value: "gemini" },
                { label: tx("Groq (free key)"), value: "groq" },
                { label: "OpenAI", value: "openai" },
                { label: "OpenRouter", value: "openrouter" },
                { label: tx("Other (OpenAI-compatible)"), value: "custom" },
            ],
        },
        apiKey: { type: "string", sensitive: true, label: tx("API key"), description: tx("Optional. Without one, Moggcord's free AI answers, and everyone shares its daily limit. Your own key has its own limit; Groq and Gemini give them for free. It stays on this phone."), default: "", placeholder: "gsk_… / AIza… / sk-…" },
        model: { type: "string", label: tx("Model"), description: tx("Leave it empty for the service's usual model"), default: "" },
        customUrl: { type: "string", sensitive: true, label: tx("API address"), description: tx("Only for \"Other\""), placeholder: "https://…/v1", default: "" },
        system: { type: "string", label: tx("Instructions"), description: tx("How it should answer"), default: "Answer briefly, in the language of the question. Discord markdown is supported.", multiline: true },
    },
    start({ store, cleanup }) {
        const respond = async (text: string, toChat: boolean, channelId: string) => {
            botMessage(channelId, t("Thinking…"));
            let answer: string;
            try {
                answer = store.apiKey.trim() ? await ask(text, store) : await askFree(text, store.system);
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
            if (store.apiKey.trim() && store.provider === "custom" && !/^https?:\/\//.test(store.customUrl.trim())) {
                return botMessage(channelId, t("Add the service's API address in AskAI's settings first."));
            }
            if (store.apiKey.trim() || hasFreeAI()) return respond(text, Boolean(send), channelId);
            // A build without the free key: the key is asked for right here, then the question is answered
            const page = PROVIDERS[store.provider]?.keyPage ?? PROVIDERS.gemini.keyPage;
            prompt({
                title: t("Paste your API key"),
                description: t("AskAI needs a key once; it's saved in AskAI's settings and stays on this phone. A Gemini key is free: {link}", { link: page }),
                placeholder: "gsk_… / AIza… / sk-…",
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
