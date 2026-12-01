import test from "node:test";
import assert from "node:assert/strict";
import { nativeModule } from "./native-host.mjs";

// Values made inside a plugin come from another realm; compare their data
const same = (actual, expected, message) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected, message);

const t = (text, values) => text.replace(/\{(\w+)\}/g, (_, key) => String(values?.[key] ?? `{${key}}`));
const hooksFor = state => ({
  displayName: user => user?.globalName ?? user?.username ?? user?.id,
  getChannel: id => state.channels?.[id], getUser: id => state.users?.[id],
  appendToTimestamp: (row, text) => { row.timestamp += text; },
  onMessageRow: (key, decorate) => { state.decorators.set(key, decorate); return () => state.decorators.delete(key); },
  redrawChannel: () => state.redraws++,
  RowOrder: { OVERRIDE: 10 },
  nativeColor: () => 1, snowflakeTime: () => 0
});

/** Starts a plugin with the real setting helpers and stand-ins for Discord, recording its profile and sheet entries */
async function start(dir, settings = {}, dialogs = {}) {
  const state = { user: new Map(), channel: new Map(), actions: new Map(), decorators: new Map(), toasts: [], prompts: [], colors: [], redraws: 0 };
  const hooks = hooksFor(state);
  const rows = await nativeModule("runtime/src/plugins/shared/rows.ts", { "../hooks": hooks });
  const filters = await nativeModule("runtime/src/plugins/shared/filters.ts", { "../common": { getStore: () => undefined } });
  const plugin = (await nativeModule(`runtime/src/plugins/${dir}/index.ts`, {
    "@core/i18n": { t, tx: text => text },
    "@lib/api/assets": { findAssetId: name => name },
    "@lib/ui/toasts": { showToast: text => state.toasts.push(text) },
    "@lib/utils/formatDate": { __esModule: true, default: (date, options) => new Intl.DateTimeFormat("en-GB", options).format(date) },
    "../api": { definePlugin: definition => definition },
    "../common": { currentUserId: () => "me", onAction: (type, callback) => { state.actions.set(type, callback); return () => state.actions.delete(type); } },
    "../hooks": hooks,
    "../sheetActions": { addChannelAction: action => { state.channel.set(action.key, action); return () => state.channel.delete(action.key); } },
    "../shared/filters": filters,
    "../shared/rows": rows,
    "../ui/dialogs": {
      prompt: options => state.prompts.push(options),
      pickColor: (color, onPick) => { state.colors.push(color); state.pick = onPick; },
      ...dialogs
    },
    "../userActions": { addUserAction: action => { state.user.set(action.key, action); return () => state.user.delete(action.key); } }
  })).default;
  const store = { ...Object.fromEntries(Object.entries(plugin.settings).map(([key, setting]) => [key, setting.default])), ...settings };
  const cleanups = [];
  plugin.start({ store, cleanup: (...fns) => cleanups.push(...fns.filter(fn => typeof fn === "function")) });
  return { state, store, rows, stop: () => cleanups.reverse().forEach(fn => fn()) };
}

test("setting lines keep the other users' lines as they were written", async () => {
  const rows = await nativeModule("runtime/src/plugins/shared/rows.ts", { "../hooks": { nativeColor: () => 1, snowflakeTime: () => 0 } });
  const text = "1 = Europe/Berlin\n\n2 = Asia/Tokyo\nnot a line";
  assert.equal(rows.withLine(text, "2", "America/New_York"), "1 = Europe/Berlin\nnot a line\n2 = America/New_York");
  assert.equal(rows.withLine(text, "1"), "2 = Asia/Tokyo\nnot a line");
  assert.equal(rows.withLine("", "3", "UTC"), "3 = UTC");
  assert.equal(rows.withLine(undefined, "3"), "");
});

