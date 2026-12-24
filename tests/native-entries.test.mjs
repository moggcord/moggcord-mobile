import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { nativeModule } from "./native-host.mjs";

// Values made inside a plugin come from another realm; compare their data
const same = (actual, expected, message) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected, message);
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)); };

/** Starts a plugin against stand-ins for Moggcord's helpers, recording what it registers and does */
async function start(dir, overrides = {}, settings = {}) {
  const state = {
    commands: new Map(), guild: new Map(), channel: new Map(), cleanups: [],
    toasts: [], bot: [], shared: [], copied: [], opened: [], chosen: [], prompts: [], texts: [], jumps: [], requests: [], deleted: []
  };
  const t = (text, values) => text.replace(/\{(\w+)\}/g, (_, key) => String(values?.[key] ?? `{${key}}`));
  const defaults = {
    "@core/i18n": { t, tx: text => text },
    "@core/vendetta/storage": { awaitStorage: async () => {}, useProxy: value => value, createMMKVBackend: (_name, defaults) => defaults, createStorage: value => value, wrapSync: value => value },
    "@lib/api/assets": { findAssetId: name => name },
    "@lib/ui/toasts": { showToast: text => state.toasts.push(text) },
    "@metro": { findByProps: () => undefined },
    "react": { useState: value => [value, () => {}], useEffect() {} },
    "react/jsx-runtime": { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
    "../api": { definePlugin: definition => definition },
    "../common": {
      getStore: () => undefined, guildRoles: () => ({}), currentUserId: () => "me", subscribe: () => () => {},
      addChatButton: () => () => {}, getChatInputActionButton: () => undefined, moduleAt: () => undefined
    },
    "../hooks": {
      botMessage: (channelId, text) => state.bot.push([channelId, text]),
      command: definition => { state.commands.set(definition.name, definition); return () => state.commands.delete(definition.name); },
      copy: text => state.copied.push(text),
      displayName: user => user?.globalName ?? user?.username ?? user?.id,
      getGuild: id => state.guilds?.[id], getUser: id => state.users?.[id], getChannel: id => state.channels?.[id],
      openUrl: async url => { state.opened.push(url); },
      toastError: error => state.toasts.push(`error: ${error.message}`),
      api: async (method, url, body) => { state.requests.push([method, url, body]); return state.reply?.(method, url, body); },
      share: async (text, title) => { state.shared.push([title, text]); },
      jumpTo: (channelId, messageId) => state.jumps.push([channelId, messageId]),
      loadedMessages: () => state.loaded ?? [],
      deleteMessage: (_channelId, id) => { state.deleted.push(id); },
      MAX_SHARE_LENGTH: 200_000, currentChannelId: () => undefined, generatedIcon: () => undefined, addMessageAction: () => () => {}
    },
    "../sheetActions": {
      addGuildAction: action => { state.guild.set(action.key, action); return () => state.guild.delete(action.key); },
      addChannelAction: action => { state.channel.set(action.key, action); return () => state.channel.delete(action.key); }
    },
    "../shared/calls": { myVoiceChannel: () => undefined, permission: () => false, statesIn: () => ({}), voiceActions: () => undefined },
    "../shared/lookup": { CDN: "https://cdn.discordapp.com", unix: ms => Math.floor(ms / 1000) },
    "../shared/tools": { sleep: async () => {} },
    "../shared/channels": { channelName: id => `#${id}`, preview: text => text },
    "../ui/dialogs": {
      choose: (title, choices, onPick) => state.chosen.push({ title, choices, onPick }),
      prompt: options => state.prompts.push(options),
      showText: (title, text) => state.texts.push([title, text])
    },
    "../ui/LogList": { default: () => null }
  };
  // An override replaces only the helpers it names
  const modules = { ...defaults };
  for (const [name, value] of Object.entries(overrides)) modules[name] = defaults[name] ? { ...defaults[name], ...value } : value;
  const file = ["ts", "tsx"].map(extension => `runtime/src/plugins/${dir}/index.${extension}`).find(path => existsSync(path));
  const plugin = (await nativeModule(file, modules)).default;
  const store = { ...Object.fromEntries(Object.entries(plugin.settings ?? {}).map(([key, setting]) => [key, setting.default])), ...settings };
  await plugin.start({ store, cleanup: (...fns) => state.cleanups.push(...fns.filter(fn => typeof fn === "function")) });
  return { plugin, state, store };
}

test("Server Info opens from a long-pressed server with what /serverinfo shows, and /serverinfo is unchanged", async () => {
  const guild = { id: "1100000000000000000", name: "Moggcord", ownerId: "42", icon: "a_hash", premiumSubscriberCount: 3, premiumTier: 1,
    verificationLevel: 2, vanityURLCode: "mogg" };
  const stores = {
    GuildMemberCountStore: { getMemberCount: () => 12 },
    ChannelStore: { getMutableGuildChannelsForGuild: () => ({ a: {}, b: {} }) }
  };
  const { state } = await start("serverInfo", { "../common": { getStore: name => stores[name], guildRoles: () => ({ one: {}, two: {}, three: {} }) } });
  state.guilds = { [guild.id]: guild };
  state.users = { 42: { id: "42", username: "owner", globalName: "Owner" } };

  const created = Math.floor((Math.floor(Number(guild.id) / 4194304) + 1420070400000) / 1000);
  state.commands.get("serverinfo").run({}, { channel: { id: "chat", guild_id: guild.id } });
  assert.equal(state.bot[0][1], [
    "**Moggcord**", "> **ID**: `1100000000000000000`", "> **Owner**: <@42>", `> **Created**: <t:${created}:D> (<t:${created}:R>)`,
    "> **Members**: 12", "> **Channels**: 2", "> **Roles**: 3", "> **Boosts**: 3 (Level 1)", "> **Verification level**: Medium",
    "> **Vanity URL**: discord.gg/mogg", "> **Icon**: <https://cdn.discordapp.com/icons/1100000000000000000/a_hash.gif?size=1024>"
  ].join("\n"));
  state.commands.get("serverinfo").run({}, { channel: { id: "dm" } });
  assert.equal(state.bot[1][1], "This only works in a server.");

  const entry = state.guild.get("server-info");
  assert.equal(entry.label(guild), "Server Info");
  assert.equal(entry.visible, undefined, "every server has it");
  entry.onPress(guild);
  const [sheet] = state.chosen;
  assert.equal(sheet.title, "Moggcord");
  same([...sheet.choices].map(choice => choice.label),
    ["ID", "Owner", "Created", "Members", "Channels", "Roles", "Boosts", "Verification level", "Vanity URL", "Icon"]);
  assert.equal(sheet.choices[1].subLabel, "Owner (@owner)");
  assert.equal(sheet.choices[6].subLabel, "3 (Level 1)");
  assert(sheet.choices.every(choice => choice.icon), "every row has an icon");
  sheet.onPick(sheet.choices[0].value);
  sheet.onPick(sheet.choices[8].value);
  sheet.onPick(sheet.choices[9].value);
  await settle();
  same(state.copied, [guild.id, "https://discord.gg/mogg"]);
  same(state.opened, ["https://cdn.discordapp.com/icons/1100000000000000000/a_hash.gif?size=1024"]);

  // A server without the optional details leaves their rows out
  state.chosen.length = 0;
  entry.onPress({ id: "1100000000000000001", name: "Plain", verificationLevel: 0 });
  same([...state.chosen[0].choices].map(choice => choice.label), ["ID", "Created", "Members", "Channels", "Roles", "Boosts", "Verification level"]);
});

test("servers are pinned and hidden from their long-press sheet the same way as with the commands", async () => {
  const lists = { servers: new Set(), hidden: new Set() };
  let refreshed = 0;
  const navigation = {
    holdServerPatch: () => () => {}, pins: {}, refreshServers: () => refreshed++, serverList: () => () => null,
    listOf: key => [...lists[key]],
    toggleIn: (key, id) => lists[key].has(id) ? (lists[key].delete(id), false) : (lists[key].add(id), true)
  };
  const guild = { id: "server", name: "Moggcord" };
  const pinner = await start("serverPinner", { "../shared/navigation": navigation });
  const pin = pinner.state.guild.get("server-pinner");
  assert.equal(pin.label(guild), "Pin Server");
  pin.onPress(guild);
  assert(lists.servers.has("server"));
  assert.equal(pin.label(guild), "Unpin Server");
  pinner.state.commands.get("pinserver").run({}, { channel: { id: "chat", guild_id: "server" } });
  assert(!lists.servers.has("server"), "the command still toggles the same pin");
  same(pinner.state.toasts, ["Pinned", "Unpinned"]);

  const hider = await start("hideServers", { "../shared/navigation": navigation });
  hider.state.guilds = { server: guild };
  const hide = hider.state.guild.get("hide-servers");
  hide.onPress(guild);
  hide.onPress(guild);
  assert(lists.hidden.has("server"), "hiding it again keeps it hidden");
  same(hider.state.toasts, ["Moggcord is hidden from your server list", "Moggcord is hidden from your server list"]);
  assert(hider.state.commands.has("hideserver"));
  assert.equal(refreshed, 4);
});

test("NewGuildSettings, the emoji list and the backup run on the long-pressed server", async () => {
  const updates = [];
  const settings = await start("newGuildSettings", {
    "@metro": { findByProps: name => name === "updateGuildNotificationSettings" ? { updateGuildNotificationSettings: (id, values) => updates.push([id, values]) } : undefined }
  });
  settings.state.guild.get("new-guild-settings").onPress({ id: "server" });
  same(updates, [["server", { muted: true, suppress_everyone: true, suppress_roles: true, mute_scheduled_events: true, notify_highlights: 1 }]]);
  same(settings.state.toasts, ["Applied NewGuildSettings to this server."]);
  const missing = await start("newGuildSettings");
  assert.throws(() => missing.state.guild.get("new-guild-settings").onPress({ id: "server" }), /notification settings/);

  const emojis = { server: [{ id: "1", name: "mogg", animated: false }] };
  const dumper = await start("guildPickerDumper", { "../common": { getStore: name => name === "EmojiStore" ? { getGuildEmoji: id => emojis[id] ?? [] } : undefined } });
  const dump = dumper.state.guild.get("guild-picker-dumper");
  assert.equal(dump.visible({ id: "server" }), true);
  assert.equal(dump.visible({ id: "empty" }), false, "a server without emojis or stickers doesn't offer it");
  await dump.onPress({ id: "server", name: "Moggcord" });
  same(dumper.state.shared, [["Moggcord", ":mogg: https://cdn.discordapp.com/emojis/1.png"]]);

  const backup = await start("serverBackup");
  backup.state.reply = (_method, url) => url.endsWith("/channels") ? [{ id: "c" }] : [{ id: "r" }];
  await backup.state.guild.get("server-backup").onPress({ id: "server", name: "Moggcord" });
  same(backup.state.requests.map(([, url]) => url), ["/guilds/server/channels", "/guilds/server/roles"]);
  assert.equal(backup.state.shared[0][0], "Moggcord.json");
  const file = JSON.parse(backup.state.shared[0][1]);
  same([file.format, file.channels, file.roles], ["moggcord-server-backup", [{ id: "c" }], [{ id: "r" }]]);
});

test("View Raw shows a long-pressed server or channel as JSON, sets included", async () => {
  const { state } = await start("viewRaw");
  state.guild.get("view-raw").onPress({ name: "Moggcord", id: "server", features: new Set(["COMMUNITY"]), _store: { big: true } });
  assert.equal(state.texts[0][0], "Moggcord");
  same(JSON.parse(state.texts[0][1]), { name: "Moggcord", id: "server", features: ["COMMUNITY"] });
  state.channel.get("view-raw").onPress({ id: "chat", name: "general" });
  assert.equal(state.texts[1][0], "general");
});

test("DMs and group DMs are pinned from their long-press sheet; server channels don't offer it", async () => {
  const dms = new Set();
  const navigation = {
    channelLabel: id => id, listOf: () => [...dms], pinnedFirst: list => list, pins: {},
    rewriteResult: () => ({ unpatch() {}, refresh() {} }),
    toggleIn: (_key, id) => dms.has(id) ? (dms.delete(id), false) : (dms.add(id), true)
  };
  const { state } = await start("pinDMs", { "../shared/lists": await nativeModule("runtime/src/plugins/shared/lists.ts", {}), "../shared/navigation": navigation, "../common": { getStore: () => ({}) } });
  const pin = state.channel.get("pin-dms");
  const dm = { id: "dm", type: 1, guild_id: null };
  assert.equal(pin.visible(dm), true);
  assert.equal(pin.visible({ id: "group", type: 3 }), true);
  assert.equal(pin.visible({ id: "chat", type: 0, guild_id: "server" }), false);
  assert.equal(pin.label(dm), "Pin DM");
  pin.onPress(dm);
  assert.equal(pin.label(dm), "Unpin DM");
  state.commands.get("pindm").run({}, { channel: { id: "dm" } });
  assert(!dms.has("dm"), "the command toggles the same pin");
  same(state.toasts, ["Pinned", "Unpinned"]);
});

test("a long-pressed chat jumps to its first, its last or your own last message", async () => {
  const jump = await start("jumpTo");
  jump.state.channels = { chat: { id: "chat", type: 0, lastMessageId: "99" } };
  jump.state.reply = (_method, url) => url.includes("after=0") ? [{ id: "1" }] : [];
  const first = jump.state.channel.get("jump-to-first"), last = jump.state.channel.get("jump-to-last");
  await first.onPress({ id: "chat", type: 0 });
  await last.onPress({ id: "chat", type: 0 });
  same(jump.state.jumps, [["chat", "1"], ["chat", "99"]]);
  assert.equal(first.visible({ id: "category", type: 4 }), false);
  assert.equal(last.visible({ id: "forum", type: 15 }), false);
  jump.state.reply = () => [];
  await first.onPress({ id: "empty", type: 0 });
  same(jump.state.toasts, ["This chat has no messages."]);
  await jump.state.commands.get("jumpto").run({ where: "first" }, { channel: { id: "empty" } });
  same(jump.state.bot, [["empty", "This chat has no messages."]], "the command still answers in the chat");

  const active = await start("lastActive");
  const mine = active.state.channel.get("last-active");
  assert.equal(mine.label({ id: "chat" }), "Your Last Message");
  active.state.loaded = [{ id: "5", author: { id: "me" } }, { id: "6", author: { id: "someone" } }];
  await mine.onPress({ id: "chat", type: 0, guild_id: "server" });
  same(active.state.jumps, [["chat", "5"]]);
  active.state.loaded = [];
  active.state.reply = () => ({ messages: [] });
  await mine.onPress({ id: "chat", type: 0, guild_id: "server" });
  same(active.state.requests.map(([, url]) => url), ["/guilds/server/messages/search?author_id=me&channel_id=chat"]);
  same(active.state.toasts, ["No messages from me here."]);
});

test("Voice Tools act on everyone in the long-pressed voice channel, with only the actions you may use", async () => {
  const states = { voice: { me: {}, a: {}, b: {} }, alone: { me: {} } };
  const allowed = new Set(["MOVE_MEMBERS", "MUTE_MEMBERS"]);
  const vocal = [{ channel: { id: "voice", name: "Voice" } }, { channel: { id: "other", name: "Other" } }];
  const { state } = await start("voiceChatUtilities", {
    "../shared/calls": { myVoiceChannel: () => "voice", permission: name => allowed.has(name), statesIn: id => states[id] ?? {} },
    "../common": { getStore: name => name === "GuildChannelStore" ? { getChannels: () => ({ VOCAL: vocal }) } : undefined }
  }, { waitSeconds: 0 });
  const tools = state.channel.get("voice-chat-utilities");
  const voice = { id: "voice", type: 2, guild_id: "server", name: "Voice" };
  assert.equal(tools.visible(voice), true);
  assert.equal(tools.visible({ ...voice, id: "alone" }), false, "nobody else is there");
  assert.equal(tools.visible({ id: "chat", type: 0, guild_id: "server" }), false);
  tools.onPress(voice);
  const [menu] = state.chosen;
  same([...menu.choices].map(choice => choice.value), ["disconnect", "mute", "unmute", "move"], "deafening isn't allowed here");
  same([...menu.choices].map(choice => choice.label), ["Disconnect all", "Mute all", "Unmute all", "Move all"]);
  assert.equal(menu.choices[0].danger, true);
  menu.onPick("mute");
  await settle();
  same(state.requests, [["patch", "/guilds/server/members/a", { mute: true }], ["patch", "/guilds/server/members/b", { mute: true }]]);
  same(state.toasts, ["Done for 2 of 2 members."]);
  menu.onPick("move");
  const targets = state.chosen[1];
  same([...targets.choices].map(choice => choice.value), ["other"], "everyone moves to one of the server's other voice channels");
  targets.onPick("other");
  await settle();
  same(state.requests.slice(2).map(([, , body]) => body), [{ channel_id: "other" }, { channel_id: "other" }]);

  await state.commands.get("voiceall").run({ action: "unmute" }, { channel: { id: "chat" } });
  same(state.bot.at(-1), ["chat", "Join a server voice channel first."], "the command still needs your own voice channel");
});

test("a full voice channel offers Join Queue from its long-press sheet and is joined when a slot opens", async () => {
  let inside = { a: {}, b: {} }, update;
  const joined = [];
  const { state } = await start("waitForSlot", {
    "../common": { subscribe: (_type, callback) => { update = callback; return () => {}; } },
    "../shared/calls": { permission: () => false, statesIn: () => inside, voiceActions: () => ({ selectVoiceChannel: id => joined.push(id) }) }
  });
  const full = { id: "full", type: 2, userLimit: 2, name: "Lounge", guild_id: "server" };
  state.channels = { full };
  const queue = state.channel.get("wait-for-slot");
  assert.equal(queue.visible(full), true);
  assert.equal(queue.visible({ ...full, userLimit: 0 }), false, "a channel without a limit is never full");
  assert.equal(queue.label(full), "Join Queue");
  queue.onPress(full);
  assert.equal(queue.label(full), "Leave Queue");
  inside = { a: {} };
  assert.equal(queue.visible(full), true, "Leave Queue stays while you wait");
  update();
  same(joined, ["full"]);
  assert.equal(queue.label(full), "Join Queue");
  inside = { a: {}, b: {} };
  queue.onPress(full);
  queue.onPress(full);
  inside = { a: {} };
  update();
  same(joined, ["full"], "after leaving the queue nothing is joined");
  same(state.toasts, ["Waiting for a slot in Lounge", "A slot opened in Lounge; joining", "Waiting for a slot in Lounge", "Left the queue for Lounge"]);
});

test("notes, exports and deleting your messages start from a long-pressed chat", async () => {
  const notes = await start("channelNotes");
  const note = notes.state.channel.get("channel-notes");
  assert.equal(note.visible({ id: "category", type: 4 }), false);
  note.onPress({ id: "chat", type: 0 });
  assert.equal(notes.state.prompts[0].title, "Note for #chat");

  const exporter = await start("exportDM");
  exporter.state.reply = () => [{ id: "1", timestamp: "2026-12-01T10:00:00Z", content: "Hi", author: { username: "nyx" } }];
  await exporter.state.channel.get("export-dm").onPress({ id: "chat", type: 1 });
  assert.equal(exporter.state.shared[0][0], "Export");
  assert.match(exporter.state.shared[0][1], /nyx: Hi$/);
  same(exporter.state.toasts, ["Exporting…"]);

  const cleaner = await start("clearMyMessages");
  cleaner.state.reply = () => [{ id: "3", author: { id: "me" } }, { id: "2", author: { id: "someone" } }, { id: "1", author: { id: "me" } }];
  const clear = cleaner.state.channel.get("clear-my-messages");
  assert.equal(clear.danger, true);
  clear.onPress({ id: "chat", type: 0 });
  const [dialog] = cleaner.state.prompts;
  assert.equal(dialog.keyboardType, "numeric");
  assert.throws(() => dialog.onSubmit("abc"), /1 to 200/);
  assert.throws(() => dialog.onSubmit("0"), /1 to 200/);
  same(cleaner.state.deleted, [], "nothing is deleted before a number is confirmed");
  dialog.onSubmit("1");
  await settle();
  same(cleaner.state.deleted, ["3"]);
  same(cleaner.state.toasts, ["Deleting 1 of your messages…", "Deleted 1 messages."]);
  await cleaner.state.commands.get("clearmessages").run({ count: 5 }, { channel: { id: "chat" } });
  same(cleaner.state.deleted, ["3", "3", "1"], "the command still deletes as many as it's asked for");
});
