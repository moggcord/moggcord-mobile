import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { nativeModule } from "./native-host.mjs";

const NEON_GREEN = { fontId: 7, effectId: 3, colors: [0x39ff14, 0x00aa00] };

/** Starts the plugin with stand-ins for Discord, returning its row decorator */
async function start(settings = {}, world = {}) {
  const state = { decorators: new Map(), orders: new Map() };
  const hooks = {
    getUser: id => world.users?.[id],
    getChannel: id => world.channels?.[id],
    onMessageRow: (key, decorate, order) => {
      state.decorators.set(key, decorate);
      state.orders.set(key, order);
      return () => state.decorators.delete(key);
    },
    RowOrder: { ADJUST: -10 },
    nativeColor: color => `native ${color}`,
    snowflakeTime: () => 0
  };
  const rows = await nativeModule("runtime/src/plugins/shared/rows.ts", { "../hooks": hooks });
  const module = await nativeModule("runtime/src/plugins/displayNameStyles/index.ts", {
    "@core/i18n": { tx: text => text },
    "../api": { definePlugin: definition => definition },
    "../common": { getStore: name => world.stores?.[name] },
    "../hooks": hooks,
    "../shared/rows": rows
  });
  const plugin = module.default;
  const store = { ...Object.fromEntries(Object.entries(plugin.settings).map(([key, setting]) => [key, setting.default])), ...settings };
  const cleanups = [];
  plugin.start({ store, cleanup: (...fns) => cleanups.push(...fns) });
  return { plugin, module, state, decorate: state.decorators.get("display-name-styles"), stop: () => cleanups.forEach(fn => fn()) };
}

test("a name with a display name style gets its color in chat, where there is no role color", async () => {
  const { decorate, state, plugin } = await start({}, { channels: { dm: {}, server: { guild_id: "1" } } });
  assert.equal(plugin.enabledByDefault, true);
  assert.equal(state.orders.get("display-name-styles"), -10, "before the plugins that pick a color themselves");

  const row = { username: "Lone", usernameColor: 0, colorString: null };
  decorate(row, { channel_id: "server", author: { id: "1", displayNameStyles: NEON_GREEN } });
  assert.equal(row.colorString, "#39ff14");
  assert.equal(row.usernameColor, "native #39ff14");

  const dm = { usernameColor: 0 };
  decorate(dm, { channel_id: "dm", author: { id: "1", display_name_styles: NEON_GREEN } });
  assert.equal(dm.usernameColor, "native #39ff14", "the API's own name for it works too");
});

test("role colors stay in servers, and names without a style are left alone", async () => {
  const { decorate } = await start({}, { channels: { server: { guild_id: "1" } } });
  const role = { usernameColor: 5, colorString: "#ff0000" };
  decorate(role, { channel_id: "server", author: { id: "1", displayNameStyles: NEON_GREEN } });
  assert.deepEqual(role, { usernameColor: 5, colorString: "#ff0000" });

  const plain = { usernameColor: 0, colorString: null };
  decorate(plain, { author: { id: "2" } });
  decorate(plain, { author: { id: "3", displayNameStyles: { fontId: 1, effectId: 1, colors: [] } } });
  decorate(plain, { author: { id: "4", displayNameStyles: { colors: ["#fff"] } } });
  assert.deepEqual(plain, { usernameColor: 0, colorString: null });
});

test("the style comes from Discord's user when the message doesn't carry it, and servers can be left out", async () => {
  const world = { users: { 9: { id: "9", displayNameStyles: { colors: [0x0000ff] } } }, channels: { server: { guild_id: "1" }, dm: {} } };
  const { decorate } = await start({ inServers: false }, world);
  const inServer = { usernameColor: 0 };
  decorate(inServer, { channel_id: "server", author: { id: "9" } });
  assert.equal(inServer.usernameColor, 0);
  const inDm = { usernameColor: 0 };
  decorate(inDm, { channel_id: "dm", author: { id: "9" } });
  assert.equal(inDm.usernameColor, "native #0000ff");
});

test("styleColor reads only real 24-bit colors", async () => {
  const { module } = await start();
  assert.equal(module.styleColor({ colors: [0x00000a] }), "#00000a");
  assert.equal(module.styleColor({ colors: [0x1000000] }), undefined);
  assert.equal(module.styleColor({ colors: [-1] }), undefined);
  assert.equal(module.styleColor(null), undefined);
});

test("plugins marked on by default start on for people who never switched them", async () => {
  const source = await readFile("runtime/src/plugins/index.ts", "utf8");
  assert.match(source, /preenabled: info\.enabledByDefault \?\? false/);
  const manifest = await readFile("runtime/src/plugins/manifest.ts", "utf8");
  assert.match(manifest, /id: "moggcord\.display-name-styles".*enabledByDefault: true/);
  assert.match(manifest, /id: "moggcord\.no-track".*enabledByDefault: true/);
});

test("in DMs a color or style Discord already put on the row doesn't stop the style's color", async () => {
  // Discord's chat on Android carried these and still drew the name white
  const { decorate } = await start({}, { channels: { dm: {} } });
  const row = { usernameColor: 0, colorString: "#ffffff", displayNameStyles: NEON_GREEN };
  decorate(row, { channel_id: "dm", author: { id: "1", displayNameStyles: NEON_GREEN } });
  assert.equal(row.colorString, "#39ff14");
  assert.equal(row.usernameColor, "native #39ff14");
});

