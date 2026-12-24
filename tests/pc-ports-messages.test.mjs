import test from "node:test";
import assert from "node:assert/strict";
import { domainToASCII } from "node:url";
import { nativeModule } from "./native-host.mjs";

// The reader's own time zone, the same on every machine: Berlin is UTC+1 in winter and UTC+2 in summer
process.env.TZ = "Europe/Berlin";

const PLUGINS = "runtime/src/plugins";
// Values made inside a plugin come from another realm; compare their data
const same = (actual, expected, message) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected, message);
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve)); };
// Newer ICU puts a narrow no-break space before AM and PM
const spaces = text => text.replace(/[  ]/g, " ");

const i18n = { t: (text, values) => text.replace(/\{(\w+)\}/g, (_, key) => String(values?.[key] ?? `{${key}}`)), tx: text => text };
const jsx = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
const api = { definePlugin: definition => definition };
const formatDate = { __esModule: true, default: (date, options) => new Intl.DateTimeFormat("en-US", options).format(date) };

/** Stand-ins for hooks' row decorators, which run in the order hooks would run them */
function rows() {
  const decorators = new Map();
  return {
    decorators,
    hooks: {
      RowOrder: { REPLACE: -20, ADJUST: -10, ADD: 0, OVERRIDE: 10, HIDE: 100 },
      textNode: content => ({ type: "text", content }),
      onMessageRow(key, fn, order = 0) {
        decorators.set(key, { fn, order });
        return () => decorators.delete(key);
      },
      appendToTimestamp(row, text) {
        if (typeof row.timestamp === "string" && text && !row.timestamp.endsWith(text)) row.timestamp += text;
      }
    },
    decorate(row, message) {
      for (const { fn } of [...decorators.values()].sort((a, b) => a.order - b.order)) fn(row, message);
      return row;
    }
  };
}

/** Loads a plugin's file and starts it, keeping what it registers until it stops */
async function startPlugin(file, modules, settings = {}) {
  const module = await nativeModule(`${PLUGINS}/${file}`, modules);
  const plugin = module.default;
  const store = { ...Object.fromEntries(Object.entries(plugin.settings ?? {}).map(([key, setting]) => [key, setting.default])), ...settings };
  const cleanups = [];
  await plugin.start({ store, cleanup: (...fns) => cleanups.push(...fns.filter(fn => typeof fn === "function")), logger: { warn() {}, error() {}, log() {} } });
  return { module, plugin, store, stop: () => { for (const fn of cleanups.splice(0)) fn(); } };
}

/** A message action registry, as hooks' addMessageAction keeps it */
function messageActions() {
  const actions = new Map();
  return { actions, addMessageAction: action => { actions.set(action.key, action); return () => actions.delete(action.key); } };
}

test("LocalTimes finds times with a time zone and shows them in the reader's time under the message", async () => {
  const r = rows();
  const { module: { findTimes }, plugin, stop } = await startPlugin("localTimes/index.ts", {
    "@core/i18n": i18n,
    "@lib/utils/formatDate": formatDate,
    "../api": api,
    "../hooks": r.hooks,
    "../shared/rows": { timeOf: message => Date.parse(message.timestamp) }
  });
  assert.equal(plugin.id, "moggcord.local-times");
  assert.equal(plugin.name, "LocalTimes");

  const winter = Date.UTC(2026, 0, 15, 12, 0);
  const summer = Date.UTC(2026, 6, 15, 12, 0);
  same(findTimes("meet at 8pm EST", winter), [{ text: "8pm EST", at: Date.UTC(2026, 0, 16, 1, 0) }], "EST is New York's time on the day it was written");
  same(findTimes("meet at 8pm EST", summer), [{ text: "8pm EST", at: Date.UTC(2026, 6, 16, 0, 0) }], "in summer New York is on summer time");
  same(findTimes("call at 14:00 UTC", winter), [{ text: "14:00 UTC", at: Date.UTC(2026, 0, 15, 14, 0) }]);
  same(findTimes("5pm UTC+3 works", winter), [{ text: "5pm UTC+3", at: Date.UTC(2026, 0, 15, 14, 0) }]);
  same(findTimes("12:30 JST", winter), [{ text: "12:30 JST", at: Date.UTC(2026, 0, 15, 3, 30) }]);
  same(findTimes("8pm EST, again 8pm EST", winter).length, 1, "the same moment once");
  same(findTimes("1pm UTC 2pm UTC 3pm UTC 4pm UTC", winter).length, 3, "at most three");
  for (const text of ["9:00 art class", "`8pm EST`", "```\n8pm EST\n```", "13pm EST", "25:00 UTC", "10:00 EST+2", "2pm CET", "https://example.com/8pm EST"]) {
    same(findTimes(text, winter), [], text);
  }

  const message = { id: "1", content: "meet at 8pm EST, or 14:00 UTC", timestamp: new Date(winter).toISOString() };
  const row = r.decorate({ content: [{ type: "text", content: message.content }] }, message);
  assert.equal(row.content.length, 2);
  assert.equal(spaces(row.content[1].content), "\n🕒 8pm EST is Fri 2:00 AM for you · 14:00 UTC is 3:00 PM for you", "the day shows when it's another day");

  const plain = [{ type: "text", content: "no times at 8 here" }];
  assert.equal(r.decorate({ content: plain }, { id: "2", content: "no times at 8 here", timestamp: message.timestamp }).content, plain);
  stop();
  assert.equal(r.decorators.size, 0);
});

