/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Moggcord PC's list of plugins whose work Discord can see and punish (src/utils/banRisk.ts there), for the ones Moggcord
 * for Android has: acting on the account by themselves, sending many requests in a row, or telling Discord's servers
 * something that isn't true. Plugins that only change what you see aren't here. The card says so, and turning one on
 * asks first. English text, translated where it's shown.
 *
 * Moggcord's own plugins of that kind are in it too.
 */

import { tx } from "@core/i18n";

/** By plugin name, as Moggcord PC names them */
export const BAN_RISK: Readonly<Record<string, string>> = {
    AutoReact: tx("It reacts to messages by itself."),
    ScheduledMessages: tx("It sends messages by itself at the time you set."),
    SelfDestruct: tx("It deletes your messages by itself after a delay."),
    AntiDeleteMessage: tx("It sends your messages again by itself when someone deletes them."),
    AntiNickname: tx("It changes your nickname back by itself."),
    AutoDisconnectAndAutoMute: tx("It disconnects and mutes people by itself, again and again."),
    FollowUser: tx("It joins voice channels by itself."),
    WaitForSlot: tx("It joins voice channels by itself."),
    PullUserIntoVoice: tx("It moves someone into your voice channel again and again."),
    ClearMyMessages: tx("It deletes many messages in a row."),
    ExportDM: tx("It loads a whole conversation's history in one go."),
    MutualServerMembers: tx("It asks Discord for whole member lists."),
    SplitLargeMessages: tx("It sends several messages in a row."),
    FileSplitter: tx("It sends several messages in a row."),
    SpotifyLyricsStatus: tx("It changes your status every few seconds."),
    FakeDeafen: tx("It tells Discord's servers you're muted or deafened when you aren't."),
    "Platform Spoofer": tx("It tells Discord's servers you're on another device."),
    Experiments: tx("It turns on features Discord hasn't released."),
    AutoReply: tx("It sends messages by itself."),
    AutoResponder: tx("It sends messages by itself."),
    FollowMe: tx("It moves someone between voice channels again and again."),
    LockGroup: tx("It removes people from a group by itself."),
    LeaveAllServers: tx("It leaves many servers in a row."),
    BulkFriendRemove: tx("It removes many friends in a row."),
    MuteAllServers: tx("It changes the settings of all your servers in a row."),
    ClanSwitcher: tx("It changes your server tag by itself, again and again."),
    SilentDelete: tx("It edits and deletes many of your messages in a row."),
    VoiceChatUtilities: tx("It moves, mutes or disconnects a whole voice channel at once."),
};

export const BAN_RISK_LEAD = tx("Discord can suspend accounts for this.");

/** Why turning a built-in plugin on can get the account suspended, or undefined when it can't */
export const banRiskOf = (plugin: { name: string; moggcord?: boolean; }) =>
    plugin.moggcord && Object.prototype.hasOwnProperty.call(BAN_RISK, plugin.name) ? BAN_RISK[plugin.name] : undefined;
