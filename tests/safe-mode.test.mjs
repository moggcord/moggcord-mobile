import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { nativeModule } from "./native-host.mjs";
import { byTestID, byLabel, createRuntime, mountScreen } from "./screen-host.mjs";

const i18n = { t: (text, vars) => vars ? text.replace(/\{(\w+)\}/g, (match, key) => key in vars ? String(vars[key]) : match) : text, tx: text => text };

async function bootGuard(saved = {}, currentState = "active") {
  let stored = saved;
  const listeners = [];
  const timers = [];
  const guard = await nativeModule("runtime/src/core/debug/bootGuard.ts", {
    "react-native": { AppState: { currentState, addEventListener: (_, listener) => { listeners.push(listener); return { remove() {} }; } } },
    "@core/vendetta/storage": { createMMKVBackend: () => ({ get: async () => stored, set: async value => { stored = JSON.parse(JSON.stringify(value)); } }) },
    "@lib/api/native/modules": { setBeforeReload() {} }
  }, { setTimeout: fn => timers.push(fn), clearTimeout() {} });
  return { guard, timers, stored: () => stored, become: state => listeners.forEach(listener => listener(state)) };
}

test("the start after three that never came up is in Safe Mode, and one that comes up clears the count", async () => {
  let saved = {};
  const safe = [];
  for (let i = 0; i < 4; i++) {
    const { guard, stored } = await bootGuard(saved);
    safe.push((await guard.startBootGuard(() => false)).safeModeFromCrashes);
    saved = stored();
  }
  assert.deepEqual(safe, [false, false, false, true]);
  const { guard, stored } = await bootGuard(saved);
  await guard.startBootGuard(() => true);
  await guard.confirmStart(["moggcord.oneko"]);
  assert.deepEqual(stored(), { pending: 0, lastGood: ["moggcord.oneko"] });
});

test("starts nobody sees, like for a message in the background, never lead to Safe Mode", async () => {
  let saved = {};
  for (let i = 0; i < 6; i++) {
    const { guard, stored, timers } = await bootGuard(saved, "background");
    assert.equal((await guard.startBootGuard(() => false)).safeModeFromCrashes, false, "start " + (i + 1));
    guard.watchForStableStart(() => []);
    await guard.noteDeliberateReload();
    assert.equal(timers.length, 0);
    saved = stored();
    assert.equal(saved.pending, 0);
  }
  // Opened from there it counts like any other, so a crash then is still noticed
  const { guard, stored, timers, become } = await bootGuard(saved, "background");
  await guard.startBootGuard(() => false);
  guard.watchForStableStart(() => ["moggcord.oneko"]);
  become("active");
  await guard.noteDeliberateReload();
  assert.equal(stored().pending, 1);
  // The app switcher: not counted while it shows, whether Discord is closed there or comes back
  become("inactive");
  await guard.noteDeliberateReload();
  assert.equal(stored().pending, 0);
  become("active");
  await guard.noteDeliberateReload();
  assert.equal(stored().pending, 1);
  assert.equal(timers.length, 1);
  timers[0]();
  await guard.noteDeliberateReload();
  assert.deepEqual(stored(), { pending: 0, lastGood: ["moggcord.oneko"] });
});

test("leaving Safe Mode by hand starts the count over, even after Discord's crash screen", async () => {
  const { guard, stored } = await bootGuard({ pending: 3, lastGood: ["moggcord.oneko"] });
  assert.equal((await guard.startBootGuard(() => false)).safeModeFromCrashes, true);
  guard.noteCrash();
  await guard.confirmStart(null);
  assert.equal(stored().pending, 4, "a crashed start is never a good one by itself");
  await guard.forgetFailedStarts();
  assert.deepEqual(stored(), { pending: 0, lastGood: ["moggcord.oneko"] });
});

