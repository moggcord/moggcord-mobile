import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { nativeModule } from "./native-host.mjs";
import { byTestID, createRuntime, mountScreen } from "./screen-host.mjs";

const format = await nativeModule("runtime/src/plugins/shared/shareFormat.ts", { "@core/i18n": { t: text => text } });
const looks = await nativeModule("runtime/src/plugins/customProfile/look.ts", {});
const plain = value => JSON.parse(JSON.stringify(value));

test("a shared profile survives the round trip through a message, without pings or broken code blocks", () => {
  const look = { bio: "uses ``` fences and @everyone", accentColor: 0x5865f2 };
  const content = format.formatShare("profile", "@everyone **Neon** <@123> `night`", { v: 1, look });
  assert(content.startsWith("🎨 **Custom Profile: everyone Neon 123 night**\n"), "the heading has no mentions or markdown");
  assert.equal(content.match(/```/g).length, 2, "backticks in the JSON don't end the code block");
  assert(content.length <= format.MAX_MESSAGE_LENGTH);

  const share = format.parseShare(content);
  assert.equal(share.kind, "profile");
  assert.equal(share.title, "everyone Neon 123 night");
  assert.deepEqual(plain(share.payload), { v: 1, look });

  for (const text of ["just a message", "```moggcord-profile\nnot json\n```", "```moggcord-config\n[1,2]\n```", 42, "x".repeat(9000)]) {
    assert.equal(format.parseShare(text), null, "not a share: " + String(text).slice(0, 30));
  }
});

test("a posted look is checked field by field and applied under the account's own names", () => {
  const look = looks.readLook({
    avatar: "http://insecure.example.com/a.png", banner: "javascript:alert(1)", bio: "x".repeat(401), accentColor: -5,
    accentColor2: 0xffffff, badgeFlags: 1.5, createdAt: "yesterday", nitro: "yes", customBadgeIds: ["quest", 7, "../x"],
    tieredBadges: { "__proto__": 1, gift: 99 }, decorationAsset: "a b", profileEffectId: "12ab", username: "admin", email: "x@y.z"
  });
  assert.deepEqual(plain(look), { accentColor2: 0xffffff, customBadgeIds: ["quest"] });

  const applied = looks.withLook({ username: "me", globalName: "Me", email: "me@example.com", bio: "old bio", accentColor: 1 },
    { bio: "new bio", accentColor2: 2 });
  assert.deepEqual(plain(applied), { username: "me", globalName: "Me", email: "me@example.com", bio: "new bio", accentColor2: 2 });
});

// Settings as plugins describe them, one of each kind a config may or may not carry
const schema = {
  ignoreSelf: { type: "boolean", label: "Ignore yourself", default: false },
  maxLogs: { type: "number", label: "Kept messages", min: 10, max: 1000, default: 100 },
  style: { type: "select", label: "Style", options: [{ label: "Red", value: "red" }, { label: "Text", value: "text" }], default: "red" },
  prefix: { type: "string", label: "Prefix", default: "/", shareable: true },
  blockedWords: { type: "string", label: "Blocked words", default: "" },
  apiKey: { type: "string", label: "Key", default: "", sensitive: true }
};
const schemaOf = () => schema;
const typed = { blockedWords: "my ex", apiKey: "sk-secret" };

test("a shared config carries switches, numbers and choices, and typed text only where the plugin says it's harmless", () => {
  const full = { ignoreSelf: true, maxLogs: 500, style: "text", prefix: "!", ...typed, ignored: ["123"], webhook: "https://x.example" };
  assert.deepEqual(plain(format.publicSettings(schema, full)), { ignoreSelf: true, maxLogs: 500, style: "text", prefix: "!" });

  // Values the plugin doesn't know, and harmless text with a link, an ID or a whole message in it
  assert.deepEqual(plain(format.publicSettings(schema, { ignoreSelf: "yes", maxLogs: 9999, style: "javascript:", prefix: "https://x.example" })), { maxLogs: 1000 });
  for (const prefix of ["<@123456789012345678>", "x".repeat(41), 5]) assert.deepEqual(plain(format.publicSettings(schema, { prefix })), {});
  assert.deepEqual(plain(format.publicSettings(undefined, full)), {}, "nothing from a plugin whose settings aren't known");
  assert.deepEqual(plain(format.publicSettings({ secret: { type: "select", options: [{ label: "A", value: "a" }], default: "a", sensitive: true } }, { secret: "a" })), {});
});

test("only these typed settings are ever shared; one more has to be looked at first", async () => {
  const shared = [];
  for (const directory of await readdir("runtime/src/plugins", { withFileTypes: true })) {
    if (!directory.isDirectory() || ["ui", "shared"].includes(directory.name)) continue;
    const base = "runtime/src/plugins/" + directory.name + "/index.ts";
    const text = (await readFile(base + "x", "utf8").catch(() => readFile(base, "utf8"))).replace(/\r\n/g, "\n");
    for (const [, key, rest] of text.matchAll(/^        (\w+): (\{[\s\S]*?)(?=^        \w+: \{|^    \},)/gm)) if (/\bshareable: true/.test(rest)) shared.push(directory.name + "." + key);
  }
  assert.deepEqual(shared.sort(), [
    "customReactionButtons.emojis", "customStatusTimeouts.extraDays", "customStatusTimeouts.extraHours", "customStatusTimeouts.extraMinutes",
    "customStatusTimeouts.extraSeconds", "customTimestamps.format", "spotifyLyricsStatus.emoji", "toneIndicators.prefix", "urlHighlighter.color"
  ]);
});

const defaults = { ignoreSelf: false, maxLogs: 100, style: "red", prefix: "/", ...typed };
const plugin = (id, name, store, extra) => ({ id, name, schema, store: { ...defaults, ...store }, ...extra });

test("the post says what's in a config, and its file carries every setting it may", () => {
  const others = Array.from({ length: 9 }, (_, index) => ({ id: "moggcord.other-" + index, name: "Other" + index }));
  const draft = format.draftConfig("Daily *setup* @everyone", "0.6.2", [
    ...others, plugin("moggcord.oneko", "Oneko", {}, {}), plugin("moggcord.timezones", "Timezones", { style: "text" }, {}),
    plugin("moggcord.message-logger", "MessageLogger", {}, { popular: 1 }), { id: "someone.else", name: "Else" }
  ]);
  const post = format.configPost(draft);
  assert.deepEqual(post.split("\n"), [
    "### 🧩 Daily setup everyone",
    "13 plugins for Moggcord Mobile, 1 with their own settings",
    "MessageLogger, Timezones, Else, Oneko, Other0, Other1, Other2, Other3 and 5 more",
    "-# Open this in Moggcord Mobile and tap \"Use this config\"."
  ], "the popular plugins first, then those with settings of their own");

  const file = JSON.parse(format.configFile(draft));
  assert.deepEqual([file.v, file.app, file.name, file.moggcord], [1, "mobile", "Daily setup everyone", "0.6.2"]);
  assert.deepEqual(file.on.slice(-4), ["oneko", "timezones", "message-logger", "someone.else"]);
  assert.deepEqual(file.settings, {
    oneko: { ignoreSelf: false, maxLogs: 100, style: "red", prefix: "/" }, timezones: { ignoreSelf: false, maxLogs: 100, style: "text", prefix: "/" },
    "message-logger": { ignoreSelf: false, maxLogs: 100, style: "red", prefix: "/" }
  });
  assert(!/my ex|sk-secret/.test(post + JSON.stringify(file)), "nothing typed goes along");

  // Read back from the file, as the button does
  const { title, payload } = format.parseConfig(format.configFile(draft));
  assert.equal(title, "Daily setup everyone");
  assert.deepEqual(plain(payload), file);
  assert(format.isConfigFile(format.CONFIG_FILE) && format.isConfigFile("moggcord-config (1).json") && format.isConfigFile("moggcord-config.txt"));
  for (const name of ["config.json", "moggcord-config.json.exe", "my moggcord-config.json", undefined]) assert(!format.isConfigFile(name), String(name));
  assert.equal(format.describeConfig("", ["Oneko"], 0), "### 🧩 Untitled config\n1 plugin for Moggcord Mobile\nOneko");
});

test("a config as text carries the changed settings, and none when they don't fit in a message", () => {
  const draft = format.draftConfig("Daily", "0.6.2", [plugin("moggcord.oneko", "Oneko", {}), plugin("moggcord.timezones", "Timezones", { maxLogs: 20 })]);
  const { text, settingsLeftOut } = format.configText(draft);
  assert.equal(settingsLeftOut, false);
  assert.deepEqual(plain(format.parseConfig(text)), {
    kind: "config", title: "Daily", payload: { v: 1, app: "mobile", moggcord: "0.6.2", on: ["oneko", "timezones"], settings: { timezones: { maxLogs: 20 } } }
  });

  const big = format.configText(format.draftConfig("Everything", "0.6.2",
    Array.from({ length: 60 }, (_, index) => plugin("moggcord.plugin-number-" + index, "Plugin" + index, { maxLogs: 20 }))));
  assert.equal(big.settingsLeftOut, true);
  assert.equal(format.parseConfig(big.text).payload.settings, undefined);
  assert(big.text.length <= format.MAX_MESSAGE_LENGTH);
});

test("using a config keeps only plugins this app has and settings a config may carry, also from older posts", () => {
  const known = id => ["moggcord.message-logger", "moggcord.oneko"].includes(id);
  const read = payload => format.readSharedConfig(payload, known, schemaOf);
  assert.deepEqual(plain(read({
    v: 1, app: "mobile", moggcord: "0.6.2", on: ["message-logger", "oneko", "oneko", "newer", 5, "../../evil", "someone.else"],
    settings: { "message-logger": { ignoreSelf: false, list: [1], "__proto__": true, blockedWords: "x", apiKey: "x", maxLogs: 1e9 }, newer: { a: 1 }, oneko: "x" }
  })), {
    on: ["moggcord.message-logger", "moggcord.oneko"], settings: { "moggcord.message-logger": { ignoreSelf: false, maxLogs: 1000 } },
    missing: ["newer", "someone.else"], moggcord: "0.6.2"
  });
  // Posted by Moggcord Mobile 0.6.1, or made with the config builder
  const old = "🧩 **Moggcord config: Old one**\n-# Long-press this message in Moggcord to import it.\n```moggcord-config\n{\"v\":1,\"app\":\"mobile\",\"on\":[\"oneko\"],\"settings\":{\"oneko\":{\"style\":\"text\",\"blockedWords\":\"x\"}}}\n```";
  const { title, payload } = format.parseConfig(old);
  assert.equal(title, "Old one");
  assert.deepEqual(plain(read(payload)), { on: ["moggcord.oneko"], settings: { "moggcord.oneko": { style: "text" } }, missing: [] });

  assert.throws(() => read({ v: 1, app: "pc", on: [] }), /PC/);
  assert.throws(() => read({ v: 2, app: "mobile", on: [] }), /newer Moggcord/);
  assert.equal(read({ v: 1, app: "mobile", moggcord: "<b>9</b>", on: [] }).moggcord, undefined);
  for (const text of ["", "{", "[1]", "{\"format\":\"moggcord-settings\"}", "x".repeat(format.MAX_CONFIG_SIZE + 1), 5]) assert.equal(format.parseConfig(text), null);
});

test("Settings shares the config with one clear button, and has the rest in rows below it", async () => {
  const runtime = createRuntime([{ id: "moggcord.custom-profile", title: "CustomProfile", tags: ["Appearance"] }], []);
  const actions = { "share-config": "shareConfig", "browse-configs": "browseConfigs", "import-config": "importConfig", "keep-config": "keepConfig", "share-profile": "shareProfile" };
  for (const name of Object.values(actions)) runtime[name] = () => runtime.calls.push([name]);
  const app = await mountScreen(runtime);
  assert(!app.text().includes("Share & import"), "Home has no list of links; Settings has them");

  await app.press(byTestID("nav-settings"));
  const section = app.find(byTestID("settings-share"));
  assert(app.text(section).startsWith("Share & importShow others your setup in #configs"));
  for (const [id, call] of Object.entries(actions)) {
    await app.press(byTestID(id));
    assert.deepEqual(runtime.calls.at(-1), [call]);
  }

  const without = await mountScreen(createRuntime([], []));
  await without.press(byTestID("nav-settings"));
  assert(!without.find(byTestID("settings-share")), "hidden on runtimes without sharing");
});
