import assert from "node:assert/strict";
import test from "node:test";
import { nativeModule } from "./native-host.mjs";

const enums = { ModuleFlags: { EXISTS: 1, BLACKLISTED: 2, ASSET: 4 }, ModulesMapInternal: { FULL_LOOKUP: 0, NOT_FOUND: 1 } };

async function caches(saved) {
  const writes = [];
  const module = await nativeModule("runtime/src/metro/internals/caches.ts", {
    "@lib/api/native/fs": {
      fileExists: async () => saved !== undefined,
      readFile: async () => saved,
      writeFile: async (path, data) => void writes.push([path, JSON.parse(data)]),
    },
    "@lib/api/native/modules": { NativeClientInfoModule: { getConstants: () => ({ Build: "353011" }) } },
    "es-toolkit": { debounce: fn => fn },
    "./enums": enums,
    "./modules": { requireModule: () => undefined },
  }, { window: { modules: { 1: {}, 2: {} } } });
  await module.initMetroCache();
  return { module, writes };
}

test("a module index saved before is built again on the next start when Moggcord couldn't start with it", async () => {
  // The index says Discord's settings module was never found, as a reinstall used to be needed to clear
  const stale = { _v: 102, _buildNumber: "353011", _modulesCount: 2, flagsIndex: {}, findIndex: { "props::createList": { _1: 1 } }, polyfillIndex: {}, assetIndex: {} };
  const { module, writes } = await caches(JSON.stringify(stale));
  assert.equal(module.getMetroCache().findIndex["props::createList"]._1, 1);
  module.invalidateMetroCache("Discord's settings list wasn't found");
  assert.equal(writes.length, 1);
  assert.equal(writes[0][0], "caches/metro_modules.json");
  assert.notEqual(writes[0][1]._v, 102, "the next start sees an outdated index and builds a new one");
});

test("an index this start built isn't thrown away again, so a missing module doesn't slow every start", async () => {
  const { module, writes } = await caches(undefined);
  module.invalidateMetroCache("anything");
  assert.equal(writes.length, 0);
});

test("one part of Moggcord failing to start leaves its settings and plugins working, and renews the module index", async () => {
  const calls = [];
  const invalidated = [];
  const fn = (name, result) => () => { calls.push(name); return result; };
  const lib = { unload: [] };
  const index = await nativeModule("runtime/src/index.ts", {
    "@core/debug/bootGuard": { startBootGuard: async () => { calls.push("boot guard"); return { safeModeFromCrashes: false }; }, watchForStableStart: fn("stable start") },
    "@core/debug/crashSafeMode": { enabledPluginIds: () => [], enterSafeModeAfterCrashes: async () => assert.fail("no crash, no Safe Mode"), showCrashSafeModeNotice() {} },
    "@core/debug/patches/noteCrashes": { __esModule: true, default: fn("crash notes") },
    "@core/debug/safeMode": { isSafeMode: () => false, leaveOldSafeMode() {}, normalizeSafeModeSetting() {} },
    "@core/snapshots": { takeDailySnapshot: async () => {} },
    "@core/vendetta/storage": { awaitStorage: async () => {} },
    "@lib/api/settings": { settings: {} },
    "@core/fixes": { __esModule: true, default: fn("fixes") },
    "@core/overlay": { initOverlayHost: () => undefined },
    "@core/timings": { markReady: fn("ready"), step: (name, run) => run() },
    "@core/vendetta/api": { initVendettaObject: fn("vendetta") },
    "@lib/addons/plugins": { initPlugins: () => { calls.push("initPlugins"); return new Promise(() => {}); }, // a plugin that never finishes starting
      isPluginEnabled: () => false, updatePlugins: fn("updatePlugins") },
    "@lib/addons/themes": { initThemes: fn("themes") },
    "@lib/addons/themes/colors/mobile": { confirmMobileTheme: async () => {} },
    "@lib/api/commands": { patchCommands: fn("commands", () => "unpatch commands") },
    "@lib/api/flux": { injectFluxInterceptor: () => { throw new Error("stale find"); } },
    "@lib/api/react/jsx": { patchJsx: fn("jsx") },
    "@plugins/privacyCurtain/screen": { showScreenAgain: fn("screen") },
    "@metro/internals/caches": { invalidateMetroCache: reason => invalidated.push(reason) },
    "@ui/settings": { patchSettings: async () => { throw new Error("settings module not found"); } },
    "./moggcord": { confirmRuntimeUpdate: async () => {}, initMoggcordSettings: fn("moggcordSettings") },
    "./lib": lib,
  }, { window: {}, setTimeout: (run, ms) => { if (ms === 10_000) run(); } });
  const errors = console.error;
  console.error = () => {};
  try { await index.default(); } finally { console.error = errors; }
  assert.equal(calls[0], "boot guard", "the start is counted before a theme or plugin can break it");
  for (const name of ["themes", "commands", "jsx", "vendetta", "fixes", "updatePlugins", "moggcordSettings", "initPlugins", "ready", "crash notes", "stable start"]) {
    assert.ok(calls.includes(name), name + " still starts");
  }
  assert.deepEqual(invalidated, ["flux, settings"]);
  assert.equal(lib.unload.length, 1, "what started can still be undone");
});
