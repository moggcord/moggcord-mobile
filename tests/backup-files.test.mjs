import assert from "node:assert/strict";
import test from "node:test";
import { nativeModule } from "./native-host.mjs";
import { byTestID, createRuntime, mountScreen } from "./screen-host.mjs";

const plain = value => JSON.parse(JSON.stringify(value));
const ids = ["moggcord.message-logger", "moggcord.show-me-your-name", "moggcord.oneko", "moggcord.no-track", "moggcord.favorite-anything"];

async function loadBackup(stored = {}, { pluginSettings = {}, themes = {}, globals = { setTimeout, clearTimeout }, files = {}, storage = {} } = {}) {
  const calls = [];
  const backup = await nativeModule("runtime/src/core/backup.ts", {
    "@core/i18n": { LANGUAGES: [{ code: "de" }], t: text => text },
    "@lib/addons/fonts": { fonts: {}, installFont: async () => calls.push("installFont"), selectFont: async () => calls.push("selectFont") },
    "@lib/addons/plugins": { corePluginInstances: new Map(ids.map(id => [id, {}])), pluginSettings },
    "@lib/addons/themes": {
      fetchTheme: async () => calls.push("fetchTheme"), getCurrentTheme: () => ({ id: "https://theme.example/a.json" }),
      selectTheme: async () => calls.push("selectTheme"), themes: { "https://theme.example/a.json": {} }, ...themes
    },
    "@lib/api/native/fs": { writeDocument: async (path, text) => { stored[path.replace("vd_mmkv/", "")] = JSON.parse(text); }, ...files },
    "@lib/api/native/modules": { NativeFileModule: {
      getConstants: () => ({ DocumentsDirPath: "/docs" }),
      fileExists: async path => path.replace("/docs/vd_mmkv/", "") in stored,
      readFile: async path => JSON.stringify(stored[path.replace("/docs/vd_mmkv/", "")])
    } },
    "@lib/api/settings": { settings: { language: "de" } },
    "@lib/api/storage": { awaitStorage: async () => { }, flushStorages: async () => calls.push("flush"), ...storage },
    "@plugins": { loadMoggcordPlugin: id => ({
      "moggcord.show-me-your-name": { settings: {
        mode: { type: "select", options: [{ value: "user" }, { value: "nick-user" }] },
        friendNicknames: { type: "boolean" }, prefix: { type: "string" }, size: { type: "number", min: 1, max: 10 }, token: { type: "string" }
      } },
      "moggcord.message-logger": { settings: { ignoreBots: { type: "boolean" } } }
    })[id] },
    "@plugins/manifest": { manifest: [
      { id: "moggcord.message-logger", name: "MessageLogger", hasSettings: true },
      { id: "moggcord.show-me-your-name", name: "ShowMeYourName", hasSettings: true },
      { id: "moggcord.oneko", name: "oneko" },
      { id: "moggcord.no-track", name: "NoTrack" },
      { id: "moggcord.favorite-anything", name: "FavoriteAnything" }
    ] },
    "bunny-build-info": { version: "0.5.7" }
  }, globals);
  return { ...backup, calls, pluginSettings, stored };
}

test("a backup file carries plugins, their settings without secrets and the panel's color and saved items", async () => {
  const { createBackup, parseBackup, pluginSettings } = await loadBackup({
    "MOGGCORD_PLUGIN_moggcord.message-logger": { ignoreSelf: true, apiKey: "secret" },
    MOGGCORD_BOOKMARKS: { a: 1 }
  });
  pluginSettings["moggcord.message-logger"] = { enabled: true };
  const text = await createBackup({ palette: "dusk", saved: [] });
  const file = JSON.parse(text);
  assert.equal(file.format, "moggcord-settings");
  assert.deepEqual(file.pluginSettings, { "moggcord.message-logger": { ignoreSelf: true } });
  assert.deepEqual(file.panel, { palette: "dusk", saved: [] });
  assert.equal(file.plugins["moggcord.message-logger"], true);

  const parsed = plain(parseBackup("﻿" + text));
  assert.equal(parsed.source, "mobile");
  assert.deepEqual(parsed.panel, { palette: "dusk", saved: [] });
  assert.deepEqual(parsed.data, { MOGGCORD_BOOKMARKS: { a: 1 } });
  assert.deepEqual(parsed.themes, { urls: ["https://theme.example/a.json"], selected: "https://theme.example/a.json" });
});

