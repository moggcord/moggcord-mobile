/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * A server's verified and partnered badges and member counts, changed on your screen only: Discord's stores answer
 * with the fake look, and saving the server's settings never sends the fake badges to Discord. PC's submenu on a
 * server becomes one dialog from the server's long-press sheet.
 */

import { t, tx } from "@core/i18n";
import { awaitStorage, createMMKVBackend, createStorage, wrapSync } from "@core/vendetta/storage";
import { after, before } from "@lib/api/patcher";
import { dismissAlert, openAlert } from "@lib/ui/alerts";
import { AlertActionButton, AlertModal, Button, Stack, TableRowGroup, TableSwitchRow, TextInput } from "@metro/common/components";
import { useState } from "react";

import { definePlugin } from "../api";
import { getStore } from "../common";
import { HTTP } from "../hooks";
import { addGuildAction } from "../sheetActions";

interface Look {
    verified?: boolean;
    partnered?: boolean;
    members?: number;
    online?: number;
}

const saved = wrapSync(createStorage<{ servers: Record<string, Look>; }>(createMMKVBackend("MOGGCORD_FAKE_SERVER", { servers: {} })));
// A plain copy for the store patches, which Discord calls many times a frame
let servers: Record<string, Look> = {};

const STORES = ["GuildStore", "GuildMemberCountStore", "GuildSettingsStore", "GuildProfileStore", "InviteStore", "ChannelMemberStore"];
const FAKE_FEATURES = ["VERIFIED", "PARTNERED"];
const NORMAL: Look = { verified: false, partnered: false, members: undefined, online: undefined };

const lookOf = (guildId?: string | null): Look | undefined => guildId ? servers[guildId] : undefined;
const hasBadges = (look: Look | undefined): look is Look => !!look && (!!look.verified || !!look.partnered);

function refresh() {
    for (const name of STORES) {
        try {
            getStore(name)?.emitChange?.();
        } catch { }
    }
}

function setLook(guildId: string, change: Partial<Look>) {
    const next = { ...servers[guildId], ...change };
    const all = { ...servers };
    // A server back to how Discord shows it needs no entry
    if (!next.verified && !next.partnered && next.members == null && next.online == null) delete all[guildId];
    else all[guildId] = next;
    servers = all;
    saved.servers = all;
    refresh();
}

/** A server's features with the fake ones added, as the same kind of collection Discord gave: a Set or a list */
function addFeatures(features: Set<string> | string[] | undefined, look: Look): any {
    const extra = FAKE_FEATURES.filter(feature => feature === "VERIFIED" ? look.verified : look.partnered);
    if (Array.isArray(features)) return [...new Set([...features, ...extra])];
    return new Set([...(features ?? []), ...extra]);
}

// Discord compares what its stores return by reference, so each stand-in is made once and kept until Discord
// replaces the original or the look changes. A new one on every read would make Discord draw again forever
const standIns = new WeakMap<object, { key: string; value: any; }>();

function keep<T>(original: object, look: unknown, make: () => T): T {
    const key = JSON.stringify(look);
    const kept = standIns.get(original);
    if (kept?.key === key) return kept.value;
    const value = make();
    standIns.set(original, { key, value });
    return value;
}

/** A copy that keeps the original's class, so its methods (like hasFeature) still work */
function cloneRecord<T extends object>(original: T, changes: Record<string, any>): T {
    const copy = Object.create(Object.getPrototypeOf(original));
    for (const name of Object.getOwnPropertyNames(original)) {
        Object.defineProperty(copy, name, Object.getOwnPropertyDescriptor(original, name)!);
    }
    return Object.assign(copy, changes);
}

const withFeatures = (guild: any, look: Look) => keep(guild, look, () => cloneRecord(guild, { features: addFeatures(guild.features, look) }));

/** The server's profile card: badges and counts */
const withProfile = (profile: any, look: Look) => keep(profile, look, () => ({
    ...profile,
    ...(hasBadges(look) && { features: addFeatures(profile.features ?? [], look) }),
    ...(look.members != null && { memberCount: look.members }),
    ...(look.online != null && { onlineCount: look.online }),
}));

/** An invite to the server, as its card in chat shows it */
const withInvite = (invite: any, look: Look) => keep(invite, look, () => ({
    ...invite,
    ...(hasBadges(look) && invite.guild && { guild: { ...invite.guild, features: addFeatures(invite.guild.features ?? [], look) } }),
    ...(look.members != null && { approximate_member_count: look.members }),
    ...(look.online != null && { approximate_presence_count: look.online }),
}));

/** The member list's group headers ("Online — 12"): the online group shows the fake online count, offline the rest */
function withMemberList(props: any, look: Look) {
    const groups: Array<{ id: string; count: number; }> | undefined = props?.groups;
    if (!Array.isArray(groups) || look.members == null && look.online == null) return props;

    const counts = new Map<string, number>();
    const onlineGroups = groups.filter(group => group.id !== "offline");
    if (look.online != null && groups.some(group => group.id === "online")) {
        // Members shown under a role are online too
        const underRoles = onlineGroups.filter(group => group.id !== "online").reduce((sum, group) => sum + group.count, 0);
        counts.set("online", Math.max(look.online - underRoles, 0));
    }
    if (look.members != null && groups.some(group => group.id === "offline")) {
        const online = onlineGroups.reduce((sum, group) => sum + (counts.get(group.id) ?? group.count), 0);
        counts.set("offline", Math.max(look.members - online, 0));
    }
    if (!counts.size) return props;

    const fix = (item: any) => item && typeof item === "object" && counts.has(item.id) && typeof item.count === "number"
        ? { ...item, count: counts.get(item.id) }
        : item;
    return {
        ...props,
        groups: keep(groups, look, () => groups.map(fix)),
        rows: Array.isArray(props.rows) ? keep(props.rows, look, () => props.rows.map((row: any) => row?.type === "GROUP" ? fix(row) : row)) : props.rows,
    };
}

