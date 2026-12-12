// The servers, friends and local-only fakes brought over from Moggcord PC: what their store patches return, that bulk
// actions ask first and pace their requests like PC, that owned servers are never left, and that stopping undoes it all.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { nativeModule } from "./native-host.mjs";

const i18n = {
  t: (text, vars) => vars ? text.replace(/\{(\w+)\}/g, (match, key) => key in vars ? String(vars[key]) : match) : text,
  tx: text => text
};
const jsx = (type, props, key) => ({ type, props, key });
/** Compares values made in the plugin's realm, whose arrays and objects aren't this realm's */
const same = (actual, expected, message) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected, message);
/** Lets the plugin's promise chains run out; the stand-ins all answer at once */
const settle = () => new Promise(resolve => setImmediate(resolve));

/** Every element in a tree, as the components return it, that matches */
function find(node, match, found = []) {
  if (Array.isArray(node)) {
    for (const child of node) find(child, match, found);
  } else if (node && typeof node === "object") {
    if (match(node)) found.push(node);
    for (const value of Object.values(node.props ?? {})) find(value, match, found);
  }
  return found;
}
const byType = (tree, type) => find(tree, node => node.type === type);
const pressDestructive = tree => find(tree, node => node.props?.variant === "destructive")[0].props.onPress();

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

/** React's hooks for calling components as functions: state is kept between renders by the order hooks are called in */
function hooks() {
  let states = [];
  let index = 0;
  return {
    react: {
      useState(initial) {
        const i = index++;
        if (!(i in states)) states[i] = typeof initial === "function" ? initial() : initial;
        return [states[i], next => { states[i] = typeof next === "function" ? next(states[i]) : next; }];
      },
      useEffect() { }
    },
    render(element) {
      index = 0;
      return element.type(element.props);
    },
    reset() { states = []; }
  };
}

/** A store that counts how often it told its listeners it changed */
const store = methods => ({ changes: 0, emitChange() { this.changes++; }, ...methods });

/** Stand-ins for Discord and Moggcord's helpers, recording what a plugin does with them */
function world() {
  const w = {
    me: "me", stores: {}, users: {}, guilds: {}, channels: {}, modulesByProps: [],
    toasts: [], alerts: [], dismissed: [], pages: [], choices: [], sleeps: [], requests: [], dispatched: [], warnings: [],
    guildActions: new Map(), channelActions: new Map(), userActions: new Map(), toolbox: new Map(), subscribers: new Map(),
    settingListeners: new Set(), badgeExtenders: new Map(), saved: {}, relationships: [], removed: [], readAll: 0,
    hooks: hooks(), globals: {},
    respond: () => undefined
  };
  w.modules = {
    "@core/i18n": i18n,
    "@lib/api/assets": { findAssetId: name => name },
    "@lib/ui/toasts": { showToast: text => w.toasts.push(text) },
    "@lib/ui/alerts": { openAlert: (id, element) => w.alerts.push({ id, element }), dismissAlert: id => w.dismissed.push(id) },
    "@lib/api/patcher": patcher(),
    "@lib/utils/formatDate": { __esModule: true, default: (date, options) => new Intl.DateTimeFormat("en-GB", options).format(date) },
    "@core/vendetta/storage": {
      createMMKVBackend: (name, defaults) => ({ name, defaults }),
      createStorage: backend => w.saved[backend.name] ??= JSON.parse(JSON.stringify(backend.defaults)),
      wrapSync: storage => storage,
      awaitStorage: () => Promise.resolve()
    },
    "@metro": { findByProps: (...names) => w.modulesByProps.find(module => names.every(name => name in module)) },
    "@metro/common": { FluxDispatcher: { dispatch: action => w.dispatched.push(action) } },
    "@metro/common/components": new Proxy({}, { get: (_, name) => name }),
    "react": w.hooks.react,
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "react-native": { ScrollView: "ScrollView" },
    "../api": {
      definePlugin: definition => definition,
      onSettingChange(_, callback) {
        w.settingListeners.add(callback);
        return () => w.settingListeners.delete(callback);
      }
    },
    "../common": {
      currentUserId: () => w.me,
      getStore: name => w.stores[name],
      subscribe(type, callback) {
        w.subscribers.set(type, callback);
        return () => w.subscribers.delete(type);
      },
      addToolboxAction(key, action) {
        w.toolbox.set(key, action);
        return () => w.toolbox.delete(key);
      }
    },
    "../hooks": {
      async api(method, url, body) {
        w.requests.push([method, url, body]);
        return w.respond(method, url, body);
      },
      HTTP: () => w.http,
      getUser: id => id ? w.users[id] : undefined,
      getGuild: id => id ? w.guilds[id] : undefined,
      getChannel: id => id ? w.channels[id] : undefined,
      displayName: user => user?.globalName ?? user?.username ?? user?.id,
      describeError: e => String(e?.message ?? e),
      toastError: e => { throw e; }
    },
    "../sheetActions": {
      addGuildAction(action) {
        w.guildActions.set(action.key, action);
        return () => w.guildActions.delete(action.key);
      },
      addChannelAction(action) {
        w.channelActions.set(action.key, action);
        return () => w.channelActions.delete(action.key);
      }
    },
    "../userActions": {
      addUserAction(action) {
        w.userActions.set(action.key, action);
        return () => w.userActions.delete(action.key);
      }
    },
    "../profileBadges": {
      extendProfileBadges(key, extend) {
        w.badgeExtenders.set(key, extend);
        return () => w.badgeExtenders.delete(key);
      },
      linkedBadge: (id, description, uri) => ({ id, description, icon: "dummy", iconSrc: uri })
    },
    "../shared/tools": { sleep: ms => { w.sleeps.push(ms); return Promise.resolve(); } },
    "../shared/notify": {
      readAll: () => void w.readAll++,
      preview: (text, length = 120) => text.length > length ? `${text.slice(0, length - 1)}…` : text
    },
    "../shared/people": {
      FRIEND: 1,
      useRelationships: () => w.relationships,
      removeRelationship(id) {
        w.removed.push(id);
        w.onRemove?.(id);
        return Promise.resolve();
      }
    },
    "../shared/navigation": { channelLabel: id => `#${w.channels[id]?.name ?? id}` },
    "../shared/servers": { canHere: (name, channel) => !w.hiddenChannels?.has(channel.id) },
    "../ui/pages": { openPage: (title, Page) => w.pages.push({ title, Page }) },
    "../ui/dialogs": { choose: (title, choices, onPick) => w.choices.push({ title, choices, onPick }) },
    "../ui/LogList": { __esModule: true, default: "LogList" }
  };
  w.setting = (plugin, key, value) => {
    plugin.store[key] = value;
    for (const listener of w.settingListeners) listener(key);
  };
  return w;
}