test("older panel backups set exactly the plugins they list, including renamed ones", async () => {
  const { parseBackup } = await loadBackup();
  const parsed = plain(parseBackup(JSON.stringify({ schema: 1, palette: "cobalt", saved: [], enabledPlugins: ["messagelogger", "moggcord.oneko", "gone"] })));
  assert.equal(parsed.source, "panel");
  assert.deepEqual(parsed.plugins, { "moggcord.message-logger": true, "moggcord.show-me-your-name": false, "moggcord.oneko": true, "moggcord.no-track": false,
    "moggcord.favorite-anything": false });
  assert.equal(parsed.unknownPlugins, 1);
  assert.deepEqual(parsed.panel, { palette: "cobalt", saved: [] });
  assert.equal(parsed.themes, undefined, "themes stay as they are");
});

test("Moggcord PC backups switch the plugins both apps have, with the settings both have, and leave the rest alone", async () => {
  const stored = { "MOGGCORD_PLUGIN_moggcord.show-me-your-name": { mode: "nick-user", friendNicknames: true, token: "mine" } };
  const { parseBackup, restoreBackup, calls, pluginSettings } = await loadBackup(stored);
  const pc = { settings: { plugins: {
    ShowMeYourName: { enabled: true, mode: "user", friendNicknames: "yes", prefix: "@", size: 50, token: "secret", other: 1 },
    MessageLogger: { enabled: false, ignoreBots: true }, NoTrack: { enabled: false }, FakeDeafen: { enabled: true }, FavouriteAnything: { enabled: true },
    BetterFolders: { enabled: true }, Settings: { enabled: true }, Broken: "yes"
  } }, quickCss: "body{}" };
  const parsed = parseBackup(JSON.stringify(pc));
  assert.equal(parsed.source, "pc");
  assert.deepEqual(plain(parsed.plugins), {
    "moggcord.show-me-your-name": true, "moggcord.message-logger": false, "moggcord.no-track": false, "moggcord.favorite-anything": true
  }, "FavouriteAnything is the phone's FavoriteAnything");
  assert.equal(parsed.unknownPlugins, 3, "FakeDeafen is not a core plugin in this test, BetterFolders and Settings are PC only");
  assert.deepEqual(plain(parsed.pluginSettings), {
    "moggcord.show-me-your-name": { mode: "user", prefix: "@", size: 10 },
    "moggcord.message-logger": { ignoreBots: true }
  }, "only settings the phone's plugin has, with the same kind of value, and no secrets");

  pluginSettings["moggcord.oneko"] = { enabled: true };
  assert.equal(await restoreBackup(parsed), 0);
  assert.equal(pluginSettings["moggcord.show-me-your-name"].enabled, true);
  assert.equal(pluginSettings["moggcord.oneko"].enabled, true, "plugins the PC backup doesn't list stay on");
  assert.deepEqual(calls, ["flush"], "themes and fonts aren't touched");
  assert.deepEqual(stored["MOGGCORD_PLUGIN_moggcord.show-me-your-name"], { mode: "user", friendNicknames: true, token: "mine", prefix: "@", size: 10 },
    "the phone's other settings stay");
  assert.deepEqual(stored["MOGGCORD_PLUGIN_moggcord.message-logger"], { ignoreBots: true });

  assert.throws(() => parseBackup(JSON.stringify({ settings: { plugins: { BetterFolders: { enabled: true } } } })), /no plugins this app has/);
});