test("Safe Mode can be left again, and brings the theme back on loaders that draw themes themselves", async () => {
  const settings = {};
  const events = [];
  const themes = { a: { id: "a" } };
  let current = themes.a;
  const { toggleSafeMode, isSafeMode, leaveOldSafeMode, normalizeSafeModeSetting } = await nativeModule("runtime/src/core/debug/safeMode.ts", {
    "@core/debug/bootGuard": { forgetFailedStarts: async () => { events.push(["start over"]); } },
    "@lib/addons/themes": { getCurrentTheme: () => current, getThemeFromLoader: () => null, themes,
      selectTheme: async theme => { events.push(["select", theme.id]); }, writeThemeToNative: async data => { events.push(["write", { ...data }]); } },
    "@lib/api/native/loader": { usesMobileThemeColors: () => false },
    "@lib/api/native/modules": { BundleUpdaterManager: { reload: () => events.push(["reload"]) } },
    "@lib/api/settings": { settings },
    "@lib/api/storage": { flushStorages: async () => { events.push(["flush"]); } }
  });
  await toggleSafeMode({ to: true });
  assert.equal(isSafeMode(), true);
  assert.deepEqual(events.splice(0), [["write", {}], ["start over"], ["flush"], ["reload"]]);
  current = null;
  await toggleSafeMode({ to: false });
  assert.equal(isSafeMode(), false);
  assert.deepEqual(events.splice(0), [["select", "a"], ["start over"], ["flush"], ["reload"]]);

  // Left on by 0.5.47, where it couldn't be left: off once, and never again after that
  settings.safeMode = { enabled: true, currentThemeId: "a" };
  leaveOldSafeMode();
  assert.equal(isSafeMode(), false);
  settings.safeMode.enabled = true;
  leaveOldSafeMode();
  assert.equal(isSafeMode(), true);

  settings.safeMode = { enabled: 1 };
  normalizeSafeModeSetting();
  assert.deepEqual({ ...settings.safeMode }, { enabled: false }, "a setting edited by hand is on or off, nothing between");
});

const plugins = [
  { id: "moggcord.call-timer", title: "CallTimer", tags: ["Voice"], description: "Shows how long a call lasts." },
  { id: "moggcord.auto-reply", title: "AutoReply", tags: ["Chat"], description: "Replies by itself.", risk: "Discord can suspend accounts for this. It sends messages by itself." }
];

function withSafeMode(runtime, safeMode) {
  const { snapshot } = runtime;
  return Object.assign(runtime, {
    snapshot: () => ({ ...snapshot(), safeMode }),
    setSafeMode: async to => { runtime.calls.push(["setSafeMode", to]); },
    saveBackupFile() {}, restoreBackupFile() {}, copyBackupText() {}, restoreBackupText() {},
    restoreEarlierSettings: () => runtime.calls.push(["restoreEarlierSettings"])
  });
}

test("the menu says when Safe Mode is on and leaves it with one button", async () => {
  const runtime = withSafeMode(createRuntime(plugins, ["moggcord.call-timer"]), true);
  const app = await mountScreen(runtime);
  assert(app.find(byTestID("safe-mode-card")), "Home says so");
  await app.press(byTestID("nav-settings"));
  assert(!app.find(byTestID("settings-safe-mode")), "no second switch while it's on");
  await app.press(byTestID("safe-mode-off"));
  assert.deepEqual(runtime.calls.at(-1), ["setSafeMode", false]);
});

test("Settings turns Safe Mode on after saying what it does, and offers the earlier settings", async () => {
  const runtime = withSafeMode(createRuntime(plugins), false);
  const app = await mountScreen(runtime);
  assert(!app.find(byTestID("safe-mode-card")));
  await app.press(byTestID("nav-settings"));
  assert(!app.find(byTestID("safe-mode-on")));
  await app.press(byTestID("settings-safe-mode"));
  await app.press(byTestID("safe-mode-on"));
  assert.deepEqual(runtime.calls.at(-1), ["setSafeMode", true]);
  await app.press(byTestID("backup-earlier"));
  assert.deepEqual(runtime.calls.at(-1), ["restoreEarlierSettings"]);
});

