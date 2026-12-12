/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * Sharing Custom Profiles with other Moggcord users, on phones and PCs: saving shares your profile in the Moggcord
 * server's profiles channel (see sharing.ts), and a profile someone shared can be previewed and copied by long-pressing
 * its message. A copied look only changes how you see your own profile, and it's never shared as yours.
 */

import { t } from "@core/i18n";
import { findAssetId } from "@lib/api/assets";
import { dismissAlert, openAlert } from "@lib/ui/alerts";
import { showToast } from "@lib/ui/toasts";
import { findByProps } from "@metro";
import { FluxUtils } from "@metro/common";
import { AlertActionButton, AlertModal, Button, Stack, Text } from "@metro/common/components";
import { useEffect } from "react";
import { Image, View } from "react-native";

import { getStore } from "../common";
import { toastError } from "../hooks";
import { askToJoin } from "../shared/community";
import { profileDetails } from "./card";
import { type CustomProfileData, hasAnyCustomData } from "./data";
import { decorationUrl } from "./decorations";
import { withLook } from "./look";
import { PROFILES_CHANNEL_ID, PROFILES_GUILD_ID, writeProfileMessage } from "./profileMessage";
import { askJoinOnce, isInProfilesServer, publishProfile, sharingRetryAt } from "./sharing";
import { accountData, getProfileDataFor, keepAsPreset, myId, presetsOf, saveAccount, setPresets } from "./store";

let alertCount = 0;

/** A profile as it may be shared: one that's set up and isn't a copy of someone else's */
export const sharable = (data: CustomProfileData | null | undefined) => data && !data.copiedUserId && hasAnyCustomData(data) ? data : null;

/**
 * Shares the signed-in account's profile as it's saved, or takes it back when there's none, and says how that went.
 * `manual` when the user asked to share it, rather than saving it
 */
export async function shareMyProfile(manual = false) {
    const me = myId();
    if (!me) throw new Error(t("No account is logged in"));
    const data = sharable(getProfileDataFor(me));
    if (manual && !data) throw new Error(t("Set up your Custom Profile first, then share it"));
    const result = await publishProfile(me, data);
    if (result === "not-member") {
        if (data && (manual || askJoinOnce())) askToJoin();
    } else if (result === "too-long") {
        showToast(t("Your profile is too long to share. Shorten it a little and save again."), findAssetId("CircleXIcon-primary"));
    } else if (result === "later") {
        const minutes = Math.max(1, Math.ceil((sharingRetryAt() - Date.now()) / 60000));
        showToast(t("Saved. Other Moggcord users see this change in {minutes} min.", { minutes }), findAssetId("ClockIcon"));
    } else if (result === "failed") {
        showToast(t("Couldn't share your profile with other Moggcord users. It's saved, and it's shared the next time you save."), findAssetId("CircleXIcon-primary"));
    } else if (data && writeProfileMessage(data).picturesLeftOut) {
        showToast(t("Pictures from your phone aren't shared. Use links to pictures on Discord to share them."), findAssetId("CircleInformationIcon-primary"));
    } else if (manual) {
        showToast(t("Shared in #{channel}", { channel: "profiles" }), findAssetId("CheckmarkLargeIcon"));
    }
}

const hex = (color: number) => "#" + color.toString(16).padStart(6, "0");
const COLLECTIBLE_PROFILE_EFFECT = 1;
const COLLECTIBLE_PROFILE_FRAME = 3;
const BANNER_SIZE = 600;
const AVATAR_SIZE = 128;

// The shop item behind a skuId, as Discord has it. Discord looks up a single product the same way when a profile shows it
function useShopItem(skuId: string | undefined): any {
    const store = getStore("CollectiblesCategoryStore");
    const item = FluxUtils.useStateFromStores(store ? [store] : [], () => skuId ? store?.getProduct?.(skuId)?.items?.[0] : undefined);
    useEffect(() => {
        if (!skuId || item) return;
        Promise.resolve().then(() => findByProps("fetchCollectiblesProduct")?.fetchCollectiblesProduct?.(skuId))
            .catch(e => console.error("[Moggcord] CustomProfile couldn't load a shop product", e));
    }, [skuId]);
    return item;
}

// A profile frame is drawn from layers around the profile; the preview shows the ornament on top, like Moggcord PC's tiles
function frameUrl(skuId: string, layers: any[] | undefined) {
    const placed = (anchor: string) => layers?.find(layer => layer?.type === "staple" && layer.anchor === anchor);
    const layer = placed("top") ?? placed("bottom") ?? layers?.find(layer => layer?.type === "staple") ?? layers?.[0];
    return layer?.id ? `https://cdn.discordapp.com/media/v1/collectibles-shop/${skuId}/${layer.id}/static` : undefined;
}

