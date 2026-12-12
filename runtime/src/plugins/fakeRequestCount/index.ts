/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */

import { tx } from "@core/i18n";
import { instead } from "@lib/api/patcher";

import { definePlugin, onSettingChange } from "../api";
import { getStore } from "../common";

const MAX = 9999;

export default definePlugin({
    id: "moggcord.fake-request-count",
    name: "FakeRequestCount",
    description: tx("Shows as many friend and message requests as you like on Discord's badges. Only the numbers, only on your screen."),
    icon: "UserPlusIcon",
    tags: ["Fun"],
    settings: {
        friendRequests: { type: "number", label: tx("How many friend requests the Friends badge shows"), default: 3, min: 0, max: MAX },
        messageRequests: { type: "number", label: tx("How many message requests the Message Requests badge shows"), default: 2, min: 0, max: MAX },
        addToReal: { type: "boolean", label: tx("Add these to your real requests instead of showing them alone"), default: false },
    },
    start({ store, cleanup }) {
        const relationships = getStore("RelationshipStore");
        const requests = getStore("MessageRequestStore");

        // The badges draw again with the new numbers, and with the real ones once the plugin is off: registered
        // first, so it runs after the patches are gone
        const refresh = () => {
            relationships?.emitChange?.();
            requests?.emitChange?.();
        };
        cleanup(refresh);

        // Only the numbers change: the lists behind them stay as they are, and nobody else sees a thing
        const fake = (real: number, wanted: number) => {
            const count = Math.max(0, Math.min(MAX, Math.round(Number(wanted) || 0)));
            return store.addToReal ? (Number(real) || 0) + count : count;
        };
        const count = (target: any, method: string, wanted: () => number) => {
            if (typeof target?.[method] !== "function") return false;
            cleanup(instead(method, target, (args, original) => fake(original(...args), wanted())));
            return true;
        };
        const friends = count(relationships, "getPendingCount", () => store.friendRequests);
        const messages = count(requests, "getMessageRequestsCount", () => store.messageRequests);
        if (!friends && !messages) throw new Error("Discord's request counts weren't found");

        cleanup(onSettingChange(store, refresh));
        refresh();
    },
});
