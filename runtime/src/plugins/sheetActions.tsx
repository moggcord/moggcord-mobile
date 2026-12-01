/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * Rows in Discord's own long-press sheets for servers and channels, like the entries Moggcord PC's plugins add to the
 * server and channel context menus:
 *  - addGuildAction: the sheet of a server you long-press in the server list
 *  - addChannelAction: the sheet of a channel, thread, DM or group DM you long-press in a channel or DM list
 * Each sheet is patched once and shared. When Discord has moved a sheet, its rows are left out with a warning and the
 * plugins keep their commands: adding a row never throws.
 */

import { getProxyFactory } from "@lib/utils/lazy";
import { findByProps } from "@metro";
import { ActionSheet, ActionSheetRow } from "@metro/common/components";
import { cloneElement, isValidElement, type ReactNode } from "react";

import { afterRender, moduleAt } from "./common";
import { generatedIcon, getChannel, mapMenuTree, toastError } from "./hooks";

export interface SheetAction {
    key: string;
    /** A generated icon's name, like "PinIcon" */
    icon: string;
    danger?: boolean;
    /** The server or channel the sheet is about */
    label(target: any): string;
    visible?(target: any): boolean;
    onPress(target: any): unknown;
}

type Kind = "guild" | "channel";

/** The server sheet: a bottom sheet whose column of row groups holds Discord's primary and secondary actions */
export const GUILD_SHEET = "modules/guild_action_sheet/native/components/GuildActionSheet.tsx";
export const GUILD_SHEET_ROWS = "modules/guild_action_sheet/native/components/GuildActionSheetActions.tsx";
/** The channel and thread sheets: an outer component looks the channel up, an inner one draws the ActionSheet */
export const CHANNEL_SHEETS = [
    "modules/channel/native/ChannelLongPressActionSheet.tsx",
    "modules/threads/native/components/ThreadLongPressActionSheet.tsx",
];

const KEYS: Record<Kind, string> = { guild: "moggcord-guild-actions", channel: "moggcord-channel-actions" };
const registries: Record<Kind, Map<string, SheetAction>> = { guild: new Map(), channel: new Map() };
const unpatches: Partial<Record<Kind, () => void>> = {};
const warned = new Set<string>();

function warnOnce(id: string, message: string) {
    if (warned.has(id)) return;
    warned.add(id);
    console.warn(`[Moggcord] ${message}`);
}

function hideSheet() {
    findByProps("openLazy", "hideActionSheet")?.hideActionSheet?.();
}

function run(kind: Kind, action: SheetAction, target: any) {
    // Turned off while the sheet was open
    if (registries[kind].get(action.key) !== action) return;
    try {
        if (action.visible && !action.visible(target)) return;
        hideSheet();
        Promise.resolve(action.onPress(target)).catch(toastError);
    } catch (e) {
        console.error(`[Moggcord] ${action.key} failed`, e);
        toastError(e);
    }
}

/**
 * The plugins' rows for one server or channel, as a row group like Discord's own. They're in alphabetical order, with
 * destructive ones last like Discord's: plugins start in whatever order their storage loads, so the order they added
 * their rows in changes between starts.
 */
function SheetRows({ kind, target }: { kind: Kind; target: any; }) {
    const shown: Array<{ action: SheetAction; label: string; Icon: any; }> = [];
    for (const action of registries[kind].values()) {
        try {
            if (action.visible && !action.visible(target)) continue;
            shown.push({ action, label: action.label(target), Icon: generatedIcon(action.icon) });
        } catch (e) {
            console.error(`[Moggcord] ${action.key} couldn't be shown`, e);
        }
    }
    if (!shown.length) return null;
    shown.sort((a, b) => Number(!!a.action.danger) - Number(!!b.action.danger) || a.label.localeCompare(b.label));
    const rows: ReactNode[] = shown.map(({ action, label, Icon }) => <ActionSheetRow
        key={action.key}
        label={label}
        variant={action.danger ? "danger" : undefined}
        icon={Icon ? <ActionSheetRow.Icon IconComponent={Icon} /> : undefined}
        onPress={() => run(kind, action, target)}
    />);
    return <ActionSheetRow.Group hasIcons={shown.some(row => row.Icon)}>{rows}</ActionSheetRow.Group>;
}

const rowsFor = (kind: Kind, target: any) => <SheetRows key={KEYS[kind]} kind={kind} target={target} />;

/** Discord's server sheet rows, looked up once found */
let guildRowsModule: any;
const withoutOurs = (children: any, kind: Kind) => [children].flat().filter(child => child?.key !== KEYS[kind]);

/**
 * The server sheet with the plugins' rows as their own group after Discord's primary actions (mark as read, invite,
 * notifications...), so they don't end up below Leave Server. The sheet is left as it is when its layout changed.
 */
