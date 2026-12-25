/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * Configs in the chat, each with a button to use it where its file or JSON would be. Discord's chat draws the buttons a
 * message comes with, so it's given a copy of the message that has one. The message itself stays as Discord keeps it:
 * copying, replying and long-pressing work as ever, and nothing about the button goes to Discord.
 */

import { t } from "@core/i18n";
import { after, instead } from "@lib/api/patcher";
import { findByName, findByProps } from "@metro";
import { redrawChannel } from "@plugins/hooks";
import { manifest } from "@plugins/manifest";
import { copyRecord, recordWith } from "@plugins/shared/records";
import { describeConfig, fullId, isConfigFile, parseShare, type ParsedShare, PC_HINT, POST_HINT, replaceConfigText, tellingNames } from "@plugins/shared/shareFormat";

/** Discord's kinds of components, and its blurple button */
const ACTION_ROW = 1;
const BUTTON = 2;
const PRIMARY = 1;

export interface ConfigFile {
    filename: string;
    url: string;
    size: number;
}

/** Where a message has its config: in its text, as they all were up to Moggcord Mobile 0.6.1, or in a file */
export function configIn(message: any): { share: ParsedShare; } | { file: ConfigFile; } | null {
    const share = parseShare(message?.content);
    if (share?.kind === "config") return { share };
    const file = Array.isArray(message?.attachments) ? message.attachments.find((file: any) => isConfigFile(file?.filename)) : undefined;
    return file ? { file } : null;
}

/** What the chat shows of a message with a config, next to the button */
function shownParts(message: any): Record<string, unknown> | null {
    const config = configIn(message);
    if (!config) return null;
    if ("share" in config) {
        const { title, payload } = config.share;
        if (payload.app !== "mobile" || !Array.isArray(payload.on)) return null;
        // Configs from before 0.6.2 don't say which of their settings were changed
        const own = payload.moggcord && payload.settings && typeof payload.settings === "object" ? Object.keys(payload.settings).map(fullId) : [];
        const plugins = [...new Set(payload.on.map(id => fullId(String(id))))].flatMap(id => manifest.find(plugin => plugin.id === id) ?? []);
        return { content: replaceConfigText(message.content, describeConfig(title, tellingNames(plugins, id => own.includes(id)), own.length)) };
    }
    const content = typeof message.content === "string" ? message.content : "";
    // A PC's post stays as it is: it says where its config can be used, and a button here couldn't use it
    if (content.includes(PC_HINT)) return null;
    // Someone's own words with a config's file: both stay
    if (!content.includes(POST_HINT)) return {};
    return { content: content.replace(POST_HINT, "").trim(), attachments: message.attachments.filter((file: any) => file !== config.file) };
}

/** Shows the button from now on; `use` gets the message whose button was tapped */
export function startConfigCards(use: (message: any) => void) {
    const RowManager = findByName("RowManager");
    const createMessageRecord = findByProps("createMessageRecord")?.createMessageRecord;
    const events = findByProps("getNativeSyntheticEventData");
    if (typeof RowManager?.prototype?.generate !== "function" || typeof createMessageRecord !== "function"
        || typeof events?.getNativeSyntheticEventData !== "function") throw new Error("Discord's chat wasn't found");

    const cards = new WeakMap<object, { label: string; card: any; }>();
    const cardOf = (message: any) => {
        // A bot's message with buttons of its own keeps those
        const parts = message && !message.components?.length ? shownParts(message) : null;
        if (!parts) return null;
        const label = t("Use this config");
        const hit = cards.get(message);
        if (hit?.label === label) return hit.card;
        const { components } = recordWith(createMessageRecord, message, {
            components: [{ type: ACTION_ROW, components: [{ type: BUTTON, style: PRIMARY, label, custom_id: "moggcord-use-config" }] }],
        });
        const card = copyRecord(message, { ...parts, components });
        cards.set(message, { label, card });
        return card;
    };

    /** The messages whose button is in the chat, by ID */
    const shown = new Map<string, any>();
    instead("generate", RowManager.prototype, function (this: any, args: any[], original: Function) {
        const message = args[0]?.message;
        let card = null;
        try {
            card = cardOf(message);
        } catch (e) {
            console.error("[Moggcord] Couldn't add a config's button", e);
        }
        if (!card) return original.apply(this, args);
        const row = original.apply(this, [{ ...args[0], message: card }, ...args.slice(1)]);
        // Where Discord draws no buttons, the message stays as it was posted, with its file
        if (!row?.message?.components?.length) return original.apply(this, args);
        shown.set(message.id, message);
        return row;
    });

    // Discord reads every tap in the chat here. It then looks for the button in the message as it knows it, finds none
    // and leaves the tap alone
    after("getNativeSyntheticEventData", events, (_, data) => {
        const message = data?.componentId != null ? shown.get(data.messageId) : undefined;
        if (message) setTimeout(() => use(message), 0);
    });
    redrawChannel();
}
