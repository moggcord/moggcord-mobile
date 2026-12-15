/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * CustomRPC's images from the phone: Discord only shows images it can fetch from a link, so a picked image is
 * uploaded to Catbox, the free host BigFileUpload also uses, and its link goes into the image setting.
 */

import { t } from "@core/i18n";
import { useProxy } from "@core/vendetta/storage";
import { findAssetId } from "@lib/api/assets";
import { showToast } from "@lib/ui/toasts";
import { Button, Stack, Text } from "@metro/common/components";
import { useState } from "react";
import { ActivityIndicator, Image, View } from "react-native";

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

export default function Images({ store }: { store: any; }) {
    useProxy(store);
    return <Stack spacing={16} style={{ paddingHorizontal: 16, paddingVertical: 12 }}>
        <ImageRow store={store} slot="largeImage" label={t("Large image")} />
        <ImageRow store={store} slot="smallImage" label={t("Small image")} />
        <Text variant="text-sm/medium" color="text-muted">
            {t("Images from your phone are uploaded to catbox.moe, so Discord can show them. Anyone with the link can see them, like everyone sees your status.")}
        </Text>
    </Stack>;
}