test("SuspiciousLinks reads links like PC, without the URL parts React Native lacks", async () => {
  const detect = await nativeModule(`${PLUGINS}/suspiciousLinks/detect.ts`, {});
  same(detect.checkMessage("free nitro at https://dlscord-nitro.com/gift"), [{ kind: "bait", host: "dlscord-nitro.com", real: "discord.com" }]);
  same(detect.checkMessage("https://discord.com.evil.example/login"), [{ kind: "lookalike", host: "discord.com.evil.example", real: "discord.com" }]);
  same(detect.checkMessage("https://steamcomunity.com/tradeoffer"), [{ kind: "lookalike", host: "steamcomunity.com", real: "steamcommunity.com" }]);
  same(detect.checkMessage("https://dіscord.com/app"), [{ kind: "alphabets", host: "xn--dscord-pvf.com", real: "discord.com" }], "a Cyrillic і");
  same(detect.checkMessage("https://discord.com@evil.example/login"), [{ kind: "userinfo", host: "evil.example", shown: "discord.com" }]);
  same(detect.checkMessage("[discord.com](https://evil.example/login)"), [{ kind: "hidden", host: "evil.example", shown: "discord.com" }]);
  same(detect.checkMessage("https://discord.com/channels/1/2 https://cdn.discordapp.com/a.png https://STEAMCOMMUNITY.com/id/x https://discord.ru https://github.com/x"), [],
    "real sites, and a fan site with the real name");

  // Hosts as a browser goes to them
  for (const label of ["dіscord", "paypаl", "bücher", "日本語", "mañana", "ドメイン名例", "αβγ", "привет"]) {
    assert.equal(`xn--${detect.encodePunycode(label)}`, domainToASCII(label), label);
    assert.equal(detect.decodePunycode(detect.encodePunycode(label)), label);
  }
  same(detect.parseLink("https://User:Pass@Exa-mple.COM:8443/x?y#z"), { host: "exa-mple.com", userinfo: "User:Pass" });
  same(detect.parseLink("https://bücher.de/"), { host: "xn--bcher-kva.de", userinfo: "" });

  const r = rows();
  const { plugin, stop } = await startPlugin("suspiciousLinks/index.ts", { "@core/i18n": i18n, "../api": api, "../hooks": r.hooks, "./detect": detect });
  assert.equal(plugin.id, "moggcord.suspicious-links");
  const content = "look https://discord.com@evil.example/login and https://discord.com.evil.example";
  const row = r.decorate({ content: [{ type: "text", content }] }, { content });
  same(row.content[1], { type: "text", content: "\n⚠️ The link starts with discord.com but goes to evil.example.\n⚠️ discord.com.evil.example looks like discord.com, but it's a different site." });
  const clean = [{ type: "text", content: "https://discord.com/app" }];
  assert.equal(r.decorate({ content: clean }, { content: "https://discord.com/app" }).content, clean);
  stop();
  assert.equal(r.decorators.size, 0);
});

