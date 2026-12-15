/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Moggcord PC's Backpack on the phone: the plugins' chat bar buttons go into one button beside the message box, which
 * opens a second bar above the message box with them, like PC's popout above its button.
 */

import { t, tx } from "@core/i18n";
import { addOverlay, onTouch } from "@core/overlay";
import { TableRow, TableRowGroup, TableSwitchRow } from "@metro/common/components";
import { resolveSemanticColor, semanticColorOf } from "@ui/color";
import { createStyles } from "@ui/styles";
import { useEffect, useRef, useState } from "react";
import { Keyboard, ScrollView, StyleSheet, View } from "react-native";

import { definePlugin } from "../api";
import { type ChatButton, getChatInputActionButton, groupChatButtons, shownChatButtons } from "../common";
import { generatedIcon } from "../hooks";
import { manifest } from "../manifest";
import { choose } from "../ui/dialogs";

let running = false;
/** The buttons the user keeps in the chat bar; every other one goes in the backpack */
let kept = new Set<string>();
let save = (_keys: string[]) => { };
const listeners = new Set<() => void>();
const changed = () => listeners.forEach(listener => listener());

// Once Backpack stops, the bars drawn before show every button again
const packed = (button: ChatButton) => running && !kept.has(button.key);

function setPacked(key: string, pack: boolean) {
    if (pack) kept.delete(key);
    else kept.add(key);
    save([...kept]);
    changed();
}

/** Draws again when what's packed changes */
function useBackpack() {
    const [, redraw] = useState(0);
    useEffect(() => {
        const listener = () => redraw(n => n + 1);
        listeners.add(listener);
        return () => void listeners.delete(listener);
    }, []);
}

/** A button's plugin, by the key it was added with: mostly the plugin's own ID */
export function labelOf(key: string) {
    return manifest.find(plugin => plugin.id === "moggcord." + key)?.name
        ?? key.split("-").map(word => word.charAt(0).toUpperCase() + word.slice(1)).join("");
}

function chooseWhatsPacked() {
    const buttons = shownChatButtons();
    if (!buttons.length) return;
    choose(t("Backpack"), buttons.map(button => ({
        label: labelOf(button.key),
        subLabel: packed(button) ? t("In the backpack") : t("In the chat bar"),
        value: button.key,
    })), key => setPacked(key, kept.has(key)));
}

function Slot({ button }: { button: ChatButton; }) {
    useBackpack();
    return packed(button) ? null : <button.render />;
}

interface Rect { x: number; y: number; width: number; height: number; }

const within = (rect: Rect | null, x: number, y: number) =>
    !!rect && x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height;

/** Where the backpack button is on the screen while its bar is open */
let anchor: Rect | null = null;
/** Where the open bar is, so a touch elsewhere closes it */
let shelfRect: Rect | null = null;
let removeShelf: (() => void) | null = null;
/** Where a touch on the bar began, to tell a tap on one of its buttons from scrolling it */
let touchStart: { x: number; y: number; } | null = null;

function openShelf(at: Rect) {
    anchor = at;
    removeShelf ??= addOverlay("moggcord-backpack", Shelf);
    changed();
}

function closeShelf() {
    if (!removeShelf) return;
    removeShelf();
    removeShelf = null;
    anchor = shelfRect = null;
    changed();
}

/** Whether a resolved color lets what's behind it show through, like the redesign's see-through chat input */
function seeThrough(color: string) {
    const hex = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})([0-9a-f]{2})?$/i.exec(color);
    if (hex) return !!hex[1] && hex[1].toLowerCase() !== "ff";
    const rgba = /^rgba?\(([^)]+)\)$/i.exec(color.replace(/\s/g, ""));
    if (rgba) {
        const parts = rgba[1].split(/[,/]/);
        return parts.length > 3 && parseFloat(parts[3]) < 1;
    }
    return color === "transparent";
}

/**
 * The bar's background: the first of Discord's surface colors that covers what's behind it in this theme, so the
 * messages and "is typing" text under the bar don't show through its buttons
 */
function solidBackground() {
    for (const name of ["BACKGROUND_SURFACE_HIGH", "BACKGROUND_BASE_LOWER", "BACKGROUND_SECONDARY", "BACKGROUND_BASE_LOW", "BACKGROUND_PRIMARY"]) {
        try {
            const token = semanticColorOf(name);
            const color = token && resolveSemanticColor(token);
            if (typeof color === "string" && color && !seeThrough(color)) return color;
        } catch { }
    }
    return "#2b2d31";
}

