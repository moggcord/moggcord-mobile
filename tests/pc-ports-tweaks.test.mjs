// The tweaks brought over from Moggcord PC: what their patches of Discord's stores and modules return, that their
// settings apply as they change, and that stopping puts Discord's own behavior back.
import test from "node:test";
import assert from "node:assert/strict";
import { nativeModule } from "./native-host.mjs";

const i18n = {
  t: (text, vars) => vars ? text.replace(/\{(\w+)\}/g, (match, key) => key in vars ? String(vars[key]) : match) : text,
  tx: text => text
};
/** Compares values made in the plugin's realm, whose arrays and objects aren't this realm's */
const same = (actual, expected, message) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected, message);

/** Spitroast's patches: `after` may replace the result, `before` the arguments, `instead` gets the original */
function patcher() {
  const wrap = (name, target, make) => {
    const original = target[name];
    const patched = make(original);
    target[name] = patched;
    return () => {
      if (target[name] === patched) target[name] = original;
      return true;
    };
  };
  return {
    after: (name, target, callback) => wrap(name, target, original => function (...args) {
      const result = original.apply(this, args);
      const changed = callback.call(this, args, result);
      return changed === undefined ? result : changed;
    }),
    before: (name, target, callback) => wrap(name, target, original => function (...args) {
      return original.apply(this, callback.call(this, args) ?? args);
    }),
    instead: (name, target, callback) => wrap(name, target, original => function (...args) {
      return callback.call(this, args, (...again) => original.apply(this, again));
    })
  };
}

/** Stand-ins for Discord and Moggcord's helpers, recording what a plugin does with them */
function world() {
  const w = {
    stores: {}, modulesByProps: [], saved: {}, interceptors: new Map(), handlers: new Map(),
    settingListeners: new Set(), redraws: 0
  };
  w.modules = {
    "@core/i18n": i18n,
    "@lib/api/patcher": patcher(),
    "@metro": { findByProps: (...names) => w.modulesByProps.find(module => names.every(name => module[name])) },
    "@core/vendetta/storage": {
      createMMKVBackend: (name, defaults) => ({ name, defaults }),
      createStorage: backend => w.saved[backend.name] ??= JSON.parse(JSON.stringify(backend.defaults)),
      wrapSync: storage => storage,
      awaitStorage: () => Promise.resolve()
    },
    "../api": {
      definePlugin: definition => definition,
      onSettingChange(_, callback) {
        w.settingListeners.add(callback);
        return () => w.settingListeners.delete(callback);
      }
    },
    "../common": {
      getStore: name => w.stores[name],
      onAction(type, callback) {
        const list = w.interceptors.get(type) ?? [];
        list.push(callback);
        w.interceptors.set(type, list);
        return () => list.splice(list.indexOf(callback), 1);
      }
    },
    "../hooks": { redrawChannel: () => void w.redraws++ }
  };
  /** Dispatches like Flux: the interceptors first, which may change the action, then the stores */
  w.dispatch = action => {
    let current = { ...action };
    for (const intercept of w.interceptors.get(current.type) ?? []) {
      const result = intercept(current);
      if (result === false) return;
      if (result && typeof result === "object") current = { ...current, ...result };
    }
    w.handlers.get(current.type)?.(current);
  };
  w.setting = (plugin, key, value) => {
    plugin.store[key] = value;
    for (const listener of w.settingListeners) listener(key);
  };
  return w;
}

/** Starts a plugin with its settings' defaults, or the given ones; `stop` runs its cleanups like Moggcord does */
async function start(dir, w, settings = {}) {
  const module = await nativeModule(`runtime/src/plugins/${dir}/index.ts`, w.modules);
  const plugin = module.default;
  plugin.store = { ...Object.fromEntries(Object.entries(plugin.settings ?? {}).map(([key, setting]) => [key, setting.default])), ...settings };
  const cleanups = [];
  await plugin.start({
    store: plugin.store,
    cleanup: (...fns) => cleanups.push(...fns.filter(fn => typeof fn === "function")),
    logger: { warn() { }, error() { } }
  });
  return { plugin, store: plugin.store, stop: () => cleanups.splice(0).reverse().forEach(fn => fn()) };
}