test("in servers the member's role color from Discord decides, not whatever color the row has", async () => {
  const stores = { GuildMemberStore: { getMember: (guild, id) => ({ 1: { colorString: "#ff0000" }, 2: { colorString: null },
    3: { colorStrings: { primaryColor: "#00ff00" } } })[id] } };
  const { decorate } = await start({}, { channels: { server: { guild_id: "7" } }, stores });
  const withRole = { colorString: null };
  decorate(withRole, { channel_id: "server", author: { id: "1", displayNameStyles: NEON_GREEN } });
  assert.equal(withRole.colorString, null);
  const gradientRole = { colorString: null };
  decorate(gradientRole, { channel_id: "server", author: { id: "3", displayNameStyles: NEON_GREEN } });
  assert.equal(gradientRole.colorString, null);
  const noRole = { colorString: "#dddddd" };
  decorate(noRole, { channel_id: "server", author: { id: "2", displayNameStyles: NEON_GREEN } });
  assert.equal(noRole.colorString, "#39ff14");
});

test("the style is found wherever Discord keeps it, the user as Discord shows them first", async () => {
  const stores = { UserProfileStore: { getUserProfile: id => id === "5" ? { displayNameStyles: { colors: [0x123456] } } : undefined } };
  const users = { 4: { id: "4", displayNameStyles: { colors: [0xabcdef] } } };
  const { decorate } = await start({}, { channels: { dm: {} }, stores, users });
  const shown = { colorString: null };
  decorate(shown, { channel_id: "dm", author: { id: "4", displayNameStyles: NEON_GREEN } });
  assert.equal(shown.colorString, "#abcdef", "as CustomProfile shows it, like the DM's header");
  const profile = { colorString: null };
  decorate(profile, { channel_id: "dm", author: { id: "5" } });
  assert.equal(profile.colorString, "#123456");
  const onRow = { colorString: null, authorNameStyle: { colors: ["#A1B2C3"] } };
  decorate(onRow, { channel_id: "dm", author: { id: "6" } });
  assert.equal(onRow.colorString, "#a1b2c3", "a row that names it its own way, with the color as text");
});

test("on Android a row's colorString gets the number Discord's native chat parses, never text", async () => {
  const world = { channels: { dm: {} } };
  const hooks = { nativeColor: color => color === "#39ff14" ? -12976364 : undefined, isAndroid: () => true, snowflakeTime: () => 0 };
  const rows = await nativeModule("runtime/src/plugins/shared/rows.ts", { "../hooks": hooks });

  const styled = { usernameColor: 0, colorString: null, displayNameStyles: NEON_GREEN };
  rows.setNameColor(styled, "#39ff14");
  assert.equal(styled.colorString, -12976364, "text here made Android show \"Something went wrong\" instead of the chat");
  assert.equal(styled.usernameColor, -12976364);

  const ios = await nativeModule("runtime/src/plugins/shared/rows.ts", { "../hooks": { ...hooks, isAndroid: () => false } });
  const iosRow = { colorString: null };
  ios.setNameColor(iosRow, "#39ff14");
  assert.equal(iosRow.colorString, "#39ff14", "iOS keeps text");
  const numberRow = { colorString: 5 };
  ios.setNameColor(numberRow, "#39ff14");
  assert.equal(numberRow.colorString, -12976364, "a row that already holds a number keeps getting one");
  void world;
});

test("the style's font goes into the chat row the way Discord gives it, once Discord's chat has shown it knows fonts", async () => {
  const world = { users: { 7: { id: "7", displayNameStyles: { fontId: 16, effectId: 1, colors: [0x7a0906] } } }, channels: { dm: {}, server: { guild_id: "1" } } };
  const { decorate } = await start({}, world);
  const early = { usernameColor: 0 };
  decorate(early, { channel_id: "dm", author: { id: "7" } });
  assert.equal("displayNameStyles" in early, false, "not before a row shows Discord's chat reads the field");

  decorate({ usernameColor: 0, displayNameStyles: null }, { channel_id: "dm", author: { id: "2" } });
  const row = { usernameColor: 0 };
  decorate(row, { channel_id: "dm", author: { id: "7" } });
  assert.equal(JSON.stringify(row.displayNameStyles), JSON.stringify({ fontId: 16 }), "the font alone, like Discord's own rows");

  const role = { usernameColor: 5, colorString: "#ff0000" };
  decorate(role, { channel_id: "server", author: { id: "7" } });
  assert.equal(role.displayNameStyles.fontId, 16, "a role color keeps the font");
  assert.equal(role.colorString, "#ff0000");

  const discords = { usernameColor: 0, displayNameStyles: { fontId: 3 } };
  decorate(discords, { channel_id: "dm", author: { id: "7" } });
  assert.equal(discords.displayNameStyles.fontId, 3, "a font Discord already gave stays");

  const none = { usernameColor: 0 };
  decorate(none, { channel_id: "dm", author: { id: "8", displayNameStyles: { fontId: -1 } } });
  assert.equal("displayNameStyles" in none, false);
});
