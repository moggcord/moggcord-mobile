/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Endcord PC's NoTrack: Discord's analytics, metrics and crash reports aren't collected or sent. The loader already
 * blocks the native crash reporters; this covers what Discord's own code reports.
 */

import { tx } from "@core/i18n";
import { instead } from "@lib/api/patcher";
import { findByPropsLazy } from "@metro";
import { patchWhenLoaded } from "@metro/lazy";

import { definePlugin } from "../api";
import { onAction } from "../common";

// Patched when Discord loads them, so this plugin loads nothing early
const Analytics = findByPropsLazy("AnalyticsActionHandlers", "trackMaker");
const NetworkAnalytics = findByPropsLazy("trackNetworkAction");
const Impressions = findByPropsLazy("trackImpression");
const VoiceAnalytics = findByPropsLazy("trackWithMetadata", "getVoiceStateMetadata");
const Metrics = findByPropsLazy("_metrics", "_intervalId");
const SentryInit = findByPropsLazy("initSentry");
const Sentry = findByPropsLazy("profiledRootComponent", "addBreadcrumb");
const HTTP = findByPropsLazy("HTTP", "getAPIBaseURL");

/** Where Discord uploads analytics events and metrics, with or without the API version in front */
const TELEMETRY = /^(?:\/api(?:\/v\d+)?)?\/(?:science|metrics(?:\/v2)?)\/?$/;

const noop = () => { };

interface TrackAction {
    /** Called once the event is sent, by Discord's handler that this plugin stands in for */
    resolve?(): void;
}

/**
 * Discord's tracking functions return a promise that settles once the event is sent, and some of its code goes on from
 * there with .then(). One that returned nothing threw at that point instead, which could stop what came after, like
 * finishing signing in. These answer as if the event was sent.
 */
const sent = () => Promise.resolve();

/** Replaces the module's functions that exist with ones that do nothing; the rest may be gone from this Discord */
const silence = (module: any, keys: string[], replacement: (...args: any[]) => unknown = noop) => keys
    .filter(key => typeof module?.[key] === "function")
    .map(key => instead(key, module, replacement));

export default definePlugin({
    id: "moggcord.no-track",
    name: "NoTrack",
    description: tx("Stops Discord from collecting analytics, metrics and crash reports about how you use the app"),
    icon: "AnalyticsIcon",
    tags: ["Privacy"],
    enabledByDefault: true,
    start({ cleanup }) {
        const silenceWhenLoaded = (module: any, keys: string[], replacement?: (...args: any[]) => unknown) => patchWhenLoaded(module, loaded => {
            const unpatches = silence(loaded, keys, replacement);
            return () => unpatches.forEach(unpatch => unpatch());
        });

        cleanup(
            silenceWhenLoaded(Analytics, ["track"], sent),
            patchWhenLoaded(Analytics, ({ AnalyticsActionHandlers: handlers }) => {
                const unpatches = silence(handlers, ["handleTrack", "handleFingerprint"]);
                return () => unpatches.forEach(unpatch => unpatch());
            }),
            silenceWhenLoaded(NetworkAnalytics, ["trackNetworkAction"], sent),
            // Only the function: the module's default is a hook, which must keep calling the same hooks while mounted
            silenceWhenLoaded(Impressions, ["trackImpression"], sent),
            silenceWhenLoaded(VoiceAnalytics, ["trackWithMetadata"], sent),
            silenceWhenLoaded(Metrics, ["increment", "distribution"]),
            // Who you are and what you did, kept for crash reports
            silenceWhenLoaded(SentryInit, ["initSentry"]),
            silenceWhenLoaded(Sentry, ["addBreadcrumb", "setUser", "setTags", "setExtra"]),
            // Anything else that still reaches the upload endpoints is answered here instead of being sent
            patchWhenLoaded(HTTP, http => {
                const unpatches = [http.HTTP, http].map(client => instead("post", client, (args, orig) => {
                    const url = typeof args[0] === "string" ? args[0] : args[0]?.url;
                    if (typeof url === "string" && TELEMETRY.test(url)) return Promise.resolve({ ok: true, status: 204, headers: {}, body: null });
                    return orig(...args);
                }));
                return () => unpatches.forEach(unpatch => unpatch());
            }),
            // Some of Discord waits for a tracked event to be sent before going on
            onAction<TrackAction>("TRACK", action => {
                action.resolve?.();
                return false;
            }),
        );
    },
});
