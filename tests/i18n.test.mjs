import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { nativeModule } from "./native-host.mjs";

const dir = "runtime/src/core/i18n/";
const json = file => JSON.parse(readFileSync(dir + file, "utf8"));
const compiled = Object.fromEntries(readdirSync(dir + "compiled").map(file => [`./compiled/${file}`, json(`compiled/${file}`)]));

async function i18n({ picked, discord } = {}) {
  const settings = { language: picked };
  const locale = { locale: discord };
  const module = await nativeModule(dir + "index.ts", {
    "@lib/api/settings": { settings },
    "@metro/wrappers": { findByNameLazy: () => ({}), findByStoreName: () => locale },
    "intl-messageformat": {},
    "react-native": { NativeModules: {} },
    "./default.json": json("default.json"),
    ...compiled
  });
  return { ...module, settings, locale };
}

test("Moggcord follows every language Discord offers, with a table for each", async () => {
  const { LANGUAGES, normalizeLanguage } = await i18n();
  assert.equal(LANGUAGES.length, 30);
  for (const { code } of LANGUAGES) {
    if (code !== "en") assert(Object.hasOwn(compiled, `./compiled/${code}.json`), `${code} has a table`);
  }
  const cases = {
    "de": "de", "de_DE": "de", "es-ES": "es", "es-419": "es", "pt-BR": "pt-BR", "pt-PT": "pt-BR", "sv-SE": "sv-SE",
    "zh-TW": "zh-TW", "zh-CN": "zh-CN", "ZH-tw": "zh-TW", "en-GB": "en", "en-US": "en", "tr": "tr", "xx-YY": "en", "": "en"
  };
  for (const [locale, code] of Object.entries(cases)) assert.equal(normalizeLanguage(locale), code, locale);
  assert.equal(normalizeLanguage(undefined), "en");
});

test("texts follow Discord's language unless one is picked in Moggcord, and keep their placeholders", async () => {
  const text = "Saved. Other Moggcord users see this change in {minutes} min.";
  const host = await i18n({ discord: "de" });
  const german = host.t(text, { minutes: 3 });
  assert.notEqual(german, text.replace("{minutes}", "3"), "translated from Moggcord PC's German");
  assert(german.includes("3") && !german.includes("{minutes}"));
  assert.equal(host.getLanguage(), "de");

  host.locale.locale = "ja";
  assert.equal(host.getLanguage(), "ja");
  assert.notEqual(host.t(text, { minutes: 3 }), german);

  host.settings.language = "en";
  assert.equal(host.t(text, { minutes: 3 }), "Saved. Other Moggcord users see this change in 3 min.");
  host.settings.language = "auto";
  assert.equal(host.getLanguage(), "ja");
  assert.equal(host.t("A text no table has"), "A text no table has", "untranslated text stays English");
});
