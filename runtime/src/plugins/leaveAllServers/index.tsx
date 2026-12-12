/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * Leaving many servers at once from a server's long-press sheet: a page lists every server you can leave, all picked
 * to start with as on PC, and after a confirmation they're left one every 800 ms. Servers you own are never listed.
 */

import { t, tx } from "@core/i18n";
import { findAssetId } from "@lib/api/assets";
import { openAlert } from "@lib/ui/alerts";
import { showToast } from "@lib/ui/toasts";
import type { Logger } from "@lib/utils/logger";
import { findByProps } from "@metro";
import { AlertActionButton, AlertActions, AlertModal, Button, Stack, TableRow, TableRowGroup, TableSwitchRow, Text, TextInput } from "@metro/common/components";
import { useEffect, useState } from "react";
import { ScrollView } from "react-native";

import { definePlugin } from "../api";
import { currentUserId, getStore } from "../common";
import { api, getGuild, toastError } from "../hooks";
import { addGuildAction } from "../sheetActions";
import { sleep } from "../shared/tools";
import { openPage } from "../ui/pages";

/** The wait after each server, as on PC, so Discord doesn't limit the requests */
const PACE = 800;

/** The servers you can leave, by name. An owner can't leave their server, only delete it, so those never show */
export function leavableServers(): any[] {
    const me = currentUserId();
    return Object.values<any>(getStore("GuildStore")?.getGuilds?.() ?? {})
        .filter(guild => guild?.id && guild.ownerId !== me)
        .sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

function leave(guildId: string) {
    const actions = findByProps("leaveGuild");
    return actions?.leaveGuild ? Promise.resolve(actions.leaveGuild(guildId)) : api("del", `/users/@me/guilds/${guildId}`, { lurking: false });
}

/** The server being left, counted from 1 */
interface Progress { current: number; total: number; name: string; }

// The leaving goes on when its page is closed, and stops when the plugin is turned off
let progress: Progress | undefined;
let stops = 0;
const watchers = new Set<() => void>();

function report(next?: Progress) {
    progress = next;
    for (const watch of watchers) watch();
}

/** Leaves the servers one after the other */
export async function leaveAll(guildIds: string[], logger: Logger) {
    if (progress || !guildIds.length) return;
    const run = stops;
    let left = 0;
    try {
        for (const [index, id] of guildIds.entries()) {
            if (stops !== run) return;
            const guild = getGuild(id);
            // Left already, or made yours since it was picked
            if (!guild || guild.ownerId === currentUserId()) continue;
            report({ current: index + 1, total: guildIds.length, name: guild.name });
            try {
                await leave(id);
                left++;
            } catch (e) {
                logger.warn(`Couldn't leave ${guild.name}`, e);
            }
            await sleep(PACE);
        }
    } finally {
        report();
    }
    showToast(left === 1 ? t("1 server left successfully!") : t("{count} servers left successfully!", { count: left }), findAssetId("CheckmarkLargeIcon"));
}

const leaveLabel = (count: number) => count === 1 ? t("Leave 1 server") : t("Leave {count} servers", { count });

/** Redraws when servers come and go and as the leaving goes on */
function useLeavable() {
    const [, redraw] = useState(0);
    useEffect(() => {
        const store = getStore("GuildStore");
        const watch = () => redraw(n => n + 1);
        watchers.add(watch);
        store?.addChangeListener?.(watch);
        return () => {
            watchers.delete(watch);
            store?.removeChangeListener?.(watch);
        };
    }, []);
    return leavableServers();
}

function LeavePage({ logger }: { logger: Logger; }) {
    const servers = useLeavable();
    const [picked, setPicked] = useState(() => new Set(servers.map(guild => guild.id)));
    const [query, setQuery] = useState("");
    const search = query.trim().toLowerCase();
    const shown = search ? servers.filter(guild => String(guild.name).toLowerCase().includes(search)) : servers;
    const chosen = servers.filter(guild => picked.has(guild.id)).map(guild => guild.id);
    const busy = !!progress;

    const toggle = (id: string) => setPicked(current => {
        const next = new Set(current);
        if (!next.delete(id)) next.add(id);
        return next;
    });
    const confirm = () => openAlert("moggcord-leave-all-servers", <AlertModal
        title={t("Leave All Servers")}
        content={chosen.length === 1
            ? t("Leave 1 server? To join it again, you'd need a new invite.")
            : t("Leave {count} servers? To join them again, you'd need new invites.", { count: chosen.length })}
        actions={<AlertActions>
            <AlertActionButton text={leaveLabel(chosen.length)} variant="destructive" onPress={() => void leaveAll(chosen, logger).catch(toastError)} />
            <AlertActionButton text={t("Cancel")} variant="secondary" />
        </AlertActions>}
    />);

    return <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16 }}>
        <Stack spacing={12}>
            <TextInput placeholder={t("Search a server...")} value={query} onChange={setQuery} isClearable={true} />
            <Stack direction="horizontal" spacing={8}>
                <Button size="sm" variant="secondary" text={t("All")} disabled={busy} onPress={() => setPicked(new Set(servers.map(guild => guild.id)))} />
                <Button size="sm" variant="secondary" text={t("None")} disabled={busy} onPress={() => setPicked(new Set())} />
            </Stack>
            <TableRowGroup title={chosen.length === 1 ? t("1 server selected") : t("{count} servers selected", { count: chosen.length })}>
                {shown.length
                    ? shown.map(guild => <TableSwitchRow key={guild.id} label={guild.name} value={picked.has(guild.id)} disabled={busy} onValueChange={() => toggle(guild.id)} />)
                    : <TableRow label={t("No servers found")} />}
            </TableRowGroup>
            <Text variant="text-sm/medium" color="text-muted">{t("Servers you own aren't listed.")}</Text>
            {progress && <Text variant="text-sm/medium" color="text-default">
                {t("[{current}/{total}] Leaving: {name}...", { current: progress.current, total: progress.total, name: progress.name })}
            </Text>}
            <Button
                variant="destructive"
                text={progress ? t("In progress... ({percent}%)", { percent: Math.round(progress.current / progress.total * 100) }) : leaveLabel(chosen.length)}
                disabled={busy || !chosen.length}
                onPress={confirm}
            />
        </Stack>
    </ScrollView>;
}

export default definePlugin({
    id: "moggcord.leave-all-servers",
    name: "LeaveAllServers",
    description: tx("Leaves all selected servers. Accessible via right-click on a server."),
    icon: "ServerIcon",
    tags: ["Servers"],
    start({ cleanup, logger }) {
        cleanup(
            () => void stops++,
            addGuildAction({
                key: "leave-all-servers",
                icon: "DoorExitIcon",
                danger: true,
                label: () => t("Leave All Servers"),
                onPress: () => openPage(t("Leave All Servers"), () => <LeavePage logger={logger} />),
            }),
        );
    },
});
