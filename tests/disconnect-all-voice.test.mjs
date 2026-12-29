// DisconnectAllVoice against a stand-in for Discord with its own clock: who has to leave, how fast Discord lets it go,
// and that it can always be stopped. Moggcord PC has the same tests for its plugin.
import test from "node:test";
import assert from "node:assert/strict";
import { nativeModule } from "./native-host.mjs";

const guild = { id: "900", name: "Lena's server" }, otherGuild = { id: "901", name: "Second server" };
const me = "1", talk = "100", music = "101", locked = "102", elsewhere = "200";
const channels = new Map([[talk, guild], [music, guild], [locked, guild], [elsewhere, otherGuild]].map(([id, { id: guild_id }]) => [id, { id, guild_id, type: 2, name: id }]));
const jsx = (type, props, key) => ({ type, props, key });
/** Compares values made in the plugin's realm, whose arrays and objects aren't this realm's */
const same = (actual, expected, message) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected, message);

async function start(plugin, { people = {}, rights = [guild.id, talk, music], answer = () => ({ status: 200 }), latency = 0, shownFor = 0 } = {}) {
  let now = 1_000_000, account = me, lastTimer = 0;
  const requests = [], toasts = [], alerts = [], warnings = [], timers = new Map(), rows = new Map(), channelRows = new Map();
  const voice = new Map();
  const join = (userId, channelId) => voice.set(userId, { userId, channelId });
  Object.entries(people).forEach(([userId, channelId]) => join(userId, channelId));
  const states = id => Object.fromEntries([...voice].filter(([, { channelId }]) => channels.get(channelId).guild_id === id));
  const timer = (run, ms) => { timers.set(++lastTimer, { run, at: now + ms }); return lastTimer; };

  /** Discord's own request function: it hands back the whole response, and throws it when Discord refuses */
  async function patch({ url, body }) {
    const [, guildId, userId] = /^\/guilds\/(\d+)\/members\/(\d+)$/.exec(url);
    const sent = { guildId, userId, body, at: now };
    requests.push(sent);
    const reply = { headers: {}, ...answer(sent, requests.length) };
    sent.status = reply.status;
    if (latency) await new Promise(resolve => timer(resolve, latency));
    if (reply.status >= 400 || !reply.status) throw reply;
    const state = voice.get(userId), leave = () => voice.get(userId) === state && voice.delete(userId);
    if (shownFor) timer(leave, shownFor); else leave();
    return reply;
  }
  const stores = { VoiceStateStore: { getVoiceStates: states } };
  const modules = {
    "@core/i18n": {
      t: (text, vars) => vars ? text.replace(/\{(\w+)\}/g, (match, key) => key in vars ? String(vars[key]) : match) : text,
      tx: text => text
    },
    "@lib/api/assets": { findAssetId: name => name },
    "@lib/ui/alerts": { openAlert: (id, element) => alerts.push(element) },
    "@lib/ui/toasts": { showToast: (text, icon) => toasts.push({ text, icon }) },
    "@metro/common/components": new Proxy({}, { get: (_, name) => name }),
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "../api": { definePlugin: definition => definition },
    "../common": { currentUserId: () => account, getStore: name => stores[name] },
    "../hooks": {
      api: async (method, url, body) => { assert.equal(method, "patch"); return (await patch({ url, body })).body; },
      botMessage() { }, command: () => () => { },
      describeError: e => e?.body?.message ?? String(e?.status),
      getChannel: id => channels.get(id),
      HTTP: () => ({ patch }),
      toastError: e => { throw e; }
    },
    "../sheetActions": {
      addGuildAction(action) { rows.set(action.key, action); return () => rows.delete(action.key); },
      addChannelAction(action) { channelRows.set(action.key, action); return () => channelRows.delete(action.key); }
    },
    "../shared/calls": {
      myVoiceChannel: () => voice.get(me)?.channelId,
      permission: (name, target) => name === "MOVE_MEMBERS" && !!target && rights.includes(target.id),
      statesIn: id => Object.fromEntries([...voice].filter(([, { channelId }]) => channelId === id))
    },
    "../ui/dialogs": { choose: (title, choices, onPick) => onPick("disconnect") }
  };
  const { default: definition } = await nativeModule(`runtime/src/plugins/${plugin}`, modules,
    { Date: { now: () => now }, setTimeout: timer, clearTimeout: id => timers.delete(id) });
  const cleanups = [];
  await definition.start({
    store: Object.fromEntries(Object.entries(definition.settings ?? {}).map(([key, setting]) => [key, setting.default])),
    cleanup: (...fns) => cleanups.push(...fns), logger: { warn: (...args) => warnings.push(args) }
  });

  const settle = () => new Promise(resolve => setImmediate(resolve));
  /** Lets time pass, timer by timer */
  async function pass(ms) {
    const until = now + ms;
    await settle();
    while (true) {
      const next = [...timers].filter(([, { at }]) => at <= until).sort(([, a], [, b]) => a.at - b.at)[0];
      if (!next) break;
      timers.delete(next[0]);
      now = Math.max(now, next[1].at);
      next[1].run();
      await settle();
    }
    now = until;
  }
  /** The plugin's row in the server's sheet: undefined when it isn't shown */
  function row(server = guild) {
    const action = rows.get("disconnect-all-voice");
    return action?.visible(server) ? { label: action.label(server), danger: action.danger, press: () => action.onPress(server) } : undefined;
  }
  async function confirm(server = guild) {
    row(server).press();
    alerts.at(-1).props.actions.props.children[0].props.onPress();
    await settle();
  }
  return {
    after: timer, asleep: ms => { now += ms; }, join, definition, row, channelRows, confirm, pass, requests, toasts, alerts, warnings, voice, timers,
    stop: () => cleanups.forEach(fn => fn()), switchAccount: id => { account = id; }
  };
}

