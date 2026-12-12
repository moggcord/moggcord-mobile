/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */

import { t, tx } from "@core/i18n";
import formatDate from "@lib/utils/formatDate";

import { definePlugin } from "../api";
import { getStore } from "../common";
import { addUserAction } from "../userActions";

/** When you became friends with someone, or undefined when you aren't friends */
function friendsSince(userId?: string): number | undefined {
    const relationships = getStore("RelationshipStore");
    if (!userId || !relationships?.isFriend?.(userId)) return undefined;
    const since = Date.parse(relationships.getSince?.(userId) ?? "");
    return Number.isNaN(since) ? undefined : since;
}

export default definePlugin({
    id: "moggcord.friends-since",
    name: "FriendsSince",
    description: tx("Shows when you became friends with someone in the user popout"),
    icon: "CalendarIcon",
    tags: ["Friends"],
    start({ cleanup }) {
        // A row in the profile: the phone's profile has no place for plugins' sections. Not in a message's menu, as PC
        // only shows it in the profile
        cleanup(addUserAction({
            key: "friends-since",
            icon: "FriendsIcon",
            label: user => `${t("Friends Since")}: ${formatDate(friendsSince(user?.id)!, { year: "numeric", month: "short", day: "numeric" })}`,
            visible: (user, context) => !context.message && friendsSince(user?.id) !== undefined,
            onPress: () => { },
        }));
    },
});
