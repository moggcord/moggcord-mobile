import assert from "node:assert/strict";
import test from "node:test";
import { nativeModule } from "./native-host.mjs";

const chroma = Object.assign(color => ({ hex: () => color.toLowerCase(), alpha: opacity => ({
  hex: () => color.slice(0, 7).toLowerCase() + Math.round(opacity * 255).toString(16).padStart(2, "0")
}) }), { valid: color => /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(color) });

const { mobileColorManifest } = await nativeModule("runtime/src/lib/addons/themes/colors/mobile-manifest.ts", {
  "chroma-js": chroma
});
const contrastModule = await nativeModule("runtime/src/lib/addons/themes/colors/contrast.ts", {});
const theme = {
  name: "Example",
  semanticColors: { TEXT_DEFAULT: ["#AABBCC", "#112233"], TEXT_MUTED: [null], OTHER: "bad",
    CONTROL_PRIMARY_TEXT_DEFAULT: ["#ffffff"] },
  rawColors: { BRAND_360: "#AABBCC", PRIMARY_300: {}, "__constructor__": "#aaeecc" },
  background: { url: "https://example.invalid/large-image", blur: 100 },
  code: "must never be retained"
};

test("mobile theme normalization accepts real legacy colors and safe modern palette references", () => {
  const legacy = JSON.parse(JSON.stringify(mobileColorManifest(theme)));
  assert.equal(legacy.spec, 2);
  assert.deepEqual(legacy.semanticColors, {
    TEXT_DEFAULT: ["#aabbcc", "#112233"],
    CONTROL_PRIMARY_TEXT_DEFAULT: ["#ffffff", "#ffffff"]
  });
  assert.deepEqual(legacy.rawColors, { BRAND_360: "#aabbcc" });
  assert(!("background" in legacy) && !("code" in legacy));
  const modern = mobileColorManifest({
    spec: 3, type: "color", display: { name: "Modern" },
    main: { raw: { ACCENT: "#abcdef" }, semantic: {
      TEXT_DEFAULT: { type: "raw", value: "ACCENT", opacity: .5 },
      TEXT_MUTED: { type: "raw", value: "ACCENT", opacity: -10 }
    } }
  });
  assert.equal(modern.semanticColors.TEXT_DEFAULT[0], "#abcdef80");
  assert.equal(modern.semanticColors.TEXT_MUTED, undefined);
  assert.equal(mobileColorManifest({ name: "Invalid", rawColors: { TEXT_DEFAULT: { value: "#abcdef" } } }), null);
  assert.equal(mobileColorManifest({ spec: 3, type: "plugin", display: { name: "Code" }, main: {} }), null);
});

test("theme library uses published images and can preview the actual mobile colors without one", async () => {
  const { themePreviewPalette, previewImageUrl } = await nativeModule("runtime/src/plugins/themeLibrary/preview.ts", {});
  const { marketplacePreview } = await nativeModule("runtime/src/lib/addons/themes/marketplace.ts", {});
  assert.match(marketplacePreview("Pastel Blue"), /pastel-blue-1757164782881-preview\.png$/);
  assert.equal(marketplacePreview("Love Chunnibiyo"), undefined);
  const explicit = "https://themes.example/screenshots/theme.png";
  assert.equal(previewImageUrl(null, "file:///path", explicit, marketplacePreview("Pastel Blue")), explicit);
  assert.equal(previewImageUrl("https://user@themes.example/preview.png", "http://themes.example/preview.png"), undefined);
  const palette = themePreviewPalette({
    semanticColors: { CHAT_BACKGROUND: ["#fff4fa"], TEXT_DEFAULT: ["#332244"], BACKGROUND_BRAND: ["#9955aa"] },
    rawColors: { PRIMARY_700: "#dccedd", PRIMARY_660: "#edddea" }
  });
  assert.deepEqual(JSON.parse(JSON.stringify(palette)), {
    chat: "#fff4fa", sidebar: "#dccedd", panel: "#edddea", text: "#332244", accent: "#9955aa"
  });
});