test("text that isn't a backup, or is unsafe, is refused", async () => {
  const { parseBackup } = await loadBackup();
  for (const text of ["", "hello", "[]", JSON.stringify({ format: "other" })]) assert.throws(() => parseBackup(text), /isn't a Moggcord backup/);
  assert.throws(() => parseBackup('{"format":"moggcord-settings","version":1,"data":{"__proto__":{"x":1}}}'), /damaged/);
  assert.throws(() => parseBackup('{"format":"moggcord-settings","version":99}'), /newer Moggcord/);
});

test("Settings saves and restores backups as files, with copied text behind one row", async () => {
  const runtime = createRuntime([], []);
  for (const name of ["saveBackupFile", "restoreBackupFile", "copyBackupText", "restoreBackupText"]) runtime[name] = () => runtime.calls.push([name]);
  const app = await mountScreen(runtime);
  await app.press(byTestID("nav-settings"));

  for (const [id, call] of [["backup-save", "saveBackupFile"], ["backup-open", "restoreBackupFile"]]) {
    await app.press(byTestID(id));
    assert.deepEqual(runtime.calls.at(-1), [call]);
  }
  assert(!app.find(byTestID("backup-copy")), "text options start folded");
  await app.press(byTestID("backup-text"));
  for (const [id, call] of [["backup-copy", "copyBackupText"], ["backup-paste", "restoreBackupText"]]) {
    await app.press(byTestID(id));
    assert.deepEqual(runtime.calls.at(-1), [call]);
  }

  const older = await mountScreen(createRuntime([], []));
  await older.press(byTestID("nav-settings"));
  assert(older.find(byTestID("settings-backup")), "runtimes without files keep the pasted backup");
  assert(!older.find(byTestID("backup-save")));
});

test("restoring changes only the plugins that differ, and a theme that never downloads doesn't hold it up", async () => {
  const current = { "moggcord.message-logger": { enabled: true }, "moggcord.oneko": { enabled: false }, "moggcord.no-track": { enabled: true } };
  const writes = [];
  // Stands in for the plugin manager's storage, where every change redraws what shows the plugins
  const pluginSettings = new Proxy(current, { set(target, key, value) { writes.push(key); target[key] = value; return true; } });
  const { parseBackup, restoreBackup, calls } = await loadBackup({}, {
    pluginSettings,
    themes: { fetchTheme: () => new Promise(() => {}) },
    globals: { setTimeout: (fn, ms) => setTimeout(fn, ms === 8_000 ? 5 : ms), clearTimeout }
  });
  const backup = parseBackup(JSON.stringify({ format: "moggcord-settings", version: 1, createdAt: "2026-12-15T19:16:00Z",
    plugins: { "moggcord.message-logger": true, "moggcord.oneko": false, "moggcord.no-track": false, "moggcord.show-me-your-name": true,
      "moggcord.favorite-anything": false },
    themes: { urls: ["https://theme.example/b.json"], selected: "https://theme.example/b.json" } }));

  assert.equal(await restoreBackup(backup), 1, "the theme that never came counts as failed");
  assert.deepEqual(writes.sort(), ["moggcord.favorite-anything", "moggcord.no-track", "moggcord.show-me-your-name"],
    "plugins already as the backup has them aren't touched");
  assert.equal(current["moggcord.no-track"].enabled, false);
  assert.equal(current["moggcord.show-me-your-name"].enabled, true);
  assert.deepEqual(calls, ["flush"], "and the settings are still saved for the reload");
});

test("restoring closes the question first, then restores and reloads Discord", async () => {
  const events = [];
  const timers = [];
  const jsx = (type, props) => ({ type, props });
  let alert;
  let parsed = { unknownPlugins: 2, fromNewer: true };
  const actions = await nativeModule("runtime/src/core/backupActions.tsx", {
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "@core/backup": { MAX_BACKUP_SIZE: 1, createBackup: async () => "", restoreBackup: async () => { events.push("restore"); return 0; },
      savedWithin: saving => saving, parseBackup: () => ({ source: "mobile", createdAt: "2026-12-16T12:49:00Z", plugins: { a: true }, pluginSettings: {}, ...parsed }) },
    "@core/files": { isCancelled: () => false, openTextFile: async () => "", saveTextFile: async () => "saved" },
    "@core/i18n": { t: text => text },
    "@core/snapshots": { listSnapshots: async () => [], restoreSnapshot: async () => 0, takeSnapshot: async reason => { events.push("copy " + reason); } },
    "@plugins/ui/dialogs": { choose() {} },
    "@lib/api/assets": { findAssetId: () => 1 },
    "@lib/api/native/modules": { BundleUpdaterManager: { reload: () => events.push("reload") } },
    "@lib/ui/alerts": { openAlert: (id, element) => { alert = { id, element }; }, dismissAlert: id => events.push("dismiss " + id) },
    "@lib/ui/toasts": { showToast: text => events.push("toast " + text) },
    "@lib/utils/formatDate": { __esModule: true, default: () => "December 16, 2026" },
    "@metro/common": { clipboard: { getString: async () => "{}" } },
    "@metro/common/components": { AlertActionButton: "AlertActionButton", AlertActions: "AlertActions", AlertModal: "AlertModal" }
  }, { setTimeout: (fn, ms) => timers.push([fn, ms]) });

  const UPDATE_FIRST = /This backup is from a newer Moggcord\. Update Moggcord, then try again\./;
  await actions.restoreBackupText();
  assert.equal(alert.id, "moggcord-restore-backup");
  assert.match(alert.element.props.content, UPDATE_FIRST, "an old Moggcord says how to get the plugins it lacks");
  for (parsed of [{ unknownPlugins: 2, fromNewer: false }, { unknownPlugins: 0, fromNewer: true }]) {
    await actions.restoreBackupText();
    assert.doesNotMatch(alert.element.props.content, UPDATE_FIRST);
  }
  const [restore] = alert.element.props.actions.props.children;
  restore.props.onPress();
  assert.deepEqual(events, ["dismiss moggcord-restore-backup"], "nothing restores while the question is still on screen");

  const [[start, wait]] = timers.splice(0);
  assert.ok(wait > 0, "the screen gets to close the question first");
  start();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events.slice(1), ["toast Restoring your backup…", "copy before-restore", "restore"], "the settings of now are kept first");
  const [[reload]] = timers.splice(0);
  reload();
  assert.equal(events.at(-1), "reload");
});