test("ID Translater draws IDs as the mentions and links they stand for, without changing the message", async () => {
  class Record { get kind() { return "record"; } }
  class RowManager {
    generate({ message }) {
      return { type: 1, message: { id: message.id, content: [{ type: "text", content: message.content, from: message.kind }] } };
    }
  }
  const original = RowManager.prototype.generate;
  const dispatched = [];
  const users = { "111111111111111111": {}, "12345678901234567890": {} };
  const channels = { "222222222222222222": { guild_id: "g" }, chat: { guild_id: "g" } };
  const loaded = [{ id: "m1", content: "see 111111111111111111" }, { id: "m2", content: "nothing here" }];
  const { module, plugin, store, stop } = await startPlugin("idTranslater/index.ts", {
    "@core/i18n": i18n,
    "@lib/api/patcher": {
      instead(key, target, callback) {
        const fn = target[key];
        target[key] = function (...args) { return callback.call(this, args, fn); };
        return () => { target[key] = fn; };
      }
    },
    "@metro": { findByName: name => name === "RowManager" ? RowManager : undefined },
    "../api": api,
    "../common": { currentUserId: () => "me", dispatchSoon: action => dispatched.push(action), guildRoles: id => id === "g" ? { "333333333333333333": {} } : {} },
    "../hooks": {
      currentChannelId: () => "chat",
      getChannel: id => channels[id], getUser: id => users[id],
      loadedMessages: () => loaded,
      messageLink: (channelId, id) => `https://discord.com/channels/g/${channelId}/${id}`
    }
  });
  assert.equal(plugin.id, "moggcord.id-translater");
  assert.equal(plugin.name, "ID Translater");
  same(Object.keys(plugin.settings), ["translateUserIds", "translateChannelIds", "translateRoleIds", "translateMessageIds", "translateOwnMessages", "minIdLength", "maxIdLength"],
    "PC's settings, so backups carry them over");

  const options = { ...store };
  const text = "user 111111111111111111, channel 222222222222222222, role 333333333333333333, message 444444444444444444";
  assert.equal(module.translateIds(text, "chat", options),
    "user <@111111111111111111>, channel <#222222222222222222>, role <@&333333333333333333>, message 444444444444444444");
  assert.equal(module.translateIds("message 444444444444444444", "chat", { ...options, translateMessageIds: true }),
    "message https://discord.com/channels/g/chat/444444444444444444");
  assert.equal(module.translateIds("https://x.com/111111111111111111 ping @111111111111111111", "chat", options),
    "https://x.com/111111111111111111 ping @111111111111111111", "already in a link or next to an @");
  assert.equal(module.translateIds("x 12345678901234567890 1111111111111111", "chat", options), "x 12345678901234567890 1111111111111111", "17 to 19 digits");
  assert.equal(module.translateIds("x 12345678901234567890", "chat", { ...options, minIdLength: 20, maxIdLength: 17 }), "x <@12345678901234567890>",
    "lengths the wrong way round still work");
  assert.equal(module.translateIds(text, "chat", { ...options, translateUserIds: false, translateChannelIds: false, translateRoleIds: false }), text);
  assert.equal(module.shownContent({ content: "me 111111111111111111", author: { id: "me" } }, options), "me 111111111111111111", "your own messages only when asked");
  assert.equal(module.shownContent({ content: "me 111111111111111111", author: { id: "me" }, channel_id: "chat" }, { ...options, translateOwnMessages: true }), "me <@111111111111111111>");
  assert.equal(module.shownContent({ content: "<#222222222222222222> 111111111111111111", author: { id: "them" } }, options),
    "<#222222222222222222> 111111111111111111", "messages with mentions stay as they are, as on PC");

  same(dispatched, [{ type: "MESSAGE_UPDATE", message: { id: "m1", channel_id: "chat" } }], "the open chat's messages with IDs are drawn again");
  const record = Object.assign(new Record(), { id: "m1", channel_id: "chat", content: "see 111111111111111111", author: { id: "them" } });
  const row = new RowManager().generate({ message: record });
  assert.equal(row.changeType, 2, "native is told the row changed");
  same(row.message.content, [{ type: "text", content: "see <@111111111111111111>", from: "record" }], "Discord draws Discord's own record with the IDs translated");
  assert.equal(record.content, "see 111111111111111111", "the message itself is unchanged");
  assert.equal(new RowManager().generate({ message: record }).changeType, undefined);

  stop();
  assert.equal(dispatched.length, 2, "stopping draws them as written again");
  assert.equal(RowManager.prototype.generate, original);
});

