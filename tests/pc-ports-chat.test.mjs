import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { nativeModule } from "./native-host.mjs";

// The plugins run in their own context, so what they build has that context's Array and Object
const same = (actual, expected, message) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected, message);

const i18n = {
  t: (text, vars) => vars ? text.replace(/\{(\w+)\}/g, (match, key) => key in vars ? String(vars[key]) : match) : text,
  tx: text => text
};
const jsx = (type, props, key) => ({ type, props, key });
const flush = () => new Promise(resolve => setImmediate(resolve));

/** Timers and a clock that only move when a test moves them */
function clock(start = Date.UTC(2026, 11, 12, 12)) {
  const c = { now: start, timers: [], next: 0 };
  c.setTimeout = (fn, ms = 0) => {
    const id = ++c.next;
    c.timers.push({ id, at: c.now + ms, fn });
    return id;
  };
  c.clearTimeout = id => { c.timers = c.timers.filter(timer => timer.id !== id); };
  c.advance = async ms => {
    const end = c.now + ms;
    for (;;) {
      await flush();
      c.timers.sort((a, b) => a.at - b.at || a.id - b.id);
      if (!c.timers.length || c.timers[0].at > end) break;
      const timer = c.timers.shift();
      c.now = timer.at;
      timer.fn();
    }
    c.now = end;
    await flush();
  };
  c.Date = class extends Date {
    constructor(...args) { super(...(args.length ? args : [c.now])); }
    static now() { return c.now; }
  };
  c.globals = { setTimeout: c.setTimeout, clearTimeout: c.clearTimeout, Date: c.Date };
  return c;
}

