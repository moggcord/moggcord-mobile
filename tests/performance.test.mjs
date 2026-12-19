import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as vendored from "../runtime/vendor/spitroast/index.mjs";
import { nativeModule } from "./native-host.mjs";

const require = createRequire(import.meta.url);
const upstream = require("spitroast");

// Runs the same patches through a patcher and writes down everything that happened
function scenario(patcher) {
  const log = [];
  class Thing { constructor(x) { this.x = x; } }
  const target = {
    add(a, b) { log.push(["orig", a, b, this === target]); return a + b; },
    Thing,
  };
  const results = [];
  const u1 = patcher.before("add", target, args => { log.push(["before1", ...args]); return [args[0] * 10, args[1]]; });
  const u2 = patcher.before("add", target, args => { log.push(["before2", ...args]); });
  const u3 = patcher.instead("add", target, (args, orig) => { log.push(["instead1", ...args]); return orig(args[0], args[1] + 1) * 2; });
  const u4 = patcher.instead("add", target, (args, orig) => { log.push(["instead2", ...args]); return orig(...args) + 1000; });
  const u5 = patcher.after("add", target, (args, ret) => { log.push(["after1", ret]); return ret + 1; });
  const u6 = patcher.after("add", target, (args, ret) => { log.push(["after2", ret]); });
  results.push(target.add(1, 2));
  u4(); results.push(target.add(1, 2));
  u3(); results.push(target.add(1, 2));
  u1(); u2(); results.push(target.add(1, 2));
  patcher.after("add", target, (_, ret) => ret * 3, true);
  results.push(target.add(1, 2), target.add(1, 2));
  u5(); u6(); results.push(target.add(1, 2));
  results.push(target.add.toString().includes("orig"), Object.hasOwn(target, "add"));
  patcher.after("Thing", target, (_, made) => { made.patched = true; });
  const made = new target.Thing(5);
  results.push(made.x, made.patched, made instanceof Thing);
  return { log, results };
}

test("the vendored patcher runs patches exactly as spitroast does", () => {
  assert.deepEqual(scenario(vendored), scenario(upstream));
});

test("the vendored patcher restores the original once every patch is gone", () => {
  const original = function () { return 1; };
  const target = { f: original };
  const a = vendored.after("f", target, () => 2);
  const b = vendored.instead("f", target, () => 3);
  assert.equal(target.f(), 2);
  a();
  assert.equal(target.f(), 3);
  b();
  assert.equal(target.f, original);
  assert.equal(vendored.patchedObjects.has(target), false);
  // Unpatching twice does nothing
  assert.equal(a(), false);
});

test("a function with only after patches doesn't make instead closures on each call", () => {
  // Counted through the arrays the hook reads: with no instead patch the original is called straight away
  const target = { f(a, b) { return a + b; } };
  const unpatch = vendored.after("f", target, (_, ret) => ret + 1);
  assert.equal(target.f(1, 2), 4);
  assert.deepEqual(vendored.patchedObjects.get(target).f.I, []);
  unpatch();
});

async function loadJsx(runtime) {
  return nativeModule("runtime/src/lib/api/react/jsx.ts", { "@metro": { findByProps: () => runtime } });
}

test("the JSX runtime is wrapped with plain functions, not a patch", async () => {
  const created = [];
  const runtime = {
    jsx: (type, props, key) => { created.push([type, props, key]); return { type, props, key }; },
    jsxs: (type, props, key) => ({ type, props, key, static: true }),
  };
  const originalJsx = runtime.jsx;
  const { patchJsx, onJsxProps, onJsxCreate, deleteJsxCreate } = await loadJsx(runtime);
  const unpatch = patchJsx();
  assert.notEqual(runtime.jsx, originalJsx);
  assert.equal(String(runtime.jsx).includes("Proxy"), false);

  // Elements are made as before
  assert.deepEqual(runtime.jsx("Text", { a: 1 }, "k"), { type: "Text", props: { a: 1 }, key: "k" });
  assert.equal(runtime.jsxs("View", {}).static, true);

  // The iOS band-aid still turns an element with no type into a view
  assert.equal(runtime.jsx(undefined, {}).type, "RCTView");

  // Props hooks change a named component's props before it's made
  function ProfileBadge() { }
  const stop = onJsxProps("ProfileBadge", props => ({ ...props, source: { uri: "x" } }));
  assert.deepEqual(runtime.jsx(ProfileBadge, { id: "b" }).props, { id: "b", source: { uri: "x" } });
  const Memo = { $$typeof: "memo", type: ProfileBadge };
  assert.deepEqual(runtime.jsx(Memo, { id: "c" }).props, { id: "c", source: { uri: "x" } });
  function Other() { }
  assert.deepEqual(runtime.jsx(Other, { id: "d" }).props, { id: "d" });
  stop();
  assert.deepEqual(runtime.jsx(ProfileBadge, { id: "b" }).props, { id: "b" });

  // onJsxCreate still sees the elements of its component
  const seen = [];
  const cb = (Component, ret) => { seen.push(Component.name); return { ...ret, changed: true }; };
  onJsxCreate("Other", cb);
  assert.equal(runtime.jsx(Other, {}).changed, true);
  deleteJsxCreate("Other", cb);
  assert.equal(runtime.jsx(Other, {}).changed, undefined);
  assert.deepEqual(seen, ["Other"]);

  // Wrapping twice doesn't wrap the wrapper
  const wrapped = runtime.jsx;
  patchJsx();
  assert.equal(runtime.jsx, wrapped);

  unpatch();
  assert.equal(runtime.jsx, originalJsx);
});