/** A typed count, without separators; empty means the real one */
export function toCount(text: string) {
    const digits = text.replace(/[^\d]/g, "");
    return digits ? Math.min(Number(digits), 99_999_999) : undefined;
}

function LookAlert({ id, guild }: { id: string; guild: any; }) {
    const look: Look = lookOf(guild.id) ?? {};
    const [verified, setVerified] = useState(!!look.verified);
    const [partnered, setPartnered] = useState(!!look.partnered);
    const [members, setMembers] = useState(look.members?.toString() ?? "");
    const [online, setOnline] = useState(look.online?.toString() ?? "");
    const save = () => {
        setLook(guild.id, { verified, partnered, members: toCount(members), online: toCount(online) });
        dismissAlert(id);
    };

    return <AlertModal
        title={guild.name}
        content={t("Only you see these numbers. Leave a box empty to show the real one.")}
        extraContent={<Stack spacing={12}>
            <TableRowGroup title={t("Fake server look")}>
                <TableSwitchRow label={t("Verified")} value={verified} onValueChange={setVerified} />
                <TableSwitchRow label={t("Partnered")} value={partnered} onValueChange={setPartnered} />
            </TableRowGroup>
            <TextInput label={t("Members")} placeholder="250000" keyboardType="numeric" value={members} onChange={setMembers} />
            <TextInput label={t("Online")} placeholder="48000" keyboardType="numeric" value={online} onChange={setOnline} />
        </Stack>}
        actions={<Stack>
            <Button text={t("Save")} variant="primary" onPress={save} />
            {lookOf(guild.id) && <AlertActionButton text={t("Show it as it is")} variant="destructive" onPress={() => setLook(guild.id, NORMAL)} />}
            <AlertActionButton text={t("Cancel")} variant="secondary" />
        </Stack>}
    />;
}

export default definePlugin({
    id: "moggcord.fake-server",
    name: "FakeServer",
    description: tx("Make any server look verified or partnered, with as many members as you like. Right click a server. Only on your screen."),
    icon: "ServerIcon",
    tags: ["Fun", "Servers"],
    async start({ cleanup }) {
        await awaitStorage(saved);
        // A plain copy: the storage's proxy reports every read
        servers = JSON.parse(JSON.stringify(saved.servers ?? {}));
        const guilds = getStore("GuildStore");
        if (typeof guilds?.getGuild !== "function") throw new Error("Discord's servers weren't found");
        const realGetGuild = guilds.getGuild;

        // Registered first, so Discord draws the real servers again once every patch is off
        cleanup(refresh);
        const rewrite = (store: any, method: string, change: (result: any, args: any[]) => any) => {
            if (typeof store?.[method] === "function") cleanup(after(method, store, (args, result) => change(result, args)));
        };
        rewrite(guilds, "getGuild", (guild, [guildId]) => {
            const look = guild && lookOf(guildId);
            return hasBadges(look) ? withFeatures(guild, look) : guild;
        });
        // Server settings keep their own copy of the server
        rewrite(getStore("GuildSettingsStore"), "getGuild", guild => {
            const look = guild && lookOf(guild.id);
            return hasBadges(look) ? withFeatures(guild, look) : guild;
        });
        rewrite(getStore("GuildProfileStore"), "getProfile", (profile, [guildId]) => {
            const look = profile && lookOf(guildId);
            return look ? withProfile(profile, look) : profile;
        });
        rewrite(getStore("InviteStore"), "getInvite", invite => {
            const look = invite?.guild && lookOf(invite.guild.id);
            return look ? withInvite(invite, look) : invite;
        });
        rewrite(getStore("ChannelMemberStore"), "getProps", (props, [guildId]) => {
            const look = lookOf(guildId);
            return look ? withMemberList(props, look) : props;
        });
        const counts = getStore("GuildMemberCountStore");
        rewrite(counts, "getMemberCount", (count, [guildId]) => lookOf(guildId)?.members ?? count);
        rewrite(counts, "getOnlineCount", (count, [guildId]) => lookOf(guildId)?.online ?? count);
        rewrite(counts, "getMemberCounts", all => {
            const fakes = Object.entries(servers).filter(([, look]) => look.members != null);
            if (!all || !fakes.length) return all;
            return keep(all, fakes, () => ({ ...all, ...Object.fromEntries(fakes.map(([id, look]) => [id, look.members])) }));
        });

        // Saving a server's settings sends its features back to Discord: the fake ones never go with them
        const http = HTTP();
        if (typeof http?.patch === "function") cleanup(before("patch", http, ([request, ...rest]) => {
            const guildId = typeof request?.url === "string" ? /^\/guilds\/(\d+)$/.exec(request.url)?.[1] : undefined;
            const features = request?.body?.features;
            if (!guildId || !Array.isArray(features)) return undefined;
            const real = realGetGuild.call(guilds, guildId)?.features;
            const realHas = (feature: string) => Array.isArray(real) ? real.includes(feature) : !!real?.has?.(feature);
            return [{ ...request, body: { ...request.body, features: features.filter(feature => !FAKE_FEATURES.includes(feature) || realHas(feature)) } }, ...rest];
        }));

        cleanup(addGuildAction({
            key: "fake-server",
            icon: "PencilIcon",
            label: () => t("Fake server look"),
            onPress: guild => {
                const id = `moggcord-fake-server-${guild.id}`;
                openAlert(id, <LookAlert id={id} guild={guild} />);
            },
        }));
        refresh();
    },
});