/** The onSend transforms a plugin registers, by key */
function sendHooks() {
  const sends = new Map();
  return {
    sends,
    onSend(key, fn, order) { sends.set(key, { fn, order }); return () => sends.delete(key); },
    // Moggcord's own, for the plugins that leave code alone
    outsideCode: (content, fn) => content.split(/(```[\s\S]*?```|`[^`\n]*`)/g).map((part, i) => i % 2 ? part : fn(part)).join("")
  };
}

const base = (modules = {}) => ({
  "@core/i18n": i18n,
  "@lib/api/assets": { findAssetId: name => name },
  "react/jsx-runtime": { jsx, jsxs: jsx },
  "../api": { definePlugin: definition => definition },
  "../shared/compose": { chatButtonSetting: { type: "select", label: "Chat bar button", default: "none", options: [] }, ToggleButton: () => null, splitList: text => text.split(",").map(w => w.trim().toLowerCase()).filter(Boolean) },
  "../shared/text": { pick: items => items[0] },
  "../shared/filters": { ids: text => new Set(text.split(/[\s,]+/).filter(Boolean)) },
  ...modules
});

const load = (dir, modules, globals) =>
  nativeModule(["ts", "tsx"].map(extension => `runtime/src/plugins/${dir}/index.${extension}`).find(path => existsSync(path)), modules, globals);

/** Starts a plugin with its settings' defaults, or the given ones; `stop` runs its cleanups like Moggcord does */
function start(plugin, settings = {}, warnings = []) {
  const store = { ...Object.fromEntries(Object.entries(plugin.settings ?? {}).map(([key, setting]) => [key, setting.default])), ...settings };
  plugin.store = store;
  const cleanups = [];
  plugin.start({ store, cleanup: (...fns) => cleanups.push(...fns.filter(fn => typeof fn === "function")), logger: { warn: (...args) => warnings.push(args) } });
  return { store, warnings, stop: () => cleanups.reverse().forEach(fn => fn()) };
}

const ctx = (extra = {}) => ({ channelId: "c1", editing: false, message: {}, options: {}, ...extra });

test("Abbreviation writes out whole words, or the whole message, as set", async () => {
  const hooks = sendHooks();
  const module = await load("abbreviation", base({ "../hooks": hooks }));
  const plugin = module.default;
  assert.equal(plugin.id, "moggcord.abbreviation");
  assert.equal(plugin.enabledByDefault, undefined, "new on phones, so off until turned on");

  same(module.parseAbbreviations("lol = laughing out loud\nbrb=be right back\n= nothing\nno phrase\neq = a = b"), [
    { abbrev: "lol", phrase: "laughing out loud" },
    { abbrev: "brb", phrase: "be right back" },
    { abbrev: "eq", phrase: "a = b" }
  ]);

  const { store } = start(plugin, { abbreviations: "lol = laughing out loud\nbrb = be right back" });
  const { fn, order } = hooks.sends.get("abbreviation");
  assert.equal(order, 1);
  assert.equal(fn("LOL that was funny, brb", ctx()), "laughing out loud that was funny, be right back");
  assert.equal(fn("`lol` lol\n```\nlol\n```", ctx()), "`lol` laughing out loud\n```\nlol\n```", "code is left alone");
  assert.equal(fn("lol", ctx({ editing: true })), undefined, "edits are left alone, as on PC");

  store.caseSensitive = true;
  assert.equal(fn("LOL lol", ctx()), "LOL laughing out loud");

  store.matchMode = "exact";
  assert.equal(fn("  lol  ", ctx()), "laughing out loud");
  assert.equal(fn("lol ok", ctx()), "lol ok");

  store.abbreviations = "";
  assert.equal(fn("lol", ctx()), undefined);
});

test("ColorText's /color sends the text in a colored code block", async () => {
  const commands = [];
  const module = await load("colorText", base({ "../hooks": { command: def => { commands.push(def); return () => {}; } } }));
  const { stop } = start(module.default);
  const [color] = commands;
  assert.equal(color.name, "color");
  same(color.options.map(o => [o.name, !!o.required, o.choices?.map(c => c.value)]), [
    ["message", true, null],
    ["color", true, ["gray", "red", "green", "yellow", "blue", "pink", "cyan", "white"]],
    ["background", false, ["navy", "orange", "slate", "teal", "gray", "indigo", "silver", "white"]],
    ["style", false, ["bold", "underline"]]
  ]);
  assert.equal(color.run({ message: "hi\nthere", color: "red", background: "navy", style: "bold" }),
    "```ansi\n\u001b[1;31;40mhi\u001b[0m\n\u001b[1;31;40mthere\u001b[0m\n```");
  assert.equal(module.colorize("plain", "nope"), "```ansi\n\u001b[0;37mplain\u001b[0m\n```", "unknown colors are white");
  assert.equal(module.colorize("a```b", "green"), "```ansi\n\u001b[0;32ma`​``b\u001b[0m\n```", "three backticks can't end the block");
  stop();
});

test("Ingtoninator adds ington to a word it can take, leaving links, code and mentions alone", async () => {
  const hooks = sendHooks();
  const buttons = new Map();
  const module = await load("ingtoninator", base({
    "../hooks": hooks,
    "../common": { addChatButton(button) { buttons.set(button.key, button); return () => buttons.delete(button.key); } }
  }));
  same(["WASHINGTON", "SINGINGTO", "KINGT", "SING", "PAIN", "TAXI", "DOG"].map(module.ington), ["", "N", "ON", "TON", "GTON", "NGTON", "INGTON"]);
  same(module.candidates("I like the dog https://example.com/path <@123> <:blob:456> `code` ```js\nfunction\n```").map(c => c.word), ["dog"]);
  assert.equal(module.ingtonize("I like the dog"), "I like the dogington");
  assert.equal(module.ingtonize("HELLO WORLD"), "HELLO WORLDINGTON", "a word in capitals gets capitals");
  assert.equal(module.ingtonize("we sing"), "we sington");
  assert.equal(module.ingtonize("café"), "caféington", "letters outside English count");
  assert.equal(module.ingtonize("I see you"), undefined, "no word can take it");

  const { store, stop } = start(module.default);
  const { fn, order } = hooks.sends.get("ingtoninator");
  assert.equal(order, 18);
  assert.equal(fn("the dog", ctx()), "the dogington");
  assert.equal(fn("the dog", ctx({ editing: true })), undefined);
  assert.equal(buttons.get("ingtoninator").side(), "left");
  store.isEnabled = false;
  assert.equal(fn("the dog", ctx()), undefined);
  stop();
  assert.equal(hooks.sends.size, 0);
  assert.equal(buttons.size, 0);
});

test("ChatGPTWriting fixes the writing and adds a kaomoji and emoji for the tone", async () => {
  const hooks = sendHooks();
  const module = await load("chatGPTWriting", base({ "../hooks": hooks, "../common": { addChatButton: () => () => {} } }));
  same(["I'm so happy today", "why is this broken", "goodnight all", "the bus is late"].map(module.detectTone), ["happy", "confused", "sleepy", "default"]);
  assert.equal(module.autocorrect("i dont know teh answer. its fine"), "I don't know the answer. Its fine.");
  assert.equal(module.autocorrect("we were gonna go"), "We were going to go.", "PC's \"were\" and \"gon na\" aren't carried over");

  const { store } = start(module.default);
  const { fn, order } = hooks.sends.get("chatgpt-writing");
  assert.equal(order, 19);
  assert.equal(fn("i'm so happy", ctx()), undefined, "off until switched on, as on PC");
  Object.assign(store, { isEnabled: true, autocorrect: true, useKaomoji: true, useEmoji: true });
  assert.equal(fn("  i'm so happy  ", ctx()), "I'm so happy. ヽ(´▽`)/ 😊");
  assert.equal(fn("```js\nx\n```", ctx()), undefined, "code is left alone");
  assert.equal(fn("hello", ctx({ editing: true })), undefined);
});

test("SecretGuard stops a message with a secret once, and lets the same one through when it's sent again", async () => {
  const c = clock();
  const hooks = sendHooks();
  const toasts = [], inserted = [];
  const module = await load("secretGuard", base({
    "@lib/ui/toasts": { showToast: (text, icon) => toasts.push([text, icon]) },
    "../hooks": { ...hooks, insertText: (channelId, text) => { inserted.push([channelId, text]); return true; } }
  }), c.globals);
  const all = { cards: true, passwords: true };
  const found = text => module.findSecret(text, all)?.name;
  assert.equal(found(`token M${"T".repeat(25)}.GaBcDe.${"x".repeat(30)}`), "a Discord token");
  assert.equal(found(`https://discord.com/api/webhooks/123456789012345678/${"a".repeat(60)}`), "a webhook link");
  assert.equal(found("-----BEGIN RSA PRIVATE KEY-----"), "a private key");
  assert.equal(found(`ghp_${"A".repeat(36)}`), "a GitHub token");
  assert.equal(found(`key sk-${"a".repeat(40)}`), "an API key");
  assert.equal(found(`AKIAABCDEFGHIJKLMNOP`), "an API key");
  assert.equal(found(`eyJ${"a".repeat(12)}.eyJ${"b".repeat(12)}.${"c".repeat(25)}`), "a login token");
  assert.equal(found("pay with 4111 1111 1111 1111 thanks"), "a card number");
  assert.equal(found("4111 1111 1111 1112"), undefined, "the check digit has to fit");
  assert.equal(found("<@123456789012345678> 1234567890123456789"), undefined, "Discord ids aren't cards");
  assert.equal(found("my password: hunter2"), "a password");
  assert.equal(found("пароль = secret1"), "a password");
  assert.equal(found("passwords are great, my pwd is long"), undefined);
  assert.equal(module.findSecret("4111 1111 1111 1111", { cards: false, passwords: true }), undefined);
  assert.equal(module.findSecret("password: hunter2", { cards: true, passwords: false }), undefined);
  assert.equal(found("hello there"), undefined);

  const { stop } = start(module.default);
  const { fn, order } = hooks.sends.get("secret-guard");
  assert.ok(order < -30, "it runs before the plugins that act on a message");
  const secret = "my password: hunter2";
  assert.equal(fn(secret, ctx()), null);
  same(toasts, [["This message looks like it has a password in it, so it wasn't sent. Send it again to send it anyway.", "ShieldIcon"]]);
  await c.advance(300);
  same(inserted, [["c1", secret]], "the text goes back into the chat box");

  await c.advance(5000);
  assert.equal(fn(secret, ctx()), undefined, "sent again soon after, it goes through");
  assert.equal(fn(secret, ctx()), null, "and the next time it's stopped again");
  assert.equal(fn(secret, ctx({ channelId: "c2" })), null, "in another chat it's stopped too");
  await c.advance(11_000);
  assert.equal(fn(secret, ctx({ channelId: "c2" })), null, "too late to count as sending it again");
  assert.equal(fn("nothing to see", ctx()), undefined);
  assert.equal(fn(secret, ctx({ editing: true })), undefined, "edits are left alone, as on PC");
  stop();
  assert.equal(hooks.sends.size, 0);
});

test("Impersonate shows a message from someone, in a chat and after a delay if asked", async () => {
  const c = clock();
  const commands = [], received = [], dispatched = [], bot = [];
  const users = {
    u1: { id: "u1", username: "alice", globalName: "Alice", avatar: "a1", publicFlags: 64, premiumType: 2, avatarDecorationData: { asset: "deco", skuId: "sku" } }
  };
  const module = await load("impersonate", base({
    "../common": { dispatchSoon: action => dispatched.push(action) },
    "../hooks": {
      command: def => { commands.push(def); return () => commands.splice(commands.indexOf(def), 1); },
      getUser: id => users[id],
      getChannel: id => ({ c1: { id: "c1", guild_id: "g1" }, c2: { id: "c2" } })[id],
      botMessage: (channelId, text) => bot.push([channelId, text]),
      localSnowflake: () => "999",
      receiveLocalMessage: (channelId, message) => received.push([channelId, message])
    },
    "../shared/tools": { rawUser: user => ({ id: user.id, username: user.username, global_name: user.globalName ?? null, discriminator: "0", avatar: user.avatar ?? null, bot: false }) }
  }), c.globals);
  assert.equal(module.default.enabledByDefault, undefined, "new on phones, so off until turned on");
  const { stop } = start(module.default);
  const [impersonate] = commands;
  assert.equal(impersonate.name, "impersonate");
  same(impersonate.options.map(o => [o.name, o.type ?? "string", !!o.required]), [["user", "user", true], ["message", "string", true], ["channel", "channel", false], ["delay", "integer", false]]);

  impersonate.run({ user: "u1", message: "hi" }, { channel: { id: "c1" } });
  await c.advance(499);
  assert.equal(received.length, 0);
  await c.advance(1);
  assert.equal(received.length, 1);
  const [channelId, message] = received[0];
  assert.equal(channelId, "c1");
  same({ ...message, timestamp: undefined }, {
    id: "999", channel_id: "c1", guild_id: "g1", content: "hi", edited_timestamp: null, type: 0, flags: 0, tts: false,
    mention_everyone: false, mentions: [], mention_roles: [], attachments: [], embeds: [], components: [], reactions: [], pinned: false, state: "SENT",
    author: { id: "u1", username: "alice", global_name: "Alice", discriminator: "0", avatar: "a1", bot: false, public_flags: 64, premium_type: 2, avatar_decoration_data: { asset: "deco", sku_id: "sku" } }
  });
  assert.equal(message.timestamp, new Date(c.now).toISOString());
  assert.equal(dispatched.length, 0, "without a delay nobody is seen typing");

  impersonate.run({ user: "u1", message: "later", channel: "c2", delay: 3 }, { channel: { id: "c1" } });
  same(dispatched, [{ type: "TYPING_START", channelId: "c2", userId: "u1" }]);
  await c.advance(2999);
  assert.equal(received.length, 1);
  await c.advance(1);
  assert.equal(received[1][0], "c2");
  assert.equal(received[1][1].content, "later");

  impersonate.run({ user: "nobody", message: "hi" }, { channel: { id: "c1" } });
  same(bot, [["c1", "Couldn't find that user."]]);

  impersonate.run({ user: "u1", message: "never", delay: 999999 }, { channel: { id: "c1" } });
  assert.equal(c.timers[0].at - c.now, 3_600_000, "an hour at most");
  stop();
  assert.equal(c.timers.length, 0, "stopping cancels the messages still to come");
  assert.equal(commands.length, 0);
});

/** Groq's API: answers in order, then "sure"; a status instead of an answer for the requests in `statuses` */
function groqServer(w) {
  w.groq = [];
  w.answers = [];
  w.statuses = [];
  return async (url, init) => {
    w.groq.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    const status = w.statuses.shift() ?? 200;
    const content = status === 200 ? w.answers.shift() ?? "sure" : undefined;
    return { status, ok: status === 200, json: async () => ({ choices: [{ message: { content } }] }), text: async () => "nope" };
  };
}

async function groqModule(c, w) {
  w.toasts = [];
  w.settingListeners = [];
  return nativeModule("runtime/src/plugins/autoCorrect/groq.ts", {
    "@core/i18n": i18n,
    "@lib/api/assets": { findAssetId: name => name },
    "@lib/ui/toasts": { showToast: text => w.toasts.push(text) },
    "../api": { onSettingChange(store, cb) { w.settingListeners.push(cb); return () => w.settingListeners.splice(w.settingListeners.indexOf(cb), 1); } }
  }, { ...c.globals, AbortController, fetch: groqServer(w) });
}

test("Groq requests go to the next model at a rate limit, and give up after the timeout", async () => {
  const c = clock(), w = {};
  const groq = await groqModule(c, w);
  const request = { models: ["small", "large"], messages: [{ role: "user", content: "hi" }], temperature: 0, maxTokens: 10, timeout: 5000 };
  w.answers.push("  hello  ");
  assert.equal(await groq.groqChat("key", request), "hello");
  same(w.groq[0], {
    url: "https://api.groq.com/openai/v1/chat/completions",
    headers: { "Content-Type": "application/json", "Authorization": "Bearer key" },
    body: { model: "small", temperature: 0, max_tokens: 10, messages: [{ role: "user", content: "hi" }] }
  });

  w.statuses.push(429);
  w.answers.push("from large");
  assert.equal(await groq.groqChat("key", request), "from large");
  same(w.groq.slice(-2).map(r => r.body.model), ["small", "large"]);

  w.statuses.push(429, 429);
  await assert.rejects(groq.groqChat("key", request), /Groq rate limit\. Try again in a few moments\./);
  w.statuses.push(401);
  await assert.rejects(groq.groqChat("key", request), /Groq API 401: nope/);
  assert.equal(c.timers.length, 0, "the timeout is cleared once there's an answer");

  const slow = await nativeModule("runtime/src/plugins/autoCorrect/groq.ts", {
    "@core/i18n": i18n, "@lib/api/assets": { findAssetId: name => name }, "@lib/ui/toasts": { showToast() {} }, "../api": { onSettingChange: () => () => {} }
  }, { ...c.globals, AbortController, fetch: (url, init) => new Promise((resolve, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted")))) });
  const pending = assert.rejects(slow.groqChat("key", request), /aborted/);
  await c.advance(5000);
  await pending;
});

test("Groq plugins can't be switched on without a key", async () => {
  const c = clock(), w = {};
  const groq = await groqModule(c, w);
  const store = { apiKey: "", isActive: false };
  const unsubscribe = groq.requireKey(store, "isActive");
  store.isActive = true;
  w.settingListeners.forEach(cb => cb("isActive"));
  await c.advance(0);
  assert.equal(store.isActive, false);
  same(w.toasts, ["Add a Groq API key before using this feature."]);

  store.apiKey = "gsk_key";
  store.isActive = true;
  w.settingListeners.forEach(cb => cb("isActive"));
  await c.advance(0);
  assert.equal(store.isActive, true);
  assert.equal(w.toasts.length, 1);
  unsubscribe();
  assert.equal(w.settingListeners.length, 0);
});

test("AutoCorrect sends Groq's correction when it looks like one, and the message as written otherwise", async () => {
  const c = clock(), w = {};
  const groq = await groqModule(c, w);
  const hooks = sendHooks();
  const buttons = new Map();
  const module = await load("autoCorrect", base({
    "../hooks": hooks,
    "../common": { addChatButton(button) { buttons.set(button.key, button); return () => buttons.delete(button.key); } },
    "./groq": groq
  }));

  assert.match(module.correctionPrompt("es", "low"), /^Eres un corrector ortográfico\. .*Devuelve el texto corregido sin explicación\..* STRICT INSTRUCTION: DO NOT FIX STYLE\./);
  assert.match(module.correctionPrompt("xx", "high"), /^You are a spell-checker\. .* Fix everything and rewrite/);
  assert.equal(module.acceptCorrection("helo wrld", "\"hello world\"", "low"), "hello world");
  assert.equal(module.acceptCorrection("helo wrld", "Correction: hello world", "medium"), "helo wrld");
  assert.equal(module.acceptCorrection("hi there", "hi there, how are you doing today my friend?", "high"), "hi there", "much longer is a reply, not a correction");
  assert.equal(module.acceptCorrection("one two three four", "one two three four five six", "low"), "one two three four", "the soft level keeps the words");
  assert.equal(module.acceptCorrection("one two three four", "one, two, three and four!", "medium"), "one, two, three and four!");

  const plugin = module.default;
  const { store, warnings, stop } = start(plugin);
  const { fn, order } = hooks.sends.get("auto-correct");
  assert.equal(order, 8);
  assert.equal(await fn("helo wrld", ctx()), undefined, "no key: sent as written");
  assert.equal(await fn("helo agan", ctx()), undefined);
  same(w.toasts, ["Add a Groq API key before using this feature."], "the missing key is pointed out once");
  assert.equal(w.groq.length, 0);

  store.apiKey = " gsk_key ";
  w.answers.push("hello world");
  assert.equal(await fn("helo wrld", ctx()), "hello world");
  const [request] = w.groq;
  assert.equal(request.headers.Authorization, "Bearer gsk_key");
  same([request.body.model, request.body.temperature, request.body.max_tokens], ["llama-3.1-8b-instant", 0, 512]);
  same(request.body.messages, [{ role: "system", content: module.correctionPrompt("en", "low") }, { role: "user", content: "helo wrld" }]);

  w.statuses.push(500);
  assert.equal(await fn("helo wrld", ctx()), "helo wrld", "a failed request sends the message as written");
  assert.equal(warnings.length, 1);

  const asked = w.groq.length;
  assert.equal(fn("ok", ctx()), undefined, "too short to correct");
  assert.equal(fn("look at `this`", ctx()), undefined, "code isn't corrected");
  assert.equal(fn("helo wrld", ctx({ editing: true })), undefined);
  store.isActive = false;
  assert.equal(fn("helo wrld", ctx()), undefined);
  assert.equal(w.groq.length, asked);

  store.isActive = true;
  w.answers.push("first", "second");
  same(await Promise.all([fn("frist", ctx()), fn("secnd", ctx())]), ["first", "second"], "corrections keep the order messages were sent in");
  assert.equal(buttons.get("auto-correct").side(), "left");
  stop();
  assert.equal(hooks.sends.size, 0);
  assert.equal(buttons.size, 0);
});

/** Discord as AutoReply and AutoResponder see it: DMs, messages arriving, and what they send */
async function dmWorld() {
  const c = clock();
  const w = {
    c, me: "me", channels: { dm: { id: "dm", type: 1 }, dm2: { id: "dm2", type: 1 }, server: { id: "server", type: 0, guild_id: "g" } },
    subscribers: [], buttons: new Map(), requests: [], dispatched: [], history: {}, times: {}, nonce: 0, ids: 0
  };
  w.common = {
    currentUserId: () => w.me,
    subscribe(type, cb) { const entry = [type, cb]; w.subscribers.push(entry); return () => w.subscribers.splice(w.subscribers.indexOf(entry), 1); },
    addChatButton(button) { w.buttons.set(button.key, button); return () => w.buttons.delete(button.key); },
    dispatchSoon: action => w.dispatched.push(action)
  };
  w.hooks = {
    async api(method, url, body) { w.requests.push({ method, url, body }); return {}; },
    getChannel: id => w.channels[id],
    localSnowflake: () => `nonce${++w.nonce}`,
    snowflakeTime: id => w.times[id] ?? c.now,
    loadedMessages: id => w.history[id] ?? []
  };
  w.guard = await nativeModule("runtime/src/plugins/autoReply/guard.ts", { "../common": w.common, "../hooks": w.hooks }, c.globals);
  w.groqModule = await groqModule(c, w);
  w.emit = (message, optimistic = false) => w.subscribers.filter(([type]) => type === "MESSAGE_CREATE").forEach(([, cb]) => cb({ message, optimistic }));
  /** A message from a friend in a DM */
  w.from = (content, extra = {}) => ({ id: `m${++w.ids}`, channel_id: "dm", type: 0, content, author: { id: "friend", username: "friend" }, ...extra });
  /** A message you wrote yourself, from the chat box */
  w.mine = (content, channelId = "dm") => ({ id: `m${++w.ids}`, channel_id: channelId, type: 0, content, nonce: `typed${w.ids}`, author: { id: "me" } });
  /** What was sent automatically, echoed back like Discord does */
  w.echo = request => w.emit({ id: `m${++w.ids}`, channel_id: request.url.split("/")[2], type: 0, content: request.body.content, nonce: request.body.nonce, author: { id: "me" } });
  w.sent = () => w.requests.filter(r => r.method === "post" && /^\/channels\/\w+\/messages$/.test(r.url));
  return w;
}

const autoReply = w => load("autoReply", base({ "../common": w.common, "./guard": w.guard }));
const autoResponder = w => load("autoResponder", base({ "../common": w.common, "../hooks": w.hooks, "../autoReply/guard": w.guard, "../autoCorrect/groq": w.groqModule }));

test("AutoReply answers a DM after a delay, quoting it", async () => {
  const w = await dmWorld();
  const plugin = (await autoReply(w)).default;
  assert.equal(plugin.enabledByDefault, undefined, "new on phones, so off until turned on");
  const { store, stop } = start(plugin, { active: true, minDelayMs: 1000, maxDelayMs: 1000 });
  const message = w.from("hey");
  w.emit(message);
  await w.c.advance(999);
  assert.equal(w.sent().length, 0, "not before the delay");
  await w.c.advance(1);
  same(w.sent(), [{
    method: "post", url: "/channels/dm/messages",
    body: {
      content: "Hi! I'm currently away, I'll get back to you as soon as possible.", tts: false, flags: 0,
      message_reference: { message_id: message.id, channel_id: "dm" },
      allowed_mentions: { parse: ["users", "roles"], replied_user: false },
      nonce: "nonce1"
    }
  }]);
  await w.c.advance(30_000);
  w.emit(message);
  await w.c.advance(1000);
  assert.equal(w.sent().length, 1, "a message Discord delivers twice is answered once");

  Object.assign(store, { replyWithMention: true, replyAsQuote: false, replyMode: "sequential", messages: "one|two", cooldown: 10 });
  w.emit(w.from("again", { channel_id: "dm2", author: { id: "pal" } }));
  w.emit(w.from("and again", { channel_id: "dm2", author: { id: "pal" } }));
  await w.c.advance(1000);
  same(w.sent().slice(1).map(r => r.body), [{ content: "<@pal> one", tts: false, flags: 0, nonce: "nonce2" }], "one reply for messages that came together");
  await w.c.advance(10_000);
  w.emit(w.from("still there?", { channel_id: "dm2", author: { id: "pal" } }));
  await w.c.advance(1000);
  assert.equal(w.sent()[2].body.content, "<@pal> two");

  assert.equal(w.buttons.get("auto-reply").side(), "none");
  w.emit(w.from("bye", { channel_id: "dm2", author: { id: "other" } }));
  stop();
  await w.c.advance(5000);
  assert.equal(w.sent().length, 3, "a reply still to come is dropped when the plugin stops");
  assert.equal(w.subscribers.length, 0);
});

test("AutoReply only answers people in DMs, once per cooldown, and not in a loop", async () => {
  const w = await dmWorld();
  const { store } = start((await autoReply(w)).default, { active: true, minDelayMs: 0, maxDelayMs: 0, cooldown: 30 });
  const replies = () => w.sent().length;
  const answer = async message => {
    w.emit(message);
    await w.c.advance(0);
  };

  await answer(w.from("from a bot", { author: { id: "bot", bot: true } }));
  await answer(w.from("from a webhook", { webhook_id: "hook" }));
  await answer(w.from("from Discord", { author: { id: "system", system: true } }));
  await answer(w.from("a server", { channel_id: "server" }));
  await answer(w.from("a call", { type: 3 }));
  await answer(w.mine("from me"));
  await answer(w.from("a reply to you", { message_reference: { message_id: "m0" } }));
  await answer(w.from(""));
  const old = w.from("from before you came online");
  w.times[old.id] = w.c.now - 10 * 60_000;
  await answer(old);
  assert.equal(replies(), 0);

  await answer(w.from("hi"));
  assert.equal(replies(), 1);
  w.echo(w.sent()[0]);
  await answer(w.from("hello?"));
  assert.equal(replies(), 1, "the cooldown is per person");
  await w.c.advance(30_000);
  await answer(w.from("anyone?"));
  assert.equal(replies(), 2);
  w.echo(w.sent()[1]);
  await w.c.advance(30_000);
  await answer(w.from("??"));
  w.echo(w.sent()[2]);
  assert.equal(replies(), 3);
  await w.c.advance(30_000);
  await answer(w.from("another auto-replier?"));
  assert.equal(replies(), 3, "three automatic replies in a row are the most a chat gets");

  w.emit(w.mine("sorry, back now"));
  await w.c.advance(30_000);
  await answer(w.from("welcome back"));
  assert.equal(replies(), 4, "writing yourself starts the count again");

  store.replyToUsers = "someone-else";
  await w.c.advance(30_000);
  await answer(w.from("filtered"));
  store.replyToUsers = "";
  store.replyToChannels = "dm2";
  await answer(w.from("filtered too"));
  store.replyToChannels = "";
  store.active = false;
  await answer(w.from("switched off"));
  assert.equal(replies(), 4);
});

test("AutoResponder answers DMs with Groq in your style, waiting out the cooldown", async () => {
  const w = await dmWorld();
  const module = await autoResponder(w);
  const { store, stop } = start(module.default, {
    apiKey: "gsk_key", isActive: true, delayMin: 1, delayMax: 1, cooldown: 10,
    personalInfo: "Sam, 20", writingStyle: "no caps", customInstructions: "never say no", blacklistedWords: "secret, Paris"
  });
  w.history.dm = [{ author: { id: "me" }, content: "yo" }, { author: { id: "friend" }, content: "" }, { author: { id: "friend" }, content: "how are you" }];
  w.answers.push("good hbu");
  const first = w.from("how are you");
  w.emit(first);
  await w.c.advance(0);
  assert.equal(w.groq.length, 1);
  const { body } = w.groq[0];
  same([body.model, body.temperature, body.max_tokens, body.messages[0]], ["llama-3.3-70b-versatile", 0.7, 500, { role: "system", content: "You are a fully customizable AutoResponder for Discord." }]);
  const prompt = body.messages[1].content;
  assert.equal(prompt, module.prompt(store, "ME: yo\nFRIEND: how are you", "how are you"));
  for (const part of ["MY PERSONAL INFO:\nSam, 20", "MY WRITING STYLE:\nno caps", "MY INSTRUCTIONS:\nnever say no", "BLACKLIST:\nsecret, Paris", "LATEST MESSAGE: \"how are you\""]) assert.ok(prompt.includes(part), part);
  same(w.dispatched, [{ type: "TYPING_START_LOCAL", channelId: "dm" }], "seen typing before the reply");
  assert.equal(w.sent().length, 0);
  await w.c.advance(1000);
  same(w.sent().map(r => r.body), [{ content: "good hbu", nonce: "nonce1" }]);
  w.echo(w.sent()[0]);
  w.emit(first);

  w.answers.push("nice");
  w.emit(w.from("same"));
  w.emit(w.from("what are you up to"));
  await w.c.advance(9999);
  assert.equal(w.groq.length, 1, "nothing until the cooldown is over");
  await w.c.advance(1);
  assert.ok(w.groq[1].body.messages[1].content.includes("LATEST MESSAGE: \"same\nwhat are you up to\""), "what came meanwhile is answered together");
  w.answers.push("long ".repeat(25).trim());
  w.emit(w.from("cool"));
  await w.c.advance(1000);
  assert.equal(w.sent().length, 2);
  await w.c.advance(10_000);
  assert.equal(w.groq.length, 3, "a message that came while a reply was being written gets its own");
  await w.c.advance(2999);
  assert.equal(w.sent().length, 2, "a long reply takes two seconds longer");
  await w.c.advance(1);
  assert.equal(w.sent().length, 3);

  stop();
  assert.equal(w.subscribers.length, 0);
});

test("AutoResponder skips ignored people, forbidden words and chats you answer yourself", async () => {
  const w = await dmWorld();
  const { store } = start((await autoResponder(w)).default, { apiKey: "gsk_key", isActive: true, delayMin: 1, delayMax: 1, blacklistedUsers: "pest, other", blacklistedWords: "paris" });
  w.emit(w.from("hi", { author: { id: "pest" } }));
  w.emit(w.from("beep", { author: { id: "bot", bot: true } }));
  w.emit(w.mine("talking to myself"));
  await w.c.advance(0);
  assert.equal(w.groq.length, 0);

  w.answers.push("I'm in Paris right now");
  w.emit(w.from("where are you?"));
  await w.c.advance(5000);
  assert.equal(w.groq.length, 1);
  assert.equal(w.sent().length, 0, "a reply with a blacklisted word isn't sent");

  w.emit(w.from("hello?"));
  await w.c.advance(0);
  assert.equal(w.groq.length, 2);
  w.emit(w.mine("hey, it's really me"));
  await w.c.advance(5000);
  assert.equal(w.sent().length, 0, "the reply that was coming is dropped once you answer yourself");

  store.isActive = false;
  w.emit(w.from("off now"));
  await w.c.advance(5000);
  assert.equal(w.groq.length, 2);

  store.apiKey = "";
  store.isActive = true;
  w.emit(w.from("no key"));
  w.emit(w.from("still no key", { channel_id: "dm2" }));
  await w.c.advance(5000);
  assert.equal(w.groq.length, 2);
  same(w.toasts, ["Add a Groq API key before using this feature."], "the missing key is pointed out once");
});

test("AutoResponder stops after ten replies in a row, and two auto-repliers can't loop", async () => {
  const w = await dmWorld();
  start((await autoResponder(w)).default, { apiKey: "gsk_key", isActive: true, delayMin: 0, delayMax: 0, cooldown: 10 });
  start((await autoReply(w)).default, { active: true, minDelayMs: 0, maxDelayMs: 0, cooldown: 10, replyAsQuote: false });
  // Another auto-replier on the friend's side answers everything that's sent
  for (let round = 0; round < 30; round++) {
    w.emit(w.from(`ping ${round}`));
    await w.c.advance(10_000);
    w.sent().slice(-2).filter(r => !r.echoed).forEach(r => { r.echoed = true; w.echo(r); });
  }
  const byResponder = w.sent().filter(r => r.body.content === "sure").length;
  const byReply = w.sent().filter(r => r.body.content !== "sure").length;
  assert.equal(byResponder, 10);
  assert.equal(byReply, 3, "each plugin's automatic messages don't count as yours for the other");
});
