import assert from "node:assert/strict";
import test from "node:test";
import { nativeModule } from "./native-host.mjs";

const t = (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, key) => values[key]);
const i18n = { t };
const format = await nativeModule("runtime/src/plugins/shared/shareFormat.ts", { "@core/i18n": i18n });
const records = await nativeModule("runtime/src/plugins/shared/records.ts", {});
const plain = value => JSON.parse(JSON.stringify(value));
/** Lets everything that waits on a promise go on */
const settled = async () => { for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve)); };

// Discord's own pieces as names, and what the dialogs draw of them
const jsx = (type, props) => ({ type, props: props ?? {} });
const runtimeJsx = { jsx, jsxs: jsx, Fragment: "Fragment" };
const components = Object.fromEntries(["AlertActionButton", "AlertModal", "Button", "Stack", "Text"].map(name => [name, name]));
const draw = node => node == null || typeof node === "boolean" ? []
  : Array.isArray(node) ? node.flatMap(draw)
  : typeof node !== "object" ? [String(node)]
  : typeof node.type === "function" ? draw(node.type(node.props))
  : [node, ...[node.props.title, node.props.content, node.props.extraContent, node.props.children, node.props.actions].flatMap(draw)];
const textOf = node => draw(node).filter(part => typeof part === "string").join("").replace(/\s+/g, " ");
const buttons = node => draw(node).filter(part => part.type === "Button");

/** Alerts and toasts as the user sees them, the last one on top */
function screen() {
  const alerts = [], toasts = [];
  return {
    alerts, toasts,
    get top() { return alerts.at(-1)?.element; },
    press(text) {
      const button = buttons(this.top).find(button => button.props.text === text);
      assert(button, `there's a button "${text}" among ${buttons(this.top).map(button => button.props.text).join(", ")}`);
      button.props.onPress();
    },
    modules: {
      "@lib/ui/alerts": { openAlert: (id, element) => alerts.push({ id, element }), dismissAlert: id => { const at = alerts.findIndex(alert => alert.id === id); if (at >= 0) alerts.splice(at, 1); } },
      "@lib/ui/toasts": { showToast: text => toasts.push(text) },
      "@lib/api/assets": { findAssetId: name => name }
    }
  };
}

const GUILD = "1508856416138694686", CONFIGS = "1582505250156445747";
const VIEW = 1 << 10, SEND = 1 << 11, ATTACH = 1 << 15;

/** Sharing in #configs, with a Discord whose channel, permissions and answers a test picks */
async function shareHost({ channel = { id: CONFIGS, guild_id: GUILD, name: "configs", type: 0 }, member = true, permissions = VIEW | SEND | ATTACH, refuse } = {}) {
  const ui = screen(), sent = [];
  const send = (...entry) => { sent.push(entry); if (refuse) return Promise.reject(refuse); return Promise.resolve({ id: "1" }); };
  const community = await nativeModule("runtime/src/plugins/shared/community.tsx", {
    ...ui.modules, "react/jsx-runtime": runtimeJsx, react: { useState: initial => [initial, () => {}] }, "react-native": { ScrollView: "ScrollView" },
    "@core/i18n": i18n, "@metro": { findByProps: () => ({ transitionToGuild: (...to) => sent.push(["open", ...to]) }) }, "@metro/common/components": components,
    "../../moggcord/invite": { openInvite: async url => { sent.push(["invite", url]); } },
    "../common": { getStore: () => ({ can: (permission, on) => on === channel && (BigInt(permissions) & BigInt(permission)) !== 0n }) },
    "../crypto": { utf8: text => Buffer.from(text) },
    "../fileUpload/transfer": {
      uploadToDiscord: async (id, files) => { sent.push(["upload", id, files]); return files.map((file, index) => ({ id: String(index), filename: file.name, uploaded_filename: "u/" + file.name })); },
      postWithAttachments: (...message) => send("message", ...message)
    },
    "../hooks": { api: (...call) => send("api", ...call), getChannel: id => id === CONFIGS ? channel : undefined, getGuild: id => member && id === GUILD ? { id } : undefined,
      toastError: e => ui.toasts.push(e.message ?? "refused " + e.status) },
    "./shareFormat": format
  });
  return { community, ui, sent };
}

