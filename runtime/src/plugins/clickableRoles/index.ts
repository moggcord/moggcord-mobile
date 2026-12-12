/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */

import { t, tx } from "@core/i18n";
import { findAssetId } from "@lib/api/assets";
import { showToast } from "@lib/ui/toasts";
import { findByName, findByProps } from "@metro";

import { definePlugin } from "../api";
import { getStore, guildRoles } from "../common";
import { api, displayName, getUser, toastError } from "../hooks";
import { choose } from "../ui/dialogs";
import { addUserAction } from "../userActions";

const MAX_VISIBLE_MEMBERS = 20;
const CACHE_TTL = 60_000;

const memberCache = new Map<string, { ids: string[]; timestamp: number; }>();

/** Everyone with a role, from Discord's API, which knows the members the app hasn't loaded */
export async function roleMemberIds(guildId: string, roleId: string): Promise<string[]> {
    const key = `${guildId}-${roleId}`;
    const cached = memberCache.get(key);
    if (cached && Date.now() - cached.timestamp < CACHE_TTL) return cached.ids;
    const body = await api("get", `/guilds/${guildId}/roles/${roleId}/member-ids`);
    const ids = Array.isArray(body) ? body.map(String) : [];
    memberCache.set(key, { ids, timestamp: Date.now() });
    return ids;
}

/** A member's roles, highest first, like the profile lists them */
function rolesOf(guildId: string, userId: string): any[] {
    const ids: string[] = getStore("GuildMemberStore")?.getMember?.(guildId, userId)?.roles ?? [];
    const roles = guildRoles(guildId);
    return ids.map(id => roles[id]).filter(Boolean).sort((a, b) => (b.position ?? 0) - (a.position ?? 0));
}

function openProfile(userId: string) {
    const sheet = findByName("showUserProfileActionSheet");
    if (typeof sheet === "function") return sheet({ userId });
    findByProps("showUserProfile")?.showUserProfile?.({ userId });
}

const memberName = (guildId: string, id: string) =>
    getStore("GuildMemberStore")?.getMember?.(guildId, id)?.nick || (getUser(id) ? displayName(getUser(id)) : id);

async function showMembers(guildId: string, role: any) {
    const ids = await roleMemberIds(guildId, role.id);
    if (!ids.length) {
        showToast(t("No members found."), findAssetId("CircleXIcon-primary"));
        return;
    }
    const visible = ids.slice(0, MAX_VISIBLE_MEMBERS);
    // Asks Discord to load the ones the app doesn't know yet, so their names show
    const unknown = visible.filter(id => !getUser(id));
    if (unknown.length) {
        findByProps("requestMembersById")?.requestMembersById?.(guildId, unknown, false);
        await new Promise(resolve => setTimeout(resolve, 1000));
    }
    const rows: Array<{ label: string; value: string | null; icon?: string; }> = visible.map(id => ({ label: memberName(guildId, id), value: id, icon: "UserIcon" }));
    if (ids.length > MAX_VISIBLE_MEMBERS) rows.push({ label: t("and {count} more", { count: ids.length - MAX_VISIBLE_MEMBERS }), value: null });
    choose(`${role.name ?? t("Unknown Role")} · ${ids.length}`, rows, id => {
        if (id) openProfile(id);
    });
}

export default definePlugin({
    id: "moggcord.clickable-roles",
    name: "ClickableRoles",
    description: tx("Click on roles in user profiles and the member list to see which members have them."),
    icon: "ShieldIcon",
    tags: ["Appearance", "Servers"],
    start({ cleanup }) {
        cleanup(addUserAction({
            key: "clickable-roles",
            icon: "ShieldIcon",
            label: () => t("See Who Has Their Roles"),
            visible: (user, { guildId }) => !!guildId && rolesOf(guildId, user.id).length > 0,
            onPress(user, { guildId }) {
                if (!guildId) return;
                const roles = rolesOf(guildId, user.id);
                choose(displayName(user), roles.map(role => ({ label: role.name, value: role })), role => {
                    showMembers(guildId, role).catch(toastError);
                });
            },
        }));
    },
});