const run = options => start("disconnectAllVoice/index.tsx", options);
const crowd = (count, channel = talk) => Object.fromEntries(Array.from({ length: count }, (_, index) => [String(1000 + index), channel]));
const missing = { status: 403, body: { code: 50013, message: "Missing Permissions" } };

/** Discord lets a number of requests through and then none until the window is over */
function limited({ perWindow = 10, windowMs = 10_000, headers = true } = {}) {
  let used = 0, opened = -Infinity, refused = 0;
  const answer = ({ at }) => {
    if (at - opened >= windowMs) { opened = at; used = 0; }
    const left = (opened + windowMs - at) / 1000;
    if (used === perWindow) { refused++; return { status: 429, body: { retry_after: left } }; }
    used++;
    return { status: 200, headers: headers ? { "x-ratelimit-remaining": String(perWindow - used), "x-ratelimit-reset-after": String(left) } : {} };
  };
  return { answer, refused: () => refused };
}

test("the server's sheet offers it to people who may move members, and only there", async () => {
  const { definition, row, alerts, toasts } = await run({ people: { [me]: talk, 2: talk, 3: music } });
  same([definition.id, definition.name, definition.enabledByDefault], ["moggcord.disconnect-all-voice", "DisconnectAllVoice", true]);
  assert.equal(row().label, "Disconnect All Voice");
  assert.equal(row().danger, true);
  row().press();
  assert.equal(alerts.length, 1);
  same(toasts, []);

  const alone = await run({ people: { [me]: talk } });
  alone.row().press();
  same([alone.alerts.length, alone.toasts.map(({ text }) => text)], [0, ["Nobody else is in a voice channel"]]);
  assert.equal((await run({ people: { 2: talk }, rights: [] })).row(), undefined, "no right to move members");
  assert.equal((await run({ people: { 2: talk, 3: music }, rights: [music] })).row().label, "Disconnect All Voice", "the right in one channel is enough");
});

