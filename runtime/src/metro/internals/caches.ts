import { fileExists, readFile, writeFile } from "@lib/api/native/fs";
import { NativeClientInfoModule } from "@lib/api/native/modules";
import { debounce } from "es-toolkit";

import { ModuleFlags, ModulesMapInternal } from "./enums";

const CACHE_VERSION = 102;
const BUNNY_METRO_CACHE_PATH = "caches/metro_modules.json";

type ModulesMap = {
    [flag in number | `_${ModulesMapInternal}`]?: ModuleFlags;
};

let _metroCache = null as unknown as ReturnType<typeof buildInitCache>;
/** Whether this start built the index rather than reading the one saved before */
let builtThisStart = false;

export const getMetroCache = () => _metroCache;

function buildInitCache() {
    const cache = {
        _v: CACHE_VERSION,
        _buildNumber: NativeClientInfoModule.getConstants().Build,
        _modulesCount: Object.keys(window.modules).length,
        flagsIndex: {} as Record<string, number>,
        findIndex: {} as Record<string, ModulesMap | undefined>,
        polyfillIndex: {} as Record<string, ModulesMap | undefined>,
        /** The module that registers each asset found by name, so finding it again needn't go through the others */
        assetIndex: {} as Record<string, number>
    } as const;

    // Force load all modules so useful modules are pre-cached. Add a minor
    // delay so the cache is initialized before the modules are loaded.
    setTimeout(() => {
        for (const id in window.modules) {
            require("./modules").requireModule(id);
        }
    }, 100);

    _metroCache = cache;
    builtThisStart = true;
    return cache;
}

/** @internal */
export async function initMetroCache() {
    if (!await fileExists(BUNNY_METRO_CACHE_PATH)) return void buildInitCache();
    const rawCache = await readFile(BUNNY_METRO_CACHE_PATH);

    try {
        _metroCache = JSON.parse(rawCache);
        if (_metroCache._v !== CACHE_VERSION) {
            _metroCache = null!;
            throw "cache invalidated; cache version outdated";
        }
        if (_metroCache._buildNumber !== NativeClientInfoModule.getConstants().Build) {
            _metroCache = null!;
            throw "cache invalidated; version mismatch";
        }
        if (_metroCache._modulesCount !== Object.keys(window.modules).length) {
            _metroCache = null!;
            throw "cache invalidated; modules count mismatch";
        }
    } catch {
        buildInitCache();
    }
}

/**
 * Makes the next start build the module index anew, as reinstalling did. A search saved as finding nothing, or a module
 * saved as broken, stays that way until Discord updates: when that was one of Discord's settings modules, Moggcord's
 * settings were gone at every start
 */
export function invalidateMetroCache(reason: string) {
    // An index this start built has nothing stale in it, and building it at every start would only slow Discord down
    if (!_metroCache || builtThisStart) return;
    console.warn(`[Moggcord] The module index is built again on the next start: ${reason}`);
    (_metroCache as { _v: number; })._v = 0;
    saveCache();
}

const saveCache = debounce(() => {
    writeFile(BUNNY_METRO_CACHE_PATH, JSON.stringify(_metroCache));
}, 1000);

function extractExportsFlags(moduleExports: any) {
    if (!moduleExports) return undefined;

    const bit = ModuleFlags.EXISTS;
    return bit;
}

/** @internal */
export function indexExportsFlags(moduleId: number, moduleExports: any) {
    const flags = extractExportsFlags(moduleExports);
    if (flags && flags !== ModuleFlags.EXISTS) {
        _metroCache.flagsIndex[moduleId] = flags;
    }
}

/** @internal */
export function indexBlacklistFlag(id: number) {
    _metroCache.flagsIndex[id] |= ModuleFlags.BLACKLISTED;
}

/** @internal */
export function indexAssetModuleFlag(id: number) {
    _metroCache.flagsIndex[id] |= ModuleFlags.ASSET;
}

/** @internal */
export function getIndexedAssetModule(name: string): number | undefined {
    return _metroCache.assetIndex?.[name];
}

/** @internal */
export function indexAssetName(name: string, moduleId: number) {
    // Caches written before the index existed have none
    (_metroCache as { assetIndex?: Record<string, number>; }).assetIndex ??= {};
    _metroCache.assetIndex[name] = moduleId;
    saveCache();
}

/** @internal */
export function getCacherForUniq(uniq: string, allFind: boolean) {
    const indexObject = _metroCache.findIndex[uniq] ??= {};

    return {
        // Saved only when something is new: plugins search again while Discord draws, and each save restarted a timer
        // and, a second after the last search, wrote the whole index to the phone again
        cacheId(moduleId: number, exports: any) {
            if (indexObject[moduleId] !== undefined) return;
            indexObject[moduleId] = extractExportsFlags(exports);
            saveCache();
        },
        // Finish may not be called by single find
        finish(notFound: boolean) {
            let changed = false;
            if (allFind && !indexObject[`_${ModulesMapInternal.FULL_LOOKUP}`]) changed = !!(indexObject[`_${ModulesMapInternal.FULL_LOOKUP}`] = 1);
            if (notFound && !indexObject[`_${ModulesMapInternal.NOT_FOUND}`]) changed = !!(indexObject[`_${ModulesMapInternal.NOT_FOUND}`] = 1);
            if (changed) saveCache();
        }
    };
}

/** @internal */
export function getPolyfillModuleCacher(name: string) {
    const indexObject = _metroCache.polyfillIndex[name] ??= {};

    return {
        getModules() {
            return require("@metro/internals/modules").getCachedPolyfillModules(name);
        },
        cacheId(moduleId: number) {
            indexObject[moduleId] = 1;
            saveCache();
        },
        finish() {
            indexObject[`_${ModulesMapInternal.FULL_LOOKUP}`] = 1;
            saveCache();
        }
    };
}