test("the ported tweaks keep PC's names and descriptions", async () => {
  const expected = {
    noDraftLengthLimit: ["moggcord.no-draft-length-limit", "NoDraftLengthLimit", "Removes the 4500 character saved draft message truncation"],
    stopAutoUnread: ["moggcord.stop-auto-unread", "StopAutoUnread", 'Stops Discord from automatically bumping a channels notification setting to "All Messages"'],
    moreJumboEmoji: ["moggcord.more-jumbo-emoji", "MoreJumboEmoji", "Unlock the maximum amount of jumbo emoji"],
    bypassPinPrompt: ["moggcord.bypass-pin-prompt", "BypassPinPrompt", "Bypass the pin prompt when using the pin functions"]
  };
  for (const [dir, [id, name, description]] of Object.entries(expected)) {
    const { default: plugin } = await nativeModule(`runtime/src/plugins/${dir}/index.ts`, world().modules);
    same([plugin.id, plugin.name, plugin.description], [id, name, description]);
    assert.ok(plugin.icon && plugin.tags?.length, `${name} has an icon and tags`);
    assert.equal(plugin.enabledByDefault, undefined, `${name} isn't on by default`);
  }
  const { default: jumbo } = await nativeModule("runtime/src/plugins/moreJumboEmoji/index.ts", world().modules);
  same(Object.keys(jumbo.settings), ["threshold", "unlimited"], "PC's setting keys");
});

/** Discord's DraftStore, which cuts what it saves to 4500 characters */
function draftStore(w) {
  const drafts = {};
  const key = (channelId, type) => `${channelId}:${type}`;
  w.handlers.set("DRAFT_SAVE", ({ channelId, draft, draftType }) => {
    drafts[key(channelId, draftType)] = { draft: draft.length > 4500 ? draft.substr(0, 4500) : draft, timestamp: 1 };
  });
  w.handlers.set("DRAFT_CLEAR", ({ channelId, draftType }) => void delete drafts[key(channelId, draftType)]);
  return w.stores.DraftStore = {
    drafts,
    getDraft: (channelId, type) => drafts[key(channelId, type)]?.draft ?? "",
    getRecentlyEditedDrafts: type => Object.entries(drafts).filter(([k]) => k.endsWith(`:${type}`))
      .map(([k, d]) => ({ channelId: k.split(":")[0], ...d }))
  };
}

test("NoDraftLengthLimit gives back the whole of a long draft where Discord kept its first 4500 characters", async () => {
  const w = world();
  const store = draftStore(w);
  const long = "a".repeat(4400) + "b".repeat(1600);
  const { stop } = await start("noDraftLengthLimit", w);

  w.dispatch({ type: "DRAFT_SAVE", channelId: "c1", draft: long, draftType: 0 });
  assert.equal(store.drafts["c1:0"].draft.length, 4500, "Discord still cuts what it saves");
  assert.equal(store.getDraft("c1", 0), long);
  same(store.getRecentlyEditedDrafts(0).map(d => d.draft.length), [6000]);
  same(w.saved.MOGGCORD_LONG_DRAFTS, { drafts: { "c1:0": long } }, "kept across restarts");

  w.dispatch({ type: "DRAFT_SAVE", channelId: "c2", draft: "short", draftType: 0 });
  assert.equal(store.getDraft("c2", 0), "short");
  same(Object.keys(w.saved.MOGGCORD_LONG_DRAFTS.drafts), ["c1:0"], "short drafts aren't kept twice");

  // Another kind of draft in the same channel is its own
  assert.equal(store.getDraft("c1", 2), "");

  // The draft was made short again, or changed where Discord has it: Discord's own wins
  store.drafts["c1:0"] = { draft: "something else", timestamp: 2 };
  assert.equal(store.getDraft("c1", 0), "something else");
  w.dispatch({ type: "DRAFT_SAVE", channelId: "c1", draft: long, draftType: 0 });
  w.dispatch({ type: "DRAFT_SAVE", channelId: "c1", draft: "x".repeat(10), draftType: 0 });
  same(w.saved.MOGGCORD_LONG_DRAFTS.drafts, {});

  w.dispatch({ type: "DRAFT_SAVE", channelId: "c3", draft: long, draftType: 0 });
  w.dispatch({ type: "DRAFT_CLEAR", channelId: "c3", draftType: 0 });
  assert.equal(store.getDraft("c3", 0), "");
  same(w.saved.MOGGCORD_LONG_DRAFTS.drafts, {}, "sent or thrown away, it isn't kept");

  w.dispatch({ type: "DRAFT_SAVE", channelId: "c4", draft: long, draftType: 0 });
  stop();
  assert.equal(store.getDraft("c4", 0).length, 4500, "Discord's own cut draft once stopped");
  same(w.saved.MOGGCORD_LONG_DRAFTS.drafts, {});
  assert.equal(w.interceptors.get("DRAFT_SAVE").length, 0);
});

