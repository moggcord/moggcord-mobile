/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { t, tx } from "@core/i18n";

import { definePlugin } from "../api";
import { groqChat, missingKey, requireKey } from "../autoCorrect/groq";
import { isDirectMessage, replyGuard } from "../autoReply/guard";
import { addChatButton, currentUserId, dispatchSoon, subscribe } from "../common";
import { loadedMessages } from "../hooks";
import { chatButtonSetting, splitList, ToggleButton } from "../shared/compose";
import { ids } from "../shared/filters";

/** The automatic replies a chat gets until you write there yourself again, so two auto-repliers can't talk forever */
const MAX_IN_A_ROW = 10;

interface Profile {
    personalInfo: string;
    writingStyle: string;
    customInstructions: string;
    blacklistedWords: string;
}

/** Moggcord PC's instructions, plus the writing style, which PC has a setting for but leaves out of them */
export const prompt = (profile: Profile, history: string, latest: string) => `You are the user (ME). Reply to the friend's latest message.

MY PERSONAL INFO:
${profile.personalInfo}

MY WRITING STYLE:
${profile.writingStyle}

MY INSTRUCTIONS:
${profile.customInstructions}

BLACKLIST:
${profile.blacklistedWords}

HISTORY:
${history}

LATEST MESSAGE: "${latest}"

BEHAVIOR RULES (CRUCIAL):
1. SHORT REPLIES: Keep replies concise (one or two sentences max). Do not write long paragraphs.
2. DISCREET PERSONAL INFO: Only use my personal info when relevant. Do not force it into every message.
3. NATURAL WRITTEN STYLE: In text, do not say "uh" or "wait" while calculating. Give the result or continue the sentence. Remove oral hesitation.
4. HUMAN TONE: Speak like a friend on Discord. Light texting style is allowed if it fits my style.

MISSION:
Reply naturally. RETURN ONLY THE TEXT OF YOUR REPLY.`;

/** A chat that gets a reply: the friend's messages it answers, and whether it's being written already */
interface Chat {
    waiting: Map<string, string>;
    writing: boolean;
    /** Set when you answered yourself, so the reply that was coming isn't sent */
    dropped: boolean;
    cancel?: () => void;
}

