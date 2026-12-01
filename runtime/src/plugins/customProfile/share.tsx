/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * Sharing Custom Profiles with the community: posting your look in the Moggcord server's #profiles, and previewing
 * and applying a look someone posted (long-press their message). An applied look only changes how you see your own
 * profile, like everything else in CustomProfile; your names, email and phone stay as they are.
 */

import { t } from "@core/i18n";
import { findAssetId } from "@lib/api/assets";
import { dismissAlert, openAlert } from "@lib/ui/alerts";
import { showToast } from "@lib/ui/toasts";
import { AlertActionButton, AlertModal, Button, Stack, Text } from "@metro/common/components";
import { Image, View } from "react-native";

import { toastError } from "../hooks";
import { shareInCommunity } from "../shared/community";
import { prompt } from "../ui/dialogs";
import { BADGES, type CustomProfileData, getDecorationUrl } from "./data";
import { lookOf, readLook, withLook } from "./look";
import { accountData, myId, presetsOf, saveAccount, setPresets } from "./store";

let alertCount = 0;
// An alert opened right after another one closes only shows once that one is gone
const later = (run: () => void) => setTimeout(() => {
    try {
        run();
    } catch (e) {
        toastError(e);
    }
}, 350);

/** Asks for a name, then shows the post that shares the profile's look in #profiles */
export function shareProfile(data: CustomProfileData) {
    const { look, leftOut } = lookOf(data);
    if (!Object.keys(look).length) throw new Error(t("Set up your Custom Profile first, then share it"));
    prompt({
        title: t("Name this profile"),
        description: t("Everyone in #profiles sees this name."),
        placeholder: t("Neon night"),
        confirm: t("Next"),
        onSubmit: name => later(() => {
            const notes = [t("Others can apply this look to their own profile. Only they see it there.")];
            if (leftOut.includes("names")) notes.push(t("Your names stay private."));
            if (leftOut.includes("contact")) notes.push(t("Email and phone stay private."));
            if (leftOut.includes("pictures")) notes.push(t("Pictures from your phone aren't shared. Use image links to share them."));
            shareInCommunity("profile", name, { v: 1, look }, notes);
        }),
    });
}

const hex = (color: number) => "#" + color.toString(16).padStart(6, "0");

function Preview({ look }: { look: CustomProfileData; }) {
    const badges = BADGES.filter(badge => (look.badgeFlags ?? 0) & badge.flag).length + (look.customBadgeIds?.length ?? 0)
        + Object.values(look.tieredBadges ?? {}).filter(tier => tier >= 0).length;
    const details = [
        look.pronouns,
        badges ? t("{count} badges", { count: badges }) : "",
        look.nitro || (look.nitroLevel ?? -1) >= 0 ? t("Nitro") : "",
        look.decorationAsset ? t("Avatar decoration") : "",
        look.profileEffectId ? t("Profile effect") : "",
        look.createdAt ? t("Member since {date}", { date: look.createdAt }) : "",
    ].filter(Boolean).join(" · ");
    const background = look.accentColor !== undefined ? hex(look.accentColor) : "#5865f2";
    return <Stack spacing={10}>
        <View style={{ height: 96, borderRadius: 12, overflow: "hidden", backgroundColor: background }}>
            {look.banner ? <Image source={{ uri: look.banner }} style={{ width: "100%", height: "100%" }} resizeMode="cover" /> : null}
            {!look.banner && look.accentColor2 !== undefined
                ? <View style={{ position: "absolute", right: 0, top: 0, bottom: 0, width: "45%", backgroundColor: hex(look.accentColor2) }} />
                : null}
        </View>
        {look.avatar || look.decorationAsset ? <View style={{ marginTop: -46, marginLeft: 12, width: 72, height: 72 }}>
            {look.avatar ? <Image source={{ uri: look.avatar }} style={{ position: "absolute", left: 6, top: 6, width: 60, height: 60, borderRadius: 30 }} /> : null}
            {look.decorationAsset ? <Image source={{ uri: getDecorationUrl(look.decorationAsset) }} style={{ width: 72, height: 72 }} /> : null}
        </View> : null}
        {details ? <Text variant="text-sm/semibold" color="text-default">{details}</Text> : null}
        {look.bio ? <Text variant="text-sm/medium" color="text-muted" lineClamp={4}>{look.bio}</Text> : null}
        <Text variant="text-xs/medium" color="text-muted">{t("Applying it only changes how you see your own profile. Your names, email and phone stay as they are.")}</Text>
    </Stack>;
}

function apply(look: CustomProfileData, enableCustomProfile: () => unknown) {
    const me = myId();
    if (!me) throw new Error(t("No account is logged in"));
    saveAccount(me, withLook(accountData(me), look));
    enableCustomProfile();
    showToast(t("Profile applied. Only you see it."), findAssetId("CheckmarkLargeIcon"));
}

function saveAsPreset(title: string, look: CustomProfileData) {
    const me = myId();
    if (!me) throw new Error(t("No account is logged in"));
    setPresets(me, [...presetsOf(me), { name: (title || t("Shared profile")).slice(0, 32), data: withLook(accountData(me), look) }]);
    showToast(t("Saved as a preset in Custom Profile"), findAssetId("CheckmarkLargeIcon"));
}

/** Shows a look someone shared, with buttons to apply it or keep it as a preset */
export function previewSharedProfile(title: string, payload: Record<string, unknown>, enableCustomProfile: () => unknown) {
    const raw = payload.look;
    const look = readLook(raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {});
    if (!Object.keys(look).length) throw new Error(t("This shared profile is empty or damaged"));
    const id = `moggcord-profile-preview-${++alertCount}`;
    const run = (action: () => void) => () => {
        dismissAlert(id);
        try {
            action();
        } catch (e) {
            toastError(e);
        }
    };
    openAlert(id, <AlertModal
        title={title || t("Shared profile")}
        extraContent={<Preview look={look} />}
        actions={<Stack>
            <Button text={t("Use as my profile")} variant="primary" onPress={run(() => apply(look, enableCustomProfile))} />
            <Button text={t("Save as preset")} variant="secondary" onPress={run(() => saveAsPreset(title, look))} />
            <AlertActionButton text={t("Cancel")} variant="secondary" />
        </Stack>}
    />);
}
