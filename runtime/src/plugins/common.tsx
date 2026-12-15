/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Helpers shared by Endcord's plugins. Everything that touches Discord's modules is resolved lazily and tolerates the
 * module not being there, so a Discord update can turn a feature off but never crash the app.
 */

import { Strings } from "@core/i18n";
import { findAssetId } from "@lib/api/assets";
import { intercept } from "@lib/api/flux";
import { after } from "@lib/api/patcher";
import { findInReactTree } from "@lib/utils";
import { findByFilePath, findByStoreName } from "@metro";
import { FluxDispatcher } from "@metro/common";
import { addSectionRow } from "@ui/settings";
import type { ComponentType, ReactElement } from "react";

const storeCache = new Map<string, any>();

/** A Flux store by name, or undefined when this Discord doesn't have it */
export function getStore<T = any>(name: string): T | undefined {
    if (!storeCache.has(name)) {
        const store = findByStoreName(name);
        if (!store) return undefined;
        storeCache.set(name, store);
    }
    return storeCache.get(name);
}

export const currentUserId = (): string | undefined => getStore("UserStore")?.getCurrentUser?.()?.id;

/**
 * A server's roles by ID. Discord has kept them on the guild, then behind GuildRoleStore.getRoles, and now (350) behind
 * getUnsafeMutableRoles; the guild's own roles are empty there.
 */
export function guildRoles(guildId: string): Record<string, any> {
    const roleStore = getStore("GuildRoleStore");
    return roleStore?.getRoles?.(guildId)
        ?? roleStore?.getUnsafeMutableRoles?.(guildId)
        ?? getStore("GuildStore")?.getGuild?.(guildId)?.roles
        ?? {};
}

/**
 * Sees every Flux action of a type before Discord does. Return undefined to let it through, false to drop it, or an
 * object to merge into it.
 */
export function onAction<P extends Record<string, any> = Record<string, any>>(type: string, cb: (payload: P & { type: string; }) => unknown, options?: { first?: boolean; }) {
    return intercept(payload => cb(payload as any), { ...options, type });
}

/** Runs after Discord has handled the action */
export function subscribe(type: string, cb: (payload: any) => void) {
    const listener = (payload: any) => {
        try {
            cb(payload);
        } catch (e) {
            console.error(`[Moggcord] ${type} listener failed`, e);
        }
    };
    FluxDispatcher.subscribe(type, listener);
    return () => FluxDispatcher.unsubscribe(type, listener);
}

/** Dispatches outside the current dispatch, which Flux doesn't allow nesting */
export function dispatchSoon(action: Record<string, any>) {
    setTimeout(() => {
        try {
            FluxDispatcher.dispatch(action);
        } catch (e) {
            console.error(`[Moggcord] dispatching ${action.type} failed`, e);
        }
    }, 0);
}

/** The module at a path in Discord's source tree, which survives the renames that break name lookups */
export function moduleAt<T = any>(path: string): T | undefined {
    return findByFilePath(path) as T | undefined;
}

// Chat input buttons: one patch on Discord's chat input action row, shared by every plugin that adds a button

export interface ChatButton {
    key: string;
    side: () => "left" | "right" | "none";
    render: ComponentType;
    /** On the right: after Discord's own buttons, at the far right of the chat bar, instead of before the emoji button */
    last?: boolean;
}

const chatButtons = new Map<string, ChatButton>();
let unpatchChatInput: (() => void) | null = null;

/** Draws the plugins' chat bar buttons together, like Moggcord PC's chatBarButtonWrapper: Backpack packs them into one button */
export interface ChatButtonGroup {
    /** In place of each plugin button: draws it, or nothing while it's packed away */
    Slot: ComponentType<{ button: ChatButton; }>;
    /** First of the plugin buttons on the right, given the buttons that are shown on either side */
    Bar: ComponentType<{ buttons: () => ChatButton[]; }>;
}

let chatButtonGroup: ChatButtonGroup | null = null;

/** The plugins' chat bar buttons that their settings show on the left or the right */
export const shownChatButtons = () => [...chatButtons.values()].filter(button => button.side() !== "none");

/** Draws the plugins' chat bar buttons through `group` until the returned function is called */
export function groupChatButtons(group: ChatButtonGroup) {
    chatButtonGroup = group;
    return () => {
        if (chatButtonGroup === group) chatButtonGroup = null;
    };
}

const ACTION_PATHS = {
    left: "modules/chat_input/native/action_buttons/ChatInputActions.tsx",
    right: "modules/chat_input/native/action_buttons/ChatInputRightActions.tsx",
} as const;