const useStyles = createStyles({
    shelf: {
        position: "absolute",
        left: 8,
        right: 8,
        borderRadius: 24,
        borderWidth: 1,
        paddingHorizontal: 6,
        paddingVertical: 4,
        borderColor: semanticColorOf("BORDER_SUBTLE", "BACKGROUND_MOD_STRONG", "BACKGROUND_MOD_NORMAL"),
        elevation: 6,
        shadowColor: "#000",
        shadowOpacity: 0.3,
        shadowRadius: 8,
        shadowOffset: { width: 0, height: 2 },
    },
    row: { flexDirection: "row", alignItems: "center", gap: 4 },
});

/** The second bar, above the message box: drawn over every screen, where Android lets its buttons be touched */
function Shelf() {
    useBackpack();
    const styles = useStyles();
    const layer = useRef<any>(null);
    const bar = useRef<any>(null);
    const [screen, setScreen] = useState<Rect | null>(null);
    useEffect(() => {
        // A touch anywhere but the bar or the backpack closes it, as do the keyboard and the message box moving
        const offTouch = onTouch((x, y) => {
            if (!within(shelfRect, x, y) && !within(anchor, x, y)) closeShelf();
        });
        const keyboard = ["keyboardDidShow", "keyboardDidHide"].map(event => Keyboard.addListener(event as any, closeShelf));
        return () => {
            offTouch();
            keyboard.forEach(listener => listener.remove());
        };
    }, []);
    const inside = shownChatButtons().filter(packed);
    if (!anchor || !inside.length) return null;
    return <View ref={layer} pointerEvents="box-none" style={StyleSheet.absoluteFill}
        onLayout={() => layer.current?.measureInWindow((x: number, y: number, width: number, height: number) => setScreen({ x, y, width, height }))}>
        {screen ? <View ref={bar} style={[styles.shelf, { backgroundColor: solidBackground(), bottom: screen.y + screen.height - anchor.y + 6 }]}
            onLayout={() => bar.current?.measureInWindow((x: number, y: number, width: number, height: number) => shelfRect = { x, y, width, height })}
            onTouchStart={e => void (touchStart = { x: e.nativeEvent.pageX, y: e.nativeEvent.pageY })}
            onTouchEnd={e => {
                // A tap on a button closes the bar once the button has had the tap: what it opens, like a sheet,
                // comes up under the bar, which is drawn over every screen
                const start = touchStart;
                touchStart = null;
                if (start && Math.hypot(e.nativeEvent.pageX - start.x, e.nativeEvent.pageY - start.y) < 10) setTimeout(closeShelf, 120);
            }}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="always" contentContainerStyle={styles.row}>
                {inside.map(button => <button.render key={button.key} />)}
            </ScrollView>
        </View> : null}
    </View>;
}

function Bar({ buttons }: { buttons: () => ChatButton[]; }) {
    useBackpack();
    const button = useRef<any>(null);
    // Leaving the chat closes the bar
    useEffect(() => closeShelf, []);
    const inside = buttons().filter(packed);
    if (!inside.length) return null;
    const Button = getChatInputActionButton();
    const open = !!removeShelf;
    const Icon = generatedIcon(open ? "ChevronSmallDownIcon" : "ChevronSmallUpIcon");
    // Without Discord's button or icon the packed buttons would be out of reach, so they stay in the bar
    if (!Button || !Icon) return <>{inside.map(packedButton => <packedButton.render key={packedButton.key} />)}</>;
    return <View ref={button} collapsable={false}>
        <Button
            accessibilityLabel={open ? t("Close the backpack") : t("Open the backpack ({count})", { count: inside.length })}
            IconComponent={Icon}
            onPress={() => open
                ? closeShelf()
                : button.current?.measureInWindow((x: number, y: number, width: number, height: number) => openShelf({ x, y, width, height }))}
            onLongPress={chooseWhatsPacked}
        />
    </View>;
}

function Contents() {
    useBackpack();
    const buttons = shownChatButtons();
    return <TableRowGroup title={t("In the backpack")}>
        {buttons.length
            ? buttons.map(button => <TableSwitchRow key={button.key} label={labelOf(button.key)} value={packed(button)}
                onValueChange={(on: boolean) => setPacked(button.key, on)} />)
            : <TableRow label={t("Turn on a plugin's chat bar button and it goes in here")} />}
    </TableRowGroup>;
}

export default definePlugin({
    id: "moggcord.backpack",
    name: "Backpack",
    description: tx("Puts the plugins' buttons beside the message box into one button that opens and closes them. Hold it to choose which stay in the bar"),
    icon: "ChevronSmallUpIcon",
    tags: ["Chat", "Utility"],
    enabledByDefault: true,
    start({ store, cleanup }) {
        const saved = store as unknown as { kept?: string; };
        kept = new Set((saved.kept ?? "").split(",").filter(Boolean));
        save = keys => { saved.kept = keys.join(","); };
        running = true;
        changed();
        cleanup(groupChatButtons({ Slot, Bar }), () => {
            running = false;
            closeShelf();
            kept = new Set();
            save = () => { };
            changed();
        });
    },
    SettingsComponent: Contents,
});
