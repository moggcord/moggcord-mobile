import test from "node:test";
import assert from "node:assert/strict";
import { nativeModule } from "./native-host.mjs";

const i18n = { t: (text, vars) => vars ? text.replace(/\{(\w+)\}/g, (match, key) => key in vars ? String(vars[key]) : match) : text };

/** The shared translate helper with a DeepL key as the release build puts in, and stand-ins for both services */
async function lookup(key, deepl) {
  const requests = [];
  const fetch = async (url, init = {}) => {
    requests.push({ url, init, body: init.body ? JSON.parse(init.body) : undefined });
    if (url.startsWith("https://translate-pa.googleapis.com/")) {
      return { ok: true, status: 200, json: async () => ({ sourceLanguage: "es", translation: "Hallo (Google)" }) };
    }
    const { status, body } = await deepl();
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  const module = await nativeModule("runtime/src/plugins/shared/lookup.ts", {
    "@core/i18n": i18n,
    "@lib/utils/safeFetch": { __esModule: true, default: fetch, readJson: response => response.json() }
  }, { fetch, __DEEPL_KEY__: key });
  return { ...module, requests };
}

test("translations go to DeepL with Moggcord's key, in DeepL's language codes", async () => {
  const { translate, requests } = await lookup("abc:fx", () => ({ status: 200, body: { translations: [{ text: "Hallo, wie geht's?", detected_source_language: "ES" }] } }));
  assert.deepEqual({ ...await translate("hola, ¿qué tal?", "de") }, { from: "es", text: "Hallo, wie geht's?" });
  assert.equal(requests[0].url, "https://api-free.deepl.com/v2/translate", "a Free key uses DeepL's free address");
  assert.equal(requests[0].init.headers.Authorization, "DeepL-Auth-Key abc:fx");
  assert.deepEqual(requests[0].body, { text: ["hola, ¿qué tal?"], target_lang: "DE" }, "DeepL finds out the language itself");

  await translate("hola", "en", "es");
  assert.deepEqual(requests[1].body, { text: ["hola"], target_lang: "EN-US", source_lang: "ES" });
  await translate("hola", "pt-BR");
  assert.equal(requests[2].body.target_lang, "PT-BR");
  await translate("hola", "zh-TW");
  assert.equal(requests[3].body.target_lang, "ZH-HANT");
  assert(requests.every(r => r.url.includes("deepl")));
});

test("Google Translate takes over without a key, for languages DeepL lacks, and while DeepL's quota is used up", async () => {
  const none = await lookup("", () => assert.fail("no key, no DeepL"));
  assert.equal((await none.translate("hola", "de")).text, "Hallo (Google)");

  let status = 400;
  const { translate, requests } = await lookup("paid-key", () => ({ status, body: { message: "Value for 'target_lang' not supported." } }));
  assert.equal((await translate("hola", "xx")).text, "Hallo (Google)", "a language DeepL doesn't have");
  assert.equal(requests[0].url, "https://api.deepl.com/v2/translate", "a Pro key uses DeepL's own address");

  status = 456;
  assert.equal((await translate("hola", "de")).text, "Hallo (Google)", "the quota ran out");
  const asked = requests.length;
  assert.equal((await translate("hola", "fr")).text, "Hallo (Google)");
  assert.equal(requests.length, asked + 1, "and DeepL isn't asked again for a while, only Google");

  const offline = await lookup("abc:fx", () => { throw new TypeError("Network request failed"); });
  assert.equal((await offline.translate("hola", "de")).text, "Hallo (Google)");
});
