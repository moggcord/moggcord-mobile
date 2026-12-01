import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { nativeModule } from "./native-host.mjs";

// Values made inside a plugin come from another realm; compare their data
const same = (actual, expected, message) => assert.deepEqual(JSON.parse(JSON.stringify(actual, (_, value) => typeof value === "bigint" ? String(value) : value)), expected, message);
const t = (text, values) => text.replace(/\{(\w+)\}/g, (_, key) => String(values?.[key] ?? `{${key}}`));

// Discord's permission table, with an alias like the real one has
const TABLE = { ADMINISTRATOR: 8n, VIEW_CHANNEL: 1024n, SEND_MESSAGES: 2048n, MANAGE_MESSAGES: 8192n, READ_MESSAGES: 1024n };

/** Starts a plugin against stand-ins for Moggcord's helpers, recording its sheet entries and what they open */
async function start(dir, overrides = {}, globals = {}) {
  const state = { user: new Map(), guild: new Map(), channel: new Map(), chosen: [], texts: [], toasts: [], media: [] };
  const defaults = {
    "@core/i18n": { t, tx: text => text },
    "@lib/api/assets": { findAssetId: name => name },
    "@lib/ui/toasts": { showToast: text => state.toasts.push(text) },
    "@metro": { findByProps: (...props) => props.includes("Permissions") ? { Permissions: TABLE } : undefined, findByName: () => ({ default() {} }) },
    "../api": { definePlugin: definition => ({ ...definition, store: Object.fromEntries(Object.entries(definition.settings ?? {}).map(([key, setting]) => [key, setting.default])) }) },
    "../common": { getStore: () => undefined, guildRoles: () => ({}), currentUserId: () => "me", afterRender: () => () => {}, moduleAt: () => undefined },
    "../hooks": {
      displayName: user => user?.globalName ?? user?.username ?? user?.id,
      getGuild: id => state.guilds?.[id], getUser: id => state.users?.[id],
      onIncomingMessage: (key, filter) => { state.incoming = filter; return () => {}; }
    },
    "../sheetActions": {
      addGuildAction: action => { state.guild.set(action.key, action); return () => state.guild.delete(action.key); },
      addChannelAction: action => { state.channel.set(action.key, action); return () => state.channel.delete(action.key); }
    },
    "../userActions": { addUserAction: action => { state.user.set(action.key, action); return () => state.user.delete(action.key); } },
    "../ui/dialogs": { choose: (title, choices, onPick) => state.chosen.push({ title, choices, onPick }), showText: (title, text) => state.texts.push([title, text]) }
  };
  const modules = { ...defaults };
  for (const [name, value] of Object.entries(overrides)) modules[name] = defaults[name] ? { ...defaults[name], ...value } : value;
  const file = ["ts", "tsx"].map(extension => `runtime/src/plugins/${dir}/index.${extension}`).find(path => existsSync(path));
  const plugin = (await nativeModule(file, modules, globals)).default;
  await plugin.start({ store: plugin.store ?? {}, cleanup() {}, logger: { warn() {} } });
  return { state, store: plugin.store };
}

const permissionsHost = async () => {
  const permissions = await nativeModule("runtime/src/plugins/permissionsViewer/permissions.ts", {});
  const roles = {
    server: { id: "server", name: "@everyone", position: 0, permissions: 3072n },
    admins: { id: "admins", name: "Admins", position: 3, permissions: "8" },
    mods: { id: "mods", name: "Mods", position: 2, permissions: 8192n }
  };
  const host = await start("permissionsViewer", { "./permissions": permissions, "../common": { guildRoles: id => id === "server" ? roles : {} } });
  host.state.users = { nyx: { id: "nyx", username: "nyx" } };
  return { ...host, permissions };
};

test("a permission bitfield lists each permission once, from numbers, strings or bigints", async () => {
  const { permissionNames, isAdministrator } = await nativeModule("runtime/src/plugins/permissionsViewer/permissions.ts", {});
  same(permissionNames(3072n, TABLE), ["VIEW_CHANNEL", "SEND_MESSAGES"], "an alias of a flag isn't listed again");
  same(permissionNames("8192", TABLE), ["MANAGE_MESSAGES"]);
  same(permissionNames(0, TABLE), []);
  assert.equal(permissionNames("not a number", TABLE), undefined);
  assert.equal(isAdministrator("8", TABLE), true);
  assert.equal(isAdministrator(1024n, TABLE), false);
});