test("asks first, then everyone in every voice channel is out except you", async () => {
  const { alerts, confirm, pass, requests, row, stop, toasts, voice } = await run({ people: { [me]: talk, 2: talk, 3: talk, 4: music, 5: locked, 6: elsewhere } });
  row().press();
  assert.equal(requests.length, 0);
  assert.match(alerts[0].props.content, /Lena's server\. Connected right now: 3$/);
  assert.equal(alerts[0].props.actions.props.children[0].props.variant, "destructive");

  await confirm();
  await pass(5000);
  same(requests.map(({ userId }) => userId), ["2", "3", "4"]);
  for (const { body, guildId } of requests) same({ ...body, guildId }, { channel_id: null, guildId: guild.id });
  assert.deepEqual([...voice.keys()].sort(), [me, "5", "6"], "you, a channel without the right and another server");
  same(toasts, [{ text: "Disconnected: 3", icon: "CheckmarkLargeIcon" }]);
  assert.equal(row().label, "Disconnect All Voice");

  stop();
  assert.equal(row(), undefined, "gone with the plugin");
});

for (const headers of [true, false]) test(`a crowd is out completely even though Discord slows it down (${headers ? "announced" : "without a warning"})`, async () => {
  const limit = limited({ headers });
  const { confirm, pass, requests, row, toasts, voice } = await run({ people: { [me]: talk, ...crowd(45) }, answer: limit.answer });
  await confirm();
  await pass(1000);
  assert.equal(voice.size - 1, 35);
  assert.equal(row().label, "Stop disconnecting (35 left)");
  const sent = requests.length;
  await pass(8000);
  assert.equal(requests.length, sent, "nothing is sent while Discord wants a break");

  await pass(60_000);
  assert.deepEqual([...voice.keys()], [me]);
  assert.equal(limit.refused(), headers ? 0 : 4, "never asks again before the break is over");
  requests.forEach(({ status, userId }, index) => status === 429 && assert.equal(requests[index + 1].userId, userId, "goes on with the same person"));
  assert.equal(toasts.filter(({ text }) => text.startsWith("Discord limits")).length, 1);
  same(toasts.at(-1).text, "Disconnected: 45");
});

test("it is as fast as Discord allows and learns how many go out at once", async () => {
  const group = await run({ people: crowd(10), latency: 150 });
  await group.confirm();
  assert.equal(group.requests.length, 10, "a whole group at once");
  await group.pass(200);
  assert.equal(group.voice.size, 0);

  const unlimited = await run({ people: crowd(200), latency: 100 });
  await unlimited.confirm();
  await unlimited.pass(5000);
  assert.equal(unlimited.voice.size, 0, "one after another would take 20 seconds");

  const limit = limited({ perWindow: 5 });
  const strict = await run({ people: crowd(20), answer: limit.answer, latency: 100 });
  await strict.confirm();
  await strict.pass(33_000);
  assert.equal(strict.voice.size, 0, "five every ten seconds");
  assert.equal(limit.refused(), 5, "too many only once");

  const generous = limited({ perWindow: 25, headers: false });
  const { confirm, pass, voice } = await run({ people: crowd(75), answer: generous.answer, latency: 100 });
  await confirm();
  await pass(25_000);
  assert.equal(voice.size, 0, "25 every ten seconds");
  assert.ok(generous.refused() <= 12, `asked too early ${generous.refused()} times`);
});

test("whoever joins in the meantime or comes right back is out as well, but nobody is chased forever", async () => {
  const { after, confirm, join, pass, requests, voice } = await run({
    people: { 2: talk, 3: talk, 4: talk },
    answer: ({ userId }, count) => {
      if (count === 1) join("5", music);
      if (userId === "3") after(() => join("3", talk), 300);
      return { status: 200 };
    }
  });
  await confirm();
  await pass(60_000);
  assert.deepEqual(requests.map(({ userId }) => userId).sort(), ["2", "3", "3", "4", "5"]);
  assert.deepEqual([...voice.keys()], ["3"], "3 comes back every time");
});

test("nobody is asked for twice while Discord still shows them, only whoever really came back", async () => {
  const { after, confirm, join, pass, requests, row, toasts } = await run({
    people: crowd(25), latency: 100, shownFor: 30_000,
    answer: ({ userId }, count) => {
      if (userId === "1003" && count < 25) after(() => join("1003", music), 200);
      return { status: 200 };
    }
  });
  await confirm();
  await pass(150);
  assert.equal(row().label, "Stop disconnecting (15 left)");
  await pass(10_000);
  assert.equal(requests.length, 26);
  assert.equal(requests.at(-1).userId, "1003");
  same(toasts.map(({ text }) => text), ["Disconnected: 25"]);
});

test("whoever left on their own is no failure", async () => {
  const { confirm, pass, requests, toasts, voice, warnings } = await run({
    people: crowd(14),
    answer: ({ userId }) => {
      voice.delete("1012");
      if (userId !== "1013") return { status: 200 };
      voice.delete("1013");
      return { status: 400, body: { code: 40032, message: "Target user is not connected to voice." } };
    }
  });
  await confirm();
  await pass(5000);
  assert.ok(!requests.some(({ userId }) => userId === "1012"), "left while the first group was on its way");
  assert.equal(requests.length, 13);
  same(toasts.map(({ text }) => text), ["Disconnected: 12"]);
  assert.equal(warnings.length, 0);
});

test("the same row stops it at any moment, even while Discord wants a break", async () => {
  const { confirm, pass, requests, row, timers, toasts, voice } = await run({ people: crowd(30), answer: limited().answer });
  await confirm();
  await pass(2000);
  row().press();
  await pass(0);
  same(toasts.at(-1).text, "Stopped. Disconnected: 10");
  assert.equal(row().label, "Disconnect All Voice");
  assert.equal(timers.size, 0);
  await pass(60_000);
  assert.equal(requests.length, 10);
  assert.equal(voice.size, 20);

  let stop;
  const early = await run({ people: crowd(3), answer: () => { stop(); return { status: 429, body: { retry_after: 9 } }; } });
  stop = () => early.row().press();
  await early.confirm();
  await early.pass(0);
  assert.equal(early.requests.length, 3);
  assert.equal(early.timers.size, 0, "stopping while requests are on their way doesn't start another break");
  same(early.toasts.map(({ text }) => text), ["Stopped. Disconnected: 0"]);
});

test("a few who can't be moved don't stop it, a refusal for everyone does", async () => {
  const some = await run({ people: crowd(25), answer: ({ userId }) => userId < 1004 ? missing : { status: 200 } });
  await some.confirm();
  await some.pass(5000);
  assert.equal(some.requests.length, 25, "nobody is asked for twice");
  same(some.toasts.map(({ text }) => text), ["Disconnected: 21, not possible: 4"]);
  same(some.warnings[0], ["Couldn't disconnect someone", "Missing Permissions"]);

  const pair = await run({ people: crowd(2), answer: () => missing });
  await pair.confirm();
  await pair.pass(5000);
  same(pair.toasts.map(({ text }) => text), ["Stopped. Disconnected: 0 (Missing Permissions)"], "says why nothing happened");

  const lost = await run({ people: crowd(60), answer: (_, count) => ({ ...count > 20 ? missing : { status: 200 }, headers: { "x-ratelimit-remaining": "1" } }) });
  await lost.confirm();
  await lost.pass(60_000);
  assert.equal(lost.requests.length, 23, "the right is gone in the middle of it");
  same(lost.toasts.map(({ text }) => text), ["Stopped. Disconnected: 20 (Missing Permissions)"]);

  const offline = await run({ people: crowd(50), answer: () => ({}) });
  await offline.confirm();
  await offline.pass(60_000);
  assert.equal(offline.requests.length, 10, "only the first group");
  same(offline.toasts.map(({ text }) => text), ["Stopped. Disconnected: 0 (Discord doesn't answer)"]);
});

test("whoever can't be moved in one channel is asked for once more after going to another", async () => {
  const { after, confirm, join, pass, requests, toasts, voice } = await run({
    people: crowd(4),
    answer: ({ userId }) => {
      if (userId !== "1002" || voice.get(userId).channelId === music) return { status: 200 };
      after(() => join(userId, music), 300);
      return missing;
    }
  });
  await confirm();
  await pass(5000);
  assert.equal(requests.length, 5);
  same(toasts.map(({ text }) => text), ["Disconnected: 4"]);
});

test("it doesn't go on minutes later when nobody expects it anymore", async () => {
  const long = await run({ people: crowd(5), answer: (_, count) => count < 3 ? { status: 200 } : { status: 429, body: { retry_after: 600 } } });
  await long.confirm();
  await long.pass(3_600_000);
  assert.equal(long.requests.length, 5);
  same(long.toasts.map(({ text }) => text), ["Stopped. Disconnected: 2 (Discord wants a longer break)"]);

  const pocket = await run({ people: crowd(30), answer: limited().answer });
  await pocket.confirm();
  await pocket.pass(2000);
  pocket.asleep(3_600_000);
  await pocket.pass(60_000);
  assert.equal(pocket.requests.length, 10, "the phone was put away for an hour");
  same(pocket.toasts.at(-1).text, "Stopped. Disconnected: 10");
});

test("another account never carries it on, and neither does a turned off plugin", async () => {
  const switched = await run({ people: crowd(30), answer: limited().answer });
  await switched.confirm();
  await switched.pass(2000);
  switched.switchAccount("7");
  await switched.pass(60_000);
  assert.equal(switched.requests.length, 10);

  const off = await run({ people: crowd(30), answer: limited().answer });
  await off.confirm();
  await off.pass(2000);
  off.stop();
  await off.pass(60_000);
  assert.equal(off.requests.length, 10);
  assert.equal(off.timers.size, 0);
});

test("each server runs on its own and never twice", async () => {
  const { alerts, confirm, pass, requests, row } = await run({ people: { ...crowd(12), 6: elsewhere }, rights: [guild.id, talk, otherGuild.id, elsewhere], answer: limited({ perWindow: 5 }).answer });
  await confirm();
  alerts[0].props.actions.props.children[0].props.onPress();
  assert.match(row().label, /^Stop/);
  assert.equal(row(otherGuild).label, "Disconnect All Voice");
  await pass(60_000);
  assert.equal(requests.filter(({ status }) => status === 200).length, 12);
  assert.equal(requests.length, 17);
  assert.ok(requests.every(({ guildId }) => guildId === guild.id));
});

test("Voice Tools skip nobody in a single channel when Discord slows them down", async () => {
  const limit = limited({ perWindow: 3, headers: false });
  const { channelRows, pass, toasts, voice } = await start("voiceChatUtilities/index.ts", { people: { [me]: talk, ...crowd(8) }, answer: limit.answer });
  channelRows.get("voice-chat-utilities").onPress(channels.get(talk));
  await pass(120_000);
  assert.deepEqual([...voice.keys()], [me]);
  assert.ok(limit.refused() > 0);
  same(toasts.map(({ text }) => text), ["Done for 8 of 8 members."]);
});
