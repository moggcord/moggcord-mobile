/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { t, tx } from "@core/i18n";
import { findByProps } from "@metro";

import { definePlugin } from "../api";
import { getStore, guildRoles } from "../common";
import { displayName, getGuild, getUser } from "../hooks";
import { addChannelAction, addGuildAction } from "../sheetActions";
import { addUserAction } from "../userActions";
import { choose, showText } from "../ui/dialogs";
import { isAdministrator, memberPermissions, permissionNames } from "./permissions";

const title = (name: string) => name.toLowerCase().split("_").map(w => w[0].toUpperCase() + w.slice(1)).join(" ");
const bullets = (names: string[]) => names.map(p => `• ${title(p)}`).join("\n") || "—";
const permissionTable = (): Record<string, unknown> => findByProps("Permissions", "ChannelTypes")?.Permissions ?? findByProps("Permissions")?.Permissions ?? {};

// Threads take their parent channel's permissions and have no overrides of their own
const THREADS = new Set([10, 11, 12]);
// The member kind of a channel permission override; the other is a role
const MEMBER = 1;

/** Every role of a server with its permissions, like Moggcord PC's Permissions in the server menu */
function showServerPermissions(guild: any) {
    const table = permissionTable();
    const roles = Object.values(guildRoles(guild.id)).sort((a: any, b: any) => (b.position ?? 0) - (a.position ?? 0)) as any[];
    if (!roles.length) throw new Error(t("This server's roles haven't loaded yet"));
    const summary = (role: any) => {
        const names = permissionNames(role.permissions, table);
        if (names === undefined) return "—";
        return isAdministrator(role.permissions, table) ? t("Administrator: every server permission") : t("{count} permissions", { count: names.length });
    };
    choose(t("{server} Permissions", { server: guild.name }), roles.map(role => ({ label: role.name, subLabel: summary(role), icon: "ShieldUserIcon", value: role })), role => {
        const names = permissionNames(role.permissions, table);
        showText(role.name, names === undefined ? t("This role's permissions couldn't be read.")
            : isAdministrator(role.permissions, table) ? t("Administrator: every server permission") : bullets(names));
    });
}

/** A channel's permission overrides, for roles and members, like Moggcord PC's Permissions in the channel menu */
function showChannelPermissions(channel: any) {
    const table = permissionTable();
    const name = `#${channel.name}`;
    const overrides = Object.values(channel.permissionOverwrites ?? {}) as any[];
    if (!overrides.length) {
        showText(name, t("This channel has no permission overrides; it follows the server's role permissions."));
        return;
    }
    const roles = guildRoles(channel.guild_id);
    const isMember = (override: any) => override.type === MEMBER || override.type === "member";
    const nameOf = (override: any) => isMember(override) ? displayName(getUser(override.id) ?? { id: override.id })
        : roles[override.id]?.name ?? (override.id === channel.guild_id ? "@everyone" : override.id);
    // Roles from the highest down, then members
    const position = (override: any) => isMember(override) ? -1 : roles[override.id]?.position ?? 0;
    const sorted = overrides.sort((a, b) => position(b) - position(a));
    choose(t("{channel} Permissions", { channel: name }), sorted.map(override => ({
        label: nameOf(override),
        subLabel: t("{allowed} allowed · {denied} denied", {
            allowed: permissionNames(override.allow, table)?.length ?? 0,
            denied: permissionNames(override.deny, table)?.length ?? 0,
        }),
        icon: isMember(override) ? "UserIcon" : "ShieldUserIcon",
        value: override,
    })), override => showText(`${nameOf(override)} · ${name}`, [
        `${t("Allowed")}:\n${bullets(permissionNames(override.allow, table) ?? [])}`,
        `${t("Denied")}:\n${bullets(permissionNames(override.deny, table) ?? [])}`,
    ].join("\n\n")));
}

export default definePlugin({
    id: "moggcord.permissions-viewer",
    name: "PermissionsViewer",
    description: tx("View a server member's roles and permissions from their profile or a message."),
    icon: "ShieldIcon",
    tags: ["Servers", "Utility"],
    start({ cleanup }) {
        cleanup(
            addUserAction({
                key: "permissions-viewer",
                icon: "ShieldIcon",
                label: () => t("View Roles and Permissions"),
                visible: (user, context) => !!context.guildId && !!user?.id,
                onPress: (user, { guildId }) => {
                    if (!guildId) return;
                    const guild = getGuild(guildId);
                    const member = getStore("GuildMemberStore")?.getMember?.(guildId, user.id);
                    const roles = guildRoles(guildId);
                    const table = permissionTable();
                    const ownerId = guild?.ownerId ?? guild?.owner_id;
                    const result = memberPermissions(guildId, user.id, ownerId, member?.roles ?? [], roles, table);
                    if ((!member && ownerId !== user.id) || !result.complete) {
                        showText(displayName(user), t("Member or role details have not loaded yet. Open this member's server profile and try again."));
                        return;
                    }
                    showText(`${displayName(user)}${guild?.name ? ` · ${guild.name}` : ""}`, [
                        result.owner ? t("Server owner") : "",
                        `${t("Roles")}: ${result.roles.map(r => r.name).join(", ") || "—"}`,
                        "",
                        result.administrator ? t("Administrator: every server permission")
                            : `${t("Server permissions")}:\n${result.permissions.map(p => `• ${title(p)}`).join("\n") || "—"}`,
                        "",
                        t("Channel overrides and role hierarchy may limit individual actions."),
                    ].filter((line, i) => line || i === 2).join("\n"));
                },
            }),
            // Long-press a server: its roles and what each may do
            addGuildAction({
                key: "permissions-viewer",
                icon: "ShieldIcon",
                label: () => t("Server Permissions"),
                onPress: guild => showServerPermissions(guild),
            }),
            // Long-press a server channel or category: who it allows or denies what
            addChannelAction({
                key: "permissions-viewer",
                icon: "ShieldIcon",
                label: () => t("Channel Permissions"),
                visible: channel => !!channel.guild_id && !THREADS.has(channel.type),
                onPress: channel => showChannelPermissions(channel),
            }),
        );
    },
});
