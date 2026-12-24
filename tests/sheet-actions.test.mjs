import test from "node:test";
import assert from "node:assert/strict";
import { nativeModule } from "./native-host.mjs";

// Discord's sheets as its September 2026 bundle draws them, read from the Hermes bytecode of:
const GUILD_SHEET = "modules/guild_action_sheet/native/components/GuildActionSheet.tsx";
const GUILD_ROWS = "modules/guild_action_sheet/native/components/GuildActionSheetActions.tsx";
const CHANNEL_SHEET = "modules/channel/native/ChannelLongPressActionSheet.tsx";
const THREAD_SHEET = "modules/threads/native/components/ThreadLongPressActionSheet.tsx";

const element = (type, props, key) => Object.freeze({ type, props: Object.freeze(props ?? {}), key: key ?? null });
const react = {
  isValidElement: node => !!node?.type,
  cloneElement: (node, props) => element(node.type, { ...node.props, ...props }, node.key),
  Fragment: "Fragment"
};
const jsx = { jsx: element, jsxs: element };

async function host({ missing = [], guildLayout } = {}) {
  const calls = [], warnings = [], toasts = [];
  const patcher = { after(key, holder, callback) {
    const original = holder[key];
    holder[key] = function (...args) { return callback(args, original.apply(this, args)); };
    return () => { holder[key] = original; };
  } };
  const common = await nativeModule("runtime/src/plugins/common.tsx", {
    "react/jsx-runtime": jsx, "@core/i18n": { Strings: {} }, "@lib/api/assets": { findAssetId: () => 1 },
    "@lib/api/flux": {}, "@lib/api/patcher": patcher, "@lib/utils": {}, "@metro": {}, "@metro/common": {}, "@ui/settings": {}
  });

  // The server sheet: a memo of a BottomSheet whose scroll view holds a column of Discord's row groups
  function GuildUnreadAction() {}
  function GuildActionSheetPrimaryActions() {}
  function GuildActionSheetSecondaryActions() {}
  function GuildDeveloperOptionAction() {}
  const guildRows = { GuildUnreadAction, GuildActionSheetPrimaryActions, GuildActionSheetSecondaryActions, GuildDeveloperOptionAction };
  const renderGuild = guildLayout ?? function GuildActionSheet({ guild }) {
    return element("BottomSheet", { scrollable: true, children: element("BottomSheetScrollView", { children: Object.freeze([
      element("GuildActionSheetHeader", { guild }),
      element("View", { style: "actions", children: Object.freeze([
        element(GuildUnreadAction, { guild }), element(GuildActionSheetPrimaryActions, { guild }),
        element(GuildActionSheetSecondaryActions, { guild }), element(GuildDeveloperOptionAction, { guild })
      ]) }),
      element("ActionSheetHeaderBar", {})
    ]) }) });
  };
  // A memo, like Discord's: its render is what gets patched
  const guildSheet = { default: { $$typeof: "react.memo", type: renderGuild } };

  // The channel and thread sheets: an outer component looks the channel up, an inner one draws Discord's ActionSheet
  const sheetType = function ActionSheet() {};
  const sheetProxy = () => {};
  const channels = {
    text: { id: "text", type: 0, guild_id: "server" },
    dm: { id: "dm", type: 1, guild_id: null },
    thread: { id: "thread", type: 11, guild_id: "server" }
  };
  const groups = [element("ActionSheetRowGroup", { children: [] }, "0"), element("ActionSheetRowGroup", { children: [] }, "1")];
  function ChannelLongPressActionSheetConnected({ channel }) {
    calls.push(`inner ${channel.id}`);
    return element("AnalyticsLocationProvider", { children: element(sheetType, {
      header: element("ActionSheetIconHeader", { title: channel.id }), children: groups
    }) });
  }
  function ThreadLongPressActionSheetConnected({ channel }) {
    calls.push(`thread ${channel.id}`);
    return element(sheetType, { header: element("ActionSheetIconHeader", {}), children: [groups, element("Developer", {}, "developer-actions")] });
  }
  const outer = inner => function LongPressSheet({ channelId, onClose }) {
    const channel = channels[channelId];
    return channel ? element(inner, { channel, onClose }) : null;
  };
  const channelSheet = { default: outer(ChannelLongPressActionSheetConnected) };
  const threadSheet = { default: outer(ThreadLongPressActionSheetConnected) };
  const originals = { channel: channelSheet.default, thread: threadSheet.default };

  // The generated icons this Discord has
  const icons = new Map(["CircleInformationIcon", "PinIcon"].map(name => [name, function Icon() {}]));
  const moduleAt = path => {
    if (missing.some(part => path.includes(part))) return undefined;
    const icon = path.match(/generated\/(\w+)\.tsx$/);
    if (icon) return icons.has(icon[1]) ? { [icon[1]]: icons.get(icon[1]) } : undefined;
    return { [GUILD_SHEET]: guildSheet, [GUILD_ROWS]: guildRows, [CHANNEL_SHEET]: channelSheet, [THREAD_SHEET]: threadSheet }[path];
  };
  const ActionSheetRow = Object.assign(function ActionSheetRow() {}, {
    Group: function ActionSheetRowGroup() {}, Icon: function ActionSheetRowIcon() {}
  });
  const components = { ActionSheet: sheetProxy, ActionSheetRow };
  const lazy = { getProxyFactory: object => object === sheetProxy ? () => sheetType : undefined };
  const log = { ...console, warn: (...args) => warnings.push(args.join(" ")), error: (...args) => warnings.push(args.join(" ")) };
  const hooks = await nativeModule("runtime/src/plugins/hooks.tsx", {
    "@lib/utils/externalLinks": { isWebLink: url => /^https?:\/\/\S/i.test(url) },
    react, "react/jsx-runtime": jsx, "react-native": {}, "@core/i18n": { t: text => text },
    "@lib/api/assets": { findAssetId: () => 1 }, "@lib/api/commands": {}, "@lib/api/commands/types": { ApplicationCommandOptionType: {} },
    "@lib/api/flux": {}, "@lib/api/patcher": patcher, "@lib/ui/toasts": { showToast: text => toasts.push(text) },
    "@lib/utils/lazy": lazy, "@metro": { findByName: () => undefined, findByProps: () => null }, "@metro/common": {},
    "@metro/common/components": components,
    "./common": { ...common, moduleAt, getStore: name => name === "ChannelStore" ? { getChannel: id => channels[id] } : undefined }
  });
  const api = await nativeModule("runtime/src/plugins/sheetActions.tsx", {
    react, "react/jsx-runtime": jsx, "@lib/utils/lazy": lazy,
    "@metro": { findByProps: (...props) => props.includes("hideActionSheet") ? { hideActionSheet: () => calls.push("hide") } : undefined },
    "@metro/common/components": components, "./common": { ...common, moduleAt }, "./hooks": hooks
  }, { console: log });
  return { api, calls, warnings, toasts, guildSheet, renderGuild, guildRows, channelSheet, threadSheet, originals, sheetType, ActionSheetRow, icons };
}

