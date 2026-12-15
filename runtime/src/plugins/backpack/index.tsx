/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Moggcord PC's Backpack on the phone: the plugins' chat bar buttons go into one button beside the message box, which
 * opens to show them in the bar and closes to tidy them away again.
 */

import { t, tx } from "@core/i18n";
import { TableRow, TableRowGroup, TableSwitchRow } from "@metro/common/components";
import { useEffect, useState } from "react";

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

function Bar({ buttons }: { buttons: () => ChatButton[]; }) {
    useBackpack();
    const [open, setOpen] = useState(false);
    const inside = buttons().filter(packed);
    if (!inside.length) return null;
    const contents = inside.map(button => <button.render key={button.key} />);
    const Button = getChatInputActionButton();
    const Icon = generatedIcon(open ? "ChevronSmallDownIcon" : "ChevronSmallUpIcon");
    // Without Discord's button or icon the packed buttons would be out of reach, so they stay in the bar
    if (!Button || !Icon) return <>{contents}</>;
    return <>
        <Button
            key="backpack"
            accessibilityLabel={open ? t("Close the backpack") : t("Open the backpack ({count})", { count: inside.length })}
            IconComponent={Icon}
            onPress={() => setOpen(!open)}
            onLongPress={chooseWhatsPacked}
        />
        {open ? contents : null}
    </>;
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
            kept = new Set();
            save = () => { };
            changed();
        });
    },
    SettingsComponent: Contents,
});