const schema = {
  count: { type: "number", label: "Count", min: 0, max: 10, default: 3 }, big: { type: "boolean", label: "Big", default: false },
  words: { type: "string", label: "Words", default: "" }
};
const draft = format.draftConfig("Daily", "0.6.2", [
  { id: "moggcord.oneko", name: "Oneko", schema, store: { count: 5, big: false, words: "my ex" } }, { id: "moggcord.timezones", name: "Timezones" }
]);

test("sharing a config shows the post and its whole file first, and posts exactly that in #configs", async () => {
  const { community, ui, sent } = await shareHost();
  community.shareInConfigs(draft);
  const shown = textOf(ui.top);
  assert(shown.startsWith("Share in #configs?This is posted from your account"));
  for (const line of ["🧩 Daily", "2 plugins for Moggcord Mobile, 1 with their own settings", "Oneko, Timezones", "moggcord-config.json", '"count": 5']) assert(shown.includes(line), line);
  assert(!shown.includes("my ex"));
  assert.deepEqual(sent, [], "nothing goes out before the user taps Share");

  ui.press("Share");
  await settled();
  const [[, uploadedTo, [file]], [, postedIn, content, attachments], opened] = sent;
  assert.equal(uploadedTo, CONFIGS);
  assert.deepEqual([file.name, file.mime, file.size, String(file.body)], ["moggcord-config.json", "application/json", file.body.length, format.configFile(draft)]);
  assert.deepEqual([postedIn, content, plain(attachments)], [CONFIGS, format.configPost(draft), [{ id: "0", filename: "moggcord-config.json", uploaded_filename: "u/moggcord-config.json" }]]);
  assert.deepEqual(opened, ["open", GUILD, CONFIGS], "then the channel opens, so the post can be seen");
  assert.deepEqual([ui.alerts.length, ui.toasts], [0, ["Shared in #configs"]]);
  assert.equal(sent.length, 3, "posted once");
});

test("where every post is its own thread, a config gets its name and the tag for phones", async () => {
  const forum = { id: CONFIGS, guild_id: GUILD, name: "configs", type: 15, flags: 0, availableTags: [{ id: "1", name: "PC" }, { id: "2", name: "Mobile" }, { id: "3", name: "Mobile staff", moderated: true }] };
  const post = async channel => {
    const { community, sent } = await shareHost({ channel });
    await community.postConfig(channel, community.configMessage(draft, channel));
    const [, method, url, body] = sent.at(-1);
    assert.deepEqual([method, url, body.name, body.message.content], ["post", `/channels/${CONFIGS}/threads?use_nested_fields=true`, "Daily", format.configPost(draft)]);
    assert.deepEqual(plain([body.message.attachments.length, body.message.allowed_mentions]), [1, { parse: [] }]);
    return plain(body.applied_tags);
  };
  assert.deepEqual(await post(forum), ["2"]);
  assert.deepEqual(await post({ ...forum, availableTags: [{ id: "1", name: "PC" }] }), []);
  assert.deepEqual(await post({ ...forum, flags: 1 << 4, availableTags: [{ id: "1", name: "PC" }] }), ["1"], "a channel that insists on a tag gets one");
});

