/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * What PrivacyCurtain asks the loader for. The loader keeps it for the next start, before plugins run.
 */

import { callLoaderMethod, callLoaderMethodAsync } from "@lib/api/native/modules";
import { settings } from "@lib/api/settings";

export type Mode = "off" | "recents" | "all";

/** Through the loader's synchronous bridge, or its asynchronous one when the first isn't there */
export async function setMode(mode: Mode) {
    let result: string;
    try {
        result = callLoaderMethod<string>("moggcord.screenPrivacy.set", mode);
    } catch {
        result = await callLoaderMethodAsync<string>("moggcord.screenPrivacy.set", mode);
    }
    settings.screenHidden = mode !== "off";
    return result;
}

/** The screen as it is without the plugin, when it was hidden and the plugin is off now without having run */
export async function showScreenAgain() {
    if (!settings.screenHidden) return;
    await setMode("off").catch(e => console.warn("[Moggcord] The screen couldn't be shown again", e));
}