export function getChatInputActionButton(): ComponentType<any> | undefined {
    return moduleAt("modules/chat_input/native/action_buttons/ChatInputActionButton.tsx")?.default;
}

function insertButtons(tree: ReactElement, side: "left" | "right") {
    try {
        const node = findInReactTree(tree, n => Array.isArray(n?.props?.children));
        if (!node) return tree;
        const { children }: { children: any[]; } = node.props;
        const group = chatButtonGroup;
        const drop = (key: string) => {
            const index = children.findIndex(c => c?.key === key);
            if (index !== -1) children.splice(index, 1);
        };
        for (const button of chatButtons.values()) {
            drop(`moggcord-${button.key}`);
            if (button.side() !== side) continue;
            const element = group
                ? <group.Slot key={`moggcord-${button.key}`} button={button} />
                : <button.render key={`moggcord-${button.key}`} />;
            // Left: after Discord's attachment button. Right: before the emoji button, or at the very end when `last`.
            if (side === "left" || button.last) children.push(element);
            else children.unshift(element);
        }
        drop("moggcord-chat-button-group");
        if (group && side === "right") children.unshift(<group.Bar key="moggcord-chat-button-group" buttons={shownChatButtons} />);
    } catch (e) {
        console.error("[Moggcord] adding chat input buttons failed", e);
    }
    return tree;
}

function patchChatInput() {
    if (unpatchChatInput) return;
    const unpatches: Array<() => unknown> = [];
    for (const side of ["left", "right"] as const) {
        const actions = moduleAt(ACTION_PATHS[side]);
        // A memo on Android, a memo of a forwardRef on iOS
        const unpatch = actions?.default && afterRender(actions, "default", (_, tree) => insertButtons(tree, side));
        if (unpatch) unpatches.push(unpatch);
        else console.warn(`[Moggcord] chat input ${side} actions not found; plugin buttons won't show there`);
    }
    unpatchChatInput = () => unpatches.forEach(u => u());
}

/**
 * Runs after a component renders, whatever form its module exports it in: a function, a memo (`type`), a forwardRef
 * (`render`) or a memo of a forwardRef (`type.render`, which Discord's iOS components often are where Android's are
 * memos). Returns the unpatch, or null when the export isn't a component.
 */
export function afterRender(module: any, key: string, cb: (props: any, rendered: any) => any) {
    const component = module?.[key];
    const patch = (holder: any, name: string) => after(name, holder, ([props], res) => cb(props, res));
    if (typeof component === "function") return patch(module, key);
    if (typeof component?.type === "function") return patch(component, "type");
    if (typeof component?.type?.render === "function") return patch(component.type, "render");
    if (typeof component?.render === "function") return patch(component, "render");
    return null;
}

/** Adds a button to the row of buttons beside the chat input. Returns the function that removes it. */
export function addChatButton(button: ChatButton) {
    chatButtons.set(button.key, button);
    patchChatInput();
    return () => {
        chatButtons.delete(button.key);
        if (!chatButtons.size) {
            unpatchChatInput?.();
            unpatchChatInput = null;
        }
    };
}

export interface ToolboxAction {
    label: () => string;
    icon: string;
    run: () => unknown;
}

const toolboxActions = new Map<string, ToolboxAction>();

/** Adds an entry to MoggcordToolbox's menu while the plugin runs, like Moggcord PC's toolboxActions */
export function addToolboxAction(key: string, action: ToolboxAction) {
    toolboxActions.set(key, action);
    return () => void toolboxActions.delete(key);
}

/**
 * Adds a page to Moggcord's section of Discord's settings while the plugin runs, like the entries Moggcord PC's
 * plugins add to its settings. It shows from the next time the settings open.
 */
export function addSettingsPage(key: string, page: { title: () => string; icon: string; Page: ComponentType; after?: "BUNNY_PLUGINS" | "BUNNY_THEMES" | "BUNNY_FONTS"; }) {
    return addSectionRow(Strings.BUNNY, {
        key: `MOGGCORD_PLUGIN_PAGE_${key}`,
        title: page.title,
        icon: findAssetId(page.icon),
        render: () => Promise.resolve({ default: page.Page }),
    }, page.after);
}

export const getToolboxActions = () => [...toolboxActions.values()];

/** How much the plugins have registered here, for leak checks */
export const registryCounts = () => ({ chatButtons: chatButtons.size, toolboxActions: toolboxActions.size });
