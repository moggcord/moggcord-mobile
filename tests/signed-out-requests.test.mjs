import assert from "node:assert/strict";
import test from "node:test";
import { nativeModule } from "./native-host.mjs";

async function hooksWith(auth) {
  const sent = [];
  const http = { getAPIBaseURL() {}, get() {}, post: async request => { sent.push(request.url); return { body: [{ external_asset_path: "x" }] }; } };
  const hooks = await nativeModule("runtime/src/plugins/hooks.tsx", {
    "@lib/utils/externalLinks": { isWebLink: url => /^https?:\/\/\S/i.test(url) },
    "react": {}, "react/jsx-runtime": {}, "react-native": {}, "@core/i18n": { t: text => text },
    "@lib/api/assets": {}, "@lib/api/commands": {}, "@lib/api/commands/types": { ApplicationCommandOptionType: {} },
    "@lib/api/flux": {}, "@lib/api/patcher": {}, "@lib/ui/toasts": {}, "@lib/utils/lazy": {},
    "@metro": { findByName: () => null, findByProps: () => http }, "@metro/common": {}, "@metro/common/components": {},
    "./common": { getStore: name => name === "AuthenticationStore" ? auth() : undefined, moduleAt() {}, afterRender() {}, dispatchSoon() {} }
  });
  return { hooks, sent };
}

test("plugins send nothing to Discord while it isn't signed in, like while the 2FA code is typed", async () => {
  let token = null;
  const { hooks, sent } = await hooksWith(() => ({ getToken: () => token, getId: () => undefined }));
  await assert.rejects(hooks.api("post", "/applications/1/external-assets", { urls: ["https://a"] }));
  assert.deepEqual(sent, [], "a request then would come back 401 and end the sign-in");

  token = "signed in";
  await hooks.api("post", "/applications/1/external-assets", { urls: ["https://a"] });
  assert.deepEqual(sent, ["/applications/1/external-assets"]);
});

test("a Discord whose sign-in can't be read still gets the requests", async () => {
  const { hooks, sent } = await hooksWith(() => undefined);
  await hooks.api("post", "/x");
  assert.deepEqual(sent, ["/x"]);
});