async function host(persisted, settings = {}, appearance = { theme: "darker" }) {
  const text = { darker: { raw: "BRAND_360", opacity: 1 }, light: { raw: "BRAND_360", opacity: 1 } };
  const icon = { darker: { raw: "BRAND_360", opacity: .5 } };
  const label = { darker: { raw: "WHITE_500", opacity: 1 } };
  const button = { darker: { raw: "BRAND_500", opacity: 1 } };
  const unknown = {};
  // Each search for Discord's ThemeStore, with whether the theme was still being checked at that moment
  const lookups = [];
  // Discord's own colors: white button labels on its dark blurple buttons, everything else one gray
  const resolver = { resolveSemanticColor: (_, token) => token === label ? "#ffffff" : token === button ? "#4752c4" : "#223344" };
  const tokens = {
    default: { meta: resolver }, RawColor: { BRAND_360: "#336699" },
    SemanticColor: { TEXT_DEFAULT: text, ICON_DEFAULT: icon, CONTROL_PRIMARY_TEXT_DEFAULT: label, CONTROL_PRIMARY_BACKGROUND_DEFAULT: button },
    Theme: { DARKER: "darker", LIGHT: "light" }
  };
  const module = await nativeModule("runtime/src/lib/addons/themes/colors/mobile.ts", {
    "chroma-js": chroma,
    "@lib/api/native/modules": { NativeCacheModule: {
      getItem: async () => persisted.value,
      setItem: async (key, value) => {
        assert.equal(key, "cc.moggcord.mobile.theme.v1");
        persisted.value = value;
      }
    } },
    "@lib/api/patcher": { instead: (name, target, patch) => {
      const original = target[name];
      target[name] = (...args) => patch(args, original);
      return () => { target[name] = original; };
    } },
    "@lib/api/settings": { settings },
    "@metro": { findByProps: () => tokens, findByStoreName: name => {
      lookups.push({ name, checking: JSON.parse(persisted.value ?? "null")?.checking });
      if (appearance instanceof Error) throw appearance;
      return appearance;
    } },
    "./contrast": contrastModule,
    "./legacy": { legacyRawColor: () => undefined, legacySemanticColor: () => undefined },
    "./mobile-manifest": { mobileColorManifest }
  });
  return { module, resolver, tokens, text, icon, unknown, label, lookups };
}

async function quietly(level, run) {
  const original = console[level];
  console[level] = () => {};
  try {
    return await run();
  } finally {
    console[level] = original;
  }
}

test("the theme library lists installed themes first, the one in use on top", async () => {
  const jsx = (type, props) => ({ type, props });
  const { arrangeLibrary } = await nativeModule("runtime/src/plugins/themeLibrary/index.tsx", {
    "@core/i18n": { t: text => text, tx: text => text },
    "@core/ui/settings/pages/Themes/restart": { promptThemeRestart() {} },
    "@core/vendetta/storage": { useProxy: value => value },
    "@lib/addons/themes": { canApplyThemes: () => true, downloadTheme() {}, installTheme() {}, removeTheme() {}, selectTheme() {},
      ThemeDownloadError: class {}, themes: {}, themeUnavailableMessage: () => "" },
    "@lib/addons/themes/marketplace": { marketplacePreview: () => undefined },
    "@ui/insets": { useEdgeInsets: () => ({ bottom: 0 }) },
    "@lib/api/assets": { findAssetId: () => 1 },
    "@lib/ui/toasts": { showToast() {} },
    "@lib/utils": { safeFetch: async () => ({ json: async () => [] }) },
    "@metro/common/components": { Button() {}, Card() {}, Stack() {}, Text() {} },
    "@ui/color": { semanticColorOf: () => "#000000" },
    "@ui/components": { Search() {} },
    "@ui/styles": { createStyles: () => () => ({}) },
    "react": { memo: component => component, useEffect() {}, useMemo: factory => factory(), useState: value => [value, () => {}] },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "react-native": { Image: "Image", ScrollView: "ScrollView", Text: "Text", View: "View" },
    "../api": { definePlugin: definition => definition },
    "../common": { addSettingsPage() {}, addToolboxAction() {} },
    "../hooks": { describeError: String },
    "../ui/pages": { openPage() {} },
    "./bundled-catalog.json": [],
    "./bundled-previews": { bundledPreviews: new Map() },
    "./preview": { previewImageUrl: () => undefined, themePreviewPalette: () => undefined }
  });
  const listed = ["Mocha", "Latte", "Nord"].map(name => ({ name, installUrl: "https://themes.invalid/" + name + ".json" }));
  const { mine, others } = arrangeLibrary(listed, {
    "https://themes.invalid/Latte.json": { selected: false },
    "https://themes.invalid/Nord.json": { selected: true },
    // Installed by link, outside the library
    "https://elsewhere.invalid/own.json": { selected: false, data: { name: "My theme", authors: [{ name: "me" }] } }
  });
  assert.deepEqual([...mine.map(theme => theme.name)], ["Nord", "Latte", "My theme"]);
  assert.deepEqual([...mine[2].authors], ["me"]);
  assert.deepEqual([...others.map(theme => theme.name)], ["Mocha"], "installed themes aren't listed twice");
});