const column = tree => tree.props.children.props.children[1];
const render = node => node.type(node.props);

test("a long-pressed server gets the plugins' rows as their own group after Discord's primary actions", async () => {
  const h = await host();
  const pressed = [];
  const remove = h.api.addGuildAction({ key: "server-info", icon: "CircleInformationIcon", label: guild => `Info ${guild.name}`,
    onPress: guild => pressed.push(guild.id) });
  const hidden = h.api.addGuildAction({ key: "hidden", icon: "PinIcon", label: () => "Hidden", visible: () => false, onPress: () => pressed.push("hidden") });
  const guild = { id: "server", name: "Moggcord" };
  const tree = h.guildSheet.default.type({ guild });
  const children = column(tree).props.children;
  assert.deepEqual([...children].map(child => child.key ?? child.type.name),
    ["GuildUnreadAction", "GuildActionSheetPrimaryActions", "moggcord-guild-actions", "GuildActionSheetSecondaryActions", "GuildDeveloperOptionAction"]);
  assert.equal(column(h.renderGuild({ guild })).props.children.length, 4, "Discord's own layout is left as it was");

  const group = render(children[2]);
  assert.equal(group.type, h.ActionSheetRow.Group);
  assert.equal(group.props.hasIcons, true);
  assert.equal(group.props.children.length, 1, "a row that isn't visible for this server is left out");
  const [row] = group.props.children;
  assert.equal(row.type, h.ActionSheetRow);
  assert.equal(row.props.label, "Info Moggcord");
  assert.equal(row.props.icon.props.IconComponent, h.icons.get("CircleInformationIcon"));
  row.props.onPress();
  assert.deepEqual(h.calls, ["hide"], "the sheet closes like after Discord's own rows");
  assert.deepEqual(pressed, ["server"]);
  assert.equal(column(h.guildSheet.default.type({ guild })).props.children.filter(child => child.key === "moggcord-guild-actions").length, 1);

  hidden();
  remove();
  row.props.onPress();
  assert.deepEqual(pressed, ["server"], "a row whose plugin stopped does nothing");
  assert.equal(h.guildSheet.default.type, h.renderGuild, "the last row gone, the sheet is unpatched");
  assert.deepEqual({ ...h.api.sheetActionCounts() }, { guildActions: 0, channelActions: 0 });
});

