import test from "node:test";
import assert from "node:assert/strict";
import { nativeModule } from "./native-host.mjs";

const PLUGINS = "runtime/src/plugins";
// Values made inside a plugin come from another realm; compare their data
const same = (actual, expected, message) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected, message);
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve)); };

const i18n = { t: (text, values) => text.replace(/\{(\w+)\}/g, (match, key) => values && key in values ? String(values[key]) : match), tx: text => text };
const api = { definePlugin: definition => definition };
const assets = { findAssetId: name => name };

/** Bunny's patcher, closely enough: after replaces the result unless the callback returns undefined, before the arguments */
function patcher() {
  const wrap = (target, key, make) => {
    const original = target[key];
    target[key] = make(original);
    return () => { target[key] = original; };
  };
  return {
    after: (key, target, callback) => wrap(target, key, original => function (...args) {
      const result = original.apply(this, args);
      const changed = callback.call(this, args, result);
      return changed === undefined ? result : changed;
    }),
    before: (key, target, callback) => wrap(target, key, original => function (...args) {
      const changed = callback.call(this, args);
      return original.apply(this, Array.isArray(changed) ? changed : args);
    })
  };
}

/** Flux subscriptions by action type */
function flux() {
  const listeners = new Map();
  return {
    listeners,
    subscribe(type, cb) {
      listeners.set(type, [...listeners.get(type) ?? [], cb]);
      return () => listeners.set(type, listeners.get(type).filter(fn => fn !== cb));
    },
    dispatch(action) { for (const cb of listeners.get(action.type) ?? []) cb(action); }
  };
}

/** A message action registry, as hooks' addMessageAction keeps it */
function messageActions() {
  const actions = new Map();
  return { actions, addMessageAction: action => { actions.set(action.key, action); return () => actions.delete(action.key); } };
}

/** Loads a plugin's file and starts it, keeping what it registers until it stops */
async function startPlugin(file, modules, settings = {}, globals = {}) {
  const module = await nativeModule(`${PLUGINS}/${file}`, modules, globals);
  const plugin = module.default;
  const store = { ...Object.fromEntries(Object.entries(plugin.settings ?? {}).map(([key, setting]) => [key, setting.default])), ...settings };
  const cleanups = [];
  const logged = [];
  await plugin.start({
    store,
    cleanup: (...fns) => cleanups.push(...fns.filter(fn => typeof fn === "function")),
    logger: { warn: (...a) => logged.push(a), error: (...a) => logged.push(a), log() {} }
  });
  return { module, plugin, store, logged, stop: () => { for (const fn of cleanups.splice(0).reverse()) fn(); } };
}