test("themes stay readable on light profiles, washed-out text and pastel buttons", async () => {
  const selected = () => ({ value: '{"id":"chosen","checking":false}' });
  const night = { name: "Night", semanticColors: { TEXT_DEFAULT: ["#eeeeee"], BACKGROUND_BASE_LOW: ["#101010"] } };

  // A profile with its own white colors is drawn light: once Discord is up, a dark-only theme keeps out of it
  let app = await host(selected());
  let setup = await app.module.initMobileColors(() => night);
  await app.module.confirmMobileTheme();
  assert.equal(app.resolver.resolveSemanticColor("darker", app.text), "#eeeeee");
  assert.equal(app.resolver.resolveSemanticColor("light", app.text), "#223344", "Discord's own light colors");
  setup.dispose();
  // Unless Discord itself is set to light: then the theme is what the user picked for the whole app
  app = await host(selected(), {}, { theme: "light" });
  setup = await app.module.initMobileColors(() => night);
  await app.module.confirmMobileTheme();
  assert.equal(app.resolver.resolveSemanticColor("light", app.text), "#eeeeee");
  setup.dispose();

  // Text a theme left nearly invisible on its own background is lifted
  app = await host(selected());
  setup = await app.module.initMobileColors(() => ({ name: "Washed", semanticColors: {
    TEXT_DEFAULT: ["#f2f2f2"], BACKGROUND_BASE_LOW: ["#ffffff"] } }));
  const lifted = app.resolver.resolveSemanticColor("darker", app.text);
  assert.notEqual(lifted, "#f2f2f2");
  assert(contrastModule.contrast(lifted, "#ffffff") >= 4.5);
  setup.dispose();

  // White button labels on a pastel accent turn dark; on Discord's own buttons they stay white
  app = await host(selected());
  setup = await app.module.initMobileColors(() => ({ name: "Pastel", semanticColors: { CONTROL_PRIMARY_BACKGROUND_DEFAULT: ["#f3e8ff"] } }));
  const dark = app.resolver.resolveSemanticColor("darker", app.label);
  assert(contrastModule.contrast(dark, "#f3e8ff") >= 4.5);
  setup.dispose();
  app = await host(selected());
  setup = await app.module.initMobileColors(() => ({ name: "Plain", semanticColors: { TEXT_DEFAULT: ["#dddddd"] } }));
  assert.equal(app.resolver.resolveSemanticColor("darker", app.label), "#ffffff");
  setup.dispose();

  assert.equal(contrastModule.readableOn("#ffffff", "#000000"), "#ffffff", "readable colors are left alone");
  assert.equal(contrastModule.readableOn("#ffffff80", "#ffffff"), "#ffffff80", "translucent colors are left alone");
});