export function withGuildRows(tree: any, guild: any) {
    const native = guildRowsModule ??= moduleAt<any>(GUILD_SHEET_ROWS);
    const is = (child: any, name: string) => !!child?.type && (child.type === native?.[name] || child.type.name === name);
    const isPrimary = (child: any) => is(child, "GuildActionSheetPrimaryActions");
    const isSecondary = (child: any) => is(child, "GuildActionSheetSecondaryActions");
    let placed = false;
    const next = mapMenuTree(tree, node => !placed && Array.isArray(node.props?.children)
        && node.props.children.some((child: any) => isPrimary(child) || isSecondary(child)), column => {
        placed = true;
        const children = withoutOurs(column.props.children, "guild");
        const primary = children.findIndex(isPrimary);
        const at = primary >= 0 ? primary + 1 : children.findIndex(isSecondary);
        return cloneElement(column, { children: [...children.slice(0, at), rowsFor("guild", guild), ...children.slice(at)] });
    });
    if (!placed) warnOnce("guild-layout", "Discord's server sheet changed; Moggcord's server actions aren't shown there");
    return next;
}

function actionSheetType() {
    try {
        return getProxyFactory(ActionSheet)?.() ?? ActionSheet;
    } catch {
        return ActionSheet;
    }
}

/** A channel sheet with the plugins' rows as the last group of its ActionSheet; false when there's no ActionSheet */
export function withChannelRows(tree: any, channel: any): any {
    const Sheet = actionSheetType();
    let placed = false;
    const next = mapMenuTree(tree, node => !placed && node.type === Sheet, sheet => {
        placed = true;
        return cloneElement(sheet, { children: [...withoutOurs(sheet.props.children, "channel"), rowsFor("channel", channel)] });
    });
    return placed ? next : false;
}

// The inner sheet each outer one renders, drawn by a wrapper that adds the rows; one wrapper per component, so React
// keeps the sheet's state between renders
const wrappers = new WeakMap<(props: any) => any, (props: any) => any>();

function withRowsAround(inner: (props: any) => any) {
    let wrapper = wrappers.get(inner);
    if (!wrapper) {
        wrapper = function MoggcordChannelSheet(props: any) {
            // Called like a component, so the inner sheet's hooks are the wrapper's, in the same order every render
            const tree = inner(props);
            try {
                if (!registries.channel.size || !props?.channel?.id) return tree;
                const next = withChannelRows(tree, props.channel);
                if (next === false) warnOnce("channel-layout", "Discord's channel sheet changed; Moggcord's channel actions aren't shown there");
                return next === false ? tree : next;
            } catch (e) {
                console.error("[Moggcord] couldn't add to the channel sheet", e);
                return tree;
            }
        };
        wrappers.set(inner, wrapper);
    }
    return wrapper;
}

function patchGuildSheet() {
    return afterRender(moduleAt(GUILD_SHEET), "default", (props, tree) => {
        try {
            const guild = props?.guild;
            return guild?.id && registries.guild.size ? withGuildRows(tree, guild) : tree;
        } catch (e) {
            console.error("[Moggcord] couldn't add to the server sheet", e);
            return tree;
        }
    });
}

function patchChannelSheets() {
    const undos: Array<() => unknown> = [];
    for (const path of CHANNEL_SHEETS) {
        const undo = afterRender(moduleAt(path), "default", (props, tree) => {
            try {
                if (!registries.channel.size || !isValidElement<any>(tree)) return tree;
                // A sheet that draws its ActionSheet itself
                const channel = props?.channel ?? getChannel(props?.channelId);
                const direct = channel?.id ? withChannelRows(tree, channel) : false;
                if (direct !== false) return direct;
                // Discord's: the outer sheet renders the inner one with the channel it looked up. The inner one is a
                // function, or a memo or forwardRef of one (the forms afterRender knows)
                const type = tree.type as any;
                const inner = typeof type === "function" && !type.prototype?.isReactComponent ? type
                    : typeof type?.type === "function" ? type.type
                        : typeof type?.render === "function" ? type.render : undefined;
                if (!inner) return tree;
                const Wrapped = withRowsAround(inner);
                return <Wrapped key={tree.key ?? undefined} {...tree.props} />;
            } catch (e) {
                console.error("[Moggcord] couldn't add to the channel sheet", e);
                return tree;
            }
        });
        if (undo) undos.push(undo);
    }
    return undos.length ? () => { for (const undo of undos.reverse()) undo(); } : null;
}

function patch(kind: Kind) {
    if (unpatches[kind]) return;
    let undo: (() => unknown) | null = null;
    try {
        undo = kind === "guild" ? patchGuildSheet() : patchChannelSheets();
    } catch (e) {
        console.warn(`[Moggcord] Discord's ${kind} sheet couldn't be patched`, e);
    }
    if (undo) unpatches[kind] = () => void undo!();
    else warnOnce(`${kind}-missing`, kind === "guild"
        ? "Discord's server sheet wasn't found; server actions stay available as commands"
        : "Discord's channel sheet wasn't found; channel actions stay available as commands");
}

function add(kind: Kind, action: SheetAction) {
    registries[kind].set(action.key, action);
    patch(kind);
    return () => {
        if (registries[kind].get(action.key) === action) registries[kind].delete(action.key);
        if (registries[kind].size) return;
        unpatches[kind]?.();
        delete unpatches[kind];
    };
}

/** A row in the sheet that opens when you long-press a server. `target` is the server. Never throws. */
export const addGuildAction = (action: SheetAction) => add("guild", action);

/** A row in the sheet of a channel, thread, DM or group DM you long-press. `target` is the channel. Never throws. */
export const addChannelAction = (action: SheetAction) => add("channel", action);

/** How much the plugins have registered here, for leak checks */
export const sheetActionCounts = () => ({ guildActions: registries.guild.size, channelActions: registries.channel.size });
