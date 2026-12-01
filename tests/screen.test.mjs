import assert from "node:assert/strict";
import test from "node:test";
import { byLabel, byTestID, createRuntime, mountScreen } from "./screen-host.mjs";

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
  assert(app.find(byTestID("quick-moggcord.message-logger")), "popular plugins are quick toggles");
  assert(app.text().includes("Running now"));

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

test("home keeps the running strip short and draws each plugin's icon", async () => {
  const many = Array.from({ length: 25 }, (_, index) => ({ id: "moggcord.plugin-" + index, title: "Plugin" + index, tags: ["Chat"],
    iconName: index ? "LinkIcon" : undefined }));
  const app = await mountScreen(createRuntime(many, many.map(plugin => plugin.id)));
  assert(app.find(byLabel("Show all running plugins")));
  assert(app.text().includes("+5 more"));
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
