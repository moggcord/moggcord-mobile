import assert from "node:assert/strict";
import test from "node:test";
import { nativeModule } from "./native-host.mjs";
import { byTestID, createRuntime, mountScreen } from "./screen-host.mjs";

const format = await nativeModule("runtime/src/plugins/shared/shareFormat.ts", {});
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

test("sharing a profile keeps names, contact details and phone pictures private", () => {
  const { look, leftOut } = looks.lookOf({
    username: "real_name", globalName: "Real Name", oldName: "old", email: "me@example.com", phone: "+49 123",
    avatar: "data:image/png;base64,AAAA", banner: "https://cdn.example.com/banner.gif", bio: "hi", pronouns: "they/them",
    accentColor: 0x123456, badgeFlags: 1, customBadgeIds: ["quest", "oldname"], tieredBadges: { gift: 2 },
    decorationAsset: "a_1234", profileEffectId: "1139323098643333937", nitro: true, nitroLevel: 3, boostMonths: -1,
    createdAt: "2016-05-13"
  });
  assert.deepEqual(plain(look), {
    banner: "https://cdn.example.com/banner.gif", bio: "hi", pronouns: "they/them", accentColor: 0x123456, badgeFlags: 1,
    createdAt: "2016-05-13", nitro: true, nitroLevel: 3, boostMonths: -1, customBadgeIds: ["quest"], tieredBadges: { gift: 2 },
    decorationAsset: "a_1234", profileEffectId: "1139323098643333937"
  });
  assert.deepEqual(plain(leftOut), ["names", "contact", "pictures"]);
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

test("a shared config carries plugin switches and simple settings, never lists, links or IDs", () => {
  const settings = {
    "moggcord.message-logger": { ignoreSelf: true, maxLogs: 500, style: "red", ignored: ["123"], webhook: "https://x.example" },
    "moggcord.timezones": { zones: { "123456789012345678": "Europe/Berlin" }, owner: "123456789012345678" }
  };
  const { config, settingsLeftOut } = format.buildSharedConfig("Daily", ["moggcord.message-logger", "moggcord.timezones", "other.plugin"],
    id => settings[id]);
  assert.equal(settingsLeftOut, false);
  assert.deepEqual(plain(config), {
    v: 1, app: "mobile", on: ["message-logger", "timezones", "other.plugin"],
    settings: { "message-logger": { ignoreSelf: true, maxLogs: 500, style: "red" } }
  });

  const many = Array.from({ length: 40 }, (_, index) => "moggcord.plugin-number-" + index);
  const big = format.buildSharedConfig("Everything", many, () => ({ a: "a".repeat(40), b: "b".repeat(40) }));
  assert.equal(big.settingsLeftOut, true, "settings are dropped when the message would be too long");
  assert.equal(big.config.settings, undefined);
  assert(format.formatShare("config", "Everything", big.config).length <= format.MAX_MESSAGE_LENGTH);
});

test("importing a config keeps only plugins this app has and refuses PC configs", () => {
  const known = id => ["moggcord.message-logger", "moggcord.oneko"].includes(id);
  const read = format.readSharedConfig({
    v: 1, app: "mobile", on: ["message-logger", "oneko", "missing", 5, "../../evil"],
    settings: { "message-logger": { ignoreSelf: false, list: [1], "__proto__": true, link: "https://x" }, missing: { a: 1 } }
  }, known);
  assert.deepEqual(plain(read), { on: ["moggcord.message-logger", "moggcord.oneko"], settings: { "moggcord.message-logger": { ignoreSelf: false } } });
  assert.throws(() => format.readSharedConfig({ v: 1, app: "pc", on: [] }, known), /PC/);
  assert.throws(() => format.readSharedConfig({ v: 2, app: "mobile", on: [] }, known), /newer Moggcord/);
});

test("Settings offers sharing and importing when the runtime supports it", async () => {
  const runtime = createRuntime([{ id: "moggcord.custom-profile", title: "CustomProfile", tags: ["Appearance"] }], []);
  for (const name of ["shareProfile", "shareConfig", "copyConfig", "importConfig"]) runtime[name] = () => runtime.calls.push([name]);
  const app = await mountScreen(runtime);
  assert(app.text().includes("Share & import"), "Home links to it");

  await app.press(byTestID("nav-settings"));
  assert(app.find(byTestID("settings-share")));
  for (const [id, call] of [["share-profile", "shareProfile"], ["share-config", "shareConfig"], ["copy-config", "copyConfig"], ["import-config", "importConfig"]]) {
    await app.press(byTestID(id));
    assert.deepEqual(runtime.calls.at(-1), [call]);
  }

  const without = await mountScreen(createRuntime([], []));
  await without.press(byTestID("nav-settings"));
  assert(!without.find(byTestID("settings-share")), "hidden on runtimes without sharing");
});