test("NoDraftLengthLimit keeps a long draft over a restart, and needs Discord's drafts", async () => {
  const w = world();
  const store = draftStore(w);
  const long = "z".repeat(5000);
  await start("noDraftLengthLimit", w);
  w.dispatch({ type: "DRAFT_SAVE", channelId: "c1", draft: long, draftType: 0 });

  // The app restarts: the plugin starts again with the same storage, and Discord's cut draft
  const again = world();
  again.saved = w.saved;
  const restarted = draftStore(again);
  restarted.drafts["c1:0"] = { ...store.drafts["c1:0"] };
  await start("noDraftLengthLimit", again);
  assert.equal(restarted.getDraft("c1", 0), long);

  await assert.rejects(start("noDraftLengthLimit", world()), /drafts weren't found/);
});

test("StopAutoUnread stops Discord from turning a channel up to All Messages, until it's stopped", async () => {
  const w = world();
  const upgraded = [];
  const upgrader = { maybeAutoUpgradeChannel(channelId) { upgraded.push(channelId); return true; } };
  w.modulesByProps.push(upgrader);
  const { stop } = await start("stopAutoUnread", w);

  assert.equal(upgrader.maybeAutoUpgradeChannel("c1"), false);
  same(upgraded, [], "Discord's upgrade never runs");

  stop();
  assert.equal(upgrader.maybeAutoUpgradeChannel("c2"), true);
  same(upgraded, ["c2"]);

  await assert.rejects(start("stopAutoUnread", world()), /wasn't found/);
});

test("BypassPinPrompt pins and unpins straight away instead of asking, until it's stopped", async () => {
  const w = world();
  const done = [];
  const asked = [];
  const pins = { pinMessage: (channel, id) => void done.push(["pin", channel.id, id]), unpinMessage: (channel, id) => void done.push(["unpin", channel.id, id]) };
  const prompts = { confirmPin: (channel, message) => void asked.push(["pin", message.id]), confirmUnpin: (channel, message) => void asked.push(["unpin", message.id]) };
  w.modulesByProps.push(pins, prompts);
  const { stop } = await start("bypassPinPrompt", w);

  const channel = { id: "c1" };
  prompts.confirmPin(channel, { id: "m1" });
  prompts.confirmUnpin(channel, { id: "m2" });
  same(done, [["pin", "c1", "m1"], ["unpin", "c1", "m2"]]);
  same(asked, []);

  stop();
  prompts.confirmPin(channel, { id: "m3" });
  same(asked, [["pin", "m3"]], "Discord asks again once stopped");
  assert.equal(done.length, 2);

  const noPrompts = world();
  noPrompts.modulesByProps.push(pins);
  await assert.rejects(start("bypassPinPrompt", noPrompts), /pin actions weren't found/);
});

test("MoreJumboEmoji sets Discord's jumbo limit to the setting, follows it as it changes and puts it back", async () => {
  const w = world();
  const constants = { MAX_EMOJI_TO_BE_JUMBO: 30 };
  w.modulesByProps.push(constants);
  const { plugin, stop } = await start("moreJumboEmoji", w);

  assert.equal(constants.MAX_EMOJI_TO_BE_JUMBO, 50, "PC's default");
  assert.equal(w.redraws, 1, "the open chat is drawn again");

  w.setting(plugin, "threshold", 12.6);
  assert.equal(constants.MAX_EMOJI_TO_BE_JUMBO, 13, "a whole number, as PC rounds it");
  w.setting(plugin, "threshold", 0);
  assert.equal(constants.MAX_EMOJI_TO_BE_JUMBO, 0, "none big, as PC does at 0");
  w.setting(plugin, "unlimited", true);
  assert.equal(constants.MAX_EMOJI_TO_BE_JUMBO, Number.MAX_SAFE_INTEGER);
  assert.equal(w.redraws, 4);

  stop();
  assert.equal(constants.MAX_EMOJI_TO_BE_JUMBO, 30);
  assert.equal(w.redraws, 5);
  assert.equal(w.settingListeners.size, 0);
});

test("MoreJumboEmoji changes a limit Discord exports as a getter where it can, and says so where it can't", async () => {
  const w = world();
  const getter = () => 30;
  const constants = Object.defineProperty({}, "MAX_EMOJI_TO_BE_JUMBO", { get: getter, enumerable: true, configurable: true });
  w.modulesByProps.push(constants);
  const { stop } = await start("moreJumboEmoji", w, { unlimited: true });
  assert.equal(constants.MAX_EMOJI_TO_BE_JUMBO, Number.MAX_SAFE_INTEGER);
  stop();
  assert.equal(Object.getOwnPropertyDescriptor(constants, "MAX_EMOJI_TO_BE_JUMBO").get, getter, "Discord's own getter is back");

  const locked = world();
  locked.modulesByProps.push(Object.defineProperty({}, "MAX_EMOJI_TO_BE_JUMBO", { get: () => 30, enumerable: true }));
  await assert.rejects(start("moreJumboEmoji", locked), /can't be changed/);
  await assert.rejects(start("moreJumboEmoji", world()), /wasn't found/);
});