test("the server sheet's rows are found by name when Discord's row module moved, and left out when the layout changed", async () => {
  const moved = await host({ missing: [GUILD_ROWS] });
  const remove = moved.api.addGuildAction({ key: "a", icon: "PinIcon", label: () => "A", onPress() {} });
  assert.equal(column(moved.guildSheet.default.type({ guild: { id: "server" } })).props.children[2].key, "moggcord-guild-actions");
  remove();

  const bare = () => element("BottomSheet", { children: element("View", { children: [element("Something", {})] }) });
  const changed = await host({ guildLayout: bare });
  const undo = changed.api.addGuildAction({ key: "b", icon: "PinIcon", label: () => "B", onPress() {} });
  for (let i = 0; i < 2; i++) {
    const tree = changed.guildSheet.default.type({ guild: { id: "server" } });
    assert.equal(tree.props.children.props.children.length, 1, "the sheet stays as Discord drew it");
  }
  assert.equal(changed.warnings.filter(text => text.includes("server sheet changed")).length, 1);
  undo();
});

test("long-pressed channels, DMs and threads get the plugins' rows as the last group of Discord's ActionSheet", async () => {
  const h = await host();
  const pressed = [];
  const remove = h.api.addChannelAction({ key: "pin-dms", icon: "PinIcon", label: channel => `Pin ${channel.id}`,
    visible: channel => !channel.guild_id, onPress: channel => pressed.push(channel.id) });
  const sheet = h.channelSheet.default({ channelId: "dm", onClose() {} });
  assert.notEqual(sheet.type.name, "ChannelLongPressActionSheetConnected", "the inner sheet is drawn by a wrapper");
  assert.equal(h.channelSheet.default({ channelId: "dm" }).type, sheet.type, "the same wrapper every render, so React keeps the sheet");
  const inner = render(sheet);
  assert.deepEqual(h.calls, ["inner dm"], "the inner sheet renders inside the wrapper");
  const actionSheet = inner.props.children;
  assert.equal(actionSheet.type, h.sheetType);
  assert.equal(actionSheet.props.header.props.title, "dm");
  assert.deepEqual([...actionSheet.props.children].map(child => child.key), ["0", "1", "moggcord-channel-actions"]);
  const group = render(actionSheet.props.children[2]);
  assert.equal(group.props.children[0].props.label, "Pin dm");
  group.props.children[0].props.onPress();
  assert.deepEqual(pressed, ["dm"]);

  const text = render(h.channelSheet.default({ channelId: "text" }));
  const textRows = text.props.children.props.children.at(-1);
  assert.equal(render(textRows), null, "no group when none of the rows is for this channel");
  assert.equal(h.channelSheet.default({ channelId: "deleted" }), null, "a channel that's gone stays closed");

  const thread = render(h.threadSheet.default({ channelId: "thread" }));
  assert.equal(thread.type, h.sheetType);
  assert.equal(thread.props.children.length, 3, "Discord's nested groups and developer row stay");
  assert.equal(thread.props.children[0], render(h.threadSheet.default({ channelId: "thread" })).props.children[0]);
  assert.equal(thread.props.children[2].key, "moggcord-channel-actions");

  remove();
  assert.equal(h.channelSheet.default, h.originals.channel);
  assert.equal(h.threadSheet.default, h.originals.thread);
});