test("ValidUser loads the people mentions don't know, one at a time, and draws their messages again", async () => {
  const r = rows();
  const users = {};
  const requests = [], dispatched = [], redrawn = [], slept = [];
  let reply = async url => ({ id: url.split("/").pop(), username: "found" });
  let storeTakesUsers = true;
  const { module, plugin, stop } = await startPlugin("validUser/index.ts", {
    "@core/i18n": i18n,
    "../api": api,
    "../common": {
      dispatchSoon(action) {
        dispatched.push(action);
        if (action.type === "USER_UPDATE" && storeTakesUsers) users[action.user.id] = action.user;
      }
    },
    "../hooks": {
      ...r.hooks,
      api: async (method, url) => { requests.push([method, url]); return reply(url); },
      getUser: id => users[id],
      redrawMessage: (channelId, id) => redrawn.push([channelId, id])
    },
    "../shared/tools": { sleep: async ms => { slept.push(ms); } }
  });
  assert.equal(plugin.id, "moggcord.valid-user");
  assert.equal(plugin.enabledByDefault, undefined, "off by default on phones: it asks Discord for users by itself, without a hover");

  same(module.mentionedIds({
    content: "hi <@111111111111111111> <@!222222222222222222> <@111111111111111111> <@&666666666666666666>",
    embeds: [{ rawDescription: "<@333333333333333333>", fields: [{ rawValue: "<@444444444444444444>" }, { value: "<@555555555555555555>" }] }]
  }), ["111111111111111111", "222222222222222222", "333333333333333333", "444444444444444444", "555555555555555555"]);

  const mention = (id, messageId) => r.decorate({}, { id: messageId, channel_id: "c", content: `hey <@${id}>` });
  mention("111111111111111111", "m1");
  await settle();
  same(requests, [["get", "/users/111111111111111111"]]);
  same(dispatched, [{ type: "USER_UPDATE", user: { id: "111111111111111111", username: "found" } }]);
  same(redrawn, [["c", "m1"]]);
  mention("111111111111111111", "m1");
  await settle();
  assert.equal(requests.length, 1, "known now");

  // An account Discord doesn't have isn't asked for again; being offline is
  reply = async () => { throw { status: 404 }; };
  mention("222222222222222222", "m2");
  await settle();
  mention("222222222222222222", "m2");
  await settle();
  reply = async () => { throw new Error("offline"); };
  mention("333333333333333333", "m3");
  await settle();
  mention("333333333333333333", "m3");
  await settle();
  same(requests.slice(1).map(([, url]) => url), ["/users/222222222222222222", "/users/333333333333333333", "/users/333333333333333333"]);
  same(redrawn, [["c", "m1"]], "nothing to draw again for them");

  // Told to wait, it waits as long as Discord asks
  let calls = 0;
  reply = async url => {
    if (calls++ === 0) throw { status: 429, body: { retry_after: 2 } };
    return { id: url.split("/").pop(), username: "later" };
  };
  mention("444444444444444444", "m4");
  await settle();
  same(requests.slice(4).map(([, url]) => url), ["/users/444444444444444444", "/users/444444444444444444"]);
  assert(slept.includes(2000));
  same(redrawn.at(-1), ["c", "m4"]);

  // Asked for once, even if Discord's store didn't take them, so their message being drawn again doesn't ask again
  storeTakesUsers = false;
  reply = async url => ({ id: url.split("/").pop(), username: "not kept" });
  mention("555555555555555555", "m5");
  await settle();
  mention("555555555555555555", "m5");
  await settle();
  assert.equal(requests.filter(([, url]) => url === "/users/555555555555555555").length, 1);

  stop();
  assert.equal(r.decorators.size, 0);
});

