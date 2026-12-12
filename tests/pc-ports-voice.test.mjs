import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { nativeModule } from "./native-host.mjs";

// The plugin runs in its own context, so what it builds has that context's Array and Object
const same = (actual, expected, message) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected, message);

const i18n = {
  t: (text, vars) => vars ? text.replace(/\{(\w+)\}/g, (match, key) => key in vars ? String(vars[key]) : match) : text,
  tx: text => text
};
const jsx = (type, props, key) => ({ type, props, key });
const LogList = () => null;

/** Stand-ins for Discord and Moggcord's helpers, recording what a plugin does with them */
function world(overrides = {}) {
  const w = {
    me: "me", open: undefined, stores: {}, channels: {}, users: {}, guilds: {},
    subscribers: new Map(), userActions: new Map(), toolbox: new Map(), chatButtons: new Map(),
    toasts: [], jumps: [], requests: [], sounds: [], joined: [], pages: [], warnings: [],
    ...overrides
  };
  w.common = {
    currentUserId: () => w.me,
    getStore: name => w.stores[name],
    subscribe(type, callback) { w.subscribers.set(type, callback); return () => w.subscribers.delete(type); },
    addToolboxAction(key, action) { w.toolbox.set(key, action); return () => w.toolbox.delete(key); }
  };
  w.hooks = {
    currentChannelId: () => w.open,
    getChannel: id => id ? w.channels[id] : undefined,
    getUser: id => id ? w.users[id] : undefined,
    getGuild: id => id ? w.guilds[id] : undefined,
    displayName: user => user?.globalName ?? user?.global_name ?? user?.username ?? user?.id,
    jumpTo: (channelId, messageId) => w.jumps.push([channelId, messageId]),
    async api(method, url, body) { w.requests.push([method, url, body]); },
    describeError: e => String(e?.message ?? e),
    playSound: (url, volume) => w.sounds.push([url, volume]),
    toastError: e => { throw e; }
  };
  w.modules = {
    "@core/i18n": i18n,
    "@lib/api/assets": { findAssetId: name => name },
    "@lib/ui/toasts": { showToast: text => w.toasts.push(text) },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "../api": { definePlugin: definition => definition },
    "../common": w.common,
    "../hooks": w.hooks,
    "../userActions": { addUserAction(action) { w.userActions.set(action.key, action); return () => w.userActions.delete(action.key); } }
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

/** React's hooks for calling components as functions: state is kept between renders by the order hooks are called in */
function hooks() {
  const states = [], effects = [];
  let index = 0;
  return {
    react: {
      useState(initial) {
        const i = index++;
        if (!(i in states)) states[i] = initial;
        return [states[i], value => { states[i] = value; }];
      },
      useEffect: effect => effects.push(effect),
      useMemo: make => make()
    },
    render(Component, props = {}) {
      index = 0;
      return Component(props);
    },
    effects
  };
}

/** Every element in a tree of { type, props } */
function* elements(node) {
  if (Array.isArray(node)) for (const child of node) yield* elements(child);
  else if (node && typeof node === "object" && "props" in node) {
    yield node;
    yield* elements(node.props.children);
  }
}
const find = (tree, test) => [...elements(tree)].find(test);

// MessageNotifier -----------------------------------------------------------------------------------------------------

async function messageNotifier(settings) {
  const w = world({
    open: "elsewhere",
    channels: {
      dm: { id: "dm", type: 1 },
      general: { id: "general", type: 0, guild_id: "g", name: "general" },
      group: { id: "group", type: 3, name: "Friends" }
    },
    guilds: { g: { name: "Moggcord" } },
    stores: { RelationshipStore: { getNickname: id => id === "2" ? "Bestie" : undefined } }
  });
  const notify = await nativeModule("runtime/src/plugins/shared/notify.ts", {
    "@core/i18n": i18n, "@metro/common": { FluxDispatcher: {} }, "../common": w.common, "../hooks": w.hooks
  });
  return { w, ...await start("messageNotifier", w, { "../shared/notify": notify }, settings) };
}

test("MessageNotifier toasts when a chosen user writes outside the open chat, saying where", async () => {
  const { w, stop } = await messageNotifier({ users: "2, 3" });
  const send = (author, channel, extra = {}) => w.subscribers.get("MESSAGE_CREATE")({
    message: { id: String(Math.random()), type: 0, channel_id: channel, author, content: "hi", ...extra }, ...extra.payload
  });
  const two = { id: "2", username: "two" }, three = { id: "3", username: "three", global_name: "Three" };

  send(two, "general");
  send(three, "dm");
  send(three, "group", { type: 19 });
  assert.deepEqual(w.toasts, [
    "Bestie sent a message in #general (Moggcord)",
    "Three sent a message",
    "Three sent a message in Friends"
  ], "your nickname for them, and replies count too");

  w.toasts.length = 0;
  send({ id: "4", username: "four" }, "general");
  send(two, "general", { type: 7 });
  send(two, "general", { payload: { optimistic: true } });
  w.open = "general";
  send(two, "general");
  assert.deepEqual(w.toasts, [], "not for others, joins, messages being sent or the chat you're reading");

  stop();
  assert.equal(w.subscribers.size, 0);
  assert.equal(w.userActions.size, 0);
});

test("MessageNotifier adds and removes people from their profile or message", async () => {
  const { w, store } = await messageNotifier({ users: "2,3" });
  const action = w.userActions.get("message-notifier");
  const five = { id: "5", username: "five", globalName: "Five" };
  assert.equal(action.visible({ id: "me" }, {}), false);
  assert.equal(action.visible(five, {}), true);
  assert.equal(action.label(five, {}), "Notify Me of Their Messages");

  action.onPress(five, {});
  assert.equal(store.users, "2, 3, 5", "comma separated like on Moggcord PC");
  assert.equal(action.label(five, {}), "Stop Notifying Me of Their Messages");
  action.onPress(five, {});
  assert.equal(store.users, "2, 3");
  assert.deepEqual(w.toasts, ["You'll get a toast when Five sends a message", "No more toasts for Five's messages"]);
});

// AutoJumpToMessage ---------------------------------------------------------------------------------------------------

async function autoJump(settings, extra = {}) {
  const app = { currentState: "background" };
  const muted = new Set(["muted"]), suppressed = { everyone: new Set(), roles: new Set() };
  const w = world({
    open: "reading",
    channels: {
      dm: { id: "dm", type: 1, guild_id: null },
      request: { id: "request", type: 1, guild_id: null },
      reading: { id: "reading", type: 1, guild_id: null },
      general: { id: "general", type: 0, guild_id: "g" },
      quiet: { id: "quiet", type: 0, guild_id: "q" },
      muted: { id: "muted", type: 0, guild_id: "g" }
    },
    stores: {
      UserGuildSettingsStore: {
        isGuildOrCategoryOrChannelMuted: (_guild, channel) => muted.has(channel),
        isSuppressEveryoneEnabled: guild => suppressed.everyone.has(guild),
        isSuppressRolesEnabled: guild => suppressed.roles.has(guild)
      },
      GuildMemberStore: { getMember: (_guild, id) => id === "me" ? { roles: ["mods"] } : undefined },
      RelationshipStore: { isBlocked: id => id === "blocked" },
      PresenceStore: { getStatus: () => extra.status ?? "online" },
      MessageRequestStore: { isMessageRequest: id => id === "request" }
    }
  });
  const started = await start("autoJumpToMessage", w, { "react-native": { AppState: app } }, settings);
  let id = 0;
  const send = (channel, message = {}, payload = {}) => {
    const sent = { id: String(++id), channel_id: channel, author: { id: "friend" }, mentions: [], mention_roles: [], ...message };
    w.subscribers.get("MESSAGE_CREATE")({ message: sent, ...payload });
    return sent.id;
  };
  return { w, app, suppressed, send, ...started };
}

test("AutoJumpToMessage opens the chat of a DM or a mention while Discord is in the background", async () => {
  const { w, send, suppressed, stop } = await autoJump();
  const dm = send("dm");
  const mention = send("general", { mentions: [{ id: "me" }] });
  const role = send("general", { mention_roles: ["mods"] });
  const everyone = send("general", { mention_everyone: true });
  assert.deepEqual(w.jumps, [["dm", dm], ["general", mention], ["general", role], ["general", everyone]]);

  w.jumps.length = 0;
  send("general");
  send("general", { mention_roles: ["others"] });
  send("muted", { mentions: [{ id: "me" }] });
  send("dm", { author: { id: "me" } });
  send("dm", { author: { id: "blocked" } });
  send("dm", { flags: 1 << 12 });
  send("request");
  send("reading");
  send("dm", {}, { optimistic: true });
  suppressed.everyone.add("g");
  suppressed.roles.add("g");
  send("general", { mention_everyone: true });
  send("general", { mention_roles: ["mods"] });
  assert.deepEqual(w.jumps, [], "nothing Discord wouldn't notify about, nor the chat you're reading");

  stop();
  assert.equal(w.subscribers.size, 0);
});

test("AutoJumpToMessage waits for the background unless told not to, and never jumps on Do Not Disturb", async () => {
  const focused = await autoJump();
  focused.app.currentState = "active";
  focused.send("dm");
  assert.deepEqual(focused.w.jumps, []);
  focused.app.currentState = "inactive";
  focused.send("dm");
  assert.equal(focused.w.jumps.length, 1, "switching apps counts as unfocused");

  const always = await autoJump({ onlyWhenUnfocused: false });
  always.app.currentState = "active";
  const id = always.send("dm");
  assert.deepEqual(always.w.jumps, [["dm", id]]);

  const busy = await autoJump({ onlyWhenUnfocused: false }, { status: "dnd" });
  busy.send("dm");
  assert.deepEqual(busy.w.jumps, []);
});

// FollowMe ------------------------------------------------------------------------------------------------------------

async function followMe(saved) {
  const voice = { me: "vc1", target: "vc2" };
  const w = world({
    channels: {
      vc1: { id: "vc1", guild_id: "g" }, vc2: { id: "vc2", guild_id: "g" }, locked: { id: "locked", guild_id: "g" },
      away: { id: "away", guild_id: "h" }, call: { id: "call" }
    },
    users: { target: { id: "target", username: "target", globalName: "Target" } },
    stores: { VoiceStateStore: { getVoiceStateForUser: id => voice[id] ? { channelId: voice[id] } : undefined } }
  });
  const storage = {
    awaitStorage: async () => {},
    createMMKVBackend: (name, defaults) => ({ name, defaults }),
    createStorage: backend => saved ?? { ...backend.defaults },
    wrapSync: value => value
  };
  const started = await start("followMe", w, {
    "@core/vendetta/storage": storage,
    "../shared/calls": { permission: (name, channel) => name === "MOVE_MEMBERS" && channel.id !== "locked" }
  });
  /** Discord telling everyone where people are now */
  const update = states => {
    for (const [userId, channelId] of Object.entries(states)) voice[userId] = channelId;
    w.subscribers.get("VOICE_STATE_UPDATES")({ voiceStates: Object.entries(states).map(([userId, channelId]) => ({ userId, channelId })) });
  };
  return { w, voice, update, ...started };
}

test("FollowMe moves the followed user into your voice channel, and along with you", async () => {
  const { w, update, stop } = await followMe();
  const action = w.userActions.get("follow-me");
  const target = w.users.target;
  assert.equal(action.visible({ id: "me" }, {}), false);
  assert.equal(action.label(target, {}), "Follow Me");
  assert.equal(w.toolbox.size, 0);

  action.onPress(target, {});
  same(w.requests, [["patch", "/guilds/g/members/target", { channel_id: "vc1" }]], "right away, as you're in voice");
  assert.deepEqual(w.toasts, ["Following Me: Target 🏃‍♂️"]);
  assert.equal(action.label(target, {}), "Stop Follow Me");
  assert.equal(w.toolbox.get("follow-me").label(), "Stop Follow Me: Target");

  w.requests.length = 0;
  update({ target: "vc1" });
  update({ me: "vc2" });
  update({ target: "vc1" });
  same(w.requests, [
    ["patch", "/guilds/g/members/target", { channel_id: "vc2" }],
    ["patch", "/guilds/g/members/target", { channel_id: "vc2" }]
  ], "along when you switch, and back when they leave you");

  w.requests.length = 0;
  update({ target: "away" });
  update({ me: "away" });
  update({ me: "call" });
  update({ target: "vc2", me: "locked" });
  update({ me: null });
  assert.deepEqual(w.requests, [], "not out of another server, into a call, without permission or when you left");

  w.toolbox.get("follow-me").run();
  assert.deepEqual(w.toasts.at(-1), "Stopped forcing Target to follow");
  assert.equal(w.toolbox.size, 0);
  assert.equal(action.label(target, {}), "Follow Me");
  update({ me: "vc1" });
  assert.deepEqual(w.requests, []);

  stop();
  assert.equal(w.subscribers.size + w.userActions.size + w.toolbox.size, 0);
});

test("FollowMe keeps following the saved user after a restart", async () => {
  const saved = { id: "target", name: "Target" };
  const { w, update, stop } = await followMe(saved);
  assert.equal(w.toolbox.get("follow-me").label(), "Stop Follow Me: Target");
  update({ me: "vc2", target: "vc1" });
  same(w.requests, [["patch", "/guilds/g/members/target", { channel_id: "vc2" }]]);
  w.userActions.get("follow-me").onPress(w.users.target, {});
  assert.deepEqual(saved, { id: "", name: "" }, "unfollowing is saved");
  stop();
  assert.equal(w.toolbox.size, 0);
});

// VoiceChannelSearch --------------------------------------------------------------------------------------------------

async function voiceChannelSearch(vocal, members = {}) {
  const h = hooks();
  const w = world({
    users: { ann: { id: "ann", username: "Ann" }, bob: { id: "bob", username: "Bob" }, cat: { id: "cat", username: "Cat" }, dan: { id: "dan", username: "Dan" } },
    stores: {
      GuildStore: { getGuilds: () => ({ a: { id: "a", name: "Alpha" }, b: { id: "b", name: "Beta" } }) },
      GuildChannelStore: { getChannels: id => ({ SELECTABLE: [{ channel: { id: "text", name: "general" } }], VOCAL: vocal[id] ?? [] }) },
      PermissionStore: { can: (permission, channel) => permission === 1n << 20n && !channel.locked }
    }
  });
  const started = await start("voiceChannelSearch", w, {
    "react": h.react,
    "react-native": { ScrollView: "ScrollView" },
    "@metro": { findByProps: () => ({ Permissions: { CONNECT: 1n << 20n } }) },
    "@metro/common/components": { Stack: "Stack", Text: "Text" },
    "@ui/components": { Search: "Search" },
    "../shared/calls": { statesIn: id => Object.fromEntries((members[id] ?? []).map(user => [user, { userId: user }])) },
    "../shared/navigation": {
      BUTTON_OPTIONS: [],
      chatButton(key, store, icon, label, onPress) { w.chatButtons.set(key, { store, icon, label, onPress }); return () => w.chatButtons.delete(key); }
    },
    "../shared/voice": { join: id => w.joined.push(id) },
    "../ui/LogList": { __esModule: true, default: LogList },
    "../ui/pages": { openPage: (title, Page, navigation) => w.pages.push({ title, Page, navigation }) }
  });
  return { w, h, ...started };
}

const SERVERS = {
  a: [{ channel: { id: "lounge", name: "Lounge", type: 2 } }, { channel: { id: "gaming", name: "Gaming", type: 2 } }],
  b: [{ channel: { id: "stage", name: "Town Hall", type: 13 } }, { channel: { id: "secret", name: "Secret", type: 2, locked: true } }]
};

test("VoiceChannelSearch lists every server's voice channels, the busiest first, and searches channel and server names", async () => {
  const { module, stop, w } = await voiceChannelSearch(SERVERS, { gaming: ["ann", "bob"], stage: ["ann", "bob", "cat", "dan"] });
  const channels = module.voiceChannels();
  same(channels.map(c => [c.id, c.members.length, c.canJoin]), [
    ["stage", 4, true], ["gaming", 2, true], ["lounge", 0, true], ["secret", 0, false]
  ], "by people in it, then by server name; text channels aren't listed");
  const ids = query => module.filterChannels(channels, query).map(c => c.id);
  same(ids("LOU"), ["lounge"]);
  same(ids("  beta "), ["stage", "secret"], "a server's name finds its channels");
  same(ids("hall beta"), ["stage"], "the channel's name then its server's");
  same(ids("nothing"), []);
  assert.equal(ids("").length, 4);

  stop();
  assert.equal(w.toolbox.size + w.chatButtons.size, 0);
});

test("VoiceChannelSearch joins the channel you tap from MoggcordToolbox or the chat bar, and closes", async () => {
  const { w, h, store } = await voiceChannelSearch(SERVERS, { gaming: ["ann", "bob"], stage: ["ann", "bob", "cat", "dan"] });
  assert.equal(w.toolbox.get("voice-channel-search").label(), "Search voice channel");
  const button = w.chatButtons.get("voice-channel-search");
  assert.equal(button.store, store);
  assert.equal(store.button, "none", "the chat bar button is off until you pick a side");
  assert.equal(button.label(), "Search voice channel");
  assert.equal(button.icon, "MagnifyingGlassIcon");

  w.toolbox.get("voice-channel-search").run();
  const [page] = w.pages;
  assert.equal(page.title, "Voice Channels");
  let closed = 0;
  const search = page.Page({ close: () => closed++ }).props.children;
  const render = () => h.render(search.type, search.props);
  const list = () => find(render(), node => node.type === LogList).props;

  const rows = list().entries;
  same(rows.map(row => [row.label, row.subLabel, row.icon]), [
    ["Town Hall", "Beta · 4 · Ann, Bob, Cat…", "VoiceNormalIcon"],
    ["Gaming", "Alpha · 2 · Ann, Bob", "VoiceNormalIcon"],
    ["Lounge", "Alpha", "VoiceNormalIcon"],
    ["Secret", "Beta · Private", "LockIcon"]
  ]);
  rows[3].onPress();
  assert.deepEqual(w.toasts, ["No permission to join this channel"]);
  assert.deepEqual(w.joined, []);
  rows[1].onPress();
  assert.deepEqual(w.joined, ["gaming"]);
  assert.equal(closed, 1);

  find(render(), node => node.type === "Search").props.onChangeText("gam");
  same(list().entries.map(row => row.key), ["gaming"]);
  find(render(), node => node.type === "Search").props.onChangeText("zzz");
  assert.equal(list().entries.length, 0);
  assert.equal(list().empty, "No channel found");
});

test("VoiceChannelSearch draws the first hundred channels and says how many more the search finds", async () => {
  const many = { a: Array.from({ length: 130 }, (_, i) => ({ channel: { id: `vc${i}`, name: `Room ${i}` } })) };
  const { h, plugin } = await voiceChannelSearch(many);
  const tree = h.render(plugin.SettingsComponent, { store: {} });
  const page = h.render(tree.type, tree.props);
  assert.equal(find(page, node => node.type === LogList).props.entries.length, 100);
  assert.equal(find(page, node => node.type === "Text").props.children, "30 more channels — use search");

  const empty = await voiceChannelSearch({});
  const nothing = empty.h.render(empty.plugin.SettingsComponent, { store: {} });
  assert.equal(find(empty.h.render(nothing.type, nothing.props), node => node.type === LogList).props.empty, "No voice channels");
});

// Soggy ---------------------------------------------------------------------------------------------------------------

const SONG = "https://github.com/Equicord/Equibored/raw/main/sounds/soggy/song.mp3?raw=true";

async function soggy(settings) {
  const h = hooks();
  // Only what playSound shows Discord's player has: prepare, which tells the sound's length, setVolume, play and release
  const calls = [], loading = [], timers = [];
  const player = {
    prepare(url, type, id, done) { calls.push(["prepare", id, url, type]); loading.push(sound => done(null, sound)); },
    setVolume: (id, volume) => calls.push(["volume", id, volume]),
    play: id => calls.push(["play", id]),
    release: id => calls.push(["release", id])
  };
  const w = world();
  const started = await start("soggy", w, {
    "react": h.react,
    "react-native": { Image: "Image", Pressable: "Pressable", ScrollView: "ScrollView", NativeModules: { DCDSoundManager: player } },
    "@metro/common": { NavigationNative: { useNavigation: () => "settings navigation" } },
    "@metro/common/components": { Button: "Button" },
    "../ui/pages": { openPage: (title, Page, navigation) => w.pages.push({ title, Page, navigation }) }
  }, settings, {
    // Kept to be run by the test, the timer's ID being its place in the list from 1
    setTimeout: (run, ms) => timers.push({ run, ms }),
    clearTimeout: id => { if (timers[id - 1]) timers[id - 1].cleared = true; }
  });
  /** Discord's player having loaded the oldest sound still loading */
  const load = (sound = { duration: 30 }) => loading.shift()(sound);
  /** Opens the cat, and gives the function that closes it */
  const open = () => {
    w.toolbox.get("soggy").run();
    h.render(w.pages.at(-1).Page);
    return h.effects.at(-1)();
  };
  return { w, h, calls, timers, load, open, ...started };
}

test("Soggy's toolbox button opens the cat with its song on a loop until it closes", async () => {
  const { w, calls, timers, load, open, stop } = await soggy();
  assert.equal(w.toolbox.get("soggy").label(), "the soggy");
  const close = open();
  assert.equal(w.pages[0].title, "Soggy Cat");

  load({ duration: 30 });
  const first = calls[0][1];
  assert.deepEqual(calls, [["prepare", first, SONG, "music"], ["volume", first, 0.25], ["play", first]]);
  assert.deepEqual(timers.map(timer => timer.ms), [30000]);

  calls.length = 0;
  timers[0].run();
  load({ duration: 30 });
  const second = calls[0][1];
  assert.notEqual(second, first);
  assert.deepEqual(calls, [["prepare", second, SONG, "music"], ["release", first], ["volume", second, 0.25], ["play", second]],
    "round again once it has played, freeing the last round");
  assert.equal(timers.length, 2);

  calls.length = 0;
  close();
  close();
  assert.deepEqual(calls, [["volume", second, 0], ["release", second]], "silenced and freed, once");
  assert.equal(timers[1].cleared, true, "no next round");

  stop();
  assert.equal(w.toolbox.size, 0);
});

test("Soggy plays a song of unknown length once, and frees one closed while loading without playing it", async () => {
  const once = await soggy();
  once.open();
  once.load({});
  assert.deepEqual(once.calls.map(call => call[0]), ["prepare", "volume", "play"]);
  assert.equal(once.timers.length, 0);

  const early = await soggy();
  early.open()();
  early.load();
  assert.deepEqual(early.calls.map(call => call[0]), ["prepare", "release"]);
  assert.equal(early.timers.length, 0);
});

test("Soggy boops only on the cat's nose, wherever the picture is scaled to", async () => {
  const { w, h, module } = await soggy({ boopVolume: 0.5 });
  assert.equal(module.isBoop(160, 230, 1), true);
  assert.equal(module.isBoop(100, 230, 1), false);
  assert.equal(module.isBoop(95, 125, 0.5), true, "at half size the nose is at half the coordinates");
  assert.equal(module.isBoop(160, 230, 0.5), false);

  w.toolbox.get("soggy").run();
  const page = () => h.render(w.pages[0].Page);
  const image = find(page(), node => node.type === "Image");
  assert.equal(image.props.source.uri, "https://equicord.org/assets/plugins/soggy/cat.png");
  const tap = (x, y) => find(page(), node => node.type === "Pressable").props.onPress({ nativeEvent: { locationX: x, locationY: y } });
  tap(95, 125);
  assert.deepEqual(w.sounds, [], "not before the picture has loaded");

  image.props.onLoad({ nativeEvent: { source: { width: 400, height: 500 } } });
  image.props.onLayout({ nativeEvent: { layout: { width: 200 } } });
  assert.equal(find(page(), node => node.type === "Image").props.style.aspectRatio, 0.8);
  tap(95, 125);
  tap(10, 10);
  assert.deepEqual(w.sounds, [["https://github.com/Equicord/Equibored/raw/main/sounds/soggy/honk.wav?raw=true", 0.5]]);
});

test("Soggy stays quiet at volume 0", async () => {
  const { w, h, calls, open } = await soggy({ songVolume: 0, boopVolume: 0 });
  assert.equal(open(), undefined, "no song to stop");
  const page = () => h.render(w.pages[0].Page);
  const image = find(page(), node => node.type === "Image");
  image.props.onLoad({ nativeEvent: { source: { width: 400, height: 500 } } });
  image.props.onLayout({ nativeEvent: { layout: { width: 400 } } });
  find(page(), node => node.type === "Pressable").props.onPress({ nativeEvent: { locationX: 160, locationY: 230 } });
  assert.deepEqual(calls, []);
  assert.deepEqual(w.sounds, []);
});

test("Soggy's button on its settings page shows the chosen text and opens the cat there", async () => {
  const { w, h, plugin, store } = await soggy({ tooltipText: "boop me" });
  const button = h.render(plugin.SettingsComponent, { store });
  assert.equal(button.props.text, "boop me");
  button.props.onPress();
  assert.equal(w.pages[0].navigation, "settings navigation");
  store.tooltipText = "  ";
  assert.equal(w.toolbox.get("soggy").label(), "Soggy", "an empty text falls back to the plugin's name");
});