/** Starts a plugin with its settings' defaults, or the given ones; `stop` runs its cleanups like Moggcord does */
async function start(dir, w, settings = {}) {
  const file = ["ts", "tsx"].map(extension => `runtime/src/plugins/${dir}/index.${extension}`).find(path => existsSync(path));
  const module = await nativeModule(file, w.modules, w.globals);
  const plugin = module.default;
  plugin.store = { ...Object.fromEntries(Object.entries(plugin.settings ?? {}).map(([key, setting]) => [key, setting.default])), ...settings };
  const cleanups = [];
  await plugin.start({
    store: plugin.store,
    cleanup: (...fns) => cleanups.push(...fns.filter(fn => typeof fn === "function")),
    logger: { warn: (...args) => w.warnings.push(args) }
  });
  return { plugin, module, store: plugin.store, stop: () => cleanups.splice(0).reverse().forEach(fn => fn()) };
}

test("the ported plugins keep PC's names and descriptions", async () => {
  const expected = {
    bulkFriendRemove: ["moggcord.bulk-friend-remove", "BulkFriendRemove", "Delete multiple friends at once."],
    leaveAllServers: ["moggcord.leave-all-servers", "LeaveAllServers", "Leaves all selected servers. Accessible via right-click on a server."],
    muteAllServers: ["moggcord.mute-all-servers", "MuteAllServers", "Right-click a server → mute all servers and mark all as read in one click."],
    channelStats: ["moggcord.channel-stats", "ChannelStats", "Shows message and media statistics for channels and complete categories."],
    draftList: ["moggcord.draft-list", "DraftList", "Lists every chat where you left a message unsent, so you can go back and finish it. Open it from the Moggcord Toolbox in the title bar."],
    friendsSince: ["moggcord.friends-since", "FriendsSince", "Shows when you became friends with someone in the user popout"],
    fakeRequestCount: ["moggcord.fake-request-count", "FakeRequestCount", "Shows as many friend and message requests as you like on Discord's badges. Only the numbers, only on your screen."],
    fakeServer: ["moggcord.fake-server", "FakeServer", "Make any server look verified or partnered, with as many members as you like. Right click a server. Only on your screen."],
    fakeNitroAge: ["moggcord.fake-nitro-age", "FakeNitroAge", "Client-side button to set how many months/years of Nitro your profile shows."],
    gifProviderSwitcher: ["moggcord.gif-provider-switcher", "GifProviderSwitcher", "Allows you to use Tenor or Giphy GIF search instead of Klipy"]
  };
  for (const [dir, [id, name, description]] of Object.entries(expected)) {
    const file = ["ts", "tsx"].map(extension => `runtime/src/plugins/${dir}/index.${extension}`).find(path => existsSync(path));
    const { default: plugin } = await nativeModule(file, world().modules);
    same([plugin.id, plugin.name, plugin.description], [id, name, description]);
    assert.ok(plugin.icon && plugin.tags?.length, `${name} has an icon and tags`);
  }
});

