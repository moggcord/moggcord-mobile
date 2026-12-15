import test from "node:test";
import assert from "node:assert/strict";
import { nativeModule } from "./native-host.mjs";

const i18n = {
  t: (text, vars) => vars ? text.replace(/\{(\w+)\}/g, (match, key) => key in vars ? String(vars[key]) : match) : text,
  tx: text => text
};

/** Starts AskAI with stand-ins for Discord's commands and the network */
async function askAI(settings = {}, respond = () => ({ status: 200, body: { choices: [{ message: { content: "Paris." } }] } })) {
  const w = { commands: new Map(), bot: [], requests: [] };
  const fetch = async (url, init) => {
    w.requests.push({ url, init, body: JSON.parse(init.body) });
    const { status, body } = await respond(url, init);
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  const module = await nativeModule("runtime/src/plugins/askAI/index.ts", {
    "@core/i18n": i18n,
    "../api": { definePlugin: definition => definition },
    "../hooks": {
      botMessage: (channel, text) => w.bot.push(text),
      command(def) { w.commands.set(def.name, def); return () => w.commands.delete(def.name); }
    }
  }, { fetch });
  const plugin = module.default;
  const store = { ...Object.fromEntries(Object.entries(plugin.settings).map(([key, setting]) => [key, setting.default])), ...settings };
  const cleanups = [];
  plugin.start({ store, cleanup: (...fns) => cleanups.push(...fns) });
  w.run = (name, args) => w.commands.get(name).run(args, { channel: { id: "c1" } });
  w.stop = () => cleanups.forEach(fn => fn());
  return { w, plugin, module, store };
}

test("AskAI answers /ki and /askai with Google Gemini by default, only for you", async () => {
  const { w, plugin, store } = await askAI({ apiKey: "AIza-test" });
  assert.equal(plugin.id, "moggcord.ask-ai");
  assert.deepEqual([...w.commands.keys()], ["ki", "askai"]);
  assert.equal(store.provider, "gemini");

  const result = await w.run("ki", { question: "  Was ist die Hauptstadt von Frankreich?  " });
  assert.equal(result, undefined, "nothing is sent");
  assert.deepEqual(w.bot, ["Thinking…", "Paris."]);
  const [request] = w.requests;
  assert.equal(request.url, "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
  assert.equal(request.init.headers.Authorization, "Bearer AIza-test");
  assert.equal(request.body.model, "gemini-flash-latest");
  assert.deepEqual(request.body.messages.map(m => m.role), ["system", "user"]);
  assert.equal(request.body.messages[1].content, "Was ist die Hauptstadt von Frankreich?");

  w.stop();
  assert.equal(w.commands.size, 0);
});

test("AskAI sends the question and answer to the chat when asked to", async () => {
  const { w } = await askAI({ apiKey: "k" });
  assert.equal(await w.run("askai", { question: "Wie spät?\nJetzt", send: true }), "> Wie spät?\n> Jetzt\nParis.");
  const long = await askAI({ apiKey: "k" }, () => ({ status: 200, body: { choices: [{ message: { content: "x".repeat(5000) } }] } }));
  assert.equal((await long.w.run("ki", { question: "a", send: true })).length, 2000, "within Discord's limit");
});

test("AskAI uses the chosen service, model and address", async () => {
  const openai = await askAI({ apiKey: "sk", provider: "openai", model: " gpt-4.1 " });
  await openai.w.run("ki", { question: "hi" });
  assert.equal(openai.w.requests[0].url, "https://api.openai.com/v1/chat/completions");
  assert.equal(openai.w.requests[0].body.model, "gpt-4.1");

  const custom = await askAI({ apiKey: "sk", provider: "custom", customUrl: "https://ai.example/v1/", system: "" });
  await custom.w.run("ki", { question: "hi" });
  assert.equal(custom.w.requests[0].url, "https://ai.example/v1/chat/completions");
  assert.equal("model" in custom.w.requests[0].body, false, "the service picks its own");
  assert.deepEqual(custom.w.requests[0].body.messages.map(m => m.role), ["user"]);
});

test("AskAI explains what's missing or wrong instead of failing quietly", async () => {
  const noKey = await askAI();
  await noKey.w.run("ki", { question: "hi" });
  assert.deepEqual(noKey.w.bot, ["Add an API key in AskAI's settings first. A Gemini key is free: https://aistudio.google.com/apikey"]);
  assert.equal(noKey.w.requests.length, 0);

  const noUrl = await askAI({ apiKey: "k", provider: "custom" });
  await noUrl.w.run("ki", { question: "hi" });
  assert.deepEqual(noUrl.w.bot, ["Add the service's API address in AskAI's settings first."]);

  const tooLong = await askAI({ apiKey: "k" });
  await tooLong.w.run("ki", { question: "a".repeat(4001) });
  assert.match(tooLong.w.bot[0], /too long/);

  const gemini = await askAI({ apiKey: "bad" }, () => ({ status: 400, body: [{ error: { code: 400, message: "Please pass a valid API key" } }] }));
  await gemini.w.run("ki", { question: "hi" });
  assert.equal(gemini.w.bot[1], "The AI answered with an error: Please pass a valid API key");

  const busy = await askAI({ apiKey: "k" }, () => ({ status: 429, body: {} }));
  await busy.w.run("ki", { question: "hi" });
  assert.match(busy.w.bot[1], /too many questions/);

  const offline = await askAI({ apiKey: "k" }, () => { throw new TypeError("Network request failed"); });
  await offline.w.run("ki", { question: "hi" });
  assert.match(offline.w.bot[1], /Couldn't reach the AI/);

  const empty = await askAI({ apiKey: "k" }, () => ({ status: 200, body: { choices: [] } }));
  await empty.w.run("ki", { question: "hi" });
  assert.match(empty.w.bot[1], /no answer/);
});