test("ValidReply loads the messages replies couldn't load and hands them to Discord's reply store", async () => {
  const r = rows();
  const known = {};
  const references = { getMessageByReference: reference => known[reference?.message_id] ?? { state: 1 } };
  const getMessageByReference = references.getMessageByReference;
  const subscribers = new Map();
  const requests = [], redrawn = [];
  let reply = async () => [];
  const modules = {
    "@core/i18n": i18n,
    "@lib/api/patcher": {
      after(key, target, callback) {
        const fn = target[key];
        target[key] = function (...args) {
          const result = fn.apply(this, args);
          const changed = callback.call(this, args, result);
          return changed === undefined ? result : changed;
        };
        return () => { target[key] = fn; };
      }
    },
    "@metro": { findByProps: name => name === "createMessageRecord" ? { createMessageRecord: raw => ({ record: true, ...raw }) } : undefined },
    "../api": api,
    "../common": {
      getStore: name => name === "ReferencedMessageStore" ? references : undefined,
      subscribe(type, callback) { subscribers.set(type, callback); return () => subscribers.delete(type); }
    },
    "../hooks": {
      ...r.hooks,
      api: async (method, url) => { requests.push(url); return reply(url); },
      redrawMessage: (channelId, id) => redrawn.push([channelId, id])
    },
    "../shared/tools": { sleep: async () => {} }
  };
  const { plugin, stop } = await startPlugin("validReply/index.ts", modules);
  assert.equal(plugin.id, "moggcord.valid-reply");

  const replyTo = (id, quoted, type = 0) => r.decorate({}, { id, channel_id: "c", type: 19, messageReference: { message_id: quoted, channel_id: "c", type } });
  reply = async () => [{ id: "q1", channel_id: "c", content: "the question" }];
  replyTo("r1", "q1");
  replyTo("r2", "q1");
  await settle();
  same(requests, ["/channels/c/messages?limit=1&around=q1"], "one request for both replies");
  same(redrawn, [["c", "r1"], ["c", "r2"]]);
  same(references.getMessageByReference({ message_id: "q1", channel_id: "c" }), { state: 0, message: { record: true, id: "q1", channel_id: "c", content: "the question" } });

  // Discord answers with the nearest message when the one asked for is gone
  reply = async () => [{ id: "other" }];
  replyTo("r3", "q2");
  await settle();
  same(references.getMessageByReference({ message_id: "q2" }), { state: 2 });

  // Not replies, forwards and replies Discord could load are left alone
  known.q3 = { state: 0, message: {} };
  replyTo("r4", "q3");
  replyTo("r5", "q4", 1);
  r.decorate({}, { id: "r6", channel_id: "c", type: 0, content: "hi" });
  await settle();
  assert.equal(requests.length, 2);

  // A message Discord won't give isn't asked for again
  reply = async () => { throw { status: 403 }; };
  replyTo("r7", "q5");
  await settle();
  replyTo("r7", "q5");
  await settle();
  assert.equal(requests.length, 3);
  same(references.getMessageByReference({ message_id: "q5" }), { state: 1 });

  // A loaded message deleted later shows as deleted
  redrawn.length = 0;
  subscribers.get("MESSAGE_DELETE")({ id: "q1", channelId: "c" });
  same(references.getMessageByReference({ message_id: "q1" }), { state: 2 });
  same(redrawn, [["c", "r1"], ["c", "r2"]]);

  stop();
  assert.equal(references.getMessageByReference, getMessageByReference);
  assert.equal(subscribers.size, 0);

  await assert.rejects(startPlugin("validReply/index.ts", { ...modules, "../common": { ...modules["../common"], getStore: () => undefined } }), /replies weren't found/);
});

test("MessageColors puts a square beside color codes and shows them from the long-press menu", async () => {
  const { actions, addMessageAction } = messageActions();
  const decorators = new Map();
  const alerts = [];
  const { module: { colorsIn }, plugin, store, stop } = await startPlugin("messageColors/index.tsx", {
    "@core/i18n": i18n,
    "@lib/ui/alerts": { openAlert: (id, element) => alerts.push({ id, element }) },
    "@metro/common/components": { AlertActionButton: "AlertActionButton", AlertActions: "AlertActions", AlertModal: "AlertModal", Text: "Text" },
    "react-native": { ScrollView: "ScrollView", View: "View" },
    "react/jsx-runtime": jsx,
    "../api": { ...api, onSettingChange: () => () => {} },
    "./squares": await nativeModule("runtime/src/plugins/messageColors/squares.ts", {}),
    "../hooks": { addMessageAction, redrawChannel() {}, RowOrder: { ADJUST: -10 },
      onMessageRow: (key, fn) => { decorators.set(key, fn); return () => decorators.delete(key); }, nativeColor: color => /^(#|rgba?\(|hsl\()/.test(color) ? 1 : undefined }
  });
  assert.equal(plugin.id, "moggcord.message-colors");
  assert.equal(store.enableShortHexCodes, true, "PC's setting, so backups carry it over");

  same(colorsIn("Try #FF0042, #39f, rgb(255,0,66), RGBA(255 0 66 / .5) and hsl(345°, 100%, 50%).", true), [
    { text: "#FF0042", color: "#ff0042" },
    { text: "#39f", color: "#39f" },
    { text: "rgb(255,0,66)", color: "rgb(255, 0, 66)" },
    { text: "RGBA(255 0 66 / .5)", color: "rgba(255, 0, 66, .5)" },
    { text: "hsl(345°, 100%, 50%)", color: "hsl(345, 100%, 50%)" }
  ]);
  same(colorsIn("#39f and #abcdef", false), [{ text: "#abcdef", color: "#abcdef" }], "3 digit codes only with the setting on");
  same(colorsIn("#FF0042 and #ff0042", true).length, 1);
  same(colorsIn("`#FF0042` ```\n#00FF00\n``` https://example.com/#abcdef [#123456](https://example.com) <#123456789012345678> #cafe", true), [],
    "code, links, channels and longer words");

  const drawn = content => {
    const row = { content: [{ type: "text", content }, { type: "link", target: "https://example.com", content: [{ type: "text", content: "#00ff00" }] }] };
    decorators.get("message-colors")(row, { content });
    return row.content.map(node => typeof node.content === "string" ? node.content : node.content[0].content);
  };
  same(drawn("red #FF0042 and rgb(0, 80, 255)"), ["red #FF0042 🟥 and rgb(0, 80, 255) 🟦", "#00ff00"], "a link's text stays as it is");
  store.blockView = "left";
  same(drawn("#39f"), ["🟦 #39f", "#00ff00"]);
  store.blockView = "none";
  same(drawn("#39f"), ["#39f", "#00ff00"]);

  const action = actions.get("message-colors");
  assert.equal(action.label(), "View Colors");
  assert.equal(action.visible({ content: "the brand color is #FF0042" }), true);
  assert.equal(action.visible({ content: "no colors here" }), false);
  store.enableShortHexCodes = false;
  assert.equal(action.visible({ content: "#39f" }), false);
  action.onPress({ content: "#FF0042" });
  const { element } = alerts[0];
  assert.equal(element.props.title, "Colors");
  same(element.props.extraContent.props.colors, [{ text: "#FF0042", color: "#ff0042" }]);
  stop();
  assert.equal(actions.size, 0);
  assert.equal(decorators.size, 0);
});

test("CreatorGlow makes Moggcord Creator badge holders' names golden in chat", async () => {
  const r = rows();
  let remote, loaded, cleared = 0, redraws = 0;
  const creators = new Set(["1"]);
  const { module: { creatorsIn }, plugin, stop } = await startPlugin("creatorGlow/index.ts", {
    "@core/i18n": i18n,
    "../api": api,
    "../hooks": { ...r.hooks, redrawChannel: () => redraws++ },
    "../remote": {
      remoteJson(url, options) {
        remote = { url, options };
        return { get: () => creators, onLoad: callback => { loaded = callback; return () => {}; }, clear: () => cleared++ };
      }
    },
    "../shared/rows": { setNameColor: (row, color) => { row.color = color; } }
  });
  assert.equal(plugin.id, "moggcord.creator-glow");
  assert.equal(plugin.enabledByDefault, undefined, "off by default, as on PC");
  assert.equal(remote.url, "https://api.ninifxe.de/api/data", "the badge list PC reads");
  assert.equal(remote.options.parse, creatorsIn);

  same([...creatorsIn({
    badges: { x: { tooltip: "Moggcord Creator" }, y: { tooltip: "Donor" } },
    users: { 1: ["creator_of_moggcord"], 2: [{ badgeId: "x" }], 3: ["y"], 4: [{ id: "z", tooltip: "Server Owner" }], 5: "not a list", 6: [null, "owner"] }
  })], ["1", "2", "4", "6"]);
  same([...creatorsIn(null)], []);

  assert.equal(r.decorators.get("creator-glow").order, 11, "after every other name color, as PC's gold wins over them");
  assert.equal(r.decorate({}, { author: { id: "1" } }).color, "#ffcb05");
  assert.equal(r.decorate({}, { author: { id: "2" } }).color, undefined);
  loaded();
  assert.equal(redraws, 1, "the chat is drawn again once the list loads");
  stop();
  assert.equal(cleared, 1);
  assert.equal(r.decorators.size, 0);
});

test("DmReadReceipt says Seen after the time of your DM messages the other person has answered or is answering", async () => {
  const r = rows();
  const channels = { dm: { id: "dm", type: 1, recipients: ["them"] }, group: { id: "group", type: 3, recipients: ["them", "other"] }, server: { id: "server", type: 0 } };
  const subscribers = new Map();
  const redrawn = [];
  let typing = false, loaded = [];
  const { module: { seenStatus }, plugin, stop } = await startPlugin("dmReadReceipt/index.ts", {
    "@core/i18n": i18n,
    "../api": api,
    "../common": {
      currentUserId: () => "me",
      getStore: name => name === "TypingStore" ? { isTyping: (channelId, userId) => typing && channelId === "dm" && userId === "them" } : undefined,
      subscribe(type, callback) { subscribers.set(type, callback); return () => subscribers.delete(type); }
    },
    "../hooks": {
      ...r.hooks,
      currentChannelId: () => "dm",
      getChannel: id => channels[id],
      loadedMessages: id => id === "dm" ? loaded : [],
      redrawMessage: (channelId, id) => redrawn.push([channelId, id])
    },
    "../shared/rows": { timeOf: message => message.at }
  });
  assert.equal(plugin.id, "moggcord.dm-read-receipt");

  const message = (id, author, at, channel_id = "dm") => ({ id, channel_id, author: { id: author }, at });
  const mine = message("1", "me", 1), theirs = message("2", "them", 2), later = message("3", "me", 3);
  const time = (m) => r.decorate({ timestamp: "10:00" }, m).timestamp;

  loaded = [mine, theirs];
  assert.equal(seenStatus(mine), "seen");
  assert.equal(time(mine), "10:00 · Seen ✓");
  assert.equal(time(theirs), "10:00", "only your own messages");
  loaded = [mine, theirs, later];
  assert.equal(time(mine), "10:00", "your message came last");
  typing = true;
  assert.equal(time(later), "10:00 · Seen · typing...");
  assert.equal(seenStatus(message("4", "me", 1, "group")), null, "not in group DMs");
  assert.equal(seenStatus(message("5", "me", 1, "server")), null, "not in servers");

  subscribers.get("TYPING_START")({ type: "TYPING_START", channelId: "dm", userId: "them" });
  same(redrawn, [["dm", "1"], ["dm", "3"]], "your messages in the open DM are drawn again");
  subscribers.get("TYPING_STOP")({ type: "TYPING_STOP", channelId: "dm", userId: "someone else" });
  subscribers.get("MESSAGE_CREATE")({ type: "MESSAGE_CREATE", channelId: "server", message: { channel_id: "server" } });
  assert.equal(redrawn.length, 2);
  subscribers.get("MESSAGE_CREATE")({ type: "MESSAGE_CREATE", channelId: "dm", message: { channel_id: "dm" } });
  assert.equal(redrawn.length, 4);

  stop();
  assert.equal(subscribers.size, 0);
  assert.equal(r.decorators.size, 0);
});

test("ReplyChain follows a reply back to the first message, from Discord's stores or else the API", async () => {
  const { actions, addMessageAction } = messageActions();
  const messages = new Map(), referenced = new Map();
  const requests = [], pages = [];
  let reply = async () => [];
  const users = { a: { id: "a", username: "ann", getAvatarURL: (guildId, size) => `avatar:a:${guildId}:${size}` } };
  const stores = {
    MessageStore: { getMessage: (_channelId, id) => messages.get(id) },
    ReferencedMessageStore: { getMessageByReference: reference => referenced.get(reference.message_id) ?? { state: 1 } },
    GuildMemberStore: { getNick: (_guildId, id) => id === "a" ? "Annie" : null }
  };
  const { module: { loadChain }, plugin, stop } = await startPlugin("replyChain/index.tsx", {
    "@core/i18n": i18n,
    "@lib/utils/formatDate": formatDate,
    "@metro/common/components": { Stack: "Stack", TableRow: "TableRow", TableRowGroup: "TableRowGroup", Text: "Text" },
    "react": { useEffect() {}, useState: value => [typeof value === "function" ? value() : value, () => {}] },
    "react-native": { Image: "Image", ScrollView: "ScrollView" },
    "react/jsx-runtime": jsx,
    "../api": api,
    "../common": { getStore: name => stores[name] },
    "../hooks": {
      addMessageAction,
      api: async (method, url) => { requests.push(url); return reply(url); },
      displayName: user => user?.globalName ?? user?.global_name ?? user?.username ?? user?.id,
      getChannel: id => id === "c" ? { id, guild_id: "g" } : undefined,
      getUser: id => users[id],
      jumpTo() {}
    },
    "../shared/messages": { preview: text => text },
    "../shared/rows": { timeOf: message => typeof message.timestamp === "number" ? message.timestamp : Date.parse(message.timestamp) },
    "../ui/pages": { openPage: (title, Page) => pages.push({ title, Page }) }
  });
  assert.equal(plugin.id, "moggcord.reply-chain");

  const reference = (id, type) => ({ message_id: id, channel_id: "c", ...(type === undefined ? {} : { type }) });
  const start = { id: "3", channel_id: "c", type: 19, messageReference: reference("2", 0), author: users.a, content: "third", timestamp: 3000 };
  messages.set("2", { id: "2", channel_id: "c", type: 19, messageReference: reference("1"), author: { id: "b", username: "bee", globalName: "Bee" }, content: "", timestamp: 2000 });
  reply = async () => [{ id: "1", channel_id: "c", type: 0, author: { id: "d", username: "dee", global_name: "Dee", avatar: "hash" }, content: "first", timestamp: "1970-01-01T00:00:01.000Z" }];
  const updates = [];
  assert.equal(await loadChain(start, chain => updates.push(chain.map(m => m.id))), "done");
  same(updates, [["2", "3"], ["1", "2", "3"]], "the chain grows from the reply back");
  same(requests, ["/channels/c/messages?limit=1&around=1"], "only the message Discord doesn't have is fetched");
  let chain;
  await loadChain(start, c => { chain = c; });
  same(chain.map(({ id, name, avatar, content, timestamp }) => ({ id, name, avatar, content, timestamp })), [
    { id: "1", name: "Dee", avatar: "https://cdn.discordapp.com/avatars/d/hash.png?size=40", content: "first", timestamp: 1000 },
    { id: "2", name: "Bee", content: "", timestamp: 2000 },
    { id: "3", name: "Annie", avatar: "avatar:a:g:40", content: "third", timestamp: 3000 }
  ]);

  // Replies Discord has loaded on their own come from its reply store
  referenced.set("1", { state: 0, message: { id: "1", channel_id: "c", type: 0, author: { id: "d", username: "dee" }, content: "first", timestamp: 1000 } });
  requests.length = 0;
  assert.equal(await loadChain(start, () => {}), "done");
  assert.equal(requests.length, 0);

  // A deleted message ends the chain, and so does its length
  reply = async () => [{ id: "other" }];
  assert.equal(await loadChain({ ...start, messageReference: reference("gone") }, () => {}), "missing");
  for (let i = 100; i < 130; i++) messages.set(String(i), { id: String(i), channel_id: "c", type: 19, messageReference: reference(String(i - 1)), author: { id: "b" }, content: "", timestamp: i });
  let longest = [];
  assert.equal(await loadChain(messages.get("129"), c => { longest = c; }), "long");
  assert.equal(longest.length, 25);
  // Closed before it finished
  assert.equal(await loadChain(start, () => {}, () => false), undefined);

  const action = actions.get("reply-chain");
  assert.equal(action.label(), "Show Reply Chain");
  assert.equal(action.visible(start), true);
  assert.equal(action.visible({ ...start, messageReference: reference("2", 1) }), false, "not for forwards");
  assert.equal(action.visible({ id: "9", type: 0 }), false);
  action.onPress(start);
  assert.equal(pages[0].title, "Reply chain");
  assert.equal(pages[0].Page({ close() {} }).props.start, start);
  stop();
  assert.equal(actions.size, 0);
});
