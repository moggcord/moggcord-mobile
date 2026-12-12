/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { t, tx } from "@core/i18n";
import { NavigationNative } from "@metro/common";
import { Button } from "@metro/common/components";
import { useEffect, useState } from "react";
import { Image, NativeModules, Pressable, ScrollView } from "react-native";

import { definePlugin } from "../api";
import { addToolboxAction } from "../common";
import { playSound } from "../hooks";
import { openPage } from "../ui/pages";

// Where to boop the cat, in the pixels of its picture, as on Moggcord PC
const BOOP = { x: 155, y: 220, width: 70, height: 70 };

/** Whether a tap on the picture, drawn at `scale` times its own size, is on the boop */
export function isBoop(x: number, y: number, scale: number) {
    const px = x / scale, py = y / scale;
    return px >= BOOP.x && px <= BOOP.x + BOOP.width && py >= BOOP.y && py <= BOOP.y + BOOP.height;
}

// Clear of the IDs hooks' playSound gives its sounds
let nextSoundId = 7_500_000;

/**
 * Plays a link over and over with Discord's player, until the function it returns is called. Each round is prepared
 * afresh, the way playSound plays a sound, as nothing shows Discord's player can loop or stop one by itself.
 */
export function loopSound(url: string, volume: number): () => void {
    const player = NativeModules.DCDSoundManager;
    if (typeof player?.prepare !== "function") return () => { };
    let stopped = false, playing: number | undefined, next: ReturnType<typeof setTimeout> | undefined;
    const round = () => {
        const id = nextSoundId++;
        player.prepare(url, "music", id, (error: unknown, sound?: { duration?: number; }) => {
            if (error) return;
            // Closed while it was loading
            if (stopped) return void player.release?.(id);
            if (playing !== undefined) player.release?.(playing);
            playing = id;
            player.setVolume?.(id, Math.min(Math.max(volume, 0), 1));
            player.play(id);
            // Without a length it plays once
            if (sound?.duration) next = setTimeout(round, sound.duration * 1000);
        });
    };
    round();
    return () => {
        if (stopped) return;
        stopped = true;
        clearTimeout(next);
        if (playing === undefined) return;
        // Silenced first, as releasing isn't known to stop a sound that is playing
        player.setVolume?.(playing, 0);
        player.release?.(playing);
    };
}

const buttonText = () => Soggy.store.tooltipText.trim() || Soggy.name;

// The song plays while the cat is open
function SoggyPage() {
    const { store } = Soggy;
    const [size, setSize] = useState<{ width: number; height: number; }>();
    const [width, setWidth] = useState(0);
    useEffect(() => store.songVolume > 0 ? loopSound(store.songLink, store.songVolume) : undefined, []);
    return <ScrollView contentContainerStyle={{ padding: 12 }}>
        <Pressable accessibilityRole="imagebutton" accessibilityLabel={t("Soggy Cat")} onPress={({ nativeEvent }) => {
            if (store.boopVolume > 0 && size?.width && width && isBoop(nativeEvent.locationX, nativeEvent.locationY, width / size.width)) {
                playSound(store.boopLink, store.boopVolume);
            }
        }}>
            <Image
                source={{ uri: store.imageLink }}
                style={{ width: "100%", aspectRatio: size?.height ? size.width / size.height : 1 }}
                onLoad={({ nativeEvent }) => setSize(nativeEvent.source)}
                onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
            />
        </Pressable>
    </ScrollView>;
}

const openSoggy = (navigation?: any) => openPage(t("Soggy Cat"), SoggyPage, navigation);

// The soggy button on the plugin's page too, for when MoggcordToolbox is off
function OpenButton() {
    const navigation = NavigationNative.useNavigation();
    return <Button text={buttonText()} variant="primary" onPress={() => openSoggy(navigation)} />;
}

const Soggy = definePlugin({
    id: "moggcord.soggy",
    name: "Soggy",
    description: tx("Adds a soggy button to the toolbox"),
    icon: "ImageIcon",
    tags: ["Fun"],
    settings: {
        songVolume: { type: "number", label: tx("Song volume"), description: tx("Volume of the song. 0 to disable"), default: 0.25, min: 0, max: 1 },
        boopVolume: { type: "number", label: tx("Boop volume"), description: tx("Volume of the boop sound"), default: 0.2, min: 0, max: 1 },
        tooltipText: { type: "string", label: tx("Button text"), description: tx("The text on the soggy button"), default: "the soggy" },
        imageLink: { type: "string", label: tx("Image"), description: tx("URL for the image"), default: "https://equicord.org/assets/plugins/soggy/cat.png" },
        songLink: { type: "string", label: tx("Song"), description: tx("URL for the song to play"), default: "https://github.com/Equicord/Equibored/raw/main/sounds/soggy/song.mp3?raw=true" },
        boopLink: { type: "string", label: tx("Boop sound"), description: tx("URL for the boop sound"), default: "https://github.com/Equicord/Equibored/raw/main/sounds/soggy/honk.wav?raw=true" },
    },
    SettingsComponent: OpenButton,
    start({ cleanup }) {
        cleanup(addToolboxAction("soggy", { label: buttonText, icon: "ImageIcon", run: () => openSoggy() }));
    },
});

export default Soggy;
