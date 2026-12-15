import test from "node:test";
import assert from "node:assert/strict";
import { nativeModule } from "./native-host.mjs";

const i18n = {
  t: (text, vars) => vars ? text.replace(/\{(\w+)\}/g, (match, key) => key in vars ? String(vars[key]) : match) : text,
  tx: text => text
};

/** Starts AskAI with stand-ins for Discord's commands and the network */
async function askAI(settings = {}, respond = () => ({ status: 200, body: { choices: [{ message: { content: "Paris." } }] } }), globals = {}) {
  const w = { commands: new Map(), bot: [], sent: [], prompts: [], requests: [] };
  const fetch = async (url, init) => {
    w.requests.push({ url, init, body: JSON.parse(init.body) });
    const { status, body } = await respond(url, init);
    return { ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => body };
  };
  const module = await nativeModule("runtime/src/plugins/askAI/index.ts", {
    "@core/i18n": i18n,
    "../api": { definePlugin: definition => definition },
    "../hooks": {
      botMessage: (channel, text) => w.bot.push(text),
      send: (channel, text) => w.sent.push([channel, text]),
      command(def) { w.commands.set(def.name, def); return () => w.commands.delete(def.name); }
    },
    "../ui/dialogs": { prompt: options => w.prompts.push(options) }
  }, { fetch, ...globals });
  const plugin = module.default;
  const store = { ...Object.fromEntries(Object.entries(plugin.settings).map(([key, setting]) => [key, setting.default])), ...settings };
  const cleanups = [];
  plugin.start({ store, cleanup: (...fns) => cleanups.push(...fns) });
  w.run = (name, args) => w.commands.get(name).run(args, { channel: { id: "c1" } });
  w.stop = () => cleanups.forEach(fn => fn());
  return { w, plugin, module, store };
}

test("AskAI answers /ai with Google Gemini by default, only for you", async () => {
  const { w, plugin, store } = await askAI({ apiKey: "AIza-test" });
  assert.equal(plugin.id, "moggcord.ask-ai");
  assert.deepEqual([...w.commands.keys()], ["ai"]);
  assert.equal(store.provider, "gemini");

  const result = await w.run("ai", { question: "  Was ist die Hauptstadt von Frankreich?  " });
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
  await w.run("ai", { question: "Wie spät?\nJetzt", send: true });
  assert.deepEqual(w.sent, [["c1", "> Wie spät?\n> Jetzt\nParis."]]);
  assert.deepEqual(w.bot, ["Thinking…"], "the answer isn't shown twice");
  const long = await askAI({ apiKey: "k" }, () => ({ status: 200, body: { choices: [{ message: { content: "x".repeat(5000) } }] } }));
  await long.w.run("ai", { question: "a", send: true });
  assert.equal(long.w.sent[0][1].length, 2000, "within Discord's limit");
});

test("AskAI uses the chosen service, model and address", async () => {
  const openai = await askAI({ apiKey: "sk", provider: "openai", model: " gpt-4.1 " });
  await openai.w.run("ai", { question: "hi" });
  assert.equal(openai.w.requests[0].url, "https://api.openai.com/v1/chat/completions");
  assert.equal(openai.w.requests[0].body.model, "gpt-4.1");

  const custom = await askAI({ apiKey: "sk", provider: "custom", customUrl: "https://ai.example/v1/", system: "" });
  await custom.w.run("ai", { question: "hi" });
  assert.equal(custom.w.requests[0].url, "https://ai.example/v1/chat/completions");
  assert.equal("model" in custom.w.requests[0].body, false, "the service picks its own");
  assert.deepEqual(custom.w.requests[0].body.messages.map(m => m.role), ["user"]);
});