test("rows that throw are skipped or shown as an error, never taking the sheet down", async () => {
  const h = await host();
  const broken = h.api.addChannelAction({ key: "broken", icon: "PinIcon", label() { throw new Error("label failed"); }, onPress() {} });
  const failing = h.api.addChannelAction({ key: "failing", icon: "NoSuchIcon", label: () => "Fails", onPress() { throw new Error("Request failed"); } });
  const rejecting = h.api.addChannelAction({ key: "rejecting", icon: "PinIcon", label: () => "Rejects", onPress: async () => { throw new Error("Later"); } });
  const actionSheet = render(h.channelSheet.default({ channelId: "text" })).props.children;
  const group = render(actionSheet.props.children.at(-1));
  assert.deepEqual([...group.props.children].map(row => row.props.label), ["Fails", "Rejects"]);
  assert.equal(group.props.children[0].props.icon, undefined, "an icon Discord doesn't have is left out");
  group.props.children[0].props.onPress();
  group.props.children[1].props.onPress();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(h.toasts, ["Request failed", "Later"]);
  assert(h.warnings.some(text => text.includes("broken")));
  broken(); failing(); rejecting();
});

test("rows keep one order whatever order their plugins started in, destructive ones last", async () => {
  const h = await host();
  const removers = [
    h.api.addChannelAction({ key: "delete", icon: "PinIcon", danger: true, label: () => "Delete My Messages", onPress() {} }),
    h.api.addChannelAction({ key: "zeta", icon: "PinIcon", label: () => "Your Last Message", onPress() {} }),
    h.api.addChannelAction({ key: "alpha", icon: "PinIcon", label: () => "Channel Note", onPress() {} })
  ];
  const actionSheet = render(h.channelSheet.default({ channelId: "text" })).props.children;
  const group = render(actionSheet.props.children.at(-1));
  assert.deepEqual([...group.props.children].map(row => row.props.label), ["Channel Note", "Your Last Message", "Delete My Messages"]);
  assert.equal(group.props.children[2].props.variant, "danger");
  for (const remove of removers) remove();
});

test("without Discord's sheets the plugins keep running: adding rows never throws and warns once", async () => {
  const h = await host({ missing: ["guild_action_sheet", "channel/native", "threads/native"] });
  const removers = [
    h.api.addGuildAction({ key: "a", icon: "PinIcon", label: () => "A", onPress() {} }),
    h.api.addGuildAction({ key: "b", icon: "PinIcon", label: () => "B", onPress() {} }),
    h.api.addChannelAction({ key: "c", icon: "PinIcon", label: () => "C", onPress() {} })
  ];
  assert.deepEqual({ ...h.api.sheetActionCounts() }, { guildActions: 2, channelActions: 1 });
  assert.equal(h.warnings.filter(text => text.includes("server sheet wasn't found")).length, 1);
  assert.equal(h.warnings.filter(text => text.includes("channel sheet wasn't found")).length, 1);
  for (const remove of removers) remove();
  assert.deepEqual({ ...h.api.sheetActionCounts() }, { guildActions: 0, channelActions: 0 });
});
