import assert from "node:assert/strict";
import test from "node:test";
import { nativeModule } from "./native-host.mjs";

test("NoTrack's stand-ins for Discord's tracking answer like the real ones, so code that chains on them goes on", async () => {
  const analytics = { AnalyticsActionHandlers: {}, trackMaker() {}, track: () => Promise.resolve("sent") };
  const network = { trackNetworkAction: () => Promise.resolve() };
  const metrics = { _metrics: [], _intervalId: 1, increment: () => "counted", distribution() {} };
  const http = { HTTP: { post() {} }, post() {}, getAPIBaseURL() {} };
  const modules = { AnalyticsActionHandlers: analytics, trackNetworkAction: network, _metrics: metrics, HTTP: http };
  const { default: plugin } = await nativeModule("runtime/src/plugins/noTrack/index.ts", {
    "@core/i18n": { tx: text => text },
    "@lib/api/patcher": { instead: (key, module, replacement) => {
      const original = module[key];
      module[key] = (...args) => replacement(args, original);
      return () => { module[key] = original; };
    } },
    "@metro": { findByPropsLazy: key => modules[key] ?? {} },
    "@metro/lazy": { patchWhenLoaded: (module, patch) => patch(module) },
    "../api": { definePlugin: def => def },
    "../common": { onAction: () => () => {} }
  });
  const cleanups = [];
  plugin.start({ cleanup: (...fns) => cleanups.push(...fns) });

  // Like Discord after signing in: it carries on once the event is "sent"
  let after = false;
  await analytics.track("login_successful", {}).then(() => { after = true; });
  assert.ok(after, "code after .then() still runs");
  assert.equal(await network.trackNetworkAction({}), undefined);
  assert.equal(metrics.increment({}), undefined, "metrics still go nowhere");

  cleanups.forEach(fn => fn());
  assert.equal(await analytics.track(), "sent", "turning it off gives Discord its own back");
});
