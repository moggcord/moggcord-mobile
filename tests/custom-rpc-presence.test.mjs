import test from "node:test";
import assert from "node:assert/strict";
import { nativeModule } from "./native-host.mjs";

/** Starts CustomRPC with a stand-in Discord: externalAsset answers from `answers`, timers and events are kept to fire by hand */
async function customRPC(answers) {
  const w = { activities: [], timers: [], listeners: {}, cleanups: [], asked: [] };
  const plugin = (await nativeModule("runtime/src/plugins/customRPC/index.ts", {
    "@core/i18n": { tx: text => text },
    "../api": { definePlugin: plugin => plugin, onSettingChange: () => () => { } },
    "../common": { subscribe: (type, cb) => { w.listeners[type] = cb; return () => delete w.listeners[type]; } },
    "../shared/presence": {
      ASSET_APP: "app",
      externalAsset: async (_app, url) => { w.asked.push(url); return answers.shift()?.(url); },
      setActivity: (_id, activity) => w.activities.push(activity)
    },
    "./Images": {}
  }, {
    setTimeout: (callback, delay) => { w.timers.push({ callback, delay }); return w.timers.length; },
    clearTimeout: () => { }
  })).default;
  const store = Object.fromEntries(Object.entries(plugin.settings).map(([key, def]) => [key, def.default]));
  store.largeImage = "https://files.catbox.moe/abc.png";
  plugin.start({ store, cleanup: (...fns) => w.cleanups.push(...fns), logger: { warn() { } } });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  await settle();
  return { w, settle };
}

const fails = () => { throw new Error("401: Unauthorized"); };
const works = url => "mp:external/" + url.length;

test("CustomRPC tries its image again when Discord wasn't ready to load it at start", async () => {
  const { w, settle } = await customRPC([fails, works]);
  assert.equal(w.activities[0].assets.large_image, undefined, "the first try came while Discord was starting");
  const retry = w.timers.at(-1);
  assert.equal(retry.delay, 5000);
  const timers = w.timers.length;
  retry.callback();
  await settle();
  assert.equal(w.activities.at(-1).assets.large_image, "mp:external/32", "the image is back without touching the settings");
  assert.equal(w.timers.length, timers, "no more retries once it worked");
});

test("CustomRPC loads its image again whenever Discord connects, and stops retrying after a while", async () => {
  const { w, settle } = await customRPC([fails, fails, fails, fails, fails, fails, fails, works]);
  for (let i = 0; i < 6; i++) { w.timers.at(-1).callback(); await settle(); }
  const retries = w.timers.length;
  assert.deepEqual(w.timers.map(t => t.delay), [5000, 10000, 20000, 40000, 80000, 160000], "backs off");
  assert.equal(w.asked.length, 7);
  assert.equal(w.timers.length, retries, "gives up after six retries");
  w.listeners.CONNECTION_OPEN();
  await settle();
  assert.equal(w.activities.at(-1).assets.large_image, "mp:external/32");
  w.cleanups.forEach(stop => stop());
  assert.equal(w.listeners.CONNECTION_OPEN, undefined, "stops listening when turned off");
});
