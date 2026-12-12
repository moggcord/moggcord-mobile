/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Moggcord PC's SuspiciousLinks: links that pretend to be a site like Discord or Steam get a warning under their
 * message. The phone's chat is native, so the warning is text added to the message's row.
 */

import { t, tx } from "@core/i18n";

import { definePlugin } from "../api";
import { onMessageRow, textNode } from "../hooks";
import { checkMessage, Warning } from "./detect";

function describe(w: Warning) {
    switch (w.kind) {
        case "lookalike": return t("{host} looks like {real}, but it's a different site.", { host: w.host, real: w.real });
        case "bait": return t("{host} uses the name of {real}, but it isn't {real}.", { host: w.host, real: w.real });
        case "alphabets": return w.real
            ? t("{host} is spelled with letters from another alphabet to look like {real}.", { host: w.host, real: w.real })
            : t("{host} mixes letters from different alphabets, a common way to fake a site's name.", { host: w.host });
        case "hidden": return t("The link says {shown} but goes to {host}.", { host: w.host, shown: w.shown });
        case "userinfo": return t("The link starts with {shown} but goes to {host}.", { host: w.host, shown: w.shown });
    }
}

export default definePlugin({
    id: "moggcord.suspicious-links",
    name: "SuspiciousLinks",
    description: tx("Warns you under a message when a link in it only pretends to be a site like Discord or Steam: look-alike names, letters from other alphabets and links that hide where they go. Nothing is looked up online."),
    icon: "ShieldIcon",
    tags: ["Privacy", "Chat"],
    start({ cleanup }) {
        // By text: rows are drawn again and again, and the same links are posted again and again
        const checked = new Map<string, Warning[]>();
        cleanup(onMessageRow("suspicious-links", (row, message) => {
            const content: string = message.content ?? "";
            if (!content.includes("http") || !Array.isArray(row.content)) return;
            let warnings = checked.get(content);
            if (!warnings) {
                warnings = checkMessage(content);
                if (checked.size > 500) checked.clear();
                checked.set(content, warnings);
            }
            if (warnings.length) row.content = [...row.content, textNode(warnings.map(w => `\n⚠️ ${describe(w)}`).join(""))];
        }));
    },
});
