import assert from "node:assert/strict";
import test from "node:test";
import { createMobileUpdater } from "../shared/updates.js";
import { nativeModule } from "./native-host.mjs";

test("plugin changes queue independently and restart only after saved settings", async () => {
  const first = "moggcord.first";
  const second = "moggcord.second";
  const enabled = new Set();
  const actions = [];
  const settings = {};
  let runtime;
  let rejectWrite = true;
  const { initMoggcordSettings } = await nativeModule("runtime/src/moggcord/index.ts", {
    react: { createElement: (_type, props) => props },
    "react-native": {},
    "../../../shared/screen": { createMobileScreen: (_react, _native, _prefs, adapter) => { runtime = adapter; } },
    "../../../shared/preferences": { createPreferenceStore: () => ({ load: async () => ({ enabledPlugins: [] }) }), normalizePreferences: input => input },
    "../../../shared/updates": { createMobileUpdater },
    "@lib/api/native/fs": {},
    "@lib/api/assets": { findAssetId: () => undefined },
    "@lib/api/native/modules": { BundleUpdaterManager: { reload: () => actions.push("reload") } },
    "@lib/api/storage": { flushStorages: async () => actions.push("switches saved") },
    "@core/vendetta/storage": { flushStorage: async store => {
      assert.equal(store, settings);
      if (rejectWrite) throw Error("Write failed");
      actions.push("options saved");
    } },
    "@core/i18n": { t: text => text },
    "@core/debug/safeMode": { isSafeMode: () => false, toggleSafeMode() {} },
    "@plugins/banRisk": { BAN_RISK_LEAD: "", banRiskOf: () => undefined },
    "@ui/settings/patches/shared": { setMainPage() {} },
    "@core/backup": { LEGACY_PLUGIN_IDS: {} },
    "@core/backupActions": { runBackupAction: action => action, setPanelBackupHost() {}, saveBackupFile() {},
      restoreBackupFile() {}, copyBackupText() {}, restoreBackupText() {} },
    "@ui/settings": { registerSection() {} },
    "@lib/addons/plugins": {
      registeredPlugins: new Set([first, second]), pluginSettings: {},
      isPluginEnabled: id => enabled.has(id),
      enablePlugin: async id => { enabled.add(id); },
      disablePlugin: id => enabled.delete(id)
    },
    "@plugins": { loadMoggcordPlugin: () => ({}) },
    "@plugins/api": { isMoggcordPluginRunning: id => enabled.has(id) },
    "@plugins/manifest": { manifest: [{ id: first, name: "First" }, { id: second, name: "Second" }] },
    "@plugins/ui/PluginSettings": { default: () => {} },
    "@plugins/ui/pages": {},
    "@plugins/descriptions.json": {},
    "./BrandIcon": {},
    "./community": { startCommunity: () => ({}) },
    "./invite": {}
  }, { MOGGCORD_MOBILE_VERSION: "0.0.1" });
  await initMoggcordSettings();
  assert.equal(runtime.snapshot().pluginRestart, "idle");
  await runtime.setPluginEnabled(first, false);
  assert.equal(runtime.snapshot().pluginRestart, "idle");

  await Promise.all([runtime.setPluginEnabled(first, true), runtime.setPluginEnabled(second, true)]);
  assert.deepEqual([...enabled], [first, second]);
  assert.equal(runtime.snapshot().pluginRestart, "pending");
  runtime.settingsComponent(first)().onChange(settings);

  await runtime.restartForPluginChanges();
  assert.equal(runtime.snapshot().pluginRestart, "failed");
  assert.deepEqual(actions, ["switches saved"]);
  rejectWrite = false;
  await Promise.all([runtime.restartForPluginChanges(), runtime.restartForPluginChanges()]);
  assert.deepEqual(actions, ["switches saved", "switches saved", "options saved", "reload"]);
});

test("the panel draws itself again once for many plugin changes at a time, like a restored backup's", async () => {
  const listeners = { SET: new Set(), DEL: new Set() };
  const emitter = { on: (type, fn) => listeners[type].add(fn), off: (type, fn) => listeners[type].delete(fn) };
  const pluginSettings = { [Symbol.for("vendetta.storage.emitter")]: emitter };
  let runtime;
  const { initMoggcordSettings } = await nativeModule("runtime/src/moggcord/index.ts", {
    react: { createElement: (_type, props) => props },
    "react-native": {},
    "../../../shared/screen": { createMobileScreen: (_react, _native, _prefs, adapter) => { runtime = adapter; } },
    "../../../shared/preferences": { createPreferenceStore: () => ({ load: async () => ({ enabledPlugins: [] }) }), normalizePreferences: input => input },
    "../../../shared/updates": { createMobileUpdater },
    "@lib/api/native/fs": {},
    "@lib/api/assets": { findAssetId: () => undefined },
    "@lib/api/native/modules": { BundleUpdaterManager: { reload() {} } },
    "@lib/api/storage": { flushStorages: async () => {} },
    "@core/vendetta/storage": { flushStorage: async () => {} },
    "@core/i18n": { t: text => text },
    "@core/debug/safeMode": { isSafeMode: () => false, toggleSafeMode() {} },
    "@plugins/banRisk": { BAN_RISK_LEAD: "", banRiskOf: () => undefined },
    "@ui/settings/patches/shared": { setMainPage() {} },
    "@core/backup": { LEGACY_PLUGIN_IDS: {} },
    "@core/backupActions": { runBackupAction: action => action, setPanelBackupHost() {}, saveBackupFile() {},
      restoreBackupFile() {}, copyBackupText() {}, restoreBackupText() {} },
    "@ui/settings": { registerSection() {} },
    "@lib/addons/plugins": { registeredPlugins: new Set(), pluginSettings, isPluginEnabled: () => false, enablePlugin: async () => {}, disablePlugin() {} },
    "@plugins": { loadMoggcordPlugin: () => ({}) },
    "@plugins/api": { isMoggcordPluginRunning: () => false },
    "@plugins/manifest": { manifest: [] },
    "@plugins/ui/PluginSettings": { default: () => {} },
    "@plugins/ui/pages": {},
    "@plugins/descriptions.json": {},
    "./BrandIcon": {},
    "./community": { startCommunity: () => ({}) },
    "./invite": {}
  }, { MOGGCORD_MOBILE_VERSION: "0.0.1", setTimeout, clearTimeout });
  await initMoggcordSettings();

  let draws = 0;
  const unsubscribe = runtime.subscribe(() => draws++);
  for (let i = 0; i < 360; i++) listeners.SET.forEach(fn => fn({ path: ["moggcord.p" + i], value: { enabled: true } }));
  listeners.DEL.forEach(fn => fn({ path: ["gone"] }));
  assert.equal(draws, 0, "not while the changes come in");
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(draws, 1);

  listeners.SET.forEach(fn => fn({}));
  unsubscribe();
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(draws, 1, "nothing after it's gone");
  assert.equal(listeners.SET.size + listeners.DEL.size, 0);
});
