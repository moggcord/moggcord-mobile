import assert from "node:assert/strict";
import test from "node:test";
import { nativeModule } from "./native-host.mjs";
import { byLabel, byTestID, createRuntime, mountScreen } from "./screen-host.mjs";

const supportServer = "https://discord.gg/moggcord";

const plugins = [
  { id: "moggcord.message-logger", title: "MessageLogger", tags: ["Chat", "Utility"], priority: 2, iconName: "TrashIcon",
    description: "Keeps deleted messages in the chat.", hasSettings: true },
  { id: "moggcord.call-timer", title: "CallTimer", tags: ["Voice"], priority: 12, iconName: "TimerIcon", description: "Shows how long a call lasts." },
  { id: "moggcord.clear-urls", title: "ClearURLs", tags: ["Privacy", "Utility"], description: "Removes tracking from links." },
  { id: "moggcord.oneko", title: "oneko", tags: ["Fun"], priority: 8, description: "A cat follows your finger." },
  { id: "moggcord.waiting", title: "Waiting", tags: ["Chat"], available: false, description: "Not loaded yet." }
];

test("the redesigned screen renders every tab of the mobile menu", async () => {
  const runtime = createRuntime(plugins, ["moggcord.message-logger"]);
  const app = await mountScreen(runtime, { uploads: [{ id: "upload", name: "QuickReplies", kind: "plugin", version: "1.2.0", author: "lumen" }] });

  assert.equal(app.text(app.find(byTestID("home-enabled-count"))), "1");
  assert(!app.find(byTestID("quick-moggcord.message-logger")) && !app.text().includes("Quick toggles"), "home has no quick toggles");
  assert(!app.text().includes("Backup & Restore"), "home has no More links; Settings has them");
  assert(!app.text().includes("Running now"), "home has no running strip; the count and the plugin menu show what's on");

  await app.press(byTestID("nav-plugins"));
  assert(app.find(byTestID("plugin-search")));
  assert.equal(app.find(byTestID("plugin-moggcord.message-logger")).props.accessibilityState.checked, true);
  assert.equal(app.find(byTestID("plugin-moggcord.waiting")).props.disabled, true, "unavailable plugins stay locked");

  await app.press(byTestID("nav-community"));
  assert(app.find(byTestID("community-search")));
  assert(app.text().includes("QuickReplies"));

  await app.press(byTestID("nav-settings"));
  assert(app.find(byTestID("settings-updates")));
  assert(app.find(byTestID("settings-appearance")));
  assert(app.find(byLabel("Dusk")));
});

test("the plugin menu draws each plugin's icon", async () => {
  const many = Array.from({ length: 25 }, (_, index) => ({ id: "moggcord.plugin-" + index, title: "Plugin" + index, tags: ["Chat"],
    iconName: index ? "LinkIcon" : undefined }));
  const app = await mountScreen(createRuntime(many, many.map(plugin => plugin.id)));
  assert.equal(app.text(app.find(byTestID("home-enabled-count"))), "25");
  await app.press(byTestID("nav-plugins"));
  assert(app.find(node => node.type === "Image" && node.props.source?.uri === "icon:LinkIcon"));
  assert(app.find(node => node.type === "Image" && node.props.source?.uri === "icon:ChatIcon"), "plugins without an icon use their category's");
});

test("the plugin menu filters by category, switches plugins and opens details", async () => {
  const runtime = createRuntime(plugins, ["moggcord.message-logger"]);
  const app = await mountScreen(runtime);
  await app.press(byTestID("nav-plugins"));

  await app.press(byTestID("category-voice"));
  assert(app.find(byTestID("plugin-moggcord.call-timer")));
  assert(!app.find(byTestID("plugin-moggcord.message-logger")), "other categories are hidden");

  await app.press(byTestID("plugin-moggcord.call-timer"));
  assert.deepEqual(runtime.calls.at(-1), ["setPluginEnabled", "moggcord.call-timer", true]);
  assert.equal(app.find(byTestID("plugin-moggcord.call-timer")).props.accessibilityState.checked, true);
  assert.equal(app.find(byTestID("plugin-restart-banner")).props.pointerEvents, "auto", "changes offer a restart");
  await app.press(byLabel("Restart now"));
  assert.deepEqual(runtime.calls.at(-1), ["restartForPluginChanges"]);

  await app.press(byTestID("category-all"));
  await app.press(byTestID("plugin-row-moggcord.message-logger"));
  assert(app.find(node => node.type === "Modal"), "a row opens its details");
  assert(app.find(byLabel("Turn off MessageLogger")));
  await app.press(byLabel("Turn off MessageLogger"));
  assert.deepEqual(runtime.calls.at(-1), ["setPluginEnabled", "moggcord.message-logger", false]);
  await app.press(byLabel("Close details"));
  assert(!app.find(node => node.type === "Modal"));

  const search = app.find(byTestID("plugin-search"));
  search.props.onChangeText("clear");
  await app.refresh();
  assert(app.find(byTestID("plugin-moggcord.clear-urls")));
  assert(!app.find(byTestID("plugin-moggcord.oneko")));
});

test("Home offers the support server on first start and leaves joining to Discord's invite screen", async () => {
  const runtime = createRuntime(plugins);
  const app = await mountScreen(runtime);
  const card = app.find(byTestID("home-support"));
  assert(card, "the card shows on first start");
  assert(app.text(card).includes("Join the Moggcord server"));
  assert.deepEqual(runtime.calls, [], "showing the card opens nothing");

  await app.press(byLabel("Join the Moggcord server"));
  assert.deepEqual(runtime.calls, [["openInvite", supportServer]], "the button only opens the invite");
  assert(!app.find(byTestID("home-support")), "the card is done once the invite opened");
});

test("Not now hides the support server card for good, and Settings keeps the link", async () => {
  const runtime = createRuntime(plugins);
  const app = await mountScreen(runtime);
  await app.press(byLabel("Not now"));
  assert(!app.find(byTestID("home-support")));
  assert(app.text().includes("You can join later from Settings."));
  assert.deepEqual(runtime.calls, [], "Not now opens nothing");

  const remounted = await mountScreen(runtime);
  assert(!remounted.find(byTestID("home-support")), "the card stays hidden after a remount");
  await remounted.press(byTestID("nav-settings"));
  await remounted.press(byTestID("settings-support"));
  assert.deepEqual(runtime.calls, [["openInvite", supportServer]]);
});

test("the runtime hands invites to Discord's own link handler and never looks up a way to join", async () => {
  const lookups = [];
  const opened = [];
  let discordLinks = { openURL: async url => opened.push(["Discord", url]), openURLExternally: async () => assert.fail("invites stay in Discord") };
  const { openInvite } = await nativeModule("runtime/src/moggcord/invite.ts", {
    "@metro": { findByProps: (...props) => { lookups.push(props); return discordLinks; } },
    "react-native": { Linking: { openURL: async url => opened.push(["system", url]) } }
  });

  await openInvite(supportServer);
  discordLinks = undefined;
  await openInvite(supportServer);
  assert.deepEqual(opened, [["Discord", supportServer], ["system", supportServer]], "without Discord's handler the system opens it");
  assert.deepEqual(lookups, [["openURL", "openURLExternally"], ["openURL", "openURLExternally"]], "Discord's invite actions are never looked up");

  for (const url of ["https://example.com/discord.gg/moggcord", "discord://-/invite/moggcord", supportServer + "/../channels"])
    await assert.rejects(openInvite(url), /Only Discord invite links/);
  assert.equal(opened.length, 2, "anything but an invite link stays closed");
});
