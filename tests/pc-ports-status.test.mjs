import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { nativeModule } from "./native-host.mjs";

// The plugin runs in its own context, so what it builds has that context's Array and Object
const same = (actual, expected, message) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected, message);
const flush = () => new Promise(resolve => setImmediate(resolve));

const i18n = {
  t: (text, vars) => vars ? text.replace(/\{(\w+)\}/g, (match, key) => key in vars ? String(vars[key]) : match) : text,
  tx: text => text
};

/** A clock and timers the test moves forward by hand */
function clock(start = 1_000_000) {
  const c = { now: start, timers: new Map(), next: 1 };
  c.globals = {
    Date: { now: () => c.now },
    setTimeout(fn, ms = 0) { const id = c.next++; c.timers.set(id, { at: c.now + ms, fn }); return id; },
    clearTimeout(id) { c.timers.delete(id); }
  };
  c.advance = async ms => {
    const end = c.now + ms;
    for (;;) {
      const due = [...c.timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      c.timers.delete(due[0]);
      c.now = due[1].at;
      due[1].fn();
      await flush();
    }
    c.now = end;
  };
  return c;
}

/** Stand-ins for Discord and Moggcord's helpers, recording what a plugin does with them */
function world(overrides = {}) {
  const w = {
    me: "me", stores: {}, channels: {}, users: {}, props: [], named: {}, saved: {},
    listeners: new Map(), interceptors: new Map(), dispatched: [], settingListeners: [], patches: [],
    userActions: new Map(), channelActions: new Map(), chosen: [], toasts: [], requests: [], responses: {},
    perms: new Set(), warnings: [],
    ...overrides
  };
  const emit = (type, payload = {}) => {
    for (const listener of [...(w.listeners.get(type) ?? [])]) listener({ type, ...payload });
  };
  w.emit = emit;
  /** Runs an action through the plugins' interceptors, like Moggcord's Flux interceptor */
  w.intercept = (type, payload) => {
    const action = { type, ...payload };
    for (const cb of w.interceptors.get(type) ?? []) {
      const result = cb(action);
      if (result === false) return null;
      if (result && typeof result === "object") Object.assign(action, result);
    }
    return action;
  };
  w.common = {
    currentUserId: () => w.me,
    getStore: name => w.stores[name],
    guildRoles: guildId => w.roles?.[guildId] ?? {},
    subscribe(type, cb) {
      if (!w.listeners.has(type)) w.listeners.set(type, []);
      w.listeners.get(type).push(cb);
      return () => { const list = w.listeners.get(type); const i = list.indexOf(cb); if (i !== -1) list.splice(i, 1); };
    },
    onAction(type, cb) {
      if (!w.interceptors.has(type)) w.interceptors.set(type, []);
      w.interceptors.get(type).push(cb);
      return () => { const list = w.interceptors.get(type); list.splice(list.indexOf(cb), 1); };
    },
    dispatchSoon: action => w.dispatched.push(action)
  };
  w.hooks = {
    getChannel: id => id ? w.channels[id] : undefined,
    getUser: id => id ? w.users[id] : undefined,
    displayName: user => user?.globalName ?? user?.global_name ?? user?.username ?? user?.id,
    async api(method, url, body) {
      w.requests.push([method, url, body]);
      const response = w.responses[`${method} ${url}`];
      if (response instanceof Error) throw response;
      return typeof response === "function" ? response(body) : response;
    },
    toastError: e => { throw e; }
  };
  w.modules = {
    "@core/i18n": i18n,
    "@core/vendetta/storage": {
      awaitStorage: async () => {},
      createMMKVBackend: (name, defaults) => ({ name, defaults }),
      createStorage: backend => w.saved[backend.name] ??= JSON.parse(JSON.stringify(backend.defaults)),
      wrapSync: value => value
    },
    "@lib/api/assets": { findAssetId: name => name },
    "@lib/ui/toasts": { showToast: text => w.toasts.push(text) },
    "@lib/api/patcher": {
      after(name, object, cb) {
        const original = object[name];
        object[name] = function (...args) { return cb(args, original.apply(this, args)); };
        w.patches.push(name);
        return () => { object[name] = original; w.patches.splice(w.patches.indexOf(name), 1); };
      }
    },
    "@metro": {
      findByProps: (...names) => w.props.find(module => names.every(name => name in module)),
      findByName: name => w.named[name]
    },
    "../api": {
      definePlugin: definition => definition,
      onSettingChange(_store, cb) { w.settingListeners.push(cb); return () => w.settingListeners.splice(w.settingListeners.indexOf(cb), 1); }
    },
    "../common": w.common,
    "../hooks": w.hooks,
    "../shared/calls": { permission: name => w.perms.has(name) },
    "../ui/dialogs": { choose(title, choices, onPick) { w.chosen.push({ title, choices, onPick }); } },
    "../userActions": { addUserAction(action) { w.userActions.set(action.key, action); return () => w.userActions.delete(action.key); } },
    "../sheetActions": { addChannelAction(action) { w.channelActions.set(action.key, action); return () => w.channelActions.delete(action.key); } }
  };
  return w;
}

/** Starts a plugin with its settings' defaults, or the given ones; `stop` runs its cleanups like Moggcord does */
async function start(dir, w, modules = {}, settings = {}, globals = {}) {
  const file = ["ts", "tsx"].map(extension => `runtime/src/plugins/${dir}/index.${extension}`).find(path => existsSync(path));
  const module = await nativeModule(file, { ...w.modules, ...modules }, globals);
  const plugin = module.default;
  const store = { ...Object.fromEntries(Object.entries(plugin.settings ?? {}).map(([key, setting]) => [key, setting.default])), ...settings };
  plugin.store = store;
  const cleanups = [];
  await plugin.start({ store, cleanup: (...fns) => cleanups.push(...fns.filter(fn => typeof fn === "function")), logger: { warn: (...args) => w.warnings.push(args) } });
  return { plugin, module, store, stop: () => cleanups.reverse().forEach(fn => fn()) };
}

const listenerCount = w => [...w.listeners.values()].reduce((sum, list) => sum + list.length, 0)
  + [...w.interceptors.values()].reduce((sum, list) => sum + list.length, 0);

// The plugins' definitions ----------------------------------------------------------------------------------------------

test("the ported plugins keep Moggcord PC's names, descriptions and setting keys", async () => {
  const expected = {
    spotifyLyricsStatus: ["moggcord.spotify-lyrics-status", "SpotifyLyricsStatus", "Shows the line of the Spotify song you're listening to as your custom status, in time with the song. Needs Spotify connected to Discord", ["emoji", "songBetweenLines", "minGap"]],
    keepCurrentChannel: ["moggcord.keep-current-channel", "KeepCurrentChannel", "Attempt to navigate to the channel you were in before switching accounts or loading Discord.", []],
    lockGroup: ["moggcord.lock-group", "LockGroup", "Lock/unlock groups via the context menu (prevents adding members)", ["showNotifications"]],
    disableCameras: ["moggcord.disable-cameras", "DisableCameras", "Disables cameras in a call by default", []],
    ignoreActivities: ["moggcord.ignore-activities", "IgnoreActivities", "Ignore activities from showing up on your status ONLY. You can configure which ones are specifically ignored from the Registered Games and Activities tabs, or use the general settings below", ["listMode", "idsList", "ignorePlaying", "ignoreStreaming", "ignoreListening", "ignoreWatching", "ignoreCompeting"]],
    voiceButtons: ["moggcord.voice-buttons", "VoiceButtons", "Quickly DM, mute, or deafen any user right from the voice-call panel.", ["showChatButton", "showMuteButton", "showDeafenButton", "muteSoundboard", "disableVideo", "useServer", "serverSelf", "showButtonsSelf"]],
    clickableRoles: ["moggcord.clickable-roles", "ClickableRoles", "Click on roles in user profiles and the member list to see which members have them.", []]
  };
  const tags = new Set(["Appearance", "Chat", "Customisation", "Emotes", "Friends", "Fun", "Media", "Notifications", "Privacy", "Servers", "Utility", "Voice"]);
  for (const [dir, [id, name, description, keys]] of Object.entries(expected)) {
    const w = world();
    const file = ["ts", "tsx"].map(extension => `runtime/src/plugins/${dir}/index.${extension}`).find(path => existsSync(path));
    const plugin = (await nativeModule(file, { ...w.modules, "./lyrics": { findLyrics: async () => null } })).default;
    assert.equal(plugin.id, id);
    assert.equal(plugin.name, name);
    assert.equal(plugin.description, description, `${name} keeps PC's description`);
    same(Object.keys(plugin.settings ?? {}), keys, `${name}'s settings`);
    assert.ok(plugin.icon, `${name} has an icon`);
    assert.ok(plugin.tags.every(tag => tags.has(tag)), `${name}'s tags are mobile tags`);
    assert.equal(plugin.enabledByDefault, undefined);
  }
});

// SpotifyLyricsStatus ---------------------------------------------------------------------------------------------------

async function lyricsModule(fetch) {
  return nativeModule("runtime/src/plugins/spotifyLyricsStatus/lyrics.ts", {}, { fetch });
}

test("SpotifyLyricsStatus reads timed lyrics, with repeated lines and gaps", async () => {
  const { parseLrc } = await lyricsModule();
  same(parseLrc("[ar:Someone]\n[00:01.00]Hello\n[00:02.50][01:10.00]Again\n[00:03.00]♪\n[00:04.25]  "), [
    { at: 1000, text: "Hello" },
    { at: 2500, text: "Again" },
    { at: 3000, text: null },
    { at: 4250, text: null },
    { at: 70000, text: "Again" }
  ]);
});

test("SpotifyLyricsStatus finds lyrics on lrclib, searching when the exact lookup is junk, and remembers them", async () => {
  const urls = [];
  const synced = "[00:01.00]one\n[00:02.00]two\n[00:03.00]three\n[00:04.00]four";
  const fetch = async url => {
    urls.push(url);
    const body = url.includes("/get?")
      ? { duration: 200, instrumental: false, syncedLyrics: "[00:01.00]just one line" }
      : [
        { duration: 230, instrumental: false, syncedLyrics: synced.replace("one", "too long") },
        { duration: 201, instrumental: false, syncedLyrics: synced },
        { duration: 203, instrumental: true, syncedLyrics: synced }
      ];
    return { ok: true, json: async () => body };
  };
  const { findLyrics } = await lyricsModule(fetch);
  const song = { id: "t1", name: "Rock & Roll", artists: ["A/B"], album: "Live", duration: 200_400 };
  const lines = await findLyrics(song);
  assert.equal(lines.length, 4);
  assert.equal(lines[0].text, "one", "the search result closest in length");
  same(urls, [
    "https://lrclib.net/api/get?track_name=Rock%20%26%20Roll&artist_name=A%2FB&album_name=Live&duration=200",
    "https://lrclib.net/api/search?track_name=Rock%20%26%20Roll&artist_name=A%2FB"
  ]);
  await findLyrics(song);
  assert.equal(urls.length, 2, "asked once per song");
});

async function lyricsPlugin({ activity, saved, settings } = {}) {
  const c = clock();
  const writes = [];
  let status = { text: "my own status", emojiName: "😎", emojiId: "0", expiresAtMs: "0" };
  const setting = {
    getSetting: () => status,
    updateSetting(value) { status = value; writes.push(value ? value.text : "(cleared)"); }
  };
  const w = world({ props: [{ CustomStatusSetting: setting, StatusSetting: {} }], stores: { SpotifyStore: { getActivity: () => activity } } });
  if (saved) w.saved.MOGGCORD_SPOTIFY_LYRICS_STATUS = { status: saved };
  const lyrics = {
    async findLyrics(song) {
      return song.id === "song" ? [{ at: 0, text: null }, { at: 1000, text: "First line" }, { at: 5000, text: "Second line" }, { at: 9000, text: null }] : null;
    }
  };
  const started = await start("spotifyLyricsStatus", w, { "./lyrics": lyrics }, settings, c.globals);
  const play = async (track, isPlaying = true, position = 0) => {
    w.emit("SPOTIFY_PLAYER_STATE", { track, isPlaying, position });
    await flush();
  };
  return { w, c, writes, setting, setStatus: value => { status = value; }, status: () => status, play, ...started };
}

const track = { id: "song", name: "Song", duration: 12000, artists: [{ name: "Singer" }, { name: "Band" }], album: { name: "Album" } };

test("SpotifyLyricsStatus puts each line up in time, no faster than the least gap, and the user's status back after", async () => {
  const { w, c, writes, status, play, stop } = await lyricsPlugin();
  await play(track);
  same(writes, ["Song — Singer, Band"], "the song's name before the first line");
  same(status(), { text: "Song — Singer, Band", emojiId: "0", emojiName: "🎵", expiresAtMs: String(c.now + 600_000), createdAtMs: String(c.now) });
  same(w.saved.MOGGCORD_SPOTIFY_LYRICS_STATUS.status, { status: { text: "my own status", emojiName: "😎", emojiId: "0", expiresAtMs: "0" } });

  await c.advance(600);
  same(writes, ["Song — Singer, Band"], "the first line is due, but only 3 seconds after the last change");
  await c.advance(2400);
  same(writes, ["Song — Singer, Band", "First line"]);
  await c.advance(1600);
  same(writes, ["Song — Singer, Band", "First line"], "the second line is due 400 ms early, but again too soon");
  await c.advance(1400);
  same(writes, ["Song — Singer, Band", "First line", "Second line"]);

  // Paused: the line stays through a short pause, then the user's status comes back
  await play(track, false, 6000);
  await c.advance(3999);
  assert.notEqual(writes.at(-1), "my own status");
  await c.advance(1);
  same(writes.at(-1), "my own status");
  same(status(), { text: "my own status", emojiName: "😎", emojiId: "0", expiresAtMs: "0" });
  assert.equal(w.saved.MOGGCORD_SPOTIFY_LYRICS_STATUS.status, null);

  stop();
  assert.equal(listenerCount(w), 0);
  assert.equal(c.timers.size, 0);
});

test("SpotifyLyricsStatus leaves a status the user set by hand alone until the next song", async () => {
  const { c, writes, setStatus, play, stop } = await lyricsPlugin({ settings: { emoji: " ", songBetweenLines: false, minGap: 2 } });
  await play(track);
  assert.equal(writes.length, 0, "nothing between lines with songBetweenLines off");
  await c.advance(600);
  same(writes, ["First line"]);

  setStatus({ text: "busy" });
  await c.advance(4000);
  same(writes, ["First line"], "the lyrics stopped");

  await play({ ...track, id: "other", name: "Other" });
  same(writes, ["First line"], "a song without lyrics shows nothing with songBetweenLines off");
  await play(track);
  await c.advance(600);
  same(writes, ["First line", "First line"], "back for the next song");
  stop();
  same(writes.at(-1), "busy", "stopping puts back the status from before the lyrics");
});

test("SpotifyLyricsStatus starts mid-song from Discord's Spotify activity, and restores a status left from last time", async () => {
  const mid = await lyricsPlugin({ activity: { details: "Song", state: "Singer; Band", sync_id: "song", timestamps: { start: 1_000_000 - 5000, end: 1_000_000 + 7000 } } });
  same(mid.writes, ["Second line"], "5 seconds in");
  mid.stop();

  const left = await lyricsPlugin({ saved: { status: { text: "from before", expiresAtMs: "0" } } });
  same(left.writes, ["from before"]);
  const expired = await lyricsPlugin({ saved: { status: { text: "ran out", expiresAtMs: "5" } } });
  same(expired.writes, ["(cleared)"], "one that ran out stays gone");
});

// KeepCurrentChannel ----------------------------------------------------------------------------------------------------

function keepWorld(saved) {
  const navigations = [];
  const w = world({
    channels: {},
    props: [{ transitionToGuild: (...args) => navigations.push(args) }],
    stores: {
      ChannelStore: { getChannel: id => w.channels[id] },
      SelectedGuildStore: { getGuildId: () => "g" },
      SelectedChannelStore: { getChannelId: () => "now" }
    }
  });
  if (saved !== undefined) w.saved.MOGGCORD_KEEP_CURRENT_CHANNEL = { last: saved };
  return { w, navigations };
}

test("KeepCurrentChannel remembers the channel you're in and opens it when Discord loads", async () => {
  const first = keepWorld();
  const { stop } = await start("keepCurrentChannel", first.w);
  same(first.w.saved.MOGGCORD_KEEP_CURRENT_CHANNEL.last, { guildId: "g", channelId: "now" }, "the first time, the channel you're in");
  assert.equal(first.navigations.length, 0);
  first.w.emit("CHANNEL_SELECT", { guildId: "g2", channelId: "general" });
  same(first.w.saved.MOGGCORD_KEEP_CURRENT_CHANNEL.last, { guildId: "g2", channelId: "general" });
  stop();
  assert.equal(listenerCount(first.w), 0);

  const loaded = keepWorld({ guildId: "g2", channelId: "general" });
  loaded.w.channels.general = { id: "general", guild_id: "g2" };
  await start("keepCurrentChannel", loaded.w);
  same(loaded.navigations, [["g2", "general"]]);

  // While the app starts, the channels come with the connection
  const starting = keepWorld({ guildId: null, channelId: "dm" });
  await start("keepCurrentChannel", starting.w);
  assert.equal(starting.navigations.length, 0);
  starting.w.channels.dm = { id: "dm", guild_id: null };
  starting.w.emit("CHANNEL_SELECT", { guildId: null, channelId: "elsewhere" });
  starting.w.emit("CONNECTION_OPEN");
  starting.w.emit("CONNECTION_OPEN");
  same(starting.navigations, [["@me", "dm"]], "once, to the channel from before Discord's own");
});

test("KeepCurrentChannel goes back to your channel after switching accounts", async () => {
  const { w, navigations } = keepWorld({ guildId: "g", channelId: "general" });
  w.channels.general = { id: "general", guild_id: "g" };
  await start("keepCurrentChannel", w);
  navigations.length = 0;

  w.emit("LOGOUT", { isSwitchingAccount: true });
  w.emit("CHANNEL_SELECT", { guildId: null, channelId: null });
  w.emit("CONNECTION_OPEN");
  same(navigations, [["g", "general"]], "the switch's own trip home isn't remembered");

  w.emit("CONNECTION_OPEN");
  assert.equal(navigations.length, 1, "only after a switch");
  delete w.channels.general;
  w.emit("LOGOUT", { isSwitchingAccount: true });
  w.emit("CONNECTION_OPEN");
  same(navigations[1], ["@me"], "the other account can't see the channel");
});

// LockGroup -------------------------------------------------------------------------------------------------------------

async function lockGroup(settings) {
  const w = world({
    channels: {
      mine: { id: "mine", type: 3, ownerId: "me", name: "Squad" },
      unnamed: { id: "unnamed", type: 3, ownerId: "me", name: "" },
      theirs: { id: "theirs", type: 3, ownerId: "them", name: "Theirs" },
      dm: { id: "dm", type: 1 }
    }
  });
  return { w, ...await start("lockGroup", w, {}, settings) };
}

test("LockGroup locks and unlocks groups you own from their long-press sheet", async () => {
  const { w, stop } = await lockGroup();
  const action = w.channelActions.get("lock-group");
  assert.equal(action.visible(w.channels.mine), true);
  assert.equal(action.visible(w.channels.theirs), false, "only the owner can remove people");
  assert.equal(action.visible(w.channels.dm), false);
  assert.equal(action.label(w.channels.mine), "Lock group");

  action.onPress(w.channels.mine);
  assert.equal(action.label(w.channels.mine), "Unlock group");
  same(w.saved.MOGGCORD_LOCKED_GROUPS.ids, ["mine"], "kept across restarts");
  action.onPress(w.channels.unnamed);
  action.onPress(w.channels.mine);
  action.onPress(w.channels.theirs);
  same(w.saved.MOGGCORD_LOCKED_GROUPS.ids, ["unnamed"]);
  same(w.toasts, [
    "Group \"Squad\" locked - Member adds blocked",
    "Group \"Unnamed group\" locked - Member adds blocked",
    "Group \"Squad\" unlocked - Member adds allowed",
    "Only the group owner can lock or unlock the group"
  ]);
  stop();
  assert.equal(w.channelActions.size, 0);
  assert.equal(listenerCount(w), 0);
});

test("LockGroup removes people others add to a locked group, and lets the owner add", async () => {
  const { w } = await lockGroup({ showNotifications: false });
  w.saved.MOGGCORD_LOCKED_GROUPS.ids = ["mine", "theirs"];
  const added = (channel, by, user, extra = {}) => w.emit("MESSAGE_CREATE", { message: { type: 1, channel_id: channel, author: { id: by }, mentions: [{ id: user }] }, ...extra });

  added("mine", "friend", "stranger");
  added("mine", "me", "pal");
  added("unnamed", "friend", "stranger");
  added("theirs", "friend", "stranger");
  added("mine", "friend", "stranger", { optimistic: true });
  w.emit("MESSAGE_CREATE", { message: { type: 0, channel_id: "mine", author: { id: "friend" }, mentions: [{ id: "x" }] } });
  same(w.requests, [["del", "/channels/mine/recipients/stranger", null]]);
  assert.equal(w.toasts.length, 0, "no toasts with notifications off");

  const loud = await lockGroup();
  loud.w.saved.MOGGCORD_LOCKED_GROUPS.ids = ["mine"];
  loud.w.responses["del /channels/mine/recipients/stranger"] = new Error("Missing Permissions");
  loud.w.emit("MESSAGE_CREATE", { message: { type: 1, channel_id: "mine", author: { id: "friend" }, mentions: [{ id: "stranger" }] } });
  await flush();
  same(loud.w.toasts, ["Member added without permission in \"Squad\" and then removed"]);
  assert.equal(loud.w.warnings.length, 1, "a failed removal is logged");
});

// DisableCameras --------------------------------------------------------------------------------------------------------

test("DisableCameras joins calls with the camera off but lets you turn it on", async () => {
  let video = false;
  const w = world({ stores: { MediaEngineStore: { isVideoEnabled: () => video } } });
  const { stop } = await start("disableCameras", w);

  same(w.intercept("VOICE_CHANNEL_SELECT", { channelId: "call", video: true }), { type: "VOICE_CHANNEL_SELECT", channelId: "call", video: false }, "a video call starts without the camera");
  same(w.intercept("VOICE_CHANNEL_SELECT", { channelId: "call", video: false }), { type: "VOICE_CHANNEL_SELECT", channelId: "call", video: false });
  same(w.intercept("MEDIA_ENGINE_SET_VIDEO_ENABLED", { enabled: true }), { type: "MEDIA_ENGINE_SET_VIDEO_ENABLED", enabled: true }, "turning it on in the call still works");

  video = true;
  w.emit("VOICE_CHANNEL_SELECT", { channelId: "call", currentVoiceChannelId: "call" });
  w.emit("VOICE_CHANNEL_SELECT", { channelId: null, currentVoiceChannelId: "call" });
  assert.equal(w.dispatched.length, 0, "not when staying in the call or leaving it");
  w.emit("VOICE_CHANNEL_SELECT", { channelId: "next", currentVoiceChannelId: "call" });
  same(w.dispatched, [{ type: "MEDIA_ENGINE_SET_VIDEO_ENABLED", enabled: false }], "a camera left on goes off in the next call");

  stop();
  assert.equal(listenerCount(w), 0);
});

// IgnoreActivities ------------------------------------------------------------------------------------------------------

test("IgnoreActivities decides like Moggcord PC: a listed ID first, then the activity's type", async () => {
  const { isIgnored } = await nativeModule("runtime/src/plugins/ignoreActivities/index.ts", world().modules);
  const filter = { listMode: "whitelist", idsList: "111, 222", ignorePlaying: true, ignoreStreaming: false, ignoreListening: true, ignoreWatching: false, ignoreCompeting: true };
  assert.equal(isIgnored({ type: 0, application_id: "999" }, filter), true);
  assert.equal(isIgnored({ type: 0, application_id: "111" }, filter), false, "whitelisted");
  assert.equal(isIgnored({ type: 0, application_id: "11" }, filter), true, "a whole ID: 111 doesn't whitelist 11");
  assert.equal(isIgnored({ type: 2, name: "Spotify" }, filter), true);
  assert.equal(isIgnored({ type: 3 }, filter), false);
  assert.equal(isIgnored({ type: 5 }, filter), true);
  assert.equal(isIgnored({}, filter), false, "a cleared activity");
  const blacklist = { ...filter, listMode: "blacklist", ignorePlaying: false };
  assert.equal(isIgnored({ type: 0, application_id: "222" }, blacklist), true);
  assert.equal(isIgnored({ type: 0, application_id: "333" }, blacklist), false);
});

test("IgnoreActivities keeps ignored rich presences off your status, and brings them back when they're allowed again", async () => {
  const shown = [];
  const ShowCurrentGame = { getSetting: () => true, updateSetting: value => shown.push(value) };
  const localActivities = { getActivities: () => [{ type: 0, application_id: "rpc" }, { type: 2, name: "Spotify" }] };
  const w = world({ props: [{ ShowCurrentGame }], stores: { LocalActivityStore: localActivities } });
  const { store, stop } = await start("ignoreActivities", w, {}, { ignoreListening: true });

  const rpc = { type: 0, application_id: "rpc", name: "Game" };
  const music = { type: 2, name: "Last.fm" };
  same(w.intercept("LOCAL_ACTIVITY_UPDATE", { socketId: "rpc", activity: rpc }).activity, rpc);
  same(w.intercept("LOCAL_ACTIVITY_UPDATE", { socketId: "music", activity: music }).activity, {}, "listening is ignored");
  same(localActivities.getActivities(), [{ type: 0, application_id: "rpc" }], "and Discord's own Spotify activity");

  store.ignoreListening = false;
  store.ignorePlaying = true;
  w.settingListeners.forEach(cb => cb("ignorePlaying"));
  same(w.dispatched, [
    { type: "LOCAL_ACTIVITY_UPDATE", socketId: "rpc", activity: rpc },
    { type: "LOCAL_ACTIVITY_UPDATE", socketId: "music", activity: music }
  ], "sent again to go through the new filter");
  same(shown, [true], "Discord works out its own activities again");
  same(w.intercept("LOCAL_ACTIVITY_UPDATE", w.dispatched[1]).activity, music);
  same(w.intercept("LOCAL_ACTIVITY_UPDATE", w.dispatched[0]).activity, {});

  w.dispatched.length = 0;
  stop();
  same(w.dispatched, [{ type: "LOCAL_ACTIVITY_UPDATE", socketId: "rpc", activity: rpc }], "what it hid comes back when it stops");
  same(localActivities.getActivities(), [{ type: 0, application_id: "rpc" }, { type: 2, name: "Spotify" }]);
  assert.equal(w.patches.length, 0);
  assert.equal(listenerCount(w), 0);
  assert.equal(w.settingListeners.length, 0);
});

// VoiceButtons ----------------------------------------------------------------------------------------------------------

async function voiceButtons(settings) {
  const calls = [];
  const local = { muted: new Set(), soundboard: new Set(), video: new Set() };
  const states = { me: { channelId: "vc" }, friend: { channelId: "vc", mute: false, deaf: false }, other: { channelId: "dmcall" } };
  const audio = {
    toggleSelfMute: () => calls.push(["toggleSelfMute"]),
    toggleSelfDeaf: () => calls.push(["toggleSelfDeaf"]),
    toggleLocalMute(id) { calls.push(["toggleLocalMute", id]); local.muted.has(id) ? local.muted.delete(id) : local.muted.add(id); },
    toggleLocalSoundboardMute(id) { calls.push(["toggleLocalSoundboardMute", id]); local.soundboard.has(id) ? local.soundboard.delete(id) : local.soundboard.add(id); },
    setDisableLocalVideo(id, state, context) { calls.push(["setDisableLocalVideo", id, state, context]); state === "DISABLED" ? local.video.add(id) : local.video.delete(id); }
  };
  const navigations = [];
  const w = world({
    channels: { vc: { id: "vc", guild_id: "g" }, dmcall: { id: "dmcall", guild_id: null } },
    users: { friend: { id: "friend", username: "friend", globalName: "Friend" }, me: { id: "me", username: "me" } },
    props: [audio, { transitionToGuild: (...args) => navigations.push(args) }],
    stores: {
      VoiceStateStore: { getVoiceStateForUser: id => states[id] },
      MediaEngineStore: {
        isSelfMute: () => false, isSelfDeaf: () => true,
        isLocalMute: id => local.muted.has(id), isLocalVideoDisabled: id => local.video.has(id)
      },
      SoundboardStore: { isLocalSoundboardMuted: id => local.soundboard.has(id) },
      ChannelStore: { getDMFromUserId: id => id === "friend" ? "dm-friend" : undefined }
    }
  });
  return { w, calls, local, states, navigations, ...await start("voiceButtons", w, {}, settings) };
}

test("VoiceButtons mutes and deafens people in voice for you from their profile", async () => {
  const { w, calls, local, stop } = await voiceButtons();
  const mute = w.userActions.get("voice-buttons-mute"), deafen = w.userActions.get("voice-buttons-deafen");
  const friend = w.users.friend;
  assert.equal(mute.visible({ id: "stranger" }, {}), false, "only for people in a voice channel");
  assert.equal(mute.visible(friend, {}), true);

  assert.equal(mute.label(friend, {}), "Mute Friend");
  await mute.onPress(friend, {});
  assert.equal(mute.label(friend, {}), "Unmute Friend");
  await mute.onPress(friend, {});

  assert.equal(deafen.label(friend, {}), "Deafen Friend");
  await deafen.onPress(friend, {});
  assert.deepEqual([...local.muted, ...local.soundboard, ...local.video], ["friend", "friend", "friend"], "muted, with their soundboard and video");
  assert.equal(deafen.label(friend, {}), "Undeafen Friend");
  await deafen.onPress(friend, {});
  assert.equal(local.muted.size + local.soundboard.size + local.video.size, 0, "all back on");
  same(calls.slice(2), [
    ["toggleLocalMute", "friend"], ["toggleLocalSoundboardMute", "friend"], ["setDisableLocalVideo", "friend", "DISABLED", "default"],
    ["toggleLocalMute", "friend"], ["toggleLocalSoundboardMute", "friend"], ["setDisableLocalVideo", "friend", "ENABLED", "default"]
  ]);

  // Yourself
  const me = w.users.me;
  assert.equal(mute.label(me, {}), "Mute yourself");
  assert.equal(deafen.label(me, {}), "Undeafen yourself");
  calls.length = 0;
  await mute.onPress(me, {});
  await deafen.onPress(me, {});
  same(calls, [["toggleSelfMute"], ["toggleSelfDeaf"]]);
  stop();
  assert.equal(w.userActions.size, 0);
});

test("VoiceButtons uses the server's mute and deafen when chosen and allowed, and follows its other settings", async () => {
  const { w, calls, states } = await voiceButtons({ useServer: true, muteSoundboard: false, disableVideo: false, showButtonsSelf: "hide", showChatButton: false });
  const mute = w.userActions.get("voice-buttons-mute"), deafen = w.userActions.get("voice-buttons-deafen");
  const friend = w.users.friend;
  assert.equal(mute.label(friend, {}), "Mute Friend", "without the permission it stays local");
  w.perms.add("MUTE_MEMBERS");
  w.perms.add("DEAFEN_MEMBERS");
  assert.equal(mute.label(friend, {}), "Server Mute Friend");
  await mute.onPress(friend, {});
  states.friend.deaf = true;
  assert.equal(deafen.label(friend, {}), "Unserver Deafen Friend");
  await deafen.onPress(friend, {});
  same(w.requests, [["patch", "/guilds/g/members/friend", { mute: true }], ["patch", "/guilds/g/members/friend", { deaf: false }]]);
  assert.equal(calls.length, 0);

  const other = { id: "other", username: "other" };
  assert.equal(mute.label(other, {}), "Mute other", "a DM call has no server");
  await deafen.onPress(other, {});
  same(calls, [["toggleLocalMute", "other"]], "just muted, with the soundboard and video settings off");

  assert.equal(mute.visible(w.users.me, {}), false, "hidden for yourself");
  assert.equal(w.userActions.get("voice-buttons-chat").visible(friend, {}), false);
});

test("VoiceButtons opens a DM with someone in voice, starting one when there's none", async () => {
  const { w, navigations } = await voiceButtons();
  const chat = w.userActions.get("voice-buttons-chat");
  assert.equal(chat.visible(w.users.me, {}), false);
  assert.equal(chat.label(w.users.friend, {}), "Open DMs with Friend");
  await chat.onPress(w.users.friend, {});
  w.responses["post /users/@me/channels"] = body => ({ id: `new-${body.recipient_id}` });
  await chat.onPress({ id: "other", username: "other" }, {});
  same(navigations, [["@me", "dm-friend"], ["@me", "new-other"]]);
  same(w.requests, [["post", "/users/@me/channels", { recipient_id: "other" }]]);
});

// ClickableRoles --------------------------------------------------------------------------------------------------------

test("ClickableRoles lists who has one of someone's roles and opens their profiles", async () => {
  const opened = [];
  const requested = [];
  const members = { friend: { roles: ["low", "high", "gone"] }, nick: { nick: "Nickname" } };
  const w = world({
    users: { friend: { id: "friend", username: "friend", globalName: "Friend" }, pal: { id: "pal", username: "pal" } },
    roles: { g: { low: { id: "low", name: "Members", position: 1 }, high: { id: "high", name: "Mods", position: 5 } } },
    named: { showUserProfileActionSheet: args => opened.push(args) },
    props: [{ requestMembersById: (...args) => requested.push(args) }],
    stores: { GuildMemberStore: { getMember: (_guild, id) => members[id] } }
  });
  const { stop } = await start("clickableRoles", w, {}, {}, { setTimeout: fn => fn() });
  const action = w.userActions.get("clickable-roles");
  const friend = w.users.friend;
  assert.equal(action.visible(friend, {}), false, "only in a server");
  assert.equal(action.visible(w.users.pal, { guildId: "g" }), false, "only for someone with roles");
  assert.equal(action.visible(friend, { guildId: "g" }), true);
  assert.equal(action.label(friend, { guildId: "g" }), "See Who Has Their Roles");

  action.onPress(friend, { guildId: "g" });
  const roles = w.chosen.pop();
  assert.equal(roles.title, "Friend");
  same(roles.choices.map(c => c.label), ["Mods", "Members"], "highest first");

  const ids = ["friend", "nick", "unknown", ...Array.from({ length: 20 }, (_, i) => `m${i}`)];
  w.responses["get /guilds/g/roles/high/member-ids"] = ids;
  roles.onPick(roles.choices[0].value);
  await flush();
  const list = w.chosen.pop();
  assert.equal(list.title, "Mods · 23");
  same(list.choices.slice(0, 3).map(c => c.label), ["Friend", "Nickname", "unknown"]);
  assert.equal(list.choices.length, 21);
  same(list.choices[20], { label: "and 3 more", value: null });
  assert.equal(requested[0][1].length, 19, "the members the app doesn't know are asked for");
  list.onPick(null);
  list.onPick("nick");
  same(opened, [{ userId: "nick" }]);

  roles.onPick(roles.choices[0].value);
  await flush();
  assert.equal(w.requests.length, 1, "asked again only after a minute");

  w.responses["get /guilds/g/roles/low/member-ids"] = [];
  roles.onPick(roles.choices[1].value);
  await flush();
  same(w.toasts, ["No members found."]);
  stop();
  assert.equal(w.userActions.size, 0);
});

// Rich presence --------------------------------------------------------------------------------------------------------

test("Rich presences are sent again when Discord connects, so they come back after the app was closed", async () => {
  const w = world();
  const c = clock();
  const dispatched = [];
  const presence = await nativeModule("runtime/src/plugins/shared/presence.ts", {
    ...w.modules, "@metro/common": { FluxDispatcher: { dispatch: action => dispatched.push(action) } }
  }, c.globals);

  const rpc = { name: "Moggcord", type: 0 };
  presence.setActivity("moggcord:custom-rpc", rpc);
  same(dispatched, [{ type: "LOCAL_ACTIVITY_UPDATE", socketId: "moggcord:custom-rpc", activity: rpc }]);
  assert.equal(listenerCount(w), 2, "it waits for the gateway");

  dispatched.length = 0;
  w.emit("CONNECTION_OPEN");
  w.emit("RESUMED");
  await c.advance(2999);
  same(dispatched, [], "after Discord's own presence");
  await c.advance(1);
  same(dispatched, [{ type: "LOCAL_ACTIVITY_UPDATE", socketId: "moggcord:custom-rpc", activity: rpc }], "once");
  assert.notEqual(dispatched[0].activity, rpc, "as a new object, so Discord sees a change");

  dispatched.length = 0;
  presence.setActivity("moggcord:custom-rpc", null);
  same(dispatched, [{ type: "LOCAL_ACTIVITY_UPDATE", socketId: "moggcord:custom-rpc", activity: {} }]);
  assert.equal(listenerCount(w), 0, "nothing left to bring back");
  w.emit("CONNECTION_OPEN");
  await c.advance(5000);
  assert.equal(dispatched.length, 1);
});