function Preview({ look, from }: { look: CustomProfileData; from: string; }) {
    // What the look leaves unset shows as on the author's own Discord profile, like it does in their profile
    const profileStore = getStore("UserProfileStore");
    const profile = FluxUtils.useStateFromStores(profileStore ? [profileStore] : [], () => profileStore?.getUserProfile?.(from));
    const author = getStore("UserStore")?.getUser?.(from);
    const effect = useShopItem(look.profileEffectId);
    const frame = useShopItem(look.profileFrameId);

    const details = [look.pronouns, ...profileDetails(look)].filter(Boolean).join(" · ");
    const [top, bottom] = look.accentColor != null ? [look.accentColor, look.accentColor2] : profile?.themeColors ?? [profile?.accentColor];
    const banner = look.banner ?? (typeof profile?.banner === "string" && !profile.banner.startsWith("moggcord_")
        ? findByProps("getUserBannerURL")?.getUserBannerURL?.({ id: from, banner: profile.banner, canAnimate: false, size: BANNER_SIZE })
        : undefined);
    const avatar = look.avatar ?? author?.getAvatarURL?.(undefined, AVATAR_SIZE);
    const effectSrc = effect?.type === COLLECTIBLE_PROFILE_EFFECT ? effect.staticFrameSrc || effect.reducedMotionSrc || effect.thumbnailPreviewSrc : undefined;
    const frameSrc = frame?.type === COLLECTIBLE_PROFILE_FRAME && look.profileFrameId ? frameUrl(look.profileFrameId, frame.layers) : undefined;
    return <Stack spacing={10}>
        <View style={{ height: 96, borderRadius: 12, overflow: "hidden", backgroundColor: top != null ? hex(top) : "#5865f2" }}>
            {banner ? <Image source={{ uri: banner }} style={{ width: "100%", height: "100%" }} resizeMode="cover" /> : null}
            {!banner && bottom != null
                ? <View style={{ position: "absolute", right: 0, top: 0, bottom: 0, width: "45%", backgroundColor: hex(bottom) }} />
                : null}
            {frameSrc ? <Image source={{ uri: frameSrc }} style={{ position: "absolute", width: "100%", height: "100%" }} resizeMode="contain" /> : null}
            {effectSrc ? <Image source={{ uri: effectSrc }} style={{ position: "absolute", width: "100%", aspectRatio: 450 / 880 }} resizeMode="cover" /> : null}
        </View>
        {avatar || look.decorationAsset ? <View style={{ marginTop: -46, marginLeft: 12, width: 72, height: 72 }}>
            {avatar ? <Image source={{ uri: avatar }} style={{ position: "absolute", left: 6, top: 6, width: 60, height: 60, borderRadius: 30 }} /> : null}
            {look.decorationAsset ? <Image source={{ uri: decorationUrl(look.decorationAsset) }} style={{ width: 72, height: 72 }} /> : null}
        </View> : null}
        {details ? <Text variant="text-sm/semibold" color="text-default">{details}</Text> : null}
        {look.bio ? <Text variant="text-sm/medium" color="text-muted" lineClamp={4}>{look.bio}</Text> : null}
        <Text variant="text-xs/medium" color="text-muted">{t("Applying it only changes how you see your own profile. Your names, email and phone stay as they are.")}</Text>
    </Stack>;
}

/** Moggcord PC's "Copy profile": a shared look becomes yours to see, and your own profile is kept as a preset */
export function applySharedProfile(look: CustomProfileData, from: string, enableCustomProfile: () => unknown) {
    const me = myId();
    if (!me) throw new Error(t("No account is logged in"));
    keepAsPreset(me, t("My profile before copying"));
    saveAccount(me, { ...withLook(accountData(me), look), copiedUserId: from });
    enableCustomProfile();
    showToast(t("Profile applied. Only you see it."), findAssetId("CheckmarkLargeIcon"));
    // A copy isn't shared as yours, so the profile shared before it is taken back
    shareMyProfile().catch(toastError);
}

function saveAsPreset(title: string, look: CustomProfileData, from: string) {
    const me = myId();
    if (!me) throw new Error(t("No account is logged in"));
    setPresets(me, [...presetsOf(me), { name: (title || t("Shared profile")).slice(0, 32), data: { ...withLook(accountData(me), look), copiedUserId: from } }]);
    showToast(t("Saved as a preset in Custom Profile"), findAssetId("CheckmarkLargeIcon"));
}

/** Opens the profiles channel, where saving shares your profile, or offers to join the Moggcord server first */
export function openProfilesChannel() {
    if (!isInProfilesServer()) return askToJoin();
    findByProps("transitionToGuild")?.transitionToGuild?.(PROFILES_GUILD_ID, PROFILES_CHANNEL_ID);
}

/** Shows a look someone shared, checked with readLook, with buttons to apply it or keep it as a preset */
export function previewSharedProfile(title: string, look: CustomProfileData, from: string, enableCustomProfile: () => unknown) {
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
        extraContent={<Preview look={look} from={from} />}
        actions={<Stack>
            <Button text={t("Use as my profile")} variant="primary" onPress={run(() => applySharedProfile(look, from, enableCustomProfile))} />
            <Button text={t("Save as preset")} variant="secondary" onPress={run(() => saveAsPreset(title, look, from))} />
            <AlertActionButton text={t("Cancel")} variant="secondary" />
        </Stack>}
    />);
}
