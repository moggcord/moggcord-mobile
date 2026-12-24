/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Moggcord PC's TriviaAI: sends a message, and as many before it as the user asks for, to an OpenAI-compatible chat
 * API with the user's own key, and answers with what it says. PC asks from the message's right-click menu and hover
 * bar; here from its long-press sheet. Only when the user asks: nothing is sent on its own.
 */

import { t, tx } from "@core/i18n";
import { findAssetId } from "@lib/api/assets";
import { showToast } from "@lib/ui/toasts";

import { definePlugin } from "../api";
import { currentUserId } from "../common";
import { addMessageAction, botMessage, getUser, insertText, loadedMessages, send } from "../hooks";

type TextPart = { type: "text"; text: string; };
type ImagePart = { type: "image_url"; image_url: { url: string; }; };
export type ContentPayload = string | (TextPart | ImagePart)[];
export interface ApiMessage { role: "user" | "assistant"; content: ContentPayload; }

export interface TriviaSettings {
    apiKey: string;
    model: string;
    systemPrompt: string;
    maxTokens: number;
    endpoint: string;
    context: number;
    passMessageAuthorName: boolean;
    treatSelfAsAssistant: boolean;
    mode: string;
    supportImages: boolean;
}

const failure = (message: string) => void showToast(message, findAssetId("CircleXIcon-primary"));

const isImage = (attachment: any) => typeof attachment?.content_type === "string" && attachment.content_type.startsWith("image/");

/** Whether there is anything in the message to ask about, as PC decides */
export const canAnswer = (message: any, supportImages: boolean) =>
    !!String(message?.content ?? "").trim() || !!message?.embeds?.length || supportImages && (message?.attachments ?? []).some(isImage);

/** The message's text, its embeds' text and, when asked, its pictures, as PC sends them */
export function parseMessageContent(message: any, supportImages: boolean): ContentPayload | null {
    const textParts: string[] = [];
    if (message.content?.trim()) textParts.push(message.content);

    for (const embed of message.embeds ?? []) {
        const parts = [
            embed.provider?.name ? `> ${embed.provider.name}` : null,
            embed.author?.name ? `**${embed.author.name}**` : null,
            embed.rawTitle ?? embed.title ? `## ${embed.rawTitle ?? embed.title}` : null,
            embed.rawDescription ?? embed.description ?? null,
            ...(embed.fields ?? []).map((f: any) => {
                const name = f.rawName ?? f.name, value = f.rawValue ?? f.value;
                return name && value ? `**${name}**: ${value}` : null;
            }),
            embed.footer?.text ? `_${embed.footer.text}_` : null,
        ].filter(Boolean);
        if (parts.length) textParts.push(parts.join("\n"));
    }

    const combinedText = textParts.join("\n\n");
    if (!supportImages) return combinedText || null;

    const imageUrls = new Set<string>();
    for (const attachment of message.attachments ?? []) {
        if (isImage(attachment)) imageUrls.add(attachment.proxy_url ?? attachment.url);
    }
    for (const embed of message.embeds ?? []) {
        for (const url of [
            embed.image?.proxyURL ?? embed.image?.proxy_url ?? embed.image?.url,
            embed.thumbnail?.proxyURL ?? embed.thumbnail?.proxy_url ?? embed.thumbnail?.url,
            ...(embed.images ?? []).map((image: any) => image.proxyURL ?? image.url),
        ]) if (url) imageUrls.add(url);
    }
    if (!imageUrls.size) return combinedText || null;

    const payload: (TextPart | ImagePart)[] = [];
    if (combinedText) payload.push({ type: "text", text: combinedText });
    for (const url of imageUrls) payload.push({ type: "image_url", image_url: { url } });
    return payload;
}

/** The messages to send: up to `context` before this one, then this one */
export function getPayload(message: any, settings: TriviaSettings, me = currentUserId()): ApiMessage[] | null {
    const all = loadedMessages(message.channel_id);
    const index = all.findIndex(m => m.id === message.id);
    const count = Math.max(0, Math.floor(settings.context));
    const previous = index > 0 && count > 0 ? all.slice(Math.max(0, index - count), index) : [];

    const payload: ApiMessage[] = [];
    for (const msg of [...previous, message]) {
        const parsed = parseMessageContent(msg, settings.supportImages);
        if (!parsed) continue;
        const isOwn = msg.author?.id === me;
        const role = isOwn && msg.id !== message.id && settings.treatSelfAsAssistant ? "assistant" : "user";
        let content = parsed;
        if (!isOwn && settings.passMessageAuthorName) {
            const prefix = `${msg.author?.username ?? "Unknown"}: `;
            if (typeof parsed === "string") content = prefix + parsed;
            else {
                const parts = [...parsed];
                const first = parts.findIndex(p => p.type === "text");
                if (first !== -1) parts[first] = { type: "text", text: prefix + (parts[first] as TextPart).text };
                else parts.unshift({ type: "text", text: prefix });
                content = parts;
            }
        }
        payload.push({ role, content });
    }
    return payload.length ? payload : null;
}

export function systemPrompt(template: string, username = "Unknown User", now = new Date()) {
    return template.replace(/{current_user}/g, username).replace(/{current_time}/g, now.toString());
}