test("without files in the channel the config goes in the text, and the question shows that text", async () => {
  const { community, ui, sent } = await shareHost({ permissions: VIEW | SEND });
  community.shareInConfigs(draft);
  assert(textOf(ui.top).includes("```moggcord-config"));
  ui.press("Share");
  await settled();
  assert.deepEqual(plain(sent[0].slice(1)), [CONFIGS, format.configText(draft).text, []]);

  const many = Array.from({ length: 200 }, (_, index) => ({ id: "moggcord.plugin-number-" + index, name: "Plugin" + index }));
  assert.throws(() => community.shareInConfigs(format.draftConfig("Everything", "0.6.2", many)), /too long for one message, and #configs doesn't take files/);
  assert.equal(sent.length, 2, "nothing Discord would refuse is sent");
});

test("a long file is shown in pieces, whole and in order", async () => {
  const { community, ui } = await shareHost();
  const big = format.draftConfig("Everything", "0.6.2", Array.from({ length: 120 }, (_, index) => ({ id: "moggcord.p" + index, name: "P" + index, schema, store: { count: 5, big: true, words: "" } })));
  community.shareInConfigs(big);
  const pieces = draw(ui.top).filter(part => part.type === "Text").map(part => part.props.children).filter(text => typeof text === "string" && /^[{ }]/.test(text));
  assert(pieces.length > 10 && pieces.every(piece => piece.split("\n").length <= 40));
  assert.equal(pieces.join("\n"), format.configFile(big));
});

test("who can't post yet is told why, before anything else", async () => {
  const outside = await shareHost({ member: false });
  assert.equal(outside.community.findConfigs(true), undefined);
  assert(textOf(outside.ui.top).startsWith("Join the Moggcord server first"));
  outside.ui.press("Join server");
  assert.deepEqual(outside.sent, [["invite", "https://discord.gg/moggcord"]]);

  for (const [setup, text] of [[{ permissions: 0 }, /can't open #configs yet/], [{ channel: undefined, permissions: VIEW }, /can't post in #configs/]]) {
    const { community, ui, sent } = await shareHost(setup);
    community.shareInConfigs(draft);
    assert.equal(ui.alerts.length, 0);
    assert.match(ui.toasts[0], text);
    assert.deepEqual(sent, []);
  }
  const reader = await shareHost({ permissions: VIEW });
  reader.community.openConfigs();
  assert.deepEqual(reader.sent, [["open", GUILD, CONFIGS]], "looking around needs no more than seeing the channel");
});

test("in slow mode the config stays open and the message says when it can be posted", async () => {
  for (const [seconds, text] of [[3599.4, "You can post in #configs again in 60 minutes."], [12.2, "You can post in #configs again in 13 seconds."]]) {
    const { community, ui } = await shareHost({ refuse: { status: 429, body: { retry_after: seconds } } });
    community.shareInConfigs(draft);
    ui.press("Share");
    await settled();
    assert.deepEqual([ui.alerts.length, ui.toasts], [1, [text]]);
  }
  const { community, ui } = await shareHost({ refuse: { status: 403 } });
  community.shareInConfigs(draft);
  ui.press("Share");
  await settled();
  assert.deepEqual(ui.toasts, ["refused 403"]);
});

// ---------------------------------------------------------------------------------------------------------------------
// Using one from someone else
// ---------------------------------------------------------------------------------------------------------------------

const PLUGINS = [
  { id: "moggcord.message-logger", name: "MessageLogger", popular: 1, hasSettings: true }, { id: "moggcord.oneko", name: "Oneko", hasSettings: true },
  { id: "moggcord.auto-reply", name: "AutoReply", hasSettings: true }, { id: "moggcord.timezones", name: "Timezones" }
];
const FILE = "https://cdn.discordapp.com/attachments/1/2/moggcord-config.json?ex=1";
const setup = { v: 1, app: "mobile", name: "Cat setup", moggcord: "0.6.2", on: ["oneko", "message-logger"], settings: { oneko: { count: 5, big: false, words: "typed" } } };

/** Discord's chat, drawing the buttons a message comes with, and Moggcord Mobile's side of configs on top of it */
async function useHost({ enabled = ["moggcord.message-logger"], stores = {}, files = {}, safeMode = false, drawsButtons = true, snapshot = async () => {}, version = "0.6.2" } = {}) {
  const ui = screen(), events = [], actions = new Map(), requests = [];
  const on = new Set(enabled);
  const saved = Object.fromEntries(PLUGINS.map(({ id }) => [id, { ...stores[id] }]));
  let picked = 0;
  const choices = [], prompts = [];
  class RowManager {
    generate({ message }) {
      return { message: { id: message.id, content: message.content, attachments: message.attachments.map(file => file.filename), ...drawsButtons ? { components: message.components } : {} } };
    }
  }
  const chat = { getNativeSyntheticEventData: event => event.nativeEvent };
  const discord = { createMessageRecord: raw => ({ ...raw, components: raw.components.map(row => ({ ...row, components: row.components.map(({ custom_id, ...button }) => ({ ...button, customId: custom_id })) })) }) };
  const patch = (name, target, wrap) => { const original = target[name]; target[name] = wrap(original); return () => { target[name] = original; }; };
  const cards = await nativeModule("runtime/src/moggcord/configCards.ts", {
    "@core/i18n": i18n,
    "@lib/api/patcher": {
      after: (name, target, run) => patch(name, target, original => function (...args) { const result = original.apply(this, args); return run.call(this, args, result) ?? result; }),
      instead: (name, target, run) => patch(name, target, original => function (...args) { return run.call(this, args, original); })
    },
    "@metro": { findByName: name => name === "RowManager" ? RowManager : undefined, findByProps: name => name === "createMessageRecord" ? discord : chat },
    "@plugins/hooks": { redrawChannel: () => events.push("redraw") }, "@plugins/manifest": { manifest: PLUGINS },
    "@plugins/shared/records": records, "@plugins/shared/shareFormat": format
  });
  const { startCommunity } = await nativeModule("runtime/src/moggcord/community.tsx", {
    ...ui.modules, "react/jsx-runtime": runtimeJsx, "react-native": { ScrollView: "ScrollView" }, "@metro/common/components": components,
    "@core/backup": { isNewer: (a, b) => a > b, MAX_BACKUP_SIZE: 1e7, savedWithin: saving => saving }, "@core/debug/safeMode": { isSafeMode: () => safeMode },
    "@core/files": { isCancelled: e => e?.cancelled === true, openTextFile: async () => files.picked, saveTextFile: async (...file) => { events.push(["save", ...file]); return "saved"; } },
    "@core/i18n": i18n, "@core/snapshots": { takeSnapshot: async reason => { await snapshot(); events.push("copy " + reason); } },
    "@core/vendetta/storage": { awaitStorage: async () => {}, flushStorage: async store => { events.push(["saved", { ...store }]); } },
    "@plugins": { loadMoggcordPlugin: id => ({ settings: PLUGINS.find(plugin => plugin.id === id).hasSettings ? schema : undefined, store: saved[id] }) },
    "@plugins/banRisk": { banRiskOf: ({ name }) => name === "AutoReply" ? "It sends messages by itself." : undefined },
    "@plugins/customProfile/look": {}, "@plugins/customProfile/profileMessage": { isProfileMessage: () => false }, "@plugins/customProfile/share": {},
    "@plugins/customProfile/store": {},
    "@plugins/fileUpload/transfer": { request: async ({ method, url }) => { requests.push(method + " " + url); if (!(url in files)) throw new Error("offline"); return typeof files[url] === "number" ? { status: files[url], text: "" } : { status: 200, text: files[url] }; } },
    "@plugins/hooks": { addMessageAction: action => actions.set(action.key, action), copy: (...copied) => events.push(["copy", ...copied]), toastError: e => ui.toasts.push(e.message),
      api: async (method, url, body) => { requests.push(method + " " + url); return { refreshed_urls: [{ original: body.attachment_urls[0], refreshed: files.refreshed }] }; } },
    "@plugins/manifest": { manifest: PLUGINS },
    "@plugins/shared/community": { findConfigs: () => files.noChannel ? undefined : {}, openConfigs: () => events.push("browse"), shareInConfigs: draft => events.push(["share", draft]) },
    "@plugins/shared/shareFormat": format,
    "@plugins/ui/dialogs": { choose: (title, options, onPick) => { choices.push(options); onPick(options[picked].value); }, prompt: options => prompts.push(options) },
    "bunny-build-info": { version }, "./configCards": cards
  });
  const host = startCommunity({
    currentEnabled: () => [...on],
    setEnabled: async ids => { const next = ids([...on]); on.clear(); next.forEach(id => on.add(id)); events.push("switched"); return true; },
    restart: now => events.push(now ? "restart" : "bar")
  });
  const manager = new RowManager();
  return {
    ui, events, requests, prompts, choices, on, saved, host, actions, pick: index => { picked = index; }, draw: message => plain(manager.generate({ message }).message),
    async tap(message, componentId = "0,0") { chat.getNativeSyntheticEventData({ nativeEvent: { messageId: message.id, componentId } }); await settled(); }
  };
}

const posted = format.draftConfig("Cat setup", "0.6.2", [
  { id: "moggcord.oneko", name: "Oneko", schema, store: { count: 5, big: false, words: "" } }, { id: "moggcord.message-logger", name: "MessageLogger", popular: 1 }
]);
const message = (content, attachments = [], extra = {}) => ({ id: "77", channel_id: CONFIGS, author: { id: "5" }, content, attachments, components: [], ...extra });
const filePost = (extra = {}) => message(format.configPost(posted), [{ filename: "moggcord-config.json", url: FILE, size: 900, ...extra }]);
const BUTTON = [{ type: 1, components: [{ type: 2, style: 1, label: "Use this config", customId: "moggcord-use-config" }] }];

test("a posted config shows what's in it and a button in the chat, and stays as it is in Discord", async () => {
  const chat = await useHost();
  const post = filePost();
  const before = plain(post);
  assert.deepEqual(chat.draw(post), {
    id: "77", content: "### 🧩 Cat setup\n2 plugins for Moggcord Mobile, 1 with their own settings\nMessageLogger, Oneko", attachments: [], components: BUTTON
  }, "the button stands in for the file and the line that says where to find it");
  assert.deepEqual(plain(post), before);

  // As every config was posted up to 0.6.1: the button replaces the JSON, the words around it stay
  const old = message("my new one\n" + format.formatShare("config", "Old", { v: 1, app: "mobile", on: ["oneko", "gone"], settings: { oneko: { big: true } } }).replace("to use it", "to import it") + "\nhave fun");
  assert.deepEqual(chat.draw(old), { id: "77", content: "my new one\n### 🧩 Old\n1 plugin for Moggcord Mobile\nOneko\nhave fun", attachments: [], components: BUTTON });

  // Someone's own words with a saved config: everything stays, with the button below
  const own = message("try this", [{ filename: "cat.png" }, { filename: "moggcord-config.json", url: FILE, size: 900 }]);
  assert.deepEqual(chat.draw(own), { id: "77", content: "try this", attachments: ["cat.png", "moggcord-config.json"], components: BUTTON });
});

test("other messages, a bot's own buttons, Safe Mode and a chat without buttons are left alone", async () => {
  const chat = await useHost();
  const fromPC = message("```moggcord-config\n{\"v\":1,\"app\":\"pc\",\"on\":[]}\n```");
  const fileFromPC = message("### 🧩 Cat setup\n2 plugins for Moggcord PC\nImageZoom, PinDMs\n" + format.PC_HINT, [{ filename: "moggcord-config.json", url: FILE, size: 900 }]);
  const ownButtons = { ...filePost(), components: [{ type: 1, components: [{ type: 2, label: "Vote" }] }] };
  for (const other of [message("hi"), message("", [{ filename: "config.json" }]), fromPC, fileFromPC, ownButtons]) {
    assert.deepEqual(chat.draw(other), { id: "77", content: other.content, attachments: other.attachments.map(file => file.filename), components: other.components });
  }
  for (const options of [{ safeMode: true }, { drawsButtons: false }]) {
    const plainChat = await useHost(options);
    const drawn = plainChat.draw(filePost());
    assert.deepEqual([drawn.content, drawn.attachments], [format.configPost(posted), ["moggcord-config.json"]], "the file stays where there's no button");
    assert(plainChat.actions.get("community-config").visible(filePost()), "long-pressing works there too");
  }
});

test("the button shows what a config changes, keeps a copy of the setup, then uses the config", async () => {
  const chat = await useHost({ stores: { "moggcord.oneko": { count: 1, words: "mine", ignored: ["1"] } }, enabled: ["moggcord.message-logger", "moggcord.timezones"], files: { [FILE]: JSON.stringify(setup) } });
  const post = filePost();
  chat.draw(post);
  await chat.tap(message("hi", [], { id: "78" }));
  await chat.tap(post, null);
  assert.deepEqual([chat.ui.alerts.length, chat.requests], [0, []], "taps on anything else do nothing");

  await Promise.all([chat.tap(post), chat.tap(post)]);
  assert.deepEqual(chat.requests, ["GET " + FILE]);
  assert.equal(chat.ui.alerts.length, 1, "tapping again while the file loads asks only once");
  const question = textOf(chat.ui.top);
  for (const part of ["Use Cat setup?", "Your current setup is saved first.", "Turns on (1)Oneko", "Changes settings of (1)Oneko", "On now, but not in it (1)Timezones"]) assert(question.includes(part), part + " in " + question);
  assert(!question.includes("suspend"));
  assert.deepEqual(chat.events, ["redraw"], "nothing changes before the user picks how");

  chat.ui.press("Add to my setup");
  await settled();
  assert.deepEqual(plain(chat.events.slice(1)), ["copy before-config", ["saved", { count: 5, words: "mine", ignored: ["1"] }], "switched", "bar"],
    "a copy first, then only the settings that differ, and what the user typed stays");
  assert.deepEqual([...chat.on], ["moggcord.message-logger", "moggcord.timezones", "moggcord.oneko"]);
  assert(textOf(chat.ui.top).startsWith("Config applied"));
  chat.ui.press("Restart Discord");
  assert.equal(chat.events.at(-1), "restart");
});

test("a config can also replace the whole setup, and says how much that turns off", async () => {
  const chat = await useHost({ enabled: ["moggcord.timezones", "moggcord.auto-reply"], files: { [FILE]: JSON.stringify(setup) } });
  await chat.actions.get("community-config").onPress(filePost());
  await settled();
  chat.ui.press("Use only this (turns off 2)");
  await settled();
  assert.deepEqual([...chat.on], ["moggcord.oneko", "moggcord.message-logger"]);

  // Nothing to turn off leaves one plain button; nothing to change at all, none
  const fresh = await useHost({ enabled: [], files: { [FILE]: JSON.stringify(setup) } });
  await fresh.actions.get("community-config").onPress(filePost());
  await settled();
  assert.deepEqual(buttons(fresh.ui.top).map(button => button.props.text), ["Use this config"]);
  const same = await useHost({ enabled: ["moggcord.oneko", "moggcord.message-logger"], stores: { "moggcord.oneko": { count: 5 } }, files: { [FILE]: JSON.stringify(setup) } });
  await same.actions.get("community-config").onPress(filePost());
  await settled();
  assert.deepEqual([same.ui.alerts.length, same.ui.toasts], [0, ["You already use this setup"]]);
});

test("the question warns about plugins Discord can punish and names those this app doesn't have", async () => {
  const ask = async (config, version) => {
    const chat = await useHost({ version, files: { [FILE]: JSON.stringify(config) } });
    await chat.actions.get("community-config").onPress(filePost());
    await settled();
    return chat;
  };
  const risky = { ...setup, on: ["auto-reply", "brand-new"], settings: {} };
  assert.match(textOf((await ask(risky)).ui.top), /Discord can suspend accounts for these \(1\)AutoReply: It sends messages by itself\..*Not in your Moggcord \(1\)brand-new/);
  assert.match(textOf((await ask({ ...risky, moggcord: "0.7.0" })).ui.top), /Only in a newer Moggcord \(1\)brand-new/);
  assert.deepEqual((await ask({ ...setup, on: ["brand-new"] })).ui.toasts, ["This config doesn't turn on any plugins this app has"]);
});

test("without a copy to go back to, nothing is changed", async () => {
  const chat = await useHost({ files: { [FILE]: JSON.stringify(setup) }, snapshot: async () => { throw new Error("Your phone didn't save the settings in time."); } });
  await chat.actions.get("community-config").onPress(filePost());
  await settled();
  chat.ui.press("Use this config");
  await settled();
  assert.deepEqual([chat.events, chat.ui.toasts, [...chat.on]], [["redraw"], ["Your phone didn't save the settings in time."], ["moggcord.message-logger"]]);
});

test("a config's file is only loaded from Discord, with a new link once the old one ran out", async () => {
  const load = async (files, extra) => {
    const chat = await useHost({ files });
    await chat.actions.get("community-config").onPress(filePost(extra));
    await settled();
    return chat;
  };
  const refreshed = FILE + "&new";
  const chat = await load({ [FILE]: 404, [refreshed]: JSON.stringify(setup), refreshed });
  assert.deepEqual(chat.requests, ["GET " + FILE, "post /attachments/refresh-urls", "GET " + refreshed]);
  assert.equal(chat.ui.alerts.length, 1);

  for (const extra of [{ url: "https://evil.example/attachments/1/2/moggcord-config.json" }, { url: "https://cdn.discordapp.com.evil.example/attachments/x" }, { size: 1e9 }]) {
    const refused = await load({}, extra);
    assert.deepEqual([refused.requests, refused.ui.toasts], [[], ["This isn't a Moggcord config"]]);
  }
  const elsewhere = await load({ [FILE]: 404, refreshed: "https://evil.example/x" });
  assert.deepEqual([elsewhere.requests.length, elsewhere.ui.toasts], [2, ["The config couldn't be loaded. Check your connection, then try again."]]);
  const files = {}, offline = await load(files);
  assert.deepEqual(offline.ui.toasts, ["The config couldn't be loaded. Check your connection, then try again."]);
  files[FILE] = JSON.stringify(setup);
  await offline.actions.get("community-config").onPress(filePost());
  await settled();
  assert.equal(offline.ui.alerts.length, 1, "trying again works");
  assert.deepEqual((await load({ [FILE]: "<html>" })).ui.toasts, ["This isn't a Moggcord config"]);
});

test("the settings page shares, saves, copies and imports configs", async () => {
  const chat = await useHost({ enabled: ["moggcord.oneko", "moggcord.timezones"], stores: { "moggcord.oneko": { count: 7, words: "mine" } }, files: { picked: JSON.stringify(setup) } });
  chat.host.shareConfig();
  await settled();
  chat.prompts[0].onSubmit("My cats");
  await settled();
  const [, shared] = chat.events.at(-1);
  assert.deepEqual(plain([shared.title, shared.names, shared.config.settings, shared.changed]), ["My cats", ["Oneko", "Timezones"], { oneko: { count: 7, big: false } }, { oneko: { count: 7 } }]);

  chat.host.keepConfig();
  await settled();
  const [, name, text] = chat.events.at(-1);
  assert.deepEqual([name, JSON.parse(text).settings, chat.ui.toasts.at(-1)], ["moggcord-config.json", { oneko: { count: 7, big: false } }, "Config saved"]);
  chat.pick(1);
  chat.host.keepConfig();
  await settled();
  assert.deepEqual(plain(format.parseConfig(chat.events.at(-1)[1]).payload.settings), { oneko: { count: 7 } });

  chat.host.importConfig();
  await settled();
  assert(textOf(chat.ui.top).startsWith("Use Cat setup?"), "from a file");
  chat.pick(0);
  chat.host.importConfig();
  await settled();
  const paste = chat.prompts.at(-1);
  assert.throws(() => paste.onSubmit("hello"), /isn't a Moggcord config/);
  assert.throws(() => paste.onSubmit('{"format":"moggcord-settings"}'), /This is a backup/);
  paste.onSubmit(format.formatShare("config", "Pasted", setup));
  await settled();
  assert(textOf(chat.ui.top).startsWith("Use Pasted?"));

  const everything = await useHost({ enabled: [] });
  PLUGINS.push(...Array.from({ length: 200 }, (_, index) => ({ id: "moggcord.plugin-number-" + index, name: "Plugin" + index })));
  PLUGINS.slice(4).forEach(({ id }) => everything.on.add(id));
  everything.pick(1);
  everything.host.keepConfig();
  await settled();
  PLUGINS.length = 4;
  assert.match(everything.events.at(-1)[2], /too long for one message/);

  // Nobody thinks up a name for a config they can't post, and there's nothing to share without plugins
  const outside = await useHost({ files: { noChannel: true } });
  outside.host.shareConfig();
  await settled();
  assert.equal(outside.prompts.length, 0);
  const none = await useHost({ enabled: [] });
  none.host.keepConfig();
  await settled();
  assert.deepEqual(none.ui.toasts, ["Turn on some plugins first"]);
});
