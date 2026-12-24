/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { t, tx } from "@core/i18n";

import { definePlugin } from "../api";
import { addChatButton } from "../common";
import { onSend } from "../hooks";
import { chatButtonSetting, ToggleButton } from "../shared/compose";
import { groqChat, missingKey, requireKey } from "./groq";

// Moggcord PC's instructions to Groq, in the language of the text, then how much it may change
const LANGUAGE_PROMPTS: Record<string, string> = {
    fr: "Tu es un correcteur orthographique. Corrige UNIQUEMENT les fautes d'orthographe et de grammaire. Retourne le texte corrigé sans explication ni guillemets. INTERDIT: ajouter des mots, changer le sens, reformuler. Si le texte est correct, retourne-le identique.",
    en: "You are a spell-checker. Fix ONLY spelling and grammar mistakes. Return the corrected text without explanation or quotes. FORBIDDEN: adding words, changing meaning, rephrasing. If already correct, return as-is.",
    es: "Eres un corrector ortográfico. Corrige SOLO errores ortográficos y gramaticales. Devuelve el texto corregido sin explicación. PROHIBIDO: añadir palabras, cambiar el sentido.",
    de: "Du bist ein Rechtschreibprüfer. Korrigiere NUR Rechtschreib- und Grammatikfehler. Gib den korrigierten Text ohne Erklärung zurück. VERBOTEN: Wörter hinzufügen, Bedeutung ändern.",
    it: "Sei un correttore ortografico. Correggi SOLO errori ortografici e grammaticali. Restituisci il testo corretto senza spiegazioni. VIETATO: aggiungere parole, cambiare il significato.",
    pt: "Você é um corretor ortográfico. Corrija SOMENTE erros ortográficos e gramaticais. Retorne o texto corrigido sem explicação. PROIBIDO: adicionar palavras, mudar o sentido.",
};

const LEVEL_PROMPTS: Record<string, string> = {
    low: " STRICT INSTRUCTION: DO NOT FIX STYLE. ONLY fix obvious typos and basic grammar. DO NOT change the choice of words. KEEP THE TEXT AS IDENTICAL AS POSSIBLE. Return ONLY the text.",
    medium: " Fix mistakes and slightly improve clarity if necessary, but don't change the meaning.",
    high: " Fix everything and rewrite for perfect, fluid, and professional text.",
};

export const correctionPrompt = (language: string, level: string) => (LANGUAGE_PROMPTS[language] ?? LANGUAGE_PROMPTS.en) + (LEVEL_PROMPTS[level] ?? "");

const wordCount = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;

/**
 * Groq's answer when it looks like a correction of the text, as on PC: not a reply about it, not much longer or
 * shorter, and at the soft level about as many words. Otherwise the text as it was.
 */
export function acceptCorrection(text: string, corrected: string, level: string): string {
    if (!corrected || corrected === text) return text;
    const lower = corrected.toLowerCase();
    if (lower.includes("correction:") || lower.includes("text:")) return text;
    if (corrected.length > text.length * 1.5 || corrected.length < text.length * 0.4) return text;
    const words = wordCount(text);
    if (level === "low" && Math.abs(wordCount(corrected) - words) > Math.max(1, Math.floor(words * 0.15))) return text;
    return corrected.replace(/^"(.*)"$/, "$1").trim();
}

export default definePlugin({
    id: "moggcord.auto-correct",
    name: "AutoCorrect",
    description: tx("Automatically corrects spelling and grammar before sending. Requires a Groq API key."),
    icon: "LanguageIcon",
    tags: ["Chat", "Utility"],
    settings: {
        apiKey: { type: "string", sensitive: true, label: tx("API key"), description: tx("Your own key from console.groq.com; it stays on this phone"), default: "", placeholder: "gsk_…" },
        isActive: { type: "boolean", label: tx("Enable automatic correction"), default: true },
        language: {
            type: "select",
            label: tx("Correction language"),
            default: "en",
            options: [
                { label: tx("English"), value: "en" },
                { label: tx("French"), value: "fr" },
                { label: tx("Spanish"), value: "es" },
                { label: tx("German"), value: "de" },
                { label: tx("Italian"), value: "it" },
                { label: tx("Portuguese"), value: "pt" },
            ],
        },
        aggressiveness: {
            type: "select",
            label: tx("Correction level"),
            default: "low",
            options: [
                { label: tx("Soft — obvious mistakes only"), value: "low" },
                { label: tx("Normal — mistakes + style"), value: "medium" },
                { label: tx("Aggressive — full rewrite"), value: "high" },
            ],
        },
        button: { ...chatButtonSetting, default: "left" },
    },
    start({ store, cleanup, logger }) {
        let warned = false;
        // One correction at a time, so messages sent in quick succession still go out in order
        let queue: Promise<unknown> = Promise.resolve();
        cleanup(
            requireKey(store, "isActive"),
            onSend("auto-correct", (content, { editing }) => {
                // Code would be "corrected" too
                if (editing || !store.isActive || content.trim().length < 3 || content.includes("`")) return;
                const apiKey = store.apiKey.trim();
                if (!apiKey) {
                    if (!warned) missingKey();
                    warned = true;
                    return;
                }
                const level = store.aggressiveness;
                const corrected = queue.then(() => groqChat(apiKey, {
                    // The small model, as on PC, which leaves the large one's quota to AutoResponder; the large one only
                    // when the small one is at its rate limit
                    models: ["llama-3.1-8b-instant", "llama-3.3-70b-versatile"],
                    messages: [{ role: "system", content: correctionPrompt(store.language, level) }, { role: "user", content }],
                    temperature: 0,
                    maxTokens: 512,
                    timeout: 5000,
                })).then(answer => acceptCorrection(content, answer, level), e => {
                    logger.warn("Couldn't correct a message, so it was sent as written", e);
                    return content;
                });
                queue = corrected;
                return corrected;
            }, 8),
            addChatButton({
                key: "auto-correct",
                side: () => store.button as "left" | "right" | "none",
                render: () => <ToggleButton store={store} field="isActive" icon="LanguageIcon" label="AutoCorrect" on={t("{name} is on", { name: "AutoCorrect" })} off={t("{plugin} is off", { plugin: "AutoCorrect" })} />,
            }),
        );
    },
});
