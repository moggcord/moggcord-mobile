/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { t, tx } from "@core/i18n";
import { findAssetId } from "@lib/api/assets";
import { showToast } from "@lib/ui/toasts";

import { definePlugin } from "../api";
import { displayName, onMessageRow, redrawChannel, RowOrder } from "../hooks";
import { cached, lines, setNameColor, withLine } from "../shared/rows";
import { pickColor, prompt } from "../ui/dialogs";
import { addUserAction } from "../userActions";

const HEX = /^#?([0-9a-f]{6})$/i;
const hex = (color: number) => `#${(color & 0xffffff).toString(16).padStart(6, "0")}`;

export default definePlugin({
    id: "moggcord.custom-user-colors",
    name: "CustomUserColors",
    description: tx("Give any user a custom name color in chat"),
    icon: "PaintPaletteIcon",
    tags: ["Appearance", "Customisation"],
    settings: {
        colors: {
            type: "string",
            label: tx("Colors"),
            description: tx("One per line: user ID = color, like 123456789012345678 = #ff66aa"),
            placeholder: "123456789012345678 = #ff66aa",
            multiline: true,
            default: "",
        },
    },
    start({ store, cleanup }) {
        const colors = cached(lines);
        const colorOf = (userId: string) => colors(store.colors ?? "").get(userId);

        const save = (user: any, color?: string) => {
            store.colors = withLine(store.colors ?? "", user.id, color);
            redrawChannel();
            const name = displayName(user);
            showToast(color ? t("{user}'s name is now {color}", { user: name, color }) : t("Removed {user}'s name color", { user: name }), findAssetId("PaintPaletteIcon"));
        };

        /** Discord's color picker, or a field for a hex color on a Discord without one */
        const choose = (user: any) => {
            const current = HEX.exec(colorOf(user.id) ?? "")?.[1];
            try {
                pickColor(current ? parseInt(current, 16) : 0xff66aa, color => save(user, hex(color)));
            } catch {
                prompt({
                    title: t("Name color for {user}", { user: displayName(user) }),
                    description: t("A hex color like #ff66aa"),
                    placeholder: "#ff66aa",
                    initial: current ? `#${current}` : "",
                    onSubmit: value => {
                        const match = HEX.exec(value.trim());
                        if (!match) throw new Error(t("Enter a color like #ff66aa"));
                        save(user, `#${match[1].toLowerCase()}`);
                    },
                });
            }
        };

        cleanup(
            onMessageRow("custom-user-colors", (row, message) => {
                const color = colors(store.colors).get(message.author?.id);
                if (color) setNameColor(row, color);
            }, RowOrder.OVERRIDE),
            // Like Moggcord PC's Set Color in the user menu, instead of typing IDs into the settings
            addUserAction({
                key: "custom-user-colors",
                icon: "PaintPaletteIcon",
                label: () => t("Set Name Color"),
                visible: user => !!user?.id,
                // The sheet this opens from closes first; a new sheet only shows once it has
                onPress: user => void setTimeout(() => choose(user), 300),
            }),
            addUserAction({
                key: "custom-user-colors-remove",
                icon: "TrashIcon",
                label: () => t("Remove Name Color"),
                visible: user => !!user?.id && !!colorOf(user.id),
                onPress: user => save(user),
            }),
        );
    },
});