export default definePlugin({
    id: "moggcord.auto-responder",
    name: "AutoResponder",
    description: tx("Automatically reply to DMs using AI to match your writing style."),
    icon: "ChatIcon",
    tags: ["Chat", "Utility"],
    settings: {
        apiKey: { type: "string", sensitive: true, label: tx("API key"), description: tx("Your own key from console.groq.com; it stays on this phone"), default: "", placeholder: "gsk_…" },
        isActive: { type: "boolean", label: tx("Active"), description: tx("AutoResponder functional status"), default: false },
        personalInfo: { type: "string", sensitive: true, label: tx("Personal Information (Name, Age, Location, etc.)"), default: "", multiline: true },
        writingStyle: { type: "string", label: tx("Your Writing Style (e.g. casual, no caps, use 'ptn', etc.)"), default: "", multiline: true },
        customInstructions: { type: "string", label: tx("Custom Instructions (What to say or NOT to say)"), default: "", multiline: true },
        blacklistedWords: { type: "string", label: tx("Blacklisted Words or Topics (comma separated)"), default: "" },
        blacklistedUsers: { type: "string", label: tx("Ignored users"), description: tx("Blacklisted User IDs (comma separated) — AutoResponder will not reply to these users."), default: "" },
        delayMin: { type: "number", label: tx("Minimum Delay (seconds)"), default: 5, min: 0, max: 300 },
        delayMax: { type: "number", label: tx("Maximum Delay (seconds)"), default: 12, min: 0, max: 300 },
        cooldown: { type: "number", label: tx("Cooldown between replies to the same user (seconds)"), default: 10, min: 10, max: 86400 },
        button: { ...chatButtonSetting, default: "left" },
    },
    start({ store, cleanup, logger }) {
        const guard = replyGuard(MAX_IN_A_ROW);
        const chats = new Map<string, Chat>();
        let warned = false;

        async function reply(channelId: string, userId: string, latest: string[], chat: Chat) {
            const apiKey = store.apiKey.trim();
            if (!apiKey) {
                if (!warned) missingKey();
                warned = true;
                return;
            }
            const me = currentUserId();
            const history = loadedMessages(channelId).slice(-15).filter(m => m.content)
                .map(m => `${m.author?.id === me ? "ME" : "FRIEND"}: ${m.content}`).join("\n");
            const text = await groqChat(apiKey, {
                models: ["llama-3.3-70b-versatile", "llama-3.1-8b-instant"],
                messages: [
                    { role: "system", content: "You are a fully customizable AutoResponder for Discord." },
                    { role: "user", content: prompt(store, history, latest.join("\n")) },
                ],
                temperature: 0.7,
                maxTokens: 500,
                timeout: 20000,
            });
            const lower = text.toLowerCase();
            if (!text || chat.dropped || splitList(store.blacklistedWords).some(word => lower.includes(word))) return;
            // Seen typing for a while first, a little longer for a long reply, as on PC
            dispatchSoon({ type: "TYPING_START_LOCAL", channelId });
            const min = store.delayMin, max = Math.max(store.delayMax, min);
            const seconds = Math.floor(min + Math.random() * (max - min + 1)) + (text.length > 100 ? 2 : 0);
            await new Promise<void>(resolve => guard.later(seconds * 1000, resolve));
            if (!chat.dropped) await guard.send(channelId, userId, { content: text });
        }

        // A chat that was dropped may have a new one by now, which stays
        const forget = (channelId: string, chat: Chat) => {
            if (chats.get(channelId) === chat) chats.delete(channelId);
        };

        /** Replies to what the friend wrote since the last reply, once the cooldown is over */
        function schedule(channelId: string, userId: string, chat: Chat) {
            chat.cancel = guard.later(guard.cooldownLeft(userId, store.cooldown * 1000), async () => {
                chat.cancel = undefined;
                if (chat.dropped || guard.exhausted(channelId)) {
                    forget(channelId, chat);
                    return;
                }
                const latest = [...chat.waiting.values()];
                chat.waiting.clear();
                chat.writing = true;
                try {
                    await reply(channelId, userId, latest, chat);
                } catch (e) {
                    logger.warn("Couldn't write an automatic reply", e);
                }
                chat.writing = false;
                // What the friend wrote while this reply was being written gets its own
                if (chat.waiting.size && !chat.dropped) schedule(channelId, userId, chat);
                else forget(channelId, chat);
            });
        }

        cleanup(
            requireKey(store, "isActive"),
            guard.stop,
            subscribe("MESSAGE_CREATE", ({ message, optimistic }) => {
                // You answered yourself: the reply that was coming isn't needed any more
                if (guard.seen(message)) {
                    const chat = chats.get(message.channel_id);
                    if (chat) {
                        chat.dropped = true;
                        chat.cancel?.();
                        forget(message.channel_id, chat);
                    }
                    return;
                }
                if (optimistic || !store.isActive || !isDirectMessage(message) || !message.content?.trim() || !guard.firstTime(message)) return;
                const userId: string = message.author.id, channelId: string = message.channel_id;
                if (ids(store.blacklistedUsers).has(userId) || guard.exhausted(channelId)) return;
                let chat = chats.get(channelId);
                if (!chat) chats.set(channelId, chat = { waiting: new Map(), writing: false, dropped: false });
                chat.waiting.set(message.id, message.content);
                if (!chat.writing && !chat.cancel) schedule(channelId, userId, chat);
            }),
            addChatButton({
                key: "auto-responder",
                side: () => store.button as "left" | "right" | "none",
                render: () => <ToggleButton store={store} field="isActive" icon="ChatIcon" label="AutoResponder" on={t("{name} is on", { name: "AutoResponder" })} off={t("{plugin} is off", { plugin: "AutoResponder" })} />,
            }),
        );
    },
});