test("a plugin Discord can punish explains itself before it turns on; the others switch right away", async () => {
  const runtime = createRuntime(plugins);
  const app = await mountScreen(runtime);
  await app.press(byTestID("nav-plugins"));
  await app.press(byTestID("plugin-moggcord.call-timer"));
  assert.deepEqual(runtime.calls.at(-1), ["setPluginEnabled", "moggcord.call-timer", true]);
  await app.press(byTestID("plugin-moggcord.auto-reply"));
  assert.equal(runtime.calls.length, 1, "its switch opens the details instead");
  assert(app.text(app.find(byTestID("plugin-risk"))).includes("Discord can suspend accounts for this."));
  await app.press(byLabel("Turn on AutoReply"));
  assert.deepEqual(runtime.calls.at(-1), ["setPluginEnabled", "moggcord.auto-reply", true]);
  await app.press(byLabel("Close details"));
  await app.press(byTestID("plugin-moggcord.auto-reply"));
  assert.deepEqual(runtime.calls.at(-1), ["setPluginEnabled", "moggcord.auto-reply", false], "turning it off never asks");
});

const manifestLines = async () => [...(await readFile("runtime/src/plugins/manifest.ts", "utf8")).matchAll(/^    \{ id: "([^"]+)", name: "([^"]+)".*$/gm)];

test("every plugin with a ban warning exists under that name", async () => {
  const { BAN_RISK, banRiskOf } = await nativeModule("runtime/src/plugins/banRisk.ts", { "@core/i18n": i18n });
  const names = new Set((await manifestLines()).map(match => match[2]));
  assert.deepEqual(Object.keys(BAN_RISK).filter(name => !names.has(name)), []);
  assert.equal(banRiskOf({ name: "Platform Spoofer", moggcord: true }), BAN_RISK["Platform Spoofer"]);
  assert.equal(banRiskOf({ name: "Platform Spoofer" }), undefined, "someone else's plugin of that name");
  assert.equal(banRiskOf({ name: "toString", moggcord: true }), undefined);
});

test("backups and shared configs leave out every setting a plugin marks sensitive, and no secret goes unmarked", async () => {
  const lines = new Map((await manifestLines()).map(match => [match[1], match[0]]));
  const SECRET = /token|secret|passw(?:or)?d|api_?key|userhash|headers|webhook/i;
  let marked = 0;
  for (const directory of await readdir("runtime/src/plugins", { withFileTypes: true })) {
    if (!directory.isDirectory() || ["ui", "shared"].includes(directory.name)) continue;
    const base = "runtime/src/plugins/" + directory.name + "/index.ts";
    const text = await readFile(base + "x", "utf8").catch(() => readFile(base, "utf8"));
    const id = /^    id: "(moggcord\.[^"]+)"/m.exec(text)?.[1];
    const line = lines.get(id);
    assert(line, directory.name + " is in the manifest");
    const inManifest = [...(/sensitive: \[([^\]]*)\]/.exec(line)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map(match => match[1]);
    const inCode = [];
    for (const [, key, type, rest] of text.matchAll(/^        (\w+): \{\s*type: "(string|select)",([\s\S]*?)(?=^        \w+: \{|^    \},)/gm)) {
      if (/\bsensitive: true/.test(rest)) inCode.push(key);
      else assert(type !== "string" || !SECRET.test(key), `${id}: ${key} looks like a secret; mark it sensitive`);
    }
    assert.deepEqual(inManifest, inCode, id);
    marked += inCode.length;
  }
  assert(marked > 30);
});

test("the plugin list says what each plugin's code says", async () => {
  const descriptions = JSON.parse(await readFile("runtime/src/plugins/descriptions.json", "utf8"));
  const loaders = new Map([...(await readFile("runtime/src/plugins/manifest.ts", "utf8")).matchAll(/"(moggcord\.[a-z0-9-]+)": \(\) => require\("\.\/([^"]+)"\)/g)].map(match => [match[1], match[2]]));
  const settingless = [];
  for (const [line, id, name] of await manifestLines()) {
    const base = "runtime/src/plugins/" + loaders.get(id) + "/index.ts";
    const text = await readFile(base + "x", "utf8").catch(() => readFile(base, "utf8"));
    assert(text.includes(`name: ${JSON.stringify(name)}`), name);
    const [, quote, written] = /^    description: (?:tx\()?\s*(["'])((?:(?!\1)[^\\]|\\.)*)\1/m.exec(text.slice(text.indexOf("definePlugin({"))) ?? [];
    assert(written, id + " has a description");
    assert.equal(descriptions[id], quote === "'" ? written : JSON.parse(`"${written}"`), id);
    if (/^    (?:settings|SettingsComponent)\b/m.test(text) !== / hasSettings: true/.test(line)) settingless.push(id);
  }
  assert.deepEqual(settingless, [], "a plugin with settings has its settings button");
});

test("a damaged settings file comes back from its last good copy", async () => {
  const files = new Map();
  const { readDurably, writeDurably } = await nativeModule("runtime/src/lib/api/storage/durable.ts", {}, { console: { warn() {}, error() {}, log() {} } });
  const file = { read: async suffix => files.get(suffix), write: async (suffix, text) => { files.set(suffix, text); } };
  await writeDurably(file, "test", JSON.stringify({ n: 1 }));
  await writeDurably(file, "test", JSON.stringify({ n: 2 }));
  files.set("", '{"n":');
  const saved = await readDurably(file, "test");
  assert.equal(typeof saved.value.n, "number");
  assert.equal(files.get(".damaged"), '{"n":', "the damaged one is kept aside");
});

test("a settings file that can't be read once is left alone, and one that never reads again starts over", async () => {
  const files = new Map([["", '{"n":3}'], [".bak", '{"n":2}']]);
  let broken = true;
  const file = {
    read: async suffix => { if (suffix === "" && broken) throw Error("busy"); return files.get(suffix); },
    write: async (suffix, text) => { files.set(suffix, text); }
  };
  const start = () => nativeModule("runtime/src/lib/api/storage/durable.ts", {}, { console: { warn() {}, error() {}, log() {} } });
  let durable = await start();
  assert.equal((await durable.readDurably(file, "test")).value.n, 2, "this session goes on with the copy");
  await durable.writeDurably(file, "test", '{"n":0}');
  assert.deepEqual([files.get(""), files.get(".bak")], ['{"n":3}', '{"n":2}'], "nothing is written over the file");
  broken = false;
  durable = await start();
  assert.equal((await durable.readDurably(file, "test")).value.n, 3, "the next start has everything again");
  broken = true;
  durable = await start();
  assert.equal((await durable.readDurably(file, "test")).value.n, 2);
  assert.equal(files.get(""), '{"n":2}', "unreadable at more than one start: the copy takes its place");
  await durable.writeDurably(file, "test", '{"n":4}');
  assert.equal(files.get(""), '{"n":4}', "and it's saved again");
});

test("PrivacyCurtain's screen is shown again when the plugin is off without having run", async () => {
  const settings = {};
  const calls = [];
  const { setMode, showScreenAgain } = await nativeModule("runtime/src/plugins/privacyCurtain/screen.ts", {
    "@lib/api/settings": { settings },
    "@lib/api/native/modules": { callLoaderMethod: (method, mode) => { calls.push(mode); return mode; }, callLoaderMethodAsync() { throw Error("not needed"); } }
  });
  await showScreenAgain();
  assert.deepEqual(calls, [], "never asked when nothing was hidden");
  await setMode("all");
  await showScreenAgain();
  await showScreenAgain();
  assert.deepEqual(calls, ["all", "off"]);
});
