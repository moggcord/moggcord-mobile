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
import { pick } from "../shared/text";

type Tone = "happy" | "sad" | "angry" | "confused" | "loving" | "smug" | "excited" | "sleepy" | "crying" | "default";

const KAOMOJIS: Record<Tone, string[]> = {
    happy: ["ヽ(´▽`)/", "<(￣︶￣)>", "o(≧▽≦)o", "(─‿‿─)♡", "(*≧ω≦*)"],
    sad: ["ಥ_ಥ", "(´・ω・`)", "(╥_╥)", "｡ﾟ･ (>﹏<) ･ﾟ｡", "(ノ_<。)"],
    angry: ["ヽ(｀Д´)ﾉ", "ヽ(ｏ`皿′ｏ)ﾉ", "(╬ Ò﹏Ó)", "┌∩┐(◣_◢)┌∩┐", "┻━┻ ︵ヽ(`Д´)ﾉ︵ ┻━┻"],
    confused: ["(•ิ_•ิ)?", "(◎_◎;)", "(－ω－)", "(・_・ヂ", "(?_?)"],
    loving: ["(⁄ ⁄>⁄ ▽ ⁄<⁄ ⁄)", "ღゝ◡╹)ノ♡", "♥‿♥", "(´∀`)♡", "(◕‿◕)♡"],
    smug: ["ಠ_ಠ", "(￣ー￣)", "(~_~)", "(↼_↼)", "¬_¬"],
    excited: ["(ﾉ◕ヮ◕)ﾉ*:･ﾟ✧", "✌(◕‿-)✌", "(≧◡≦)", "o(*≧▽≦)o", "ヾ(^▽^*)"],
    sleepy: ["(ᴗ_ᴗ)", "(－ω－) zzZ", "(。-ω-)zzz", "(-.-)Zzz...", "(˘ω˘)"],
    crying: ["(ಥ﹏ಥ)", "o(╥﹏╥)o", "(;_;)", "(ノ_<。)", "(T_T)"],
    default: ["(◕‿◕)", "( ˘ᴗ˘ )", "(｡•̀ᴗ-)✧", "(*ᴗ͈ˬᴗ͈)", "( ˘◡˘ )"],
};

const EMOJIS: Record<Tone, string[]> = {
    happy: ["😊", "😄", "🥰", "✨", "💕"],
    sad: ["😢", "💔", "😞", "🥺", "💧"],
    angry: ["😠", "😤", "💢", "🔥", "😡"],
    confused: ["😕", "🤔", "😵‍💫", "❓", "😬"],
    loving: ["🥰", "💕", "😍", "❤️", "💖"],
    smug: ["😏", "😌", "😎", "😼", "💅"],
    excited: ["🎉", "🤩", "🙌", "💯", "🔥"],
    sleepy: ["😴", "💤", "😪", "🥱", "😇"],
    crying: ["😭", "😿", "💔", "🥺", "😩"],
    default: ["✨", "👍", "❤️", "😊", "💫"],
};

// PC's list, without "were" (a word of its own, which it turned into "we're") and with "gonna" written out like the others
const FIXES: Record<string, string> = {
    teh: "the", thier: "their", recieve: "receive", occured: "occurred", seperate: "separate", definately: "definitely",
    accomodate: "accommodate", occurence: "occurrence", untill: "until", becuase: "because", writting: "writing",
    truely: "truly", happend: "happened", wierd: "weird", thats: "that's", dont: "don't", cant: "can't", wont: "won't",
    im: "I'm", ive: "I've", youre: "you're", theyre: "they're", shouldve: "should've", couldve: "could've",
    wouldve: "would've", doesnt: "doesn't", isnt: "isn't", wasnt: "wasn't", hasnt: "hasn't", havent: "haven't",
    hadnt: "hadn't", wouldnt: "wouldn't", couldnt: "couldn't", shouldnt: "shouldn't", didnt: "didn't", arent: "aren't",
    aint: "ain't", gonna: "going to", wanna: "want to", gotta: "got to", kinda: "kind of", sorta: "sort of",
    outta: "out of", lemme: "let me", gimme: "give me",
};