test("calls from a user are ignored from their profile, and from a DM or group DM's long-press sheet", async () => {
  const { state, store } = await start("ignoreCalls", { permanentlyIgnoredUsers: "111, 222" });
  state.users = { 333: { id: "333", username: "nyx" } };
  const profile = state.user.get("ignore-calls");
  const nyx = { id: "333", username: "nyx" };
  assert.equal(profile.visible(nyx), true);
  assert.equal(profile.visible({ id: "me" }), false, "not for yourself");
  assert.equal(profile.visible({ id: "444", bot: true }), false, "bots don't call");
  assert.equal(profile.label(nyx), "Ignore Calls");
  profile.onPress(nyx);
  assert.equal(store.permanentlyIgnoredUsers, "111, 222, 333", "the same format the setting describes");
  assert.equal(profile.label(nyx), "Stop Ignoring Calls");

  state.channels = { dm: { id: "dm", type: 1, recipients: ["333"] }, group: { id: "group", type: 3, recipients: ["333", "555"] } };
  const ring = state.actions.get("CALL_CREATE");
  same(ring({ channelId: "dm", ringing: ["me", "other"] }), { ringing: ["other"] }, "an ignored user's call doesn't ring you");
  assert.equal(ring({ channelId: "group", ringing: ["me"] }), undefined);

  const sheet = state.channel.get("ignore-calls");
  assert.equal(sheet.visible(state.channels.dm), true);
  assert.equal(sheet.visible({ id: "chat", type: 0, guild_id: "server" }), false, "server channels don't ring");
  assert.equal(sheet.label(state.channels.dm), "Stop Ignoring Calls", "the DM shows the same state as the profile");
  sheet.onPress(state.channels.dm);
  assert.equal(store.permanentlyIgnoredUsers, "111, 222");
  assert.equal(sheet.label(state.channels.group), "Ignore Calls");
  sheet.onPress(state.channels.group);
  assert.equal(store.ignoredGroups, "group");
  same(ring({ channelId: "group", ringing: ["me"] }), { ringing: [] });
  same(state.toasts, ["Calls from nyx won't ring anymore", "Calls from nyx ring again", "Calls in this group won't ring anymore"]);
});

test("a user's time zone is set from their profile, checked and shown next to their messages", async () => {
  const { state, store } = await start("timezones", { timezones: "111 = Asia/Tokyo" });
  const action = state.user.get("timezones");
  const nyx = { id: "333", username: "nyx" };
  assert.equal(action.label(nyx), "Set Local Timezone");
  action.onPress(nyx);
  const [dialog] = state.prompts;
  assert.equal(dialog.title, "nyx's time zone");
  assert.equal(dialog.initial, "");
  assert.equal(dialog.allowEmpty, true);
  assert.throws(() => dialog.onSubmit("Mars/Olympus"), /isn't a time zone/);
  assert.equal(store.timezones, "111 = Asia/Tokyo", "nothing is saved until the time zone is valid");
  dialog.onSubmit(" europe/berlin ");
  assert.equal(store.timezones, "111 = Asia/Tokyo\n333 = Europe/Berlin", "saved in the zone's own spelling, the other users' lines kept");
  assert.equal(state.redraws, 1, "the open chat shows it right away");

  const row = { timestamp: "12:00" };
  state.decorators.get("timezones")(row, { id: "1", author: { id: "333" }, timestamp: Date.UTC(2026, 11, 1, 12, 0) });
  assert.equal(row.timestamp, "12:00 · 🕒 13:00");

  action.onPress(nyx);
  assert.equal(state.prompts[1].initial, "Europe/Berlin", "the current zone is filled in");
  state.prompts[1].onSubmit("");
  assert.equal(store.timezones, "111 = Asia/Tokyo");
  same(state.toasts, ["nyx's local time: Europe/Berlin", "Removed nyx's time zone"]);
});

test("a user's name color is picked from their profile with Discord's color picker, and removed again", async () => {
  const { state, store } = await start("customUserColors", { colors: "111 = #00ff00" });
  const set = state.user.get("custom-user-colors"), remove = state.user.get("custom-user-colors-remove");
  const nyx = { id: "333", username: "nyx" };
  assert.equal(set.label(nyx), "Set Name Color");
  assert.equal(remove.visible(nyx), false, "nothing to remove yet");
  set.onPress(nyx);
  same(state.colors, [0xff66aa]);
  state.pick(0x1234ab);
  assert.equal(store.colors, "111 = #00ff00\n333 = #1234ab");
  assert.equal(remove.visible(nyx), true);
  set.onPress(nyx);
  same(state.colors.at(-1), 0x1234ab, "the picker starts at their current color");

  const row = { usernameColor: 0 };
  state.decorators.get("custom-user-colors")(row, { author: { id: "333" } });
  assert.equal(row.usernameColor, 1, "their messages use it");

  remove.onPress(nyx);
  assert.equal(store.colors, "111 = #00ff00");
  assert.equal(state.redraws, 2);
  same(state.toasts, ["nyx's name is now #1234ab", "Removed nyx's name color"]);
});

test("without Discord's color picker, a hex color can be typed in instead", async () => {
  const { state, store } = await start("customUserColors", {}, { pickColor() { throw new Error("Discord's color picker wasn't found"); } });
  state.user.get("custom-user-colors").onPress({ id: "333", username: "nyx" });
  const [dialog] = state.prompts;
  assert.equal(dialog.title, "Name color for nyx");
  assert.throws(() => dialog.onSubmit("pink"), /#ff66aa/);
  dialog.onSubmit("FF66AA");
  assert.equal(store.colors, "333 = #ff66aa");
});
