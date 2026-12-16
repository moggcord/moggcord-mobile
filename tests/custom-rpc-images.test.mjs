import test from "node:test";
import assert from "node:assert/strict";
import { nativeModule } from "./native-host.mjs";

/** Loads CustomRPC's image picker with a stand-in photo picker and upload, and a JSX that builds plain trees */
async function images({ picked = { uri: "file:///cat.png", name: "cat.png", type: "image/png", size: 10 }, upload = async () => "https://files.catbox.moe/abc.png ", running = false } = {}) {
  const w = { toasts: [], errors: [], uploads: [] };
  const jsx = (type, props) => ({ type, props });
  const module = await nativeModule("runtime/src/plugins/customRPC/Images.tsx", {
    "@core/i18n": { t: (text, values) => text.replace(/\{(\w+)\}/g, (_, key) => values?.[key] ?? ""), tx: text => text },
    "@core/vendetta/storage": { useProxy() { } },
    "@lib/api/assets": { findAssetId: name => name },
    "@lib/ui/toasts": { showToast: text => w.toasts.push(text) },
    "@metro/common/components": { Button: "Button", Card: "Card", Stack: "Stack", Text: "Text" },
    "react": { useState: value => [typeof value === "function" ? value() : value, () => { }], useEffect() { } },
    "../api": { isMoggcordPluginRunning: id => running && id === "moggcord.custom-rpc" },
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "react-native": { ActivityIndicator: "ActivityIndicator", Image: "Image", View: "View" },
    "../bigFileUpload/upload": {
      pickFile: async kind => { w.kind = kind; return picked; },
      uploadToCatbox: async (file, settings) => { w.uploads.push([file, settings]); return upload(); }
    },
    "../hooks": { toastError: e => w.errors.push(e) }
  });
  return { w, module };
}

/** Renders function components and collects every element of the tree */
function elements(node, out = []) {
  if (Array.isArray(node)) { node.forEach(child => elements(child, out)); return out; }
  if (!node || typeof node !== "object") return out;
  if (typeof node.type === "function") return elements(node.type(node.props), out);
  out.push(node);
  elements(node.props?.children, out);
  return out;
}

test("CustomRPC's picker uploads the chosen photo and gives back its link", async () => {
  const { w, module } = await images();
  assert.equal(await module.chooseImage(), "https://files.catbox.moe/abc.png");
  assert.equal(w.kind, "photo", "only photos are offered");
  assert.equal(w.uploads[0][0].uri, "file:///cat.png");
  assert.equal(w.uploads[0][1].catboxUserHash, "", "no account needed");
  assert.deepEqual(w.toasts, ["Uploading the image…"]);

  const cancelled = await images({ picked: null });
  assert.equal(await cancelled.module.chooseImage(), undefined);
  assert.equal(cancelled.w.uploads.length, 0, "nothing is uploaded when you back out");
});

test("CustomRPC's settings put the picked image into the large or small image, and can remove it", async () => {
  const { w, module } = await images();
  const store = { largeImage: "", smallImage: "https://example.com/old.png" };
  const tree = elements(module.default({ store }));
  const buttons = tree.filter(e => e.type === "Button");
  assert.deepEqual(buttons.map(b => b.props.text), ["Choose an image", "Choose an image", "Remove"], "remove only where there is an image");
  assert.equal(tree.filter(e => e.type === "Image").length, 1, "a preview of the image there is");

  await buttons[0].props.onPress();
  assert.equal(store.largeImage, "https://files.catbox.moe/abc.png");
  buttons[2].props.onPress();
  assert.equal(store.smallImage, "");
  assert.equal(w.errors.length, 0);
});

test("CustomRPC's picker says what went wrong when the upload fails, and keeps the old image", async () => {
  const { w, module } = await images({ upload: async () => { throw new Error("Catbox: busy"); } });
  const store = { largeImage: "https://example.com/keep.png", smallImage: "" };
  const [choose] = elements(module.default({ store })).filter(e => e.type === "Button");
  await choose.props.onPress();
  assert.equal(store.largeImage, "https://example.com/keep.png");
  assert.match(String(w.errors[0]), /Catbox: busy/);
});

/** The texts a tree shows, in order */
const texts = tree => tree.filter(e => e.type === "Text").map(e => [e.props.children].flat().join(""));
const settings = extra => ({ type: "0", name: "Moggcord", details: "", state: "", largeImage: "", smallImage: "", showElapsed: true,
  button1Text: "", button1Url: "", button2Text: "", button2Url: "", ...extra });

test("CustomRPC's settings show a preview of the status only while CustomRPC is on", async () => {
  const off = await images();
  assert.ok(!texts(elements(off.module.default({ store: settings() }))).includes("Preview"), "no preview while it's off");

  const { module } = await images({ running: true });
  const store = settings({ type: "2", name: "Spotify ", details: "Song", state: " Artist", largeImage: "https://files.catbox.moe/big.png",
    smallImage: "https://files.catbox.moe/small.png", button1Text: "Listen", button1Url: "https://example.com", button2Text: "Broken", button2Url: "nope" });
  const tree = elements(module.default({ store }));
  const shown = texts(tree);
  assert.deepEqual(shown.slice(shown.indexOf("Preview")), ["Preview", "Listening to", "Spotify", "Song", "Artist", "0:00 elapsed"]);
  assert.deepEqual(tree.filter(e => e.type === "Image").map(e => e.props.source.uri).slice(-2),
    ["https://files.catbox.moe/big.png", "https://files.catbox.moe/small.png"], "the large image with the small one on it");
  assert.deepEqual(tree.filter(e => e.type === "Button" && e.props.text === "Listen").length, 1, "only buttons with a link, as Discord shows");
  assert.ok(!tree.some(e => e.props?.text === "Broken"));

  const plain = texts(elements(module.default({ store: settings({ name: " ", showElapsed: false }) })));
  assert.deepEqual(plain.slice(plain.indexOf("Preview")), ["Preview", "Playing", "Moggcord"], "an empty name shows as Moggcord, like the status");
});

test("CustomRPC's preview counts the time like Discord", async () => {
  const { module } = await images();
  assert.deepEqual([5, 65, 3725, -3].map(module.elapsed), ["0:05", "1:05", "1:02:05", "0:00"]);
});
