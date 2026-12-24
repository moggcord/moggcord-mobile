import { startBootGuard, watchForStableStart } from "@core/debug/bootGuard";
import { enabledPluginIds, enterSafeModeAfterCrashes, showCrashSafeModeNotice } from "@core/debug/crashSafeMode";
import noteCrashes from "@core/debug/patches/noteCrashes";
import { isSafeMode, leaveOldSafeMode, normalizeSafeModeSetting } from "@core/debug/safeMode";
import initFixes from "@core/fixes";
import { initOverlayHost } from "@core/overlay";
import { takeDailySnapshot } from "@core/snapshots";
import { markReady, step } from "@core/timings";
import { initVendettaObject } from "@core/vendetta/api";
import { awaitStorage } from "@core/vendetta/storage";
import { initPlugins, isPluginEnabled, updatePlugins } from "@lib/addons/plugins";
import { initThemes } from "@lib/addons/themes";
import { confirmMobileTheme } from "@lib/addons/themes/colors/mobile";
import { patchCommands } from "@lib/api/commands";
import { injectFluxInterceptor } from "@lib/api/flux";
import { patchJsx } from "@lib/api/react/jsx";
import { settings } from "@lib/api/settings";
import { invalidateMetroCache } from "@metro/internals/caches";
import { showScreenAgain } from "@plugins/privacyCurtain/screen";
import { patchSettings } from "@ui/settings";
import { confirmRuntimeUpdate, initMoggcordSettings } from "./moggcord";
import * as lib from "./lib";

/** How long the plugins may take to start before everything after them goes on without the ones that aren't done */
const PLUGIN_START_TIME = 10_000;

export default async () => {
    // Each part starts on its own: one that fails used to stop all the others, so Moggcord's settings and plugins were
    // gone, and as it was mostly a stale module index, it stayed that way at every start until Moggcord was reinstalled
    const failed: string[] = [];
    const attempt = async <T>(name: string, run: () => T, timed = true): Promise<Awaited<T> | undefined> => {
        try {
            return await (timed ? step(name, run) : run());
        } catch (error) {
            failed.push(name);
            console.error(`[Moggcord] Starting ${name} failed`, error);
        }
    };
    const keep = (cleanup: unknown) => typeof cleanup === "function" && lib.unload.push(cleanup as () => void);

    const overlay = initOverlayHost();
    if (overlay) lib.unload.push(overlay);
    window.bunny = lib;
    // Counted before any plugin or theme runs: three starts in a row that don't come up mean safe mode
    const boot = await attempt("boot guard", async () => {
        await awaitStorage(settings);
        normalizeSafeModeSetting();
        leaveOldSafeMode();
        const state = await startBootGuard(isSafeMode);
        if (state.safeModeFromCrashes) await enterSafeModeAfterCrashes();
        return state;
    });
    keep(await attempt("themes", initThemes));
    (await Promise.all([
        attempt("flux", injectFluxInterceptor),
        attempt("settings", patchSettings),
        attempt("commands", patchCommands),
        attempt("jsx", patchJsx),
        attempt("vendetta", initVendettaObject),
        attempt("fixes", initFixes),
        attempt("crash notes", noteCrashes),
        attempt("plugins", updatePlugins),
    ])).forEach(keep);
    await attempt("Moggcord settings", initMoggcordSettings, false);
    // One that never finishes would leave this start unconfirmed, and three of those mean safe mode
    await attempt("plugin start", () => Promise.race([initPlugins(), new Promise<void>(resolve => setTimeout(resolve, PLUGIN_START_TIME))]), false);
    // The loader remembers it by itself, so a backup or safe mode that leaves the plugin off has to say so
    if (isSafeMode() || !isPluginEnabled("moggcord.privacy-curtain")) await attempt("screen privacy", showScreenAgain, false);
    if (failed.length) invalidateMetroCache(failed.join(", "));
    markReady();
    // The start counts as one that came up once Discord stays up; with the plugins on then, outside safe mode
    watchForStableStart(() => isSafeMode() ? null : enabledPluginIds(), () => {
        // Settings that came up fine are the ones worth going back to
        if (!isSafeMode()) takeDailySnapshot().catch(error => console.warn("[Moggcord] Couldn't keep today's copy of the settings", error));
    });
    // After Discord has drawn its first screen, where an alert can show
    if (boot?.safeModeFromCrashes) setTimeout(() => {
        try { showCrashSafeModeNotice(boot); }
        catch (error) { console.warn("[Moggcord] Couldn't say why Moggcord started in safe mode", error); }
    }, 5000);
    // A candidate becomes permanent only after initialization and a short successful app startup.
    setTimeout(async () => {
        confirmMobileTheme().catch(error => console.warn("[Moggcord] Theme startup confirmation failed", error));
        try { await confirmRuntimeUpdate(); }
        catch (error) { console.warn("[Moggcord] Update startup confirmation failed", error); }
    }, 5000);
};