test("AskAI explains what's missing or wrong instead of failing quietly", async () => {

  const noUrl = await askAI({ provider: "custom", apiKey: "k" });
  await noUrl.w.run("ai", { question: "hi" });
  assert.deepEqual(noUrl.w.bot, ["Add the service's API address in AskAI's settings first."]);

  const tooLong = await askAI({ apiKey: "k" });
  await tooLong.w.run("ai", { question: "a".repeat(4001) });
  assert.match(tooLong.w.bot[0], /too long/);

  const gemini = await askAI({ apiKey: "bad" }, () => ({ status: 400, body: [{ error: { code: 400, message: "Please pass a valid API key" } }] }));
  await gemini.w.run("ai", { question: "hi" });
  assert.equal(gemini.w.bot[1], "The AI answered with an error: Please pass a valid API key");

  const busy = await askAI({ apiKey: "k" }, () => ({ status: 429, body: {} }));
  await busy.w.run("ai", { question: "hi" });
  assert.match(busy.w.bot[1], /too many questions/);

  const offline = await askAI({ apiKey: "k" }, () => { throw new TypeError("Network request failed"); });
  await offline.w.run("ai", { question: "hi" });
  assert.match(offline.w.bot[1], /Couldn't reach the AI/);

  const empty = await askAI({ apiKey: "k" }, () => ({ status: 200, body: { choices: [] } }));
  await empty.w.run("ai", { question: "hi" });
  assert.match(empty.w.bot[1], /no answer/);
});

test("AskAI asks for the key right where you ask, saves it to its settings and then answers", async () => {
  const { w, store } = await askAI();
  await w.run("ai", { question: "Was ist 2+2?", send: true });
  assert.equal(w.requests.length, 0, "nothing goes out without a key");
  assert.equal(w.prompts.length, 1);
  const [dialog] = w.prompts;
  assert.equal(dialog.title, "Paste your API key");
  assert.match(dialog.description, /https:\/\/aistudio\.google\.com\/apikey/);
  await dialog.onSubmit("  AIza-pasted \n");
  assert.equal(store.apiKey, "AIza-pasted", "kept in AskAI's own settings");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(w.requests[0].init.headers.Authorization, "Bearer AIza-pasted");
  assert.deepEqual(w.sent, [["c1", "> Was ist 2+2?\nParis."]]);

  await w.run("ai", { question: "Noch was" });
  assert.equal(w.prompts.length, 1, "asked only once");
  assert.equal(w.bot.at(-1), "Paris.");
});

const FREE = { __GROQ_KEY__: "gsk-moggcord" };

test("AskAI answers right away with Moggcord's free Groq key when you have none", async () => {
  const { w } = await askAI({}, undefined, FREE);
  await w.run("ai", { question: "Was ist 2+2?" });
  assert.equal(w.prompts.length, 0, "no key is asked for");
  assert.deepEqual(w.bot, ["Thinking…", "Paris."]);
  const [request] = w.requests;
  assert.equal(request.url, "https://api.groq.com/openai/v1/chat/completions");
  assert.equal(request.init.headers.Authorization, "Bearer gsk-moggcord");
  assert.equal(request.body.model, "openai/gpt-oss-120b");
  assert.equal(request.body.reasoning_effort, "low");
  assert.equal(request.body.messages.at(-1).content, "Was ist 2+2?");
});

test("AskAI's free answers move on to the next model while one has used up its limit", async () => {
  const { w } = await askAI({}, (url, init) => JSON.parse(init.body).model === "openai/gpt-oss-120b"
    ? { status: 429, body: { error: { message: "Rate limit reached" } } }
    : { status: 200, body: { choices: [{ message: { content: "Vier." } }] } }, FREE);
  await w.run("ai", { question: "2+2?" });
  assert.deepEqual(w.requests.map(r => r.body.model), ["openai/gpt-oss-120b", "qwen/qwen3.8-27b"]);
  assert.equal(w.bot.at(-1), "Vier.");
  await w.run("ai", { question: "3+3?" });
  assert.equal(w.requests.at(-1).body.model, "qwen/qwen3.8-27b", "the tired model rests for a while");
  assert.equal("reasoning_effort" in w.requests.at(-1).body, false);

  const empty = await askAI({}, () => ({ status: 429, body: {} }), FREE);
  await empty.w.run("ai", { question: "hi" });
  assert.equal(empty.w.requests.length, 3);
  assert.match(empty.w.bot.at(-1), /no answers left right now.*https:\/\/console\.groq\.com\/keys/);
});

test("AskAI uses your own key instead of the free one when you add it", async () => {
  const { w } = await askAI({ apiKey: "AIza-mine" }, undefined, FREE);
  await w.run("ai", { question: "hi" });
  assert.equal(w.requests[0].url, "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
  assert.equal(w.requests[0].init.headers.Authorization, "Bearer AIza-mine");
});