test("an icon this Discord doesn't have isn't looked for through every asset each time", async () => {
  let scans = 0;
  const flagsIndex = { 1: 2, 2: 2, 3: 2 };
  const assets = { 11: { name: "CheckmarkIcon" }, 12: { name: "TrashIcon" }, 13: { name: "PencilIcon" } };
  let now = 1_000_000;
  const { findAssetId } = await nativeModule("runtime/src/lib/api/assets/index.ts", {
    "@metro/internals/caches": {
      getMetroCache: () => { scans++; return { flagsIndex }; },
      getIndexedAssetModule: () => undefined,
      indexAssetName() { },
    },
    "@metro/internals/enums": { ModuleFlags: { ASSET: 2 } },
    "@metro/internals/modules": { requireModule: id => Number(id) + 10 },
    "./patches": { assetsModule: { getAssetByID: id => assets[id] && { ...assets[id] } } },
  }, { Date: { now: () => now } });

  assert.equal(findAssetId("TrashIcon"), 12);
  assert.equal(findAssetId("TrashIcon"), 12);
  assert.equal(scans, 1);
  assert.equal(findAssetId("NoSuchIcon"), undefined);
  for (let i = 0; i < 50; i++) findAssetId("NoSuchIcon");
  assert.equal(scans, 2);
  // Looked for again after a while
  now += 11_000;
  assert.equal(findAssetId("NoSuchIcon"), undefined);
  assert.equal(scans, 3);
});

test("searching Discord's modules again doesn't save the module index again", async () => {
  let saves = 0;
  const caches = await nativeModule("runtime/src/metro/internals/caches.ts", {
    "@lib/api/native/fs": { fileExists: async () => false, readFile: async () => "", writeFile() { } },
    "@lib/api/native/modules": { NativeClientInfoModule: { getConstants: () => ({ Build: "1" }) } },
    "es-toolkit": { debounce: () => () => { saves++; } },
    "./enums": { ModuleFlags: { EXISTS: 1 }, ModulesMapInternal: { FULL_LOOKUP: 0, NOT_FOUND: 1 } },
    "./modules": { requireModule() { } },
  }, { window: { modules: {} } });
  await caches.initMetroCache();
  saves = 0;
  const first = caches.getCacherForUniq("bunny.metro.byProps(a)", false);
  first.cacheId(5, {});
  assert.equal(saves, 1);
  for (let i = 0; i < 20; i++) caches.getCacherForUniq("bunny.metro.byProps(a)", false).cacheId(5, {});
  assert.equal(saves, 1);
  const missing = caches.getCacherForUniq("bunny.metro.byStoreName(Nope)", false);
  missing.finish(true);
  assert.equal(saves, 2);
  for (let i = 0; i < 20; i++) caches.getCacherForUniq("bunny.metro.byStoreName(Nope)", false).finish(true);
  assert.equal(saves, 2);
});

test("a module found once is handed back without going through the index again", async () => {
  let lookups = 0;
  const store = { getName: () => "UserStore" };
  const { findExports } = await nativeModule("runtime/src/metro/finders.ts", {
    "./internals/caches": { getCacherForUniq: () => ({ cacheId() { }, finish() { } }) },
    "./internals/modules": {
      *getModules() { lookups++; yield [7, store]; },
      requireModule: () => store,
    },
  });
  const filter = Object.assign(m => m.getName?.() === "UserStore", { uniq: "bunny.metro.byStoreName(UserStore)", raw: false });
  assert.equal(findExports(filter), store);
  assert.equal(findExports(filter), store);
  assert.equal(lookups, 1);
  // Dynamic filters can share a name, so they're searched every time
  const dynamic = Object.assign(m => m.getName?.() === "UserStore", { uniq: "dynamic::abc", raw: false });
  findExports(dynamic);
  findExports(dynamic);
  assert.equal(lookups, 3);
  // Nothing found isn't kept
  const none = Object.assign(() => false, { uniq: "bunny.metro.byProps(none)", raw: false });
  assert.equal(findExports(none), undefined);
  assert.equal(findExports(none), undefined);
  assert.equal(lookups, 5);
});
