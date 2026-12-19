import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { transform } from "esbuild";
import { nativeModule } from "./native-host.mjs";

const data = await nativeModule("runtime/src/plugins/customProfile/data.ts", { "@core/i18n": { tx: text => text } });

// A top-level function or constant of Custom Profile's index, by its name, with its whole body
function pick(source, start) {
  const at = source.indexOf(start);
  assert(at >= 0, start);
  let depth = 0, i = source.indexOf("{", at);
  if (start.startsWith("const ")) return source.slice(at, source.slice(at).search(/;\r?\n/) + at + 1);
  for (; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0) break;
  }
  return source.slice(at, i + 1);
}

async function load(profiles, me = "me") {
  const source = await readFile("runtime/src/plugins/customProfile/index.tsx", "utf8");
  const parts = ["const DATE_SUFFIX", "function monthsAgo", "const fakeCache", "const building", "function fakeUser", "const BANNER_MARKER", "function hookProfile"]
    .map(start => pick(source, start));
  const { code } = await transform(parts.join("\n") + "\nmodule.exports = { fakeUser, hookProfile };", { loader: "ts" });
  const context = {
    module: { exports: {} }, Map, WeakSet, Date, Object, Reflect,
    getProfileDataFor: id => profiles[id] ?? null, dataVersion: () => 1, myId: () => me,
    avatarDecoration: asset => ({ asset }), wantsNitroLook: data.wantsNitroLook, hasCustomBadgesConfigured: data.hasCustomBadgesConfigured,
    NITRO_LEVEL_MONTHS: [0, 1, 3], BOOST_MONTHS: [1, 2], mergeRecord: (record, merged) => ({ ...record, ...merged }),
  };
  vm.runInNewContext(code, context);
  return context.module.exports;
}

test("a real Nitro account keeps Nitro on its user record with Simulate Nitro off", async () => {
  const { fakeUser } = await load({ me: { nitro: false, globalName: "Custom" }, other: { nitro: false, username: "x" } });
  const real = { id: "me", username: "u", premiumType: 2, premiumSince: "2021-01-01" };
  assert.equal(fakeUser(real).premiumType, 2);
  assert.equal(fakeUser(real).premiumSince, "2021-01-01");
  // Without real Nitro, what Simulate Nitro would add stays off
  assert.equal(fakeUser({ id: "other", username: "o", premiumType: 0, premiumSince: null }).premiumType, 0);
});

test("a real Nitro account's profile shows its custom profile colors with Simulate Nitro off", async () => {
  const { hookProfile } = await load({ me: { nitro: false, accentColor: 1, accentColor2: 2 }, plain: { nitro: false, accentColor: 3 } });
  const shown = hookProfile({ userId: "me", premiumType: 2, themeColors: [9, 9] }, "me");
  assert.equal(JSON.stringify(shown.themeColors), "[1,2]");
  assert.equal(shown.premiumType, 2);
  // Without any Nitro there are no profile colors to show, as before
  assert.equal(hookProfile({ userId: "plain", premiumType: 0 }, "plain").themeColors, undefined);
});