/** Timers that take no time from a second on, so what waits that long is over at once */
const impatient = { setTimeout: (fn, ms) => setTimeout(fn, ms >= 1000 ? 5 : ms), clearTimeout };
const never = () => new Promise(() => {});
const NOT_SAVED = /Your phone didn't save the settings in time\. Restart Discord, then try again\./;

test("a phone that never saves a file ends the restore with a message instead of waiting for good", async () => {
  const text = JSON.stringify({ format: "moggcord-settings", version: 1, plugins: { "moggcord.oneko": true },
    pluginSettings: { "moggcord.show-me-your-name": { mode: "user" } } });
  const stuck = [
    { files: { writeDocument: path => path.includes("show-me-your-name") ? never() : Promise.resolve() } },
    { storage: { awaitStorage: async () => {}, flushStorages: never } }
  ];
  for (const parts of stuck) {
    const { parseBackup, restoreBackup } = await loadBackup({}, { ...parts, globals: impatient });
    await assert.rejects(restoreBackup(parseBackup(text)), NOT_SAVED);
  }
});

test("a copy of the settings that never gets saved holds up neither the restore nor the next copy", async () => {
  const { savedWithin } = await loadBackup({}, { globals: impatient });
  let stuck = true;
  let kept = { list: [] };
  const snapshots = await nativeModule("runtime/src/core/snapshots.ts", {
    "@core/backup": { savedWithin, createBackup: async () => JSON.stringify({ plugins: {} }), parseBackup: () => ({}), restoreBackup: async () => 0 },
    "@core/vendetta/storage": { createMMKVBackend: () => ({ get: async () => kept, set: async value => { if (stuck) await never(); kept = value; } }) },
    "bunny-build-info": { version: "0.6.0" }
  });
  await assert.rejects(snapshots.takeSnapshot("before-restore"), NOT_SAVED);
  assert.equal((await snapshots.listSnapshots()).length, 0);
  stuck = false;
  await snapshots.takeSnapshot("before-restore");
  assert.deepEqual(plain(await snapshots.listSnapshots()).map(({ reason, moggcord }) => ({ reason, moggcord })), [{ reason: "before-restore", moggcord: "0.6.0" }]);
});

test("a backup knows when a newer Moggcord made it", async () => {
  const { parseBackup } = await loadBackup();
  const made = moggcord => parseBackup(JSON.stringify({ format: "moggcord-settings", version: 1, moggcord, plugins: { "moggcord.gone": true } }));
  // The app in these tests is 0.5.7
  for (const newer of ["0.5.8", "0.5.10", "0.6.0", "1.0.0"]) assert.equal(made(newer).fromNewer, true, newer);
  for (const not of ["0.5.7", "0.5.6", "0.4.99", "?", "", undefined, 7, "0.5.8-beta"]) assert.equal(made(not).fromNewer, false, String(not));
  assert.equal(made("0.5.8").unknownPlugins, 1);
});