/** Whether there's a key, a model and a web address to ask */
export const isComplete = (settings: TriviaSettings) =>
    !!settings.apiKey.trim() && !!settings.model.trim() && /^https?:\/\/\S+$/i.test(settings.endpoint.trim());

/** The model's answer, or "" after telling the user what went wrong */
export async function getResponse(payload: ApiMessage[], settings: TriviaSettings, username?: string): Promise<string> {
    if (!isComplete(settings)) {
        failure(t("TriviaAI: API settings are incomplete."));
        return "";
    }
    try {
        const res = await fetch(settings.endpoint.trim(), {
            method: "POST",
            headers: { "Content-Type": "application/json", "Authorization": `Bearer ${settings.apiKey.trim()}` },
            body: JSON.stringify({
                model: settings.model.trim(),
                messages: [{ role: "system", content: systemPrompt(settings.systemPrompt, username) }, ...payload],
                max_tokens: settings.maxTokens,
            }),
        });
        const rawBody = await res.text();
        let data: any = {};
        try {
            data = JSON.parse(rawBody);
        } catch { }
        if (!res.ok || data?.error) {
            failure(String(data?.error?.message ?? (rawBody || `Status ${res.status}`)).slice(0, 200));
            return "";
        }
        const answer = data?.choices?.[0]?.message?.content;
        return typeof answer === "string" && answer.trim() ? answer : "";
    } catch {
        failure(t("Error getting response from AI model"));
        return "";
    }
}

/** Sends, writes or shows the answer, as the mode says */
export function handleResponse(message: any, response: string, mode: string) {
    if (!response) return;
    switch (mode) {
        case "autoreply":
            send(message.channel_id, response, { messageReference: { channel_id: message.channel_id, message_id: message.id } });
            break;
        case "bot":
            botMessage(message.channel_id, response);
            break;
        default:
            // The chat box isn't open when the message was long-pressed somewhere else: Clyde says it instead
            if (!insertText(message.channel_id, response)) botMessage(message.channel_id, response);
    }
}

export default definePlugin({
    id: "moggcord.trivia-ai",
    name: "TriviaAI",
    description: tx("A plugin that helps you answer trivia questions using AI."),
    icon: "SparklesIcon",
    tags: ["Appearance", "Customisation", "Fun"],
    settings: {
        apiKey: { type: "string", sensitive: true, label: tx("API key"), description: tx("API Key."), default: "", placeholder: "Enter API Key here for your AI endpoint." },
        model: { type: "string", label: tx("Model"), description: tx("AI Model to use."), default: "google/gemini-3-flash-preview", placeholder: "e.g. google/gemini-3-flash-preview, inception/mercury, openai/gpt-5.2-chat, etc." },
        systemPrompt: {
            type: "string",
            label: tx("System prompt"),
            description: tx("System Prompt for the AI. Placeholders: {current_user}, {current_time}"),
            default: "You are a helpful assistant who answers questions for the user in a concise and short way while using the least amount of words and punctuation.\nCurrent user: {current_user}\nCurrent time: {current_time}",
            placeholder: "Enter system prompt.",
            multiline: true,
        },
        maxTokens: { type: "number", label: tx("Max tokens"), description: tx("Maximum number of tokens in the response."), default: 500, min: 1, max: 32000 },
        endpoint: { type: "string", sensitive: true, label: tx("Endpoint"), description: tx("OpenAI Compatible AI Endpoint."), default: "https://openrouter.ai/api/v1/chat/completions", placeholder: "Enter your OpenAI compatible AI endpoint here." },
        context: { type: "number", label: tx("Context"), description: tx("Number of previous messages to include as context."), default: 0, min: 0, max: 50 },
        passMessageAuthorName: {
            type: "boolean",
            label: tx("Author names"),
            description: tx("Prepend the author's name to the message content when passing it to the AI. This can help the AI distinguish between different users in a conversation."),
            default: true,
        },
        treatSelfAsAssistant: {
            type: "boolean",
            label: tx("Your messages as the AI's"),
            description: tx("When enabled, your own messages will be treated as assistant messages in the context. This causes some models to start generating fanfic."),
            default: false,
        },
        mode: {
            type: "select",
            label: tx("Answer"),
            description: tx("How should answers be handled?"),
            default: "chatbar",
            options: [
                { label: tx("Auto Reply"), value: "autoreply" },
                { label: tx("Replace Chatbar Text"), value: "chatbar" },
                { label: tx("Clyde"), value: "bot" },
            ],
        },
        supportImages: { type: "boolean", label: tx("Images"), description: tx("Pass images to the AI for context (if any). This is not supported by all models."), default: true },
    },
    start({ store, cleanup }) {
        cleanup(addMessageAction({
            key: "trivia-ai",
            icon: "SparklesIcon",
            label: () => t("Answer With AI"),
            visible: message => canAnswer(message, store.supportImages),
            onPress: async message => {
                const settings = store as unknown as TriviaSettings;
                const payload = getPayload(message, settings);
                if (!payload) return;
                if (isComplete(settings)) showToast(t("Asking the AI…"), findAssetId("SparklesIcon"));
                const me = currentUserId();
                const answer = await getResponse(payload, settings, (me && getUser(me)?.username) || undefined);
                handleResponse(message, answer, settings.mode);
            },
        }));
    },
});
