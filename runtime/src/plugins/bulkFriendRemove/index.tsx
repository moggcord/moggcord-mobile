/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * Picking friends from a list and removing them in one go, one every 800 ms as on PC. PC's button on the Friends page
 * becomes this plugin's settings and an entry in the Moggcord Toolbox, and it asks before removing anyone.
 */

import { t, tx } from "@core/i18n";
import { findAssetId } from "@lib/api/assets";
import { openAlert } from "@lib/ui/alerts";
import { showToast } from "@lib/ui/toasts";
import { AlertActionButton, AlertActions, AlertModal, Button, Stack, TableRow, TableRowGroup, TableSwitchRow, TextInput } from "@metro/common/components";
import { useEffect, useState } from "react";
import { ScrollView } from "react-native";

import { definePlugin } from "../api";
import { addToolboxAction } from "../common";
import { displayName, getUser, toastError } from "../hooks";
import { FRIEND, removeRelationship, useRelationships } from "../shared/people";
import { sleep } from "../shared/tools";
import { openPage } from "../ui/pages";

/** The wait after each friend, as on PC, so Discord doesn't limit the requests */
const PACE = 800;

interface Friend { id: string; name: string; username: string; }

/** Your friends, by name */
function friendsIn(relationships: Array<[string, number]>): Friend[] {
    return relationships.filter(([, type]) => type === FRIEND).map(([id]) => {
        const user = getUser(id);
        return { id, name: user ? displayName(user) : id, username: user?.username ?? id };
    }).sort((a, b) => a.name.localeCompare(b.name));
}

// The removing goes on when its page is closed, and stops when the plugin is turned off
let progress: { done: number; total: number; } | undefined;
let stops = 0;
const watchers = new Set<() => void>();

function report(next?: typeof progress) {
    progress = next;
    for (const watch of watchers) watch();
}

/** Removes the friends one after the other */
export async function removeFriends(ids: string[]) {
    if (progress || !ids.length) return;
    const run = stops;
    let removed = 0;
    report({ done: 0, total: ids.length });
    try {
        for (const [index, id] of ids.entries()) {
            if (stops !== run) return;
            try {
                await removeRelationship(id);
                removed++;
            } catch (e) {
                console.warn(`[Moggcord] BulkFriendRemove couldn't remove ${id}`, e);
            }
            report({ done: index + 1, total: ids.length });
            await sleep(PACE);
        }
    } finally {
        report();
    }
    showToast(removed === 1 ? t("Removed 1 friend.") : t("Removed {count} friends.", { count: removed }), findAssetId("TrashIcon"));
}

function useProgress() {
    const [, redraw] = useState(0);
    useEffect(() => {
        const watch = () => redraw(n => n + 1);
        watchers.add(watch);
        return () => void watchers.delete(watch);
    }, []);
    return progress;
}

function confirmRemoval(ids: string[]) {
    openAlert("moggcord-bulk-friend-remove", <AlertModal
        title={t("Remove friends")}
        content={ids.length === 1
            ? t("Remove 1 friend? To be friends again, you'd have to send a new friend request.")
            : t("Remove {count} friends? To be friends again, you'd have to send each a new friend request.", { count: ids.length })}
        actions={<AlertActions>
            <AlertActionButton text={`${t("Delete")} (${ids.length})`} variant="destructive" onPress={() => void removeFriends(ids).catch(toastError)} />
            <AlertActionButton text={t("Cancel")} variant="secondary" />
        </AlertActions>}
    />);
}

function FriendPicker() {
    // Redraws as friends come and go, so the ones removed leave the list
    const friends = friendsIn(useRelationships());
    const running = useProgress();
    const [picked, setPicked] = useState<Set<string>>(() => new Set());
    const [query, setQuery] = useState("");
    const search = query.trim().toLowerCase();
    const shown = search ? friends.filter(f => f.name.toLowerCase().includes(search) || f.username.toLowerCase().includes(search)) : friends;
    const chosen = friends.filter(f => picked.has(f.id)).map(f => f.id);
    const allShownPicked = shown.length > 0 && shown.every(f => picked.has(f.id));

    const pick = (ids: string[], on: boolean) => setPicked(current => {
        const next = new Set(current);
        for (const id of ids) on ? next.add(id) : next.delete(id);
        return next;
    });

    return <Stack spacing={12}>
        <TextInput placeholder={t("Search for a friend...")} value={query} onChange={setQuery} isClearable={true} />
        <Button size="sm" variant="secondary" text={allShownPicked ? t("Deselect all") : t("Select all")} disabled={!!running || !shown.length}
            onPress={() => pick(shown.map(f => f.id), !allShownPicked)} />
        <TableRowGroup title={`${friends.length} ${friends.length === 1 ? t("friend") : t("friends")}${chosen.length ? ` · ${chosen.length} ${t("selected")}` : ""}`}>
            {shown.length
                ? shown.map(f => <TableSwitchRow key={f.id} label={f.name} subLabel={`@${f.username}`} value={picked.has(f.id)} disabled={!!running}
                    onValueChange={(on: boolean) => pick([f.id], on)} />)
                : <TableRow label={t("No friends found")} />}
        </TableRowGroup>
        <Button
            variant="destructive"
            icon={findAssetId("TrashIcon")}
            text={running ? `${running.done}/${running.total}` : `${t("Delete")} (${chosen.length})`}
            disabled={!!running || !chosen.length}
            onPress={() => confirmRemoval(chosen)}
        />
    </Stack>;
}

const FriendPage = () => <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16 }}>
    <FriendPicker />
</ScrollView>;

export default definePlugin({
    id: "moggcord.bulk-friend-remove",
    name: "BulkFriendRemove",
    description: tx("Delete multiple friends at once."),
    icon: "FriendsIcon",
    tags: ["Friends"],
    SettingsComponent: FriendPicker,
    start({ cleanup }) {
        cleanup(
            () => void stops++,
            addToolboxAction("bulk-friend-remove", { label: () => t("Remove friends"), icon: "TrashIcon", run: () => openPage(t("Remove friends"), FriendPage) }),
        );
    },
});
