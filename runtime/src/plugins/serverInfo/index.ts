/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { t, tx } from "@core/i18n";

import { definePlugin } from "../api";
import { getStore, guildRoles } from "../common";
import { botMessage, command, copy, displayName, getGuild, getUser, openUrl, toastError } from "../hooks";
import { addGuildAction } from "../sheetActions";
import { CDN, unix } from "../shared/lookup";
import { choose } from "../ui/dialogs";

const snowflakeMs = (id: string) => Math.floor(Number(id) / 4194304) + 1420070400000;

const VERIFICATION = [tx("None"), tx("Low"), tx("Medium"), tx("High"), tx("Highest")];

/** What /serverinfo and the server sheet's Server Info show */
export function serverFacts(guild: any) {
    const members = getStore("GuildMemberCountStore")?.getMemberCount?.(guild.id);
    return {
        created: snowflakeMs(guild.id),
        members: members ?? undefined,
        channels: Object.values(getStore("ChannelStore")?.getMutableGuildChannelsForGuild?.(guild.id) ?? {}).length,
        roles: Object.keys(guildRoles(guild.id)).length,
        boosts: guild.premiumSubscriberCount ?? 0,
        level: guild.premiumTier ?? 0,
        verification: t(VERIFICATION[guild.verificationLevel] ?? VERIFICATION[0]),
        vanity: guild.vanityURLCode ? `discord.gg/${guild.vanityURLCode}` : undefined,
        icon: guild.icon ? `${CDN}/icons/${guild.id}/${guild.icon}.${guild.icon.startsWith("a_") ? "gif" : "png"}?size=1024` : undefined,
    };
}

/** The message /serverinfo shows */
export function serverInfoText(guild: any) {
    const facts = serverFacts(guild);
    return [
        `**${guild.name}**`,
        `> **${t("ID")}**: \`${guild.id}\``,
        `> **${t("Owner")}**: <@${guild.ownerId}>`,
        `> **${t("Created")}**: <t:${unix(facts.created)}:D> (<t:${unix(facts.created)}:R>)`,
        facts.members != null && `> **${t("Members")}**: ${facts.members}`,
        facts.channels && `> **${t("Channels")}**: ${facts.channels}`,
        facts.roles && `> **${t("Roles")}**: ${facts.roles}`,
        `> **${t("Boosts")}**: ${facts.boosts} (${t("Level {level}", { level: facts.level })})`,
        `> **${t("Verification level")}**: ${facts.verification}`,
        facts.vanity && `> **${t("Vanity URL")}**: ${facts.vanity}`,
        facts.icon && `> **${t("Icon")}**: <${facts.icon}>`,
    ].filter(Boolean).join("\n");
}

interface InfoRow {
    label: string;
    subLabel: string;
    icon: string;
    /** What tapping the row does: copies its value, or opens the icon */
    run(): unknown;
}

/** The same details as rows of a sheet; tapping one copies it */
export function serverInfoRows(guild: any): InfoRow[] {
    const facts = serverFacts(guild);
    const owner = getUser(guild.ownerId);
    const created = new Date(facts.created).toLocaleString();
    const rows: Array<InfoRow | false | undefined> = [
        { label: t("ID"), subLabel: guild.id, icon: "IdIcon", run: () => copy(guild.id) },
        guild.ownerId && {
            label: t("Owner"), subLabel: owner ? `${displayName(owner)} (@${owner.username})` : guild.ownerId,
            icon: "CrownIcon", run: () => copy(guild.ownerId),
        },
        { label: t("Created"), subLabel: created, icon: "CalendarIcon", run: () => copy(created) },
        facts.members != null && { label: t("Members"), subLabel: String(facts.members), icon: "GroupIcon", run: () => copy(String(facts.members)) },
        !!facts.channels && { label: t("Channels"), subLabel: String(facts.channels), icon: "HashmarkIcon", run: () => copy(String(facts.channels)) },
        !!facts.roles && { label: t("Roles"), subLabel: String(facts.roles), icon: "ShieldUserIcon", run: () => copy(String(facts.roles)) },
        {
            label: t("Boosts"), subLabel: `${facts.boosts} (${t("Level {level}", { level: facts.level })})`,
            icon: "BoostGemIcon", run: () => copy(String(facts.boosts)),
        },
        { label: t("Verification level"), subLabel: facts.verification, icon: "ShieldLockIcon", run: () => copy(facts.verification) },
        facts.vanity && { label: t("Vanity URL"), subLabel: facts.vanity, icon: "LinkIcon", run: () => copy(`https://${facts.vanity}`) },
        facts.icon && { label: t("Icon"), subLabel: t("Open full size"), icon: "ImageIcon", run: () => openUrl(facts.icon!) },
    ];
    return rows.filter((row): row is InfoRow => !!row);
}

/** Server Info as a sheet of its own, like the window Moggcord PC opens from the server's context menu */
export function showServerInfo(guild: any) {
    choose(guild.name, serverInfoRows(guild).map(row => ({ label: row.label, subLabel: row.subLabel, icon: row.icon, value: row })),
        row => void Promise.resolve().then(() => row.run()).catch(toastError));
}

export default definePlugin({
    id: "moggcord.server-info",
    name: "ServerInfo",
    description: tx("Allows you to view info about a server"),
    icon: "ServerIcon",
    tags: ["Servers", "Utility"],
    start({ cleanup }) {
        cleanup(
            command({
                name: "serverinfo",
                description: tx("Show information about this server (only you see it)"),
                run: (_, ctx) => {
                    const guild = getGuild(ctx.channel.guild_id);
                    if (!guild) {
                        botMessage(ctx.channel.id, t("This only works in a server."));
                        return;
                    }
                    botMessage(ctx.channel.id, serverInfoText(guild));
                },
            }),
            addGuildAction({
                key: "server-info",
                icon: "CircleInformationIcon",
                label: () => t("Server Info"),
                onPress: guild => showServerInfo(guild),
            }),
        );
    },
});