const FIXES_RE = new RegExp(`\\b(${Object.keys(FIXES).join("|")})\\b`, "gi");

// The first tone whose words the message has, in PC's order
const TONES: Array<[Tone, RegExp]> = [
    ["happy", /\b(happy|glad|excited|love|amazing|awesome|great|wonderful|fantastic|joy|yay|woohoo)\b/i],
    ["sad", /\b(sad|cry|tears|miss|lonely|unhappy|upset|depressed|unfortunately|sorry)\b/i],
    ["angry", /\b(angry|mad|furious|hate|annoying|stupid|idiot|worst|rage)\b/i],
    ["confused", /\b(confused|confusing|what|why|how|question|don't understand)\b/i],
    ["loving", /\b(love|love you|love you so much|crush|heart|valentine|babe)\b/i],
    ["smug", /\b(satisfy|proud|nice|perfect|better|well|obviously|of course)\b/i],
    ["excited", /\b(excited|wow|omg|holy|amazing|incredible|can't wait|soon)\b/i],
    ["sleepy", /\b(tired|sleepy|exhausted|sleep|bed|goodnight|night|zzz)\b/i],
    ["crying", /\b(cry|crying|sob|tears|sobs)\b/i],
];

export const detectTone = (content: string): Tone => TONES.find(([, words]) => words.test(content))?.[0] ?? "default";

/** Common misspellings fixed, a capital letter to start each sentence and a full stop at the end */
export function autocorrect(content: string): string {
    let text = content.replace(FIXES_RE, word => FIXES[word.toLowerCase()]);
    if (/^[a-z]/i.test(text)) text = text[0].toUpperCase() + text.slice(1);
    if (text && !/[.!?]$/.test(text.trim())) text = `${text.trim()}.`;
    return text.replace(/([.!?])\s+([a-z])/g, (_, mark, letter) => `${mark} ${letter.toUpperCase()}`);
}

/** The message as the settings have it written; code blocks are left alone, as on PC */
export function enhance(content: string, options: { autocorrect: boolean; kaomoji: boolean; emoji: boolean; }): string | undefined {
    if (content.includes("```")) return;
    let text = content.trim();
    if (!text) return;
    const tone = detectTone(text);
    if (options.autocorrect) text = autocorrect(text);
    if (options.kaomoji) text += ` ${pick(KAOMOJIS[tone])}`;
    if (options.emoji) text += ` ${pick(EMOJIS[tone])}`;
    return text;
}

export default definePlugin({
    id: "moggcord.chatgpt-writing",
    name: "ChatGPTWriting",
    description: tx("Enhance your messages with kaomoji, emoji, and autocorrect"),
    icon: "ReactionIcon",
    tags: ["Chat", "Utility"],
    settings: {
        isEnabled: { type: "boolean", label: tx("Enable ChatGPT Writing plugin"), default: false },
        useKaomoji: { type: "boolean", label: tx("Add a kaomoji at the end of your messages"), default: false },
        useEmoji: { type: "boolean", label: tx("Add an emoji at the end of your messages (matching message tone)"), default: false },
        autocorrect: { type: "boolean", label: tx("Automatically fix grammar and punctuation"), default: false },
        button: { ...chatButtonSetting, default: "left" },
    },
    start({ store, cleanup }) {
        cleanup(
            // After Ingtoninator, which would otherwise pick a letter of the kaomoji
            onSend("chatgpt-writing", (content, { editing }) => {
                if (editing || !store.isEnabled) return;
                return enhance(content, { autocorrect: store.autocorrect, kaomoji: store.useKaomoji, emoji: store.useEmoji });
            }, 19),
            addChatButton({
                key: "chatgpt-writing",
                side: () => store.button as "left" | "right" | "none",
                render: () => <ToggleButton store={store} field="isEnabled" icon="ReactionIcon" label="ChatGPTWriting" on={t("{name} is on", { name: "ChatGPTWriting" })} off={t("{plugin} is off", { plugin: "ChatGPTWriting" })} />,
            }),
        );
    },
});