test("a theme never searches Discord's modules while Discord starts, and a failing color falls back", async () => {
  const night = { name: "Night", semanticColors: { TEXT_DEFAULT: ["#eeeeee"], BACKGROUND_BASE_LOW: ["#101010"] } };
  const persisted = { value: '{"id":"chosen","checking":false}' };
  const app = await host(persisted);
  const setup = await app.module.initMobileColors(() => night);
  // Discord's first render resolves colors before the theme is confirmed: the theme applies and nothing is searched,
  // since a Metro search there loads Discord's modules out of order and crashed Discord when it restarted
  assert.equal(app.resolver.resolveSemanticColor("darker", app.text), "#eeeeee");
  assert.equal(app.resolver.resolveSemanticColor("light", app.text), "#eeeeee");
  assert.deepEqual(app.lookups, []);
  // Once Discord is up, its appearance setting is looked up while the startup check could still turn the theme off
  await app.module.confirmMobileTheme();
  assert.deepEqual(app.lookups, [{ name: "ThemeStore", checking: true }]);
  assert.equal(JSON.parse(persisted.value).checking, false);
  assert.equal(app.resolver.resolveSemanticColor("light", app.text), "#223344");
  setup.dispose();

  // Without a theme nothing is looked up at all
  const plain = await host({ value: "null" });
  const plainSetup = await plain.module.initMobileColors(() => night);
  await plain.module.confirmMobileTheme();
  assert.deepEqual(plain.lookups, []);
  plainSetup.dispose();

  // When the lookup fails, the theme stays on everywhere and is still confirmed
  const missing = { value: '{"id":"chosen","checking":false}' };
  const lost = await host(missing, {}, new Error("ThemeStore is undefined"));
  const lostSetup = await lost.module.initMobileColors(() => night);
  await quietly("warn", () => lost.module.confirmMobileTheme());
  assert.equal(JSON.parse(missing.value).checking, false);
  assert.equal(lost.resolver.resolveSemanticColor("light", lost.text), "#eeeeee");
  lostSetup.dispose();

  // A theme color that fails while Discord renders falls back to Discord's own instead of failing the render
  const broken = await host({ value: '{"id":"chosen","checking":false}' });
  const token = { get darker() { throw new Error("unreadable token"); } };
  broken.tokens.SemanticColor.BROKEN = token;
  const brokenSetup = await broken.module.initMobileColors(() => night);
  assert.equal(await quietly("error", () => broken.resolver.resolveSemanticColor("darker", token)), "#223344");
  assert.equal(broken.resolver.resolveSemanticColor("darker", broken.text), "#eeeeee");
  brokenSetup.dispose();
});

test("a saved theme changes only recognized colors and preserves native theme values", async () => {
  const persisted = { value: '{"id":"sample","checking":false}' };
  const settings = {};
  const { module, resolver, tokens, text, icon, unknown } = await host(persisted, settings);
  const setup = await module.initMobileColors(id => id === "sample" ? theme : null);
  assert.equal(setup.selected, "sample");
  assert.equal(JSON.parse(persisted.value).checking, true);
  assert.equal(resolver.resolveSemanticColor("darker", text), "#aabbcc");
  assert.equal(resolver.resolveSemanticColor("light", text), "#112233");
  assert.equal(resolver.resolveSemanticColor("darker", icon), "#aabbcc80");
  assert.equal(resolver.resolveSemanticColor("darker", unknown), "#223344");
  assert.deepEqual(tokens.Theme, { DARKER: "darker", LIGHT: "light" });
  assert.deepEqual(tokens.RawColor, { BRAND_360: "#336699" });
  await module.confirmMobileTheme();
  assert.equal(JSON.parse(persisted.value).checking, false);
  settings.safeMode = { enabled: true };
  assert.equal(resolver.resolveSemanticColor("darker", text), "#223344");
  setup.dispose();
});

test("an interrupted theme startup restores default colors and confirmation cannot overwrite a new selection", async () => {
  const interrupted = { value: '{"id":"sample","checking":true}' };
  const recovered = await host(interrupted);
  const setup = await recovered.module.initMobileColors(() => theme);
  assert.equal(setup.selected, null);
  assert.equal(interrupted.value, "null");
  assert.equal(recovered.resolver.resolveSemanticColor("darker", recovered.text), "#223344");
  setup.dispose();

  const persisted = { value: '{"id":"sample","checking":false}' };
  const { module } = await host(persisted);
  await module.initMobileColors(() => theme);
  await Promise.all([module.saveMobileTheme("next"), module.confirmMobileTheme()]);
  assert.deepEqual(JSON.parse(persisted.value), { id: "next", checking: false });
});
