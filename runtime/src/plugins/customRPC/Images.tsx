/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * CustomRPC's images from the phone: Discord only shows images it can fetch from a link, so a picked image is
 * uploaded to Catbox, the free host BigFileUpload also uses, and its link goes into the image setting.
 * Below them, while CustomRPC is on, a preview of the status as your profile shows it.
 */

import { t, tx } from "@core/i18n";
import { useProxy } from "@core/vendetta/storage";
import { findAssetId } from "@lib/api/assets";
import { showToast } from "@lib/ui/toasts";
import { Button, Card, Stack, Text } from "@metro/common/components";
import { useEffect, useState } from "react";
import { ActivityIndicator, Image, View } from "react-native";

import { isMoggcordPluginRunning } from "../api";
import { pickFile, uploadToCatbox, type UploadSettings } from "../bigFileUpload/upload";
import { toastError } from "../hooks";

type Slot = "largeImage" | "smallImage";

/** Picks an image from the phone and gives back its public link; undefined when the user backs out */
export async function chooseImage(): Promise<string | undefined> {
    const file = await pickFile("photo");
    if (!file) return;
    showToast(t("Uploading the image…"), findAssetId("UploadIcon"));
    const link = (await uploadToCatbox(file, { catboxUserHash: "" } as UploadSettings)).trim();
    return link;
}

function ImageRow({ store, slot, label }: { store: Record<Slot, string>; slot: Slot; label: string; }) {
    const [busy, setBusy] = useState(false);
    const value = store[slot].trim();
    const choose = async () => {
        setBusy(true);
        try {
            const link = await chooseImage();
            if (link) store[slot] = link;
        } catch (e) {
            toastError(e);
        } finally {
            setBusy(false);
        }
    };
    return <Stack spacing={8}>
        <Text variant="text-md/semibold">{label}</Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
            {value && /^https?:\/\//.test(value)
                ? <Image source={{ uri: value }} resizeMode="cover" style={{ width: 56, height: 56, borderRadius: 8 }} />
                : null}
            <View style={{ flex: 1, flexDirection: "row", gap: 8 }}>
                {busy
                    ? <ActivityIndicator />
                    : <Button size="sm" variant="secondary" text={t("Choose an image")} icon={findAssetId("ImageIcon")} onPress={choose} grow={true} />}
                {value && !busy
                    ? <Button size="sm" variant="destructive" text={t("Remove")} icon={findAssetId("TrashIcon")} onPress={() => { store[slot] = ""; }} grow={true} />
                    : null}
            </View>
        </View>
    </Stack>;
}

const HEADERS: Record<string, string> = { 0: tx("Playing"), 2: tx("Listening to"), 3: tx("Watching"), 5: tx("Competing in") };
const isLink = (value: string) => /^https?:\/\//.test(value);

/** "1:05" or "1:02:05", like the time Discord counts up on an activity */
export function elapsed(seconds: number) {
    const s = Math.max(0, Math.floor(seconds));
    const parts = [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60];
    const [h, m, sec] = parts.map(n => String(n).padStart(2, "0"));
    return parts[0] ? `${parts[0]}:${m}:${sec}` : `${parts[1]}:${sec}`;
}

/** The status as others see it on your profile, drawn from the settings as they are now */
export function Preview({ store }: { store: any; }) {
    const [started] = useState(Date.now);
    const [now, setNow] = useState(Date.now);
    useEffect(() => {
        if (!store.showElapsed) return;
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [store.showElapsed]);
    const large = store.largeImage.trim(), small = store.smallImage.trim();
    const lines = [store.details, store.state].map((line: string) => line.trim()).filter(Boolean);
    const buttons = [store.button1Text, store.button2Text].map((text: string, i: number) => [text.trim(), store[`button${i + 1}Url`].trim()])
        .filter(([text, url]) => text && isLink(url)).map(([text]) => text);
    return <Stack spacing={8}>
        <Text variant="text-md/semibold">{t("Preview")}</Text>
        <Card>
            <Stack spacing={10}>
                <Text variant="text-xs/bold" color="text-muted">{t(HEADERS[store.type] ?? HEADERS[0])}</Text>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                    {isLink(large) && <View style={{ width: 72, height: 72 }}>
                        <Image source={{ uri: large }} resizeMode="cover" style={{ width: 72, height: 72, borderRadius: 10 }} />
                        {isLink(small) && <Image source={{ uri: small }} resizeMode="cover"
                            style={{ position: "absolute", right: -4, bottom: -4, width: 26, height: 26, borderRadius: 13 }} />}
                    </View>}
                    <View style={{ flex: 1 }}>
                        <Text variant="text-md/semibold" numberOfLines={1}>{store.name.trim() || "Moggcord"}</Text>
                        {lines.map((line: string, i: number) => <Text key={i} variant="text-sm/medium" color="text-muted" numberOfLines={1}>{line}</Text>)}
                        {store.showElapsed && <Text variant="text-sm/medium" color="text-muted">
                            {t("{time} elapsed", { time: elapsed((now - started) / 1000) })}
                        </Text>}
                    </View>
                </View>
                {buttons.map((text: string, i: number) => <Button key={i} size="sm" variant="secondary" text={text} onPress={() => { }} />)}
            </Stack>
        </Card>
    </Stack>;
}

export default function Images({ store }: { store: any; }) {
    useProxy(store);
    return <Stack spacing={16} style={{ paddingHorizontal: 16, paddingVertical: 12 }}>
        <ImageRow store={store} slot="largeImage" label={t("Large image")} />
        <ImageRow store={store} slot="smallImage" label={t("Small image")} />
        <Text variant="text-sm/medium" color="text-muted">
            {t("Images from your phone are uploaded to catbox.moe, so Discord can show them. Anyone with the link can see them, like everyone sees your status.")}
        </Text>
        {isMoggcordPluginRunning("moggcord.custom-rpc") && <Preview store={store} />}
    </Stack>;
}
