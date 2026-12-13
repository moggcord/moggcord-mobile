import initFixes from "@core/fixes";
import { initOverlayHost } from "@core/overlay";
import { markReady, step } from "@core/timings";
import { initVendettaObject } from "@core/vendetta/api";
import { initPlugins, updatePlugins } from "@lib/addons/plugins";
import { initThemes } from "@lib/addons/themes";
import { confirmMobileTheme } from "@lib/addons/themes/colors/mobile";
import { patchCommands } from "@lib/api/commands";
import { injectFluxInterceptor } from "@lib/api/flux";
import { patchJsx } from "@lib/api/react/jsx";
import { invalidateMetroCache } from "@metro/internals/caches";
import { patchSettings } from "@ui/settings";
import { confirmRuntimeUpdate, initMoggcordSettings } from "./moggcord";
import * as lib from "./lib";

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
    keep(await attempt("themes", initThemes));
    (await Promise.all([
        attempt("flux", injectFluxInterceptor),
        attempt("settings", patchSettings),
        attempt("commands", patchCommands),
        attempt("jsx", patchJsx),
        attempt("vendetta", initVendettaObject),
        attempt("fixes", initFixes),
        attempt("plugins", updatePlugins),
    ])).forEach(keep);
    await attempt("Moggcord settings", initMoggcordSettings, false);
    await attempt("plugin start", initPlugins, false);
    if (failed.length) invalidateMetroCache(failed.join(", "));
    markReady();
    // A candidate becomes permanent only after initialization and a short successful app startup.
    setTimeout(async () => {
        confirmMobileTheme().catch(error => console.warn("[Moggcord] Theme startup confirmation failed", error));
        try { await confirmRuntimeUpdate(); }
        catch (error) { console.warn("[Moggcord] Update startup confirmation failed", error); }
    }, 5000);
};
