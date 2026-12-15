import test from "node:test";
import assert from "node:assert/strict";
import { nativeModule } from "./native-host.mjs";

/** Starts SmoothType with a stand-in loader that records what the plugin asks it */
async function smoothType({ os = "android", sync = true, async: asyncOk = true, settings = {} } = {}) {
  const w = { calls: [], changes: [] };
  const answer = (mode, ok) => (...args) => {
    w.calls.push([mode, ...args]);
    if (!ok) throw new Error("The loader didn't answer " + args[0]);
    return true;
  };
  const module = await nativeModule("runtime/src/plugins/smoothType/index.tsx", {
    "@core/i18n": { t: text => text, tx: text => text },
    "@core/vendetta/storage": { useProxy() { } },
    "@lib/api/native/modules": {
      callLoaderMethod: answer("sync", sync),
      callLoaderMethodAsync: async (...args) => answer("async", asyncOk)(...args)
    },
    "@metro/common/components": { Stack: "Stack", Text: "Text", TextInput: "TextInput" },
    "react": { useState: value => [value, () => { }] },
    "react/jsx-runtime": { jsx: () => null, jsxs: () => null, Fragment: "Fragment" },
    "react-native": { Platform: { OS: os, Version: os === "ios" ? "16.4" : 34 }, View: "View" },
    "../api": {
      definePlugin: definition => definition,
      onSettingChange(store, listener) { w.changes.push(listener); return () => w.changes.splice(w.changes.indexOf(listener), 1); }
    }
  });
  const plugin = module.default;
  const store = { ...Object.fromEntries(Object.entries(plugin.settings).map(([key, setting]) => [key, setting.default])), ...settings };
  const cleanups = [];
  const errors = [];
  w.start = () => plugin.start({ store, cleanup: (...fns) => cleanups.push(...fns), logger: { error: (...e) => errors.push(e) } });
  w.stop = () => cleanups.forEach(fn => fn());
  return { w, plugin, store, errors };
}

test("SmoothType tells the loader to draw the caret, follows setting changes and turns it off again", async () => {
  const { w, store } = await smoothType();
  await w.start();
  assert.deepEqual(w.calls, [["sync", "moggcord.smoothType.configure", true, 0x5865f2, 60, "ease"]], "blurple shows on both themes");

  store.caretColor = 0xff0000;
  store.transitionDelay = 120;
  store.animationType = "linear";
  w.changes.forEach(fn => fn());
  assert.deepEqual(w.calls.at(-1), ["sync", "moggcord.smoothType.configure", true, 0xff0000, 120, "linear"]);

  w.stop();
  assert.deepEqual(w.calls.at(-1), ["sync", "moggcord.smoothType.configure", false, 0xff0000, 120, "linear"]);
});

test("SmoothType reads colors saved by earlier versions", async () => {
  const { w } = await smoothType({ settings: { caretColor: "#00ff00" } });
  await w.start();
  assert.equal(w.calls[0][3], 0x00ff00);
});

test("SmoothType uses the asynchronous bridge where Discord has no react-native-svg", async () => {
  const { w } = await smoothType({ sync: false });
  await w.start();
  assert.deepEqual(w.calls.map(c => c[0]), ["sync", "async"]);
  w.stop();
  assert.deepEqual(w.calls.at(-1), ["async", "moggcord.smoothType.configure", false, 0x5865f2, 60, "ease"]);
});

test("SmoothType works on iOS before 17 too, and says what to install when the loader is too old", async () => {
  const ios = await smoothType({ os: "ios" });
  await ios.w.start();
  assert.equal(ios.w.calls.length, 1);

  const old = await smoothType({ sync: false, async: false });
  await assert.rejects(old.w.start(), /Install it again with Moggcord Installer/);
  const oldIos = await smoothType({ os: "ios", sync: false, async: false });
  await assert.rejects(oldIos.w.start(), /latest Moggcord IPA/);
});
