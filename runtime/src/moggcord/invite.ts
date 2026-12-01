import { findByProps } from "@metro";
import { Linking } from "react-native";

const invitePattern = /^https:\/\/(?:discord\.gg|discord\.com\/invite)\/[\w-]+$/;

/**
 * Opens a Discord invite the way a tap on it in chat does: Discord shows its own invite screen, and the user decides
 * there whether to join. Nothing here accepts an invite.
 */
export async function openInvite(url: string) {
    if (!invitePattern.test(url)) throw new Error("Only Discord invite links open here");
    // Discord's own link handler (lib/native/Linking) shows invites inside the app. Linking.openURL leaves the link to
    // the system, which can open a browser instead.
    const discordLinks = findByProps("openURL", "openURLExternally");
    if (typeof discordLinks?.openURL === "function") return discordLinks.openURL(url);
    return Linking.openURL(url);
}