test("FakeRequestCount shows its numbers on the badges, adds them to the real ones if asked, and stops cleanly", async () => {
  const w = world();
  const relationships = w.stores.RelationshipStore = store({ getPendingCount: () => 2 });
  const requests = w.stores.MessageRequestStore = store({ getMessageRequestsCount: () => 1 });
  const { plugin, stop } = await start("fakeRequestCount", w);

  same([relationships.getPendingCount(), requests.getMessageRequestsCount()], [3, 2]);
  assert.equal(relationships.changes, 1, "the badges draw again with the fake numbers");

  w.setting(plugin, "addToReal", true);
  same([relationships.getPendingCount(), requests.getMessageRequestsCount()], [5, 3]);
  assert.equal(relationships.changes, 2);

  w.setting(plugin, "friendRequests", 123456);
  w.setting(plugin, "messageRequests", -4);
  same([relationships.getPendingCount(), requests.getMessageRequestsCount()], [2 + 9999, 1]);

  stop();
  same([relationships.getPendingCount(), requests.getMessageRequestsCount()], [2, 1]);
  assert.equal(w.settingListeners.size, 0);
  assert.equal(requests.changes, 5, "the badges draw the real numbers again once stopped");

  const nothing = world();
  nothing.stores.RelationshipStore = store({});
  await assert.rejects(start("fakeRequestCount", nothing), /weren't found/);
});

test("FriendsSince shows the date in a friend's profile only", async () => {
  const w = world();
  w.stores.RelationshipStore = { isFriend: id => id === "friend", getSince: id => id === "friend" ? "2023-04-05T10:00:00.000Z" : undefined };
  const { stop } = await start("friendsSince", w);
  const row = w.userActions.get("friends-since");

  assert.equal(row.visible({ id: "friend" }, {}), true);
  assert.equal(row.visible({ id: "friend" }, { message: { id: "1" } }), false, "not in a message's menu");
  assert.equal(row.visible({ id: "stranger" }, {}), false);
  assert.equal(row.label({ id: "friend" }, {}), "Friends Since: 5 Apr 2023");

  stop();
  assert.equal(w.userActions.size, 0);
});

/** Servers to leave or mute: one of them yours */
function servers(w) {
  w.guilds = {
    mine: { id: "mine", name: "My Server", ownerId: "me" },
    zeta: { id: "zeta", name: "Zeta", ownerId: "someone" },
    alpha: { id: "alpha", name: "Alpha", ownerId: "someone else" }
  };
  w.stores.GuildStore = { getGuilds: () => w.guilds, getGuild: id => w.guilds[id] };
}

test("MuteAllServers asks first, then marks everything read and mutes every server one after the other", async () => {
  const w = world();
  servers(w);
  const muted = [];
  w.modulesByProps.push({ updateGuildNotificationSettings: async (id, settings) => void muted.push([id, settings]) });
  w.stores.ChannelStore = { getSortedPrivateChannels: () => [{ id: "dm1" }, { id: "dm2" }] };
  w.stores.ReadStateStore = { hasUnread: id => id === "dm1", lastMessageId: id => `last-${id}` };
  const { stop } = await start("muteAllServers", w);

  w.guildActions.get("mute-all-servers").onPress(w.guilds.zeta);
  assert.equal(muted.length, 0, "nothing happens before the confirmation");
  const [alert] = w.alerts;
  assert.match(alert.element.props.content, /all 3 servers/);

  pressDestructive(alert.element);
  await settle();
  const settings = { muted: true, mute_config: { selected_time_window: -1, end_time: null }, suppress_everyone: true, suppress_roles: true, message_notifications: 2, mobile_push: false };
  same(muted, [["mine", settings], ["zeta", settings], ["alpha", settings]]);
  same(w.requests.map(([method, url]) => [method, url]), [["post", "/guilds/mine/ack"], ["post", "/guilds/zeta/ack"], ["post", "/guilds/alpha/ack"]]);
  assert.equal(w.readAll, 1, "the servers' channels are marked read");
  same(w.dispatched, [{ type: "BULK_ACK", context: "APP", channels: [{ channelId: "dm1", messageId: "last-dm1", readStateType: 0 }] }]);
  same(w.toasts, ["Muting all and clearing notifications…", "Everything is now muted and read!"]);

  stop();
  assert.equal(w.guildActions.size, 0);
});

test("MuteAllServers saves the settings itself where Discord's notification actions are missing", async () => {
  const w = world();
  servers(w);
  w.stores.ChannelStore = { getSortedPrivateChannels: () => [] };
  w.stores.ReadStateStore = { hasUnread: () => false };
  const { module } = await start("muteAllServers", w);
  await module.muteAll(["zeta"], { warn() { } });
  same(w.requests.map(([method, url]) => [method, url]), [["post", "/guilds/zeta/ack"], ["patch", "/users/@me/guilds/zeta/settings"]]);
});

test("LeaveAllServers never lists your own servers, asks first and leaves one every 800 ms", async () => {
  const w = world();
  servers(w);
  const left = [];
  w.modulesByProps.push({ leaveGuild: async id => void left.push(id) });
  const { module, stop } = await start("leaveAllServers", w);

  same(module.leavableServers().map(guild => guild.id), ["alpha", "zeta"]);

  const action = w.guildActions.get("leave-all-servers");
  assert.equal(action.danger, true);
  action.onPress(w.guilds.zeta);
  const [page] = w.pages;
  assert.equal(page.title, "Leave All Servers");
  const render = () => w.hooks.render(page.Page({ close() { } }));
  let tree = render();
  same(byType(tree, "TableSwitchRow").map(row => [row.props.label, row.props.value]), [["Alpha", true], ["Zeta", true]]);

  // Zeta stays
  byType(tree, "TableSwitchRow")[1].props.onValueChange(false);
  tree = render();
  const leaveButton = find(tree, node => node.type === "Button" && node.props.variant === "destructive")[0];
  assert.equal(leaveButton.props.text, "Leave 1 server");
  leaveButton.props.onPress();
  assert.equal(left.length, 0, "nothing is left before the confirmation");
  const [alert] = w.alerts;
  assert.match(alert.element.props.content, /^Leave 1 server\?/);

  pressDestructive(alert.element);
  await settle();
  same(left, ["alpha"]);
  same(w.sleeps, [800]);
  same(w.toasts, ["1 server left successfully!"]);

  // Even when handed your own server, it isn't left
  await module.leaveAll(["mine", "zeta", "gone"], { warn() { } });
  same(left, ["alpha", "zeta"]);
  same(w.sleeps, [800, 800]);

  stop();
  assert.equal(w.guildActions.size, 0);
});

test("LeaveAllServers stops leaving once the plugin is turned off", async () => {
  const w = world();
  servers(w);
  const left = [];
  let stop;
  w.modulesByProps.push({ leaveGuild: async id => { left.push(id); stop(); } });
  const started = await start("leaveAllServers", w);
  stop = started.stop;
  await started.module.leaveAll(["alpha", "zeta"], { warn() { } });
  same(left, ["alpha"]);
  same(w.toasts, []);
});

/** Two friends and someone blocked */
function friends(w) {
  w.users = { f1: { id: "f1", username: "zed", globalName: "Zed" }, f2: { id: "f2", username: "amy", globalName: "Amy" }, b1: { id: "b1", username: "blocked" } };
  w.relationships = [["f1", 1], ["b1", 2], ["f2", 1]];
}

test("BulkFriendRemove lists only friends, asks first and removes one every 800 ms", async () => {
  const w = world();
  friends(w);
  const { stop } = await start("bulkFriendRemove", w);

  w.toolbox.get("bulk-friend-remove").run();
  const [page] = w.pages;
  assert.equal(page.title, "Remove friends");
  const picker = find(page.Page({ close() { } }), node => typeof node.type === "function")[0];
  const render = () => w.hooks.render(picker);
  let tree = render();
  same(byType(tree, "TableSwitchRow").map(row => [row.props.label, row.props.value]), [["Amy", false], ["Zed", false]]);
  const deleteButton = () => find(render(), node => node.type === "Button" && node.props.variant === "destructive")[0];
  assert.equal(deleteButton().props.disabled, true, "nothing to remove until friends are picked");

  for (const row of byType(tree, "TableSwitchRow")) row.props.onValueChange(true);
  assert.equal(deleteButton().props.text, "Delete (2)");
  deleteButton().props.onPress();
  assert.equal(w.removed.length, 0, "nobody is removed before the confirmation");
  const [alert] = w.alerts;
  assert.match(alert.element.props.content, /^Remove 2 friends\?/);

  pressDestructive(alert.element);
  await settle();
  same(w.removed, ["f2", "f1"]);
  same(w.sleeps, [800, 800]);
  same(w.toasts, ["Removed 2 friends."]);

  stop();
  assert.equal(w.toolbox.size, 0);
});

test("BulkFriendRemove stops removing once the plugin is turned off", async () => {
  const w = world();
  friends(w);
  const { module, stop } = await start("bulkFriendRemove", w);
  w.onRemove = () => stop();
  await module.removeFriends(["f2", "f1"]);
  same(w.removed, ["f2"]);
  same(w.toasts, []);
});

/** A server with a category of two channels you can read and one you can't, and a DM */
function channels(w) {
  w.channels = {
    cat: { id: "cat", type: 4, guild_id: "g", name: "Talk" },
    general: { id: "general", type: 0, guild_id: "g", parent_id: "cat", position: 1, name: "general" },
    memes: { id: "memes", type: 0, guild_id: "g", parent_id: "cat", position: 0, name: "memes" },
    secret: { id: "secret", type: 0, guild_id: "g", parent_id: "cat", position: 2, name: "secret" },
    rules: { id: "rules", type: 14, guild_id: "g", name: "directory" },
    dm: { id: "dm", type: 1, recipients: ["f1"] }
  };
  w.hiddenChannels = new Set(["secret"]);
  w.stores.ChannelStore = { getMutableGuildChannelsForGuild: () => w.channels };
  // Every channel has 40 messages, 5 with images and 2 with videos
  w.respond = (method, url) => ({ total_results: url.includes("has=image") ? 5 : url.includes("has=video") ? 2 : 40 });
}

test("ChannelStats counts messages, images and videos with Discord's search and keeps them until a message changes", async () => {
  const w = world();
  channels(w);
  const { module, stop } = await start("channelStats", w);

  same(await module.channelStats(w.channels.general), { messages: 40, images: 5, videos: 2 });
  same(w.requests.map(([, url]) => url), [
    "/guilds/g/messages/search?channel_id=general&include_nsfw=true",
    "/guilds/g/messages/search?channel_id=general&include_nsfw=true&has=image",
    "/guilds/g/messages/search?channel_id=general&include_nsfw=true&has=video"
  ]);
  await module.channelStats(w.channels.general);
  assert.equal(w.requests.length, 3, "counted once within five minutes");
  w.subscribers.get("MESSAGE_CREATE")({ channelId: "general", message: { channel_id: "general" } });
  await module.channelStats(w.channels.general);
  assert.equal(w.requests.length, 6, "a new message means counting again");

  w.requests.length = 0;
  await module.channelStats(w.channels.dm);
  assert.equal(w.requests[0][1], "/channels/dm/messages/search?include_nsfw=true");

  const action = w.channelActions.get("channel-stats");
  assert.equal(action.visible(w.channels.cat), true);
  assert.equal(action.visible(w.channels.general), true);
  assert.equal(action.visible(w.channels.rules), false);
  assert.equal(action.visible(w.channels.secret), false, "not where you can't read the history");
  same([action.label(w.channels.cat), action.label(w.channels.general)], ["Category statistics", "Channel statistics"]);
  same(module.channelsIn(w.channels.cat).map(channel => channel.id), ["memes", "general"]);

  stop();
  assert.equal(w.channelActions.size, 0);
  assert.equal(w.subscribers.size, 0);
});

test("ChannelStats waits as long as Discord asks while it indexes, then gives up", async () => {
  const w = world();
  channels(w);
  let indexing = 2;
  w.respond = () => indexing-- > 0 ? { retry_after: 0.2 } : { total_results: 7 };
  const { module } = await start("channelStats", w);
  same(await module.channelStats(w.channels.memes), { messages: 7, images: 7, videos: 7 });
  same(w.sleeps, [500, 500], "at least half a second between tries");

  w.respond = () => ({ doing_deep_historical_index: true });
  await assert.rejects(module.channelStats(w.channels.general), /hasn't finished indexing/);
  w.respond = () => ({ message: "Missing Access" });
  await assert.rejects(module.channelStats(w.channels.dm), /Missing Access/);
});

test("ChannelStats counts a category two channels at a time", async () => {
  const w = world();
  channels(w);
  const busy = new Set();
  let most = 0;
  w.respond = async (method, url) => {
    const channel = /channel_id=(\w+)/.exec(url)[1];
    busy.add(channel);
    most = Math.max(most, busy.size);
    await new Promise(resolve => setImmediate(resolve));
    busy.delete(channel);
    return { total_results: 1 };
  };
  const { module } = await start("channelStats", w);
  const list = ["memes", "general", "rules", "zeta", "alpha"].map((id, position) => ({ id, type: 0, guild_id: "g", position, name: id }));
  const results = [];
  await module.countAll(list, false, (index, result) => results.push([index, result.messages]));
  assert.equal(most, 2);
  same(results.sort(([a], [b]) => a - b), [[0, 1], [1, 1], [2, 1], [3, 1], [4, 1]]);
});

test("DraftList lists unsent messages, opens their chat and discards them", async () => {
  const w = world();
  w.guilds = { g: { id: "g", name: "Server" } };
  w.users = { f1: { id: "f1", username: "amy", globalName: "Amy" } };
  w.channels = {
    general: { id: "general", guild_id: "g", name: "general" },
    group: { id: "group", type: 3, name: "Friends" },
    dm: { id: "dm", type: 1, recipients: ["f1"] },
    stranger: { id: "stranger", type: 1, recipients: ["nobody"] }
  };
  const drafts = [
    { channelId: "general", timestamp: Date.UTC(2026, 0, 2, 12), draft: "almost done" },
    { channelId: "deleted", timestamp: 1, draft: "gone" },
    { channelId: "dm", timestamp: 2, draft: "   " }
  ];
  w.stores.DraftStore = { getRecentlyEditedDrafts: type => type === 0 ? drafts : [] };
  w.stores.RelationshipStore = { getNickname: id => id === "f1" ? "Bestie" : undefined };
  const cleared = [], opened = [];
  w.modulesByProps.push({ clearDraft: (...args) => cleared.push(args), saveDraft() { } }, { transitionToGuild: (...args) => opened.push(args) });
  const { module, stop } = await start("draftList", w);

  same(module.unsentDrafts().map(draft => draft.channelId), ["general"]);
  same(["general", "group", "dm", "stranger"].map(id => module.placeOf(w.channels[id])), [
    { name: "#general", where: "Server" },
    { name: "Friends", where: "Group DM" },
    { name: "Bestie", where: "Direct Message" },
    { name: "Unknown user", where: "Direct Message" }
  ]);

  w.toolbox.get("draft-list").run();
  let closed = 0;
  const page = w.pages[0].Page({ close: () => closed++ });
  const tree = w.hooks.render(find(page, node => typeof node.type === "function")[0]);
  assert.equal(byType(tree, "Text")[0].props.children, "1 chat has something written in the message box that wasn't sent.");
  const [entry] = byType(tree, "LogList")[0].props.entries;
  assert.equal(entry.label, "#general · Server");
  assert.match(entry.subLabel, /almost done$/);

  entry.onPress();
  const [choice] = w.choices;
  same(choice.choices.map(c => c.value), ["open", "discard"]);
  choice.onPick("discard");
  same(cleared, [["general", 0]]);
  choice.onPick("open");
  same(opened, [["g", "general"]]);
  assert.equal(closed, 1, "the list closes to show the chat");

  stop();
  assert.equal(w.toolbox.size, 0);
  const missing = world();
  missing.stores.DraftStore = {};
  await assert.rejects(start("draftList", missing), /drafts weren't found/);
});

class GuildRecord {
  constructor(data) { Object.assign(this, data); }
  hasFeature(feature) { return this.features.has(feature); }
}

test("FakeServer changes the server's badges and counts on your screen only, and stops cleanly", async () => {
  const w = world();
  const real = new GuildRecord({ id: "123", name: "Server", features: new Set(["COMMUNITY", "PARTNERED"]) });
  const guilds = w.stores.GuildStore = store({ getGuild: id => id === "123" ? real : undefined });
  const counts = w.stores.GuildMemberCountStore = store({ getMemberCount: () => 10, getOnlineCount: () => 3, getMemberCounts: () => ({ 123: 10, other: 4 }) });
  const props = { groups: [{ id: "role", count: 5 }, { id: "online", count: 10 }, { id: "offline", count: 50 }], rows: [{ type: "GROUP", id: "online", count: 10 }, { type: "MEMBER", id: "u" }] };
  w.stores.ChannelMemberStore = store({ getProps: () => props });
  const invite = { code: "abc", guild: { id: "123", features: [] }, approximate_member_count: 10 };
  w.stores.InviteStore = store({ getInvite: () => invite });
  const sent = [];
  w.http = { patch: async request => void sent.push(request) };
  const { stop } = await start("fakeServer", w);

  w.guildActions.get("fake-server").onPress(real);
  const [alert] = w.alerts;
  const render = () => w.hooks.render(alert.element);
  let tree = render();
  find(tree, node => node.type === "TableSwitchRow" && node.props.label === "Verified")[0].props.onValueChange(true);
  find(tree, node => node.type === "TextInput" && node.props.label === "Members")[0].props.onChange("1,000");
  find(tree, node => node.type === "TextInput" && node.props.label === "Online")[0].props.onChange("100");
  tree = render();
  find(tree, node => node.type === "Button" && node.props.text === "Save")[0].props.onPress();
  same(w.dismissed, [alert.id]);
  same(w.saved.MOGGCORD_FAKE_SERVER.servers, { 123: { verified: true, partnered: false, members: 1000, online: 100 } });

  const shown = guilds.getGuild("123");
  assert.equal(shown.hasFeature("VERIFIED"), true, "Discord's own methods still work on the stand-in");
  assert.equal(guilds.getGuild("123"), shown, "the same stand-in every time, so Discord doesn't draw again forever");
  assert.equal(real.features.has("VERIFIED"), false, "Discord's record is left as it is");
  same([counts.getMemberCount("123"), counts.getOnlineCount("123"), counts.getMemberCounts()], [1000, 100, { 123: 1000, other: 4 }]);
  const list = w.stores.ChannelMemberStore.getProps("123", "c");
  same(list.groups, [{ id: "role", count: 5 }, { id: "online", count: 95 }, { id: "offline", count: 900 }]);
  same(list.rows, [{ type: "GROUP", id: "online", count: 95 }, { type: "MEMBER", id: "u" }]);
  same(w.stores.InviteStore.getInvite("abc"), { code: "abc", guild: { id: "123", features: ["VERIFIED"] }, approximate_member_count: 1000, approximate_presence_count: 100 });
  assert.ok(guilds.changes > 0 && counts.changes > 0, "what shows the server draws it again");

  // Saving the server's settings sends its real features only
  await w.http.patch({ url: "/guilds/123", body: { features: ["COMMUNITY", "VERIFIED", "PARTNERED"] } });
  same(sent[0].body.features, ["COMMUNITY", "PARTNERED"]);

  // Show it as it is
  pressDestructive(render());
  same(w.saved.MOGGCORD_FAKE_SERVER.servers, {});
  assert.equal(guilds.getGuild("123"), real);

  w.hooks.reset();
  w.guildActions.get("fake-server").onPress(real);
  tree = w.hooks.render(w.alerts[1].element);
  find(tree, node => node.type === "TableSwitchRow" && node.props.label === "Partnered")[0].props.onValueChange(true);
  find(w.hooks.render(w.alerts[1].element), node => node.props?.text === "Save")[0].props.onPress();
  const changes = guilds.changes;
  stop();
  assert.equal(guilds.getGuild("123"), real);
  same([counts.getMemberCount("123"), w.stores.ChannelMemberStore.getProps("123", "c") === props, w.stores.InviteStore.getInvite("abc") === invite], [10, true, true]);
  assert.ok(guilds.changes > changes, "the real server draws again once stopped");
  assert.equal(w.guildActions.size, 0);
  await w.http.patch({ url: "/guilds/123", body: { features: ["VERIFIED"] } });
  same(sent[1].body.features, ["VERIFIED"], "nothing is changed once stopped");
});

test("FakeServer keeps a typed count to digits and Discord's largest", async () => {
  const w = world();
  w.stores.GuildStore = store({ getGuild: () => undefined });
  const { module } = await start("fakeServer", w);
  assert.equal(module.toCount("abc"), undefined, "an empty box shows the real count");
  same([module.toCount("12 345"), module.toCount("999999999999")], [12345, 99999999]);
});

class UserRecord {
  constructor(data) { Object.assign(this, data); }
  isStaff() { return false; }
}

test("FakeNitroAge shows the picked Nitro age on your account and your profile's badge, and stops cleanly", async () => {
  const w = world();
  const me = new UserRecord({ id: "me", premiumType: 0, premiumSince: null });
  const users = w.stores.UserStore = store({ getCurrentUser: () => me });
  const profiles = w.stores.UserProfileStore = store({});
  const { plugin, stop } = await start("fakeNitroAge", w);

  const shown = users.getCurrentUser();
  assert.notEqual(shown, me);
  assert.equal(users.getCurrentUser(), shown, "the same copy every time, so Discord doesn't draw again forever");
  assert.equal(shown.premiumType, 2);
  assert.equal(shown.isStaff(), false, "the copy keeps the record's methods");
  const yearAgo = new Date();
  yearAgo.setMonth(yearAgo.getMonth() - 12);
  assert.equal(shown.premiumSince.toDateString(), yearAgo.toDateString());
  assert.equal(me.premiumType, 0, "Discord's record is left as it is");

  const extend = w.badgeExtenders.get("fake-nitro-age");
  const date = new Intl.DateTimeFormat("en-GB", { year: "numeric", month: "short", day: "numeric" }).format(yearAgo);
  same(extend("me", [{ id: "staff" }, { id: "premium" }, { id: "premium_tenure_1_month_v2" }, { id: "guild_booster_lvl1" }]), [
    { id: "staff" },
    { id: "moggcord_fake_nitro_age", description: `Subscriber since ${date}`, icon: "dummy", iconSrc: "https://cdn.discordapp.com/badge-icons/0334688279c8359120922938dcb1d6f8.png" },
    { id: "guild_booster_lvl1" }
  ]);
  same(extend("someone", [{ id: "premium" }]), [{ id: "premium" }]);

  w.setting(plugin, "months", "48");
  assert.ok(users.changes >= 2 && profiles.changes >= 2, "what shows your account draws it again");
  assert.notEqual(users.getCurrentUser(), shown);
  const badges = extend("me", [{ id: "early_supporter" }]);
  same(badges.map(badge => badge.id), ["early_supporter", "moggcord_fake_nitro_age"]);
  assert.equal(badges[1].iconSrc, "https://cdn.discordapp.com/badge-icons/11e2d339068b55d3a506cff34d3780f3.png", "four years shows the 36-month badge");

  stop();
  assert.equal(users.getCurrentUser(), me);
  assert.equal(w.badgeExtenders.size, 0);
});

/** Tenor's, Giphy's and Discord's answers, without the network */
function gifs(w) {
  const tenorItem = id => ({
    id, title: `tenor ${id}`, itemurl: `https://tenor.com/view/${id}`,
    media: [{ gif: { url: `https://media.tenor.com/${id}.gif` }, tinymp4: { url: `https://media.tenor.com/${id}.mp4`, dims: [220, 124], preview: `https://media.tenor.com/${id}.png` }, tinywebm: { url: `https://media.tenor.com/${id}.webm`, dims: [220, 124], preview: "" } }]
  });
  const giphyItem = id => ({
    id, title: `giphy ${id}`, url: `https://giphy.com/gifs/${id}`,
    images: { original: { url: `https://media.giphy.com/${id}.gif` }, fixed_height: { url: `https://media.giphy.com/${id}-200.gif`, mp4: `https://media.giphy.com/${id}-200.mp4`, width: "356", height: "200" } }
  });
  w.fetched = [];
  w.web = url => {
    if (url.startsWith("https://api.tenor.com/v1/search?")) return { next: "", results: [tenorItem("t1"), tenorItem("t2")] };
    if (url.startsWith("https://api.tenor.com/v1/categories?")) return { tags: [{ searchterm: "happy", image: "https://media.tenor.com/happy.gif" }] };
    if (url.startsWith("https://api.tenor.com/v1/search_suggestions?")) return { results: ["cats", "cat meme"] };
    if (url.startsWith("https://api.tenor.com/v1/registershare?")) return {};
    if (url.startsWith("https://api.giphy.com/v1/gifs/search?")) return { data: [giphyItem("g1"), giphyItem("g2")] };
    return undefined;
  };
  w.globals.fetch = async url => {
    w.fetched.push(url);
    const body = w.web(url);
    return { ok: body !== undefined, status: body === undefined ? 500 : 200, json: async () => body };
  };
  w.discord = [];
  w.http = {
    get: async request => {
      w.discord.push(["get", request.url, request.query]);
      return { body: request.url === "/gifs/search" ? [{ id: "k1", title: "klipy", url: "https://klipy.com/k1", src: "k1.mp4", gif_src: "k1.gif", width: 1, height: 1, preview: "" }] : "discord" };
    },
    post: async request => {
      w.discord.push(["post", request.url, request.body]);
      return { body: "posted" };
    }
  };
}

test("GifProviderSwitcher answers the GIF picker from Tenor in the shape Discord's own answers have", async () => {
  const w = world();
  gifs(w);
  const { stop } = await start("gifProviderSwitcher", w);

  const search = await w.http.get({ url: "/gifs/search", query: { q: "cat dance", media_format: "mp4", locale: "en-US", provider: "klipy" } });
  same(search.body[0], {
    id: "tenor:t1", title: "tenor t1", url: "https://tenor.com/view/t1", gif_src: "https://media.tenor.com/t1.gif",
    src: "https://media.tenor.com/t1.mp4", width: 220, height: 124, preview: "https://media.tenor.com/t1.png"
  });
  same(search.body.map(gif => gif.id), ["tenor:t1", "tenor:t2"]);
  assert.equal(w.fetched[0], "https://api.tenor.com/v1/search?key=3Z0688EVWYKH&locale=en_us&q=cat%20dance&limit=50");
  assert.equal(w.discord.length, 0, "Discord isn't asked");

  const webm = await w.http.get({ url: "/gifs/search", query: { q: "cat", media_format: "webm", locale: "en-US" } });
  assert.equal(webm.body[0].src, "https://media.tenor.com/t1.webm");

  same((await w.http.get({ url: "/gifs/trending", query: { locale: "en-US", media_format: "mp4" } })).body, {
    categories: [{ name: "happy", src: "https://media.tenor.com/happy.gif" }],
    gifs: [{ src: "https://media.tenor.com/happy.gif" }]
  });
  same((await w.http.get({ url: "/gifs/suggest", query: { q: "cat", locale: "en-US" } })).body, ["cats", "cat meme"]);
  same((await w.http.get({ url: "/users/@me", query: {} })).body, "discord", "everything else goes to Discord");

  // Sending a Tenor GIF tells Tenor, not Discord
  await w.http.post({ url: "/gifs/select", body: { id: "tenor:t1", q: "cat" } });
  assert.match(w.fetched.at(-1), /^https:\/\/api\.tenor\.com\/v1\/registershare\?.*&id=t1&q=cat$/);
  same(w.discord, [["get", "/users/@me", {}]]);

  stop();
  same((await w.http.get({ url: "/gifs/search", query: { q: "cat" } })).body.map(gif => gif.id), ["k1"], "Klipy again once stopped");
});

test("GifProviderSwitcher takes turns between the providers picked, and leaves Klipy alone when it's the only one", async () => {
  const w = world();
  gifs(w);
  const { plugin, stop } = await start("gifProviderSwitcher", w, { tenor: true, giphy: true, klipy: true });

  const search = await w.http.get({ url: "/gifs/search", query: { q: "cat", media_format: "mp4", locale: "en-US" } });
  same(search.body.map(gif => gif.id), ["tenor:t1", "giphy:g1", "klipy:k1", "tenor:t2", "giphy:g2"]);
  assert.equal(search.body[1].src, "https://media.giphy.com/g1-200.mp4");
  same(w.discord.map(([method, url, query]) => [method, url, query.limit]), [["get", "/gifs/search", 100]]);

  await w.http.post({ url: "/gifs/select", body: { id: "klipy:k1", q: "cat" } });
  same(w.discord.at(-1), ["post", "/gifs/select", { id: "k1", q: "cat" }]);

  plugin.store.tenor = false;
  plugin.store.giphy = false;
  w.discord.length = 0;
  same((await w.http.get({ url: "/gifs/search", query: { q: "cat" } })).body.map(gif => gif.id), ["k1"]);
  same(w.discord.map(([method, url]) => [method, url]), [["get", "/gifs/search"]]);
  stop();
});

test("GifProviderSwitcher lets Discord show its error when no provider answers", async () => {
  const w = world();
  gifs(w);
  w.web = () => undefined;
  await start("gifProviderSwitcher", w);
  await assert.rejects(w.http.get({ url: "/gifs/search", query: { q: "cat", media_format: "mp4", locale: "en-US" } }), /status 500/);
});