test("ShowMessageEmbeds asks the unfurler for a link's embed from the long-press sheet, and can take one away", async () => {
  const toasts = [], dispatched = [], requests = [], picks = [];
  const incoming = new Map();
  const m = messageActions();
  const raw = {
    id: "m1", channel_id: "c1",
    content: "look https://example.com/a and https://youtu.be/dQw4w9WgXcQ?t=1m30s",
    embeds: [{ type: "video", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&start=90", title: "Video" }]
  };
  let unfurled = { embeds: [{ type: "link", url: "https://example.com/a", title: "Example" }] };
  const { module, plugin, stop } = await startPlugin("showMessageEmbeds/index.ts", {
    "@core/i18n": i18n,
    "@lib/api/assets": assets,
    "@lib/ui/toasts": { showToast: (text, icon) => toasts.push([text, icon]) },
    "@metro": { findByProps: (...props) => props.includes("Endpoints") ? { Endpoints: { UNFURL_EMBED_URLS: "/unfurler/embed-urls" }, Permissions: {} } : undefined },
    "../api": api,
    "../common": { dispatchSoon: action => dispatched.push(action) },
    "../hooks": {
      addMessageAction: m.addMessageAction,
      async api(method, url, body) {
        requests.push([method, url, body]);
        if (method === "post") {
          if (unfurled instanceof Error) throw unfurled;
          return unfurled;
        }
        return [JSON.parse(JSON.stringify(raw))];
      },
      onIncomingMessage(key, fn) { incoming.set(key, fn); return () => incoming.delete(key); }
    },
    "../shared/actions": { pickOne: (title, items, label, then) => { picks.push([title, items.map(label)]); then(items[0]); } }
  });
  assert.equal(plugin.id, "moggcord.show-message-embeds");
  assert.equal(plugin.name, "ShowMessageEmbeds");
  assert.equal(plugin.description, "Adds a context menu option to show embeds for links that don't have one");

  // PC's special cases, without React Native's missing URL parts
  assert.equal(module.normaliseUrl("https://youtu.be/dQw4w9WgXcQ?t=1m30s"), "https://www.youtube.com/watch?v=dQw4w9WgXcQ&start=90");
  assert.equal(module.normaliseUrl("https://www.youtube.com/shorts/dQw4w9WgXcQ"), "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  assert.equal(module.normaliseUrl("https://x.com/user/status/1"), "https://twitter.com/user/status/1");
  assert.equal(module.normaliseUrl("https://www.tiktok.com/@a/video/1?lang=en"), "https://www.tiktok.com/@a/video/1?lang=en&enable_tiktok_webview=true");
  assert.equal(module.normaliseUrl("https://example.com/a"), "https://example.com/a");

  // The store's record: the YouTube link has its embed, the other link has none
  const record = { ...raw, embeds: [{ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&start=90", rawTitle: "Video" }], attachments: [] };
  const show = m.actions.get("show-message-embeds-show");
  const remove = m.actions.get("show-message-embeds-remove");
  same(module.missingUrls(record), ["https://example.com/a"]);
  same(module.removableUrls(record), ["https://www.youtube.com/watch?v=dQw4w9WgXcQ&start=90"], "the short link is the one written");
  assert.equal(show.label(), "Show Embed");
  assert.equal(remove.label(), "Remove Embed");
  assert.equal(show.visible(record), true);
  assert.equal(show.visible({ content: "no links", embeds: [] }), false);
  assert.equal(remove.visible({ content: "https://a.example", embeds: [{ url: "https://other.example" }] }), false, "only embeds of written links");

  show.onPress(record);
  await settle();
  same(requests[0], ["post", "/unfurler/embed-urls", { urls: ["https://example.com/a"] }]);
  same(requests[1], ["get", "/channels/c1/messages?limit=1&around=m1", null]);
  same(dispatched.pop(), {
    type: "MESSAGE_UPDATE",
    message: { id: "m1", channel_id: "c1", embeds: [{ type: "link", url: "https://example.com/a", title: "Example" }, raw.embeds[0]] }
  }, "the server's embeds and the new one, in the order the links are written");

  // Loaded again, the message keeps it
  same(incoming.get("show-message-embeds")(JSON.parse(JSON.stringify(raw))).embeds.map(e => e.url), ["https://example.com/a", raw.embeds[0].url]);
  assert.equal(incoming.get("show-message-embeds")({ id: "other", embeds: [] }), undefined, "other messages stay as they are");

  remove.onPress({ ...record, embeds: [...record.embeds, { url: "https://example.com/a" }] });
  await settle();
  same(picks.at(-1), ["Remove Embed", ["https://www.youtube.com/watch?v=dQw4w9WgXcQ&start=90", "https://example.com/a"]], "a choice when there are several");
  same(dispatched.pop().message.embeds.map(e => e.url), ["https://example.com/a"], "the first one picked is taken away");
  same(incoming.get("show-message-embeds")(JSON.parse(JSON.stringify(raw))).embeds.map(e => e.url), ["https://example.com/a"]);

  // What PC says when there's nothing to show
  unfurled = { embeds: [] };
  show.onPress({ ...record, id: "m2" });
  await settle();
  same(toasts.pop(), ["No embeds found", "CircleXIcon-primary"]);
  unfurled = new Error("offline");
  show.onPress({ ...record, id: "m3" });
  await settle();
  same(toasts.pop(), ["Failed to get embed", "CircleXIcon-primary"]);
  assert.equal(dispatched.length, 0, "nothing changes when it fails");

  stop();
  assert.equal(m.actions.size, 0);
  assert.equal(incoming.size, 0);
});

test("ReactionTimestamps remembers when reactions arrive and lists them from the long-press sheet", async () => {
  const f = flux();
  const m = messageActions();
  const shown = [];
  const users = { u1: { username: "ann", globalName: "Ann" }, u2: { username: "bob" } };
  const { module, plugin, stop } = await startPlugin("reactionTimestamps/index.ts", {
    "@core/i18n": i18n,
    "@lib/utils/formatDate": { __esModule: true, default: (date, options) => `${new Date(date).toISOString()}|${options.dateStyle}/${options.timeStyle}` },
    "../api": api,
    "../common": { subscribe: f.subscribe },
    "../hooks": { addMessageAction: m.addMessageAction, displayName: u => u.globalName ?? u.username, getUser: id => users[id] },
    "../ui/dialogs": { showText: (title, text) => shown.push([title, text]) }
  });
  assert.equal(plugin.id, "moggcord.reaction-timestamps");
  assert.equal(plugin.description, "Shows each reaction time in the reaction popout.");

  // The list itself, with times given
  const list = module.createTimestamps(3);
  const at = Date.UTC(2026, 11, 12, 12);
  list.add({ channelId: "c", messageId: "m", userId: "u1", emoji: { name: "👍" } }, at + 2000);
  list.add({ channelId: "c", messageId: "m", userId: "u2", emoji: { name: "pog", id: "9" } }, at);
  list.add({ channelId: "c", messageId: "m", userId: "u2", emoji: { name: "👍" }, optimistic: true }, at);
  assert.equal(list.size, 2, "optimistic reactions aren't counted, as on PC");
  const message = { id: "m", channel_id: "c", reactions: [{ emoji: { name: "👍" } }, { emoji: { name: "pog", id: "9" } }] };
  same(list.of(message).map(r => r.userId), ["u2", "u1"], "oldest first");
  assert.equal(module.describe(list.of(message)),
    `:pog: bob (@bob) at ${new Date(at).toISOString()}|medium/medium\n👍 Ann (@ann) at ${new Date(at + 2000).toISOString()}|medium/medium`);
  same(list.of({ ...message, reactions: [{ emoji: { name: "👍" } }] }).map(r => r.userId), ["u1"], "only reactions the message still has");
  list.add({ channelId: "c", messageId: "n", userId: "u1", emoji: { name: "a" } }, at);
  list.add({ channelId: "c", messageId: "n", userId: "u2", emoji: { name: "b" } }, at);
  assert.equal(list.size, 3, "the oldest are forgotten past the limit");
  same(list.of(message).map(r => r.userId), ["u2"], "the first one seen went");
  list.remove({ channelId: "c", messageId: "m", userId: "u2", emoji: { name: "pog", id: "9" } });
  same(list.of(message), []);
  assert.equal(list.size, 2);

  // From Discord's actions
  const action = m.actions.get("reaction-timestamps");
  assert.equal(action.label(), "Reaction Times");
  assert.equal(action.visible(message), false);
  f.dispatch({ type: "MESSAGE_REACTION_ADD", channelId: "c", messageId: "m", userId: "u1", emoji: { name: "👍" } });
  f.dispatch({ type: "MESSAGE_REACTION_ADD", channelId: "c", messageId: "m", userId: "u2", emoji: { name: "👍" }, optimistic: true });
  assert.equal(action.visible(message), true);
  action.onPress(message);
  assert.equal(shown.length, 1);
  assert.equal(shown[0][0], "Reaction Times");
  assert.match(shown[0][1], /^👍 Ann \(@ann\) at \d{4}-\d\d-\d\dT[\d:.]+Z\|medium\/medium$/);
  f.dispatch({ type: "MESSAGE_REACTION_REMOVE", channelId: "c", messageId: "m", userId: "u1", emoji: { name: "👍" } });
  assert.equal(action.visible(message), false);

  stop();
  assert.equal(m.actions.size, 0);
  assert.equal(f.listeners.get("MESSAGE_REACTION_ADD").length, 0);
});

/** An EmojiStore whose search answers with what the test gives it */
function emojiStore(results, extra = {}) {
  return {
    lastOptions: undefined,
    searchWithoutFetchingLatest(options) {
      this.lastOptions = options;
      return JSON.parse(JSON.stringify(results));
    },
    ...extra
  };
}

const unicode = name => ({ type: 0, name, surrogates: { smile: "😄", wave: "👋", sob: "😭" }[name] ?? name });
const custom = (id, name, guildId) => ({ type: 1, id, name, guildId });

test("NoServerEmojis leaves server emojis out of Discord's emoji search", async () => {
  const store = emojiStore({ unlocked: [unicode("smile"), custom("1", "pog", "A"), custom("2", "kek", "B")], locked: [custom("3", "nitro", "C"), unicode("sob")] });
  const original = store.searchWithoutFetchingLatest;
  const { plugin, store: settings, stop } = await startPlugin("noServerEmojis/index.ts", {
    "@core/i18n": i18n,
    "@lib/api/patcher": patcher(),
    "../api": api,
    "../common": { getStore: name => name === "EmojiStore" ? store : undefined }
  });
  assert.equal(plugin.id, "moggcord.no-server-emojis");
  same(Object.keys(plugin.settings), ["shownEmojis"], "PC's setting");
  same(plugin.settings.shownEmojis.options.map(o => o.value), ["onlyUnicode", "currentServer", "all"]);

  const channel = { guild_id: "A", getGuildId: () => "A" };
  const search = () => store.searchWithoutFetchingLatest({ channel, query: "p", intention: 3 });
  const names = results => ({ unlocked: results.unlocked.map(e => e.name), locked: results.locked.map(e => e.name) });
  same(names(search()), { unlocked: ["smile"], locked: ["sob"] }, "only Unicode emojis, the default");
  settings.shownEmojis = "currentServer";
  same(names(search()), { unlocked: ["smile", "pog"], locked: ["sob"] }, "and this server's");
  same(names(store.searchWithoutFetchingLatest({ channel: null, query: "p" })), { unlocked: ["smile"], locked: ["sob"] }, "in a DM there's no server");
  settings.shownEmojis = "all";
  same(names(search()), { unlocked: ["smile", "pog", "kek"], locked: ["nitro", "sob"] }, "Discord's own");

  stop();
  assert.equal(store.searchWithoutFetchingLatest, original);
});

test("NoServerEmojis and FavoriteEmojiFirst turn themselves off when Discord's emoji search isn't there", async () => {
  for (const file of ["noServerEmojis/index.ts", "favoriteEmojiFirst/index.ts"]) {
    await assert.rejects(startPlugin(file, {
      "@core/i18n": i18n, "@lib/api/assets": assets, "@lib/api/patcher": patcher(), "@lib/ui/toasts": { showToast() {} }, "../api": api,
      "../common": { getStore: () => undefined },
      "../hooks": { addMessageAction() {}, onSend() {}, outsideCode: (c, fn) => fn(c) },
      "../shared/actions": { pickOne() {} }, "../ui/dialogs": { prompt() {} }
    }), /emoji search wasn't found/, file);
  }
});

test("FavoriteEmojiFirst puts favorites and aliases first in the emoji search, and sends aliases as their emoji", async () => {
  const m = messageActions();
  const sends = new Map();
  const toasts = [];
  let prompted;
  const store = emojiStore(
    { unlocked: [unicode("smile"), custom("1", "pog", "A"), custom("2", "poggers", "A"), unicode("wave")], locked: [] },
    {
      getCustomEmojiById: id => ({ "7": custom("7", "partyblob", "B") })[id],
      getDisambiguatedEmojiContext(guildId) {
        this.contextGuild = guildId;
        return { isFavoriteEmojiWithoutFetchingLatest: emoji => emoji.id === "2" };
      }
    }
  );
  const original = store.searchWithoutFetchingLatest;
  const { module, plugin, store: settings, stop } = await startPlugin("favoriteEmojiFirst/index.ts", {
    "@core/i18n": i18n,
    "@lib/api/assets": assets,
    "@lib/api/patcher": patcher(),
    "@lib/ui/toasts": { showToast: (text, icon) => toasts.push([text, icon]) },
    "../api": api,
    "../common": { getStore: name => name === "EmojiStore" ? store : undefined },
    "../hooks": {
      addMessageAction: m.addMessageAction,
      onSend(key, fn) { sends.set(key, fn); return () => sends.delete(key); },
      outsideCode: (content, fn) => content.split(/(```[\s\S]*?```|`[^`\n]*`)/g).map((part, i) => i % 2 ? part : fn(part)).join("")
    },
    "../shared/actions": { pickOne: (title, items, label, then) => then(items.at(-1)) },
    "../ui/dialogs": { prompt: options => { prompted = options; } }
  });
  assert.equal(plugin.id, "moggcord.favorite-emoji-first");
  assert.equal(plugin.description, "Puts your favorite emoji first in the emoji autocomplete and also has emoji alias.");

  // The aliases setting, one per line; lines that aren't an alias are left out
  same(module.parseAliases("wave = 👋\n:Party: = <a:partyblob:7>\nnot an alias\nx = 👋\nbad = text"), {
    wave: { kind: "unicode", name: "👋", surrogates: "👋" },
    party: { kind: "custom", id: "7", name: "partyblob", animated: true }
  });
  assert.equal(module.aliasError(""), "Alias is required.");
  assert.equal(module.aliasError("no spaces"), "Alias must be 2-32 characters and only use lowercase letters, numbers, or underscores.");
  assert.equal(module.aliasError(":Good_1:"), null, "colons and capitals are taken off");
  same(module.emojisIn("hi <:pog:1> 👋🏽 and 👨‍👩‍👧 <a:partyblob:7> 👋🏽").map(e => e.kind === "custom" ? e.id : e.surrogates), ["1", "7", "👋🏽", "👨‍👩‍👧"], "skin tones and families are one emoji");

  const names = () => store.searchWithoutFetchingLatest({ channel: { guild_id: "A" }, query: "po", count: 10 }).unlocked.map(e => e.name);
  same(names(), ["poggers", "smile", "pog", "wave"], "a favorite first");
  assert.equal(store.contextGuild, "A", "favorites of the channel's server");

  settings.aliases = "po = <:pog:1>\npoop = <:partyblob:7>";
  same(names(), ["pog", "poggers", "partyblob", "smile", "wave"], "the alias typed in full, the favorite, then an alias that starts with it, found even when the search didn't");
  same(store.searchWithoutFetchingLatest({ channel: null, query: "", count: 10 }).unlocked.map(e => e.name), ["smile", "pog", "poggers", "wave"], "nothing typed, nothing moved");

  const transform = sends.get("favorite-emoji-first");
  settings.aliases = "wave = 👋\nparty = <a:partyblob:7>";
  assert.equal(transform("hi :wave: :PARTY: :nope: `:wave:`", { editing: false }), "hi 👋 <a:partyblob:7> :nope: `:wave:`", "not in code");
  assert.equal(transform(":wave:", { editing: true }), undefined, "edits stay as written, as on PC");

  // Setting an alias from a message
  const action = m.actions.get("favorite-emoji-first-alias");
  assert.equal(action.visible({ content: "no emoji here" }), false);
  assert.equal(action.label({ content: "<a:partyblob:7>" }), "Edit alias");
  assert.equal(action.label({ content: "<:pog:1>" }), "Set alias");
  action.onPress({ content: "look <:pog:1>" });
  assert.equal(prompted.title, "Set alias");
  assert.equal(prompted.initial, "");
  assert.throws(() => prompted.onSubmit("x"), /Alias must be 2-32 characters/);
  assert.throws(() => prompted.onSubmit("wave"), /Duplicate alias/);
  prompted.onSubmit(":PogChamp:");
  assert.equal(settings.aliases, "wave = 👋\nparty = <a:partyblob:7>\npogchamp = <:pog:1>");
  same(toasts.pop(), ["Alias set for :pog:.", "CheckmarkLargeIcon"]);
  action.onPress({ content: "<:pog:1>" });
  assert.equal(prompted.initial, "pogchamp", "an emoji's alias is changed, not added to");
  prompted.onSubmit("pc");
  assert.equal(settings.aliases, "wave = 👋\nparty = <a:partyblob:7>\npc = <:pog:1>");

  stop();
  assert.equal(store.searchWithoutFetchingLatest, original);
  assert.equal(sends.size, 0);
  assert.equal(m.actions.size, 0);
});

test("CleanChannelName shows channel names without emoji and decoration, and the original while the channel is edited", async () => {
  const f = flux();
  let changes = 0;
  const records = {
    1: { id: "1", type: 0, name: "🎮│gaming-chat" },
    2: { id: "2", type: 2, name: "🔊 General Voice" },
    3: { id: "3", type: 0, name: "ᴄʜᴀᴛ-ʀᴏᴏᴍ" }
  };
  const channels = { getChannel: id => records[id], emitChange: () => changes++ };
  const original = channels.getChannel;
  const sent = [];
  const http = { patch: request => { sent.push(request); return Promise.resolve({ body: {} }); } };
  const { module, plugin, stop } = await startPlugin("cleanChannelName/index.ts", {
    "@core/i18n": i18n,
    "@lib/api/patcher": patcher(),
    "../api": api,
    "../common": { getStore: name => name === "ChannelStore" ? channels : undefined, subscribe: f.subscribe },
    "../hooks": { HTTP: () => http }
  });
  assert.equal(plugin.id, "moggcord.clean-channel-name");
  assert.equal(plugin.description, "Remove emoji and decoration from channel names. Reverts to the original while you're editing the channel.");
  assert.equal(changes, 1, "Discord draws the channels again");

  // PC's results
  for (const [name, type, expected] of [
    ["🎮│gaming-chat", 0, "gaming-chat"], ["ᴄʜᴀᴛ-ʀᴏᴏᴍ", 0, "chat-room"], ["꒰💬꒱・general", 0, "general"], ["🔊 General Voice", 2, " General Voice"],
    ["📁 ┃ INFO", 4, "   INFO"], ["𝐛𝐨𝐥𝐝-𝐭𝐞𝐱𝐭", 0, "bold-text"], ["💬", 0, "💬"], ["café-français", 0, "café-français"], ["rules・📜", 0, "rules"]
  ]) assert.equal(module.computeClean(name, type), expected, name);

  assert.equal(channels.getChannel("1").name, "gaming-chat");
  assert.equal(channels.getChannel("3").name, "chat-room");
  assert.equal(channels.getChannel("9"), undefined);

  f.dispatch({ type: "CHANNEL_SETTINGS_INIT", channelId: "1" });
  assert.equal(channels.getChannel("1").name, "🎮│gaming-chat", "the original while it's edited");
  assert.equal(channels.getChannel("3").name, "chat-room");
  http.patch({ url: "/channels/1", body: { name: "gaming-chat" } });
  assert.equal(sent.pop().body.name, "gaming-chat", "a name typed in the channel's settings is sent as typed");
  f.dispatch({ type: "CHANNEL_SETTINGS_CLOSE" });
  assert.equal(channels.getChannel("1").name, "gaming-chat");

  // Settings that opened without telling would save the cleaned name: the original goes instead
  http.patch({ url: "/channels/1", body: { name: "gaming-chat", topic: "x" } });
  same(sent.pop().body, { name: "🎮│gaming-chat", topic: "x" });
  http.patch({ url: "/channels/1", body: { name: "new-name" } });
  assert.equal(sent.pop().body.name, "new-name", "a real new name goes through");
  http.patch({ url: "/guilds/1", body: { name: "gaming-chat" } });
  assert.equal(sent.pop().body.name, "gaming-chat", "only channels");

  // Discord renaming the record keeps it cleaned
  records[1].name = "📢│news";
  assert.equal(channels.getChannel("1").name, "news");

  stop();
  assert.equal(channels.getChannel, original);
  assert.equal(records[1].name, "📢│news", "the original names are back");
  assert.equal(Object.getOwnPropertyDescriptor(records[3], "name").value, "ᴄʜᴀᴛ-ʀᴏᴏᴍ", "as plain values");
  assert.equal(Object.getOwnPropertySymbols(records[3]).length, 0);
  same(f.listeners.get("CHANNEL_SETTINGS_INIT"), []);
  http.patch({ url: "/channels/1", body: { name: "news" } });
  assert.equal(sent.pop().body.name, "news", "the guard is gone");
});

test("TriviaAI asks an OpenAI-compatible API about a message when asked, and answers as the mode says", async () => {
  const m = messageActions();
  const toasts = [], sentMessages = [], botMessages = [], inserted = [], fetches = [];
  let chatOpen = true;
  let reply = { status: 200, body: { choices: [{ message: { content: "Paris" } }] } };
  const loaded = [
    { id: "0", channel_id: "c", author: { id: "x", username: "old" }, content: "too far back", embeds: [], attachments: [] },
    { id: "1", channel_id: "c", author: { id: "me", username: "me" }, content: "my guess: Lyon", embeds: [], attachments: [] },
    { id: "2", channel_id: "c", author: { id: "bot", username: "TriviaBot" }, content: "", attachments: [{ content_type: "image/png", url: "https://cdn/a.png", proxy_url: "https://media/a.png" }],
      embeds: [{ rawTitle: "Question 3", rawDescription: "Capital of France?", fields: [{ rawName: "Points", rawValue: "10" }], footer: { text: "30s left" }, thumbnail: { proxyURL: "https://media/t.png" } }] }
  ];
  const { module, plugin, store, stop } = await startPlugin("triviaAI/index.ts", {
    "@core/i18n": i18n,
    "@lib/api/assets": assets,
    "@lib/ui/toasts": { showToast: (text, icon) => toasts.push([text, icon]) },
    "../api": api,
    "../common": { currentUserId: () => "me" },
    "../hooks": {
      addMessageAction: m.addMessageAction,
      botMessage: (channelId, text) => botMessages.push([channelId, text]),
      getUser: id => id === "me" ? { username: "me" } : undefined,
      insertText: (channelId, text) => chatOpen && !!inserted.push([channelId, text]),
      loadedMessages: channelId => channelId === "c" ? loaded : [],
      send: (channelId, text, options) => sentMessages.push([channelId, text, options])
    }
  }, {}, {
    async fetch(url, init) {
      fetches.push([url, init]);
      if (reply instanceof Error) throw reply;
      return { ok: reply.status < 400, status: reply.status, text: async () => typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body) };
    }
  });
  assert.equal(plugin.id, "moggcord.trivia-ai");
  assert.equal(plugin.description, "A plugin that helps you answer trivia questions using AI.");
  same(Object.keys(plugin.settings), ["apiKey", "model", "systemPrompt", "maxTokens", "endpoint", "context", "passMessageAuthorName", "treatSelfAsAssistant", "mode", "supportImages"], "PC's settings");
  assert.equal(store.mode, "chatbar", "PC's default answer mode");

  const question = loaded[2];
  same(module.parseMessageContent(question, false), "## Question 3\nCapital of France?\n**Points**: 10\n_30s left_");
  same(module.parseMessageContent(question, true), [
    { type: "text", text: "## Question 3\nCapital of France?\n**Points**: 10\n_30s left_" },
    { type: "image_url", image_url: { url: "https://media/a.png" } },
    { type: "image_url", image_url: { url: "https://media/t.png" } }
  ]);
  same(module.getPayload(question, { ...store, supportImages: false, context: 1, treatSelfAsAssistant: true }), [
    { role: "assistant", content: "my guess: Lyon" },
    { role: "user", content: "TriviaBot: ## Question 3\nCapital of France?\n**Points**: 10\n_30s left_" }
  ], "one message before it, yours as the AI's, others with their names");
  same(module.getPayload(question, { ...store, supportImages: false, passMessageAuthorName: false }), [
    { role: "user", content: "## Question 3\nCapital of France?\n**Points**: 10\n_30s left_" }
  ]);
  assert.equal(module.canAnswer({ content: " ", embeds: [], attachments: [{ content_type: "image/png" }] }, false), false);
  assert.equal(module.canAnswer({ content: " ", embeds: [], attachments: [{ content_type: "image/png" }] }, true), true);
  assert.equal(module.systemPrompt("{current_user} at {current_time}", "ann", new Date(0)), `ann at ${new Date(0).toString()}`);

  const action = m.actions.get("trivia-ai");
  assert.equal(action.label(), "Answer With AI");
  assert.equal(action.visible(question), true);

  // Without a key nothing is sent
  await action.onPress(question);
  assert.equal(fetches.length, 0);
  same(toasts, [["TriviaAI: API settings are incomplete.", "CircleXIcon-primary"]], "and nothing says it's asking");
  toasts.length = 0;
  store.apiKey = "sk-test";
  store.endpoint = "openrouter.ai/api";
  await action.onPress(question);
  assert.equal(fetches.length, 0, "only to a web address");
  toasts.length = 0;
  store.endpoint = plugin.settings.endpoint.default;

  store.apiKey = " sk-test ";
  await action.onPress(question);
  const [url, init] = fetches.pop();
  assert.equal(url, "https://openrouter.ai/api/v1/chat/completions");
  assert.equal(init.method, "POST");
  same(init.headers, { "Content-Type": "application/json", "Authorization": "Bearer sk-test" });
  const body = JSON.parse(init.body);
  assert.equal(body.model, "google/gemini-3-flash-preview");
  assert.equal(body.max_tokens, 500);
  assert.equal(body.messages[0].role, "system");
  assert.match(body.messages[0].content, /Current user: me\nCurrent time: /);
  same(body.messages.slice(1), [{ role: "user", content: [
    { type: "text", text: "TriviaBot: ## Question 3\nCapital of France?\n**Points**: 10\n_30s left_" },
    { type: "image_url", image_url: { url: "https://media/a.png" } },
    { type: "image_url", image_url: { url: "https://media/t.png" } }
  ] }]);
  same(inserted.pop(), ["c", "Paris"], "written in the chat box");
  same(toasts.pop(), ["Asking the AI…", "SparklesIcon"]);

  chatOpen = false;
  await action.onPress(question);
  same(botMessages.pop(), ["c", "Paris"], "Clyde says it when the chat box isn't open");

  store.mode = "autoreply";
  await action.onPress(question);
  same(sentMessages.pop(), ["c", "Paris", { messageReference: { channel_id: "c", message_id: "2" } }], "sent as a reply");
  store.mode = "bot";
  await action.onPress(question);
  same(botMessages.pop(), ["c", "Paris"]);

  // The API's own error, and a failed request
  reply = { status: 401, body: { error: { message: "No auth credentials found" } } };
  await action.onPress(question);
  same(toasts.pop(), ["No auth credentials found", "CircleXIcon-primary"]);
  reply = new Error("offline");
  await action.onPress(question);
  same(toasts.pop(), ["Error getting response from AI model", "CircleXIcon-primary"]);
  reply = { status: 200, body: { choices: [{ message: { content: "  " } }] } };
  await action.onPress(question);
  assert.equal(botMessages.length + sentMessages.length + inserted.length, 0, "an empty answer isn't sent anywhere");

  stop();
  assert.equal(m.actions.size, 0);
});
