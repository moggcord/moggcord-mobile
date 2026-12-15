/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Your presence: rich presence, saved statuses, and how Discord treats you as idle.
 *
 * What more than one of the CustomRPC, LastFMRichPresence and MusicRichPresence plugins uses.
 */

import { tx } from "@core/i18n";
import { FluxDispatcher } from "@metro/common";

import { subscribe } from "../common";
import { api } from "../hooks";

const assetCache = new Map<string, string>();

// Any real application can put a picture on Discord's media proxy, and the "mp:" path it gets works for every
// activity; this one (the Last.fm presence's) is used when you haven't given your own
export const ASSET_APP = "1108588077900898414";

/** Discord shows outside images through its media proxy; an "mp:" path points there */
export async function externalAsset(appId: string, url: string): Promise<string | undefined> {
    if (!/^https?:\/\//.test(url)) return url || undefined;
    if (assetCache.has(url)) return assetCache.get(url);
    const [asset] = await api("post", `/applications/${appId}/external-assets`, { urls: [url] });
    const path: string | undefined = asset?.external_asset_path;
    if (!path) return;
    const value = `mp:${path.replace(/^https:\/\/media\.discordapp\.net\//, "")}`;
    assetCache.set(url, value);
    return value;
}

// What the plugins show now, sent again whenever Discord connects. A presence lives on the gateway connection: when
// the app is closed or the connection drops it's gone, and one set while Discord was still starting can get lost.
const shown = new Map<string, Record<string, unknown>>();
let stopListening: (() => void) | undefined;
let resendTimer: ReturnType<typeof setTimeout> | undefined;

function resendSoon() {
    clearTimeout(resendTimer);
    // Discord sends its own presence as it connects; ours goes after it
    resendTimer = setTimeout(() => {
        for (const [socketId, activity] of shown) dispatchActivity(socketId, { ...activity });
    }, 3000);
}

function dispatchActivity(socketId: string, activity: Record<string, unknown>) {
    try {
        FluxDispatcher.dispatch({ type: "LOCAL_ACTIVITY_UPDATE", activity, socketId });
    } catch (e) {
        console.error("[Moggcord] Couldn't set an activity", e);
    }
}

export function setActivity(socketId: string, activity: Record<string, unknown> | null) {
    if (activity) shown.set(socketId, activity);
    else shown.delete(socketId);
    if (shown.size && !stopListening) {
        const stops = ["CONNECTION_OPEN", "RESUMED"].map(type => subscribe(type, resendSoon));
        stopListening = () => stops.forEach(stop => stop());
    } else if (!shown.size && stopListening) {
        stopListening();
        stopListening = undefined;
        clearTimeout(resendTimer);
    }
    dispatchActivity(socketId, activity ?? {});
}

export const LASTFM_APP = ASSET_APP;

// The labels the presets page shows for statuses
void [tx("Do Not Disturb"), tx("Idle"), tx("Invisible"), tx("Online")];