test("Server Permissions lists a long-pressed server's roles from the top, each opening its permissions", async () => {
  const { state } = await permissionsHost();
  const entry = state.guild.get("permissions-viewer");
  assert.equal(entry.label({ id: "server" }), "Server Permissions");
  entry.onPress({ id: "server", name: "Moggcord" });
  const [sheet] = state.chosen;
  assert.equal(sheet.title, "Moggcord Permissions");
  same([...sheet.choices].map(choice => [choice.label, choice.subLabel]), [
    ["Admins", "Administrator: every server permission"], ["Mods", "1 permissions"], ["@everyone", "2 permissions"]
  ]);
  sheet.onPick(sheet.choices[2].value);
  sheet.onPick(sheet.choices[0].value);
  same(state.texts, [["@everyone", "• View Channel\n• Send Messages"], ["Admins", "Administrator: every server permission"]]);
  assert.throws(() => entry.onPress({ id: "unloaded", name: "Elsewhere" }), /haven't loaded/);
  assert(state.user.has("permissions-viewer"), "the profile action stays");
});

test("Channel Permissions shows who a long-pressed channel allows or denies what", async () => {
  const { state } = await permissionsHost();
  const entry = state.channel.get("permissions-viewer");
  const general = {
    id: "general", name: "general", type: 0, guild_id: "server", permissionOverwrites: {
      server: { id: "server", type: 0, allow: 0n, deny: 2048n },
      nyx: { id: "nyx", type: 1, allow: 2048n, deny: 0n },
      mods: { id: "mods", type: 0, allow: 8192n, deny: 0n }
    }
  };
  assert.equal(entry.visible(general), true);
  assert.equal(entry.visible({ id: "thread", type: 11, guild_id: "server" }), false, "threads follow their channel");
  assert.equal(entry.visible({ id: "dm", type: 1 }), false);
  entry.onPress(general);
  const [sheet] = state.chosen;
  assert.equal(sheet.title, "#general Permissions");
  same([...sheet.choices].map(choice => [choice.label, choice.subLabel, choice.icon]), [
    ["Mods", "1 allowed · 0 denied", "ShieldUserIcon"], ["@everyone", "0 allowed · 1 denied", "ShieldUserIcon"], ["nyx", "1 allowed · 0 denied", "UserIcon"]
  ], "roles from the highest down, then members");
  sheet.onPick(sheet.choices[1].value);
  same(state.texts, [["@everyone · #general", "Allowed:\n—\n\nDenied:\n• Send Messages"]]);
  entry.onPress({ id: "open", name: "open", type: 0, guild_id: "server" });
  same(state.texts[1], ["#open", "This channel has no permission overrides; it follows the server's role permissions."]);
});

test("a server's icon and banner, and a group DM's icon, open full size from their long-press sheet", async () => {
  const opened = [];
  const { state } = await start("viewIcons", {
    "@lib/utils/lazy": { lazyDestructure: factory => factory() ?? {} },
    "@metro": { findByProps: (...props) => props.includes("openMediaModal") ? { openMediaModal: options => opened.push(options.initialSources[0].uri) } : { hideActionSheet() {} } },
    "@metro/common": { clipboard: { setString() {} } },
    "react": { cloneElement: (element, props) => ({ ...element, props: { ...element.props, ...props } }) },
    "react-native": { Image: { getSize: (_url, ok) => ok(512, 512) }, Pressable: "Pressable" },
    "react/jsx-runtime": { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) }
  });
  const icon = state.guild.get("view-icons-icon"), banner = state.guild.get("view-icons-banner"), group = state.channel.get("view-icons");
  const guild = { id: "server", icon: "a_icon", banner: "banner" };
  assert.equal(icon.visible(guild), true);
  assert.equal(banner.visible({ id: "server", icon: "plain" }), false, "no banner, no entry");
  icon.onPress(guild);
  banner.onPress(guild);
  assert.equal(group.visible({ id: "chat", type: 0, icon: "x" }), false, "only group DMs have their own picture");
  group.onPress({ id: "group", type: 3, icon: "hash" });
  same(opened, [
    "https://cdn.discordapp.com/icons/server/a_icon.gif?size=4096",
    "https://cdn.discordapp.com/banners/server/banner.png?size=4096",
    "https://cdn.discordapp.com/channel-icons/group/hash.png?size=4096"
  ]);
});

test("ReviewDB shows a long-pressed server's reviews, from the same place as a user's", async () => {
  const requests = [];
  let reviews = [{ comment: "Great server", sender: { username: "nyx" }, timestamp: 1764000000, type: 0 }];
  const fetch = async url => { requests.push(url); return { json: async () => ({ reviews }) }; };
  const { state } = await start("reviewDB", {}, { fetch });
  const entry = state.guild.get("review-db");
  assert.equal(entry.label({ id: "server" }), "View Reviews");
  await entry.onPress({ id: "server", name: "Moggcord" });
  same(requests, ["https://manti.vendicated.dev/api/reviewdb/users/server/reviews?flags=0&offset=0"]);
  assert.equal(state.texts[0][0], "Reviews of Moggcord");
  assert.match(state.texts[0][1], /^nyx · .+\nGreat server$/);
  reviews = [];
  await entry.onPress({ id: "server", name: "Moggcord" });
  assert.equal(state.texts[1][1], "Nobody has reviewed this server yet.");
  await state.user.get("review-db").onPress({ id: "nyx", username: "nyx" });
  same(state.texts[2], ["Reviews of nyx", "Nobody has reviewed this user yet."], "users' reviews work as before");
});

test("a long-pressed server's emojis are allowed or removed at once in WhitelistedEmojis", async () => {
  const emojis = { server: [{ id: "1", name: "mogg" }, { id: "2", name: "Cat" }] };
  const { state, store } = await start("whitelistedEmojis", { "../common": { getStore: name => name === "EmojiStore" ? { getGuildEmoji: id => emojis[id] ?? [] } : undefined } });
  store.whitelist = "cat, 99";
  const add = state.guild.get("whitelisted-emojis-add"), remove = state.guild.get("whitelisted-emojis-remove");
  const guild = { id: "server", name: "Moggcord" };
  assert.equal(add.visible(guild), true);
  assert.equal(remove.visible(guild), true, "Cat is allowed by its name");
  assert.equal(add.visible({ id: "empty" }), false, "a server without emojis has neither");
  add.onPress(guild);
  assert.equal(store.whitelist, "cat, 99, 1");
  assert.equal(add.visible(guild), false, "all of them are allowed now");
  assert.equal(state.incoming({ content: "<:mogg:1> <:other:5>", author: { id: "someone" } }).content, "<:mogg:1> :other:", "the filter lets them through");
  remove.onPress(guild);
  assert.equal(store.whitelist, "99", "other servers' entries stay");
  assert.equal(remove.visible(guild), false);
  same(state.toasts, ["Allowed 1 emojis of Moggcord", "Removed the emojis of Moggcord from the allowed ones"]);
});
