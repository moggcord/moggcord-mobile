import assert from "node:assert/strict";
import test from "node:test";
import { nativeModule } from "./native-host.mjs";

/** Starts the plugin with stand-ins for Discord's voice side, returning handles to drive it */
async function start(settings = {}, world = {}) {
  const listeners = new Map();
  let voiceChannel = world.channel; // what myVoiceChannel() reports
  const joins = [];
  const idleTimer = { started: 0, stopped: 0, start() { this.started++; }, stop() { this.stopped++; } };
  const manager = { idleTimeout: idleTimer, handleVoiceStateUpdates() {} };

  const stores = {
    VoiceStateStore: { getVoiceStatesForChannel: id => world.states?.[id] },
    UserStore: { getCurrentUser: () => ({ id: "me" }) },
  };
  const module = await nativeModule("runtime/src/plugins/preventAfkVoiceDisconnect/index.ts", {
    "@core/i18n": { tx: text => text },
    "../api": { definePlugin: d => d },
    "@lib/api/patcher": { instead: (method, obj, fn) => { const orig = obj[method]; obj[method] = function (...a) { return fn.call(this, a, orig.bind(this)); }; return () => { obj[method] = orig; }; } },
    "@metro": { findByProps: (...props) => props.includes("idleTimeout") ? manager : undefined },
    "../common": {
      getStore: name => stores[name],
      subscribe: (type, cb) => { listeners.set(type, cb); return () => listeners.delete(type); },
    },
    "../shared/voice": {
      myVoiceChannel: () => voiceChannel,
      join: id => { voiceChannel = id; joins.push(id); },
    },
  }, { setTimeout: cb => { cb(); }, clearTimeout: () => {} });

  const plugin = module.default;
  const store = { ...Object.fromEntries(Object.entries(plugin.settings).map(([k, s]) => [k, s.default])), ...settings };
  const cleanups = [];
  plugin.start({ store, cleanup: (...fns) => cleanups.push(...fns) });
  return {
    plugin, idleTimer, joins,
    fire: (type, payload) => listeners.get(type)?.(payload),
    setChannel: id => { voiceChannel = id; },
    stop: () => cleanups.forEach(fn => fn()),
  };
}

test("the plugin is a Voice/Utility plugin with the card's description and rejoin settings", async () => {
  const { plugin } = await start();
  assert.equal(plugin.id, "moggcord.prevent-afk-voice-disconnect");
  assert.equal(plugin.name, "PreventAFKVoiceDisconnect");
  assert.equal([...plugin.tags].join(","), "Voice,Utility");
  assert.match(plugin.description, /idle or bandwidth timeouts/);
  assert.ok(plugin.settings.rejoinDelay && plugin.settings.maxAttempts);
  assert.equal(plugin.enabledByDefault, undefined, "off by default, like every added plugin");
});

test("the AFK idle timer is stopped and its start is turned into a no-op", async () => {
  const { idleTimer } = await start();
  assert.equal(idleTimer.stopped, 1, "the running timer is stopped");
  const before = idleTimer.started;
  idleTimer.start();
  assert.equal(idleTimer.started, before, "start no longer arms the timer");
});

test("a connection drop you didn't cause rejoins the same channel", async () => {
  const world = { channel: "vc1", states: { vc1: { me: { userId: "me" }, other: { userId: "friend" } } } };
  const { fire, setChannel, joins } = await start({ rejoinDelay: 0 }, world);
  // Discord drops the voice connection on its own: the channel is gone but you never pressed Disconnect
  setChannel(undefined);
  fire("VOICE_STATE_UPDATES", {});
  assert.deepEqual(joins, ["vc1"], "it rejoins once and lands back in the channel");
});

test("leaving the call yourself does not rejoin", async () => {
  const world = { channel: "vc1", states: { vc1: { me: { userId: "me" }, other: { userId: "friend" } } } };
  const { fire, setChannel, joins } = await start({ rejoinDelay: 0 }, world);
  // A tap on Disconnect fires VOICE_CHANNEL_SELECT with no channel, then the state drops
  fire("VOICE_CHANNEL_SELECT", { channelId: null });
  setChannel(undefined);
  fire("VOICE_STATE_UPDATES", {});
  assert.deepEqual(joins, [], "your own leave is left alone");
});

test("an unanswered outgoing DM call, with nobody else in it, is not re-rung", async () => {
  const world = { channel: "dm1", states: { dm1: { me: { userId: "me" } } } };
  const { fire, setChannel, joins } = await start({ rejoinDelay: 0 }, world);
  setChannel(undefined);
  fire("VOICE_STATE_UPDATES", {});
  assert.deepEqual(joins, [], "no one else was there, so it isn't called again");
});

test("it stops after the set number of attempts when the rejoin never takes", async () => {
  const world = { channel: "vc1", states: { vc1: { me: { userId: "me" }, other: { userId: "friend" } } } };
  // join() that doesn't actually connect: myVoiceChannel stays empty, so the loop retries until it gives up
  const listeners = new Map();
  let voiceChannel = "vc1";
  const joins = [];
  const manager = { idleTimeout: { start() {}, stop() {} }, handleVoiceStateUpdates() {} };
  const module = await nativeModule("runtime/src/plugins/preventAfkVoiceDisconnect/index.ts", {
    "@core/i18n": { tx: t => t },
    "../api": { definePlugin: d => d },
    "@lib/api/patcher": { instead: (m, o, f) => { const g = o[m]; o[m] = (...a) => f(a, g); return () => { o[m] = g; }; } },
    "@metro": { findByProps: () => manager },
    "../common": { getStore: name => name === "VoiceStateStore" ? { getVoiceStatesForChannel: id => world.states[id] } : { getCurrentUser: () => ({ id: "me" }) }, subscribe: (t, cb) => { listeners.set(t, cb); return () => {}; } },
    "../shared/voice": { myVoiceChannel: () => voiceChannel, join: () => { joins.push(1); } }, // never connects
  }, { setTimeout: cb => cb(), clearTimeout: () => {} });
  const plugin = module.default;
  plugin.start({ store: { rejoinDelay: 0, maxAttempts: 3 }, cleanup: () => {} });
  voiceChannel = undefined;
  listeners.get("VOICE_STATE_UPDATES")({});
  assert.equal(joins.length, 3, "it tries maxAttempts times, then stops instead of looping forever");
});
