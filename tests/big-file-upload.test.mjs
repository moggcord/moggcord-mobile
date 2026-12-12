// BigFileUpload, ported from Moggcord PC: the picker is asked for photos and videos without base64, each host gets PC's
// form and its answer is read like PC reads it, the link goes to the chat you're in, and the settings keep PC's keys.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { nativeModule } from "./native-host.mjs";

const UPLOAD = "runtime/src/plugins/bigFileUpload/upload.ts";
const INDEX = "runtime/src/plugins/bigFileUpload/index.tsx";

const i18n = {
  t: (text, vars) => vars ? text.replace(/\{(\w+)\}/g, (match, key) => key in vars ? String(vars[key]) : match) : text,
  tx: text => text
};
const jsx = (type, props, key) => ({ type, props, key });
/** Compares values made in the plugin's realm, whose arrays and objects aren't this realm's */
const same = (actual, expected, message) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected, message);

/** A stand-in for React Native's FormData that keeps the parts in order */
class FakeFormData {
  constructor() { this.parts = []; }
  append(name, value) { this.parts.push([name, value]); }
}

const reply = (body, { status = 200 } = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => typeof body === "string" ? JSON.parse(body) : body,
  text: async () => typeof body === "string" ? body : JSON.stringify(body)
});

/** Stand-ins for the network, the picker and Moggcord's helpers, recording what the plugin does with them */
function world() {
  const w = {
    requests: [], toasts: [], sent: [], inserted: [], copied: [], commands: new Map(), chatButtons: new Map(),
    toolbox: new Map(), prompts: [], errors: [], pickerCalls: [], channels: {}, stores: {}, current: "chan",
    chatBoxOpen: true,
    picked: { assets: [{ uri: "file:///cache/clip.mp4", fileName: "clip.mp4", type: "video/mp4", fileSize: 1024 }] },
    respond: () => reply("https://files.catbox.moe/abc.mp4")
  };
  w.picker = { launchImageLibrary: (options, callback) => { w.pickerCalls.push(options); callback(w.picked); } };
  w.native = { ImagePickerManager: w.picker };
  w.globals = {
    FormData: FakeFormData,
    async fetch(url, init) {
      w.requests.push({ url, init });
      return w.respond(url, init);
    }
  };
  w.uploadModules = {
    "@core/i18n": i18n,
    "@lib/api/native/modules": { getNativeModule: name => w.native[name] }
  };
  w.modules = upload => ({
    "@core/i18n": i18n,
    "@lib/api/assets": { findAssetId: name => name },
    "@lib/ui/toasts": { showToast: text => w.toasts.push(text) },
    "@metro/common/components": { Button: "Button" },
    "react": {},
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "../api": { definePlugin: definition => definition },
    "../common": {
      addChatButton(button) {
        w.chatButtons.set(button.key, button);
        return () => w.chatButtons.delete(button.key);
      },
      addToolboxAction(key, action) {
        w.toolbox.set(key, action);
        return () => w.toolbox.delete(key);
      },
      getChatInputActionButton: () => "ActionButton",
      getStore: name => w.stores[name]
    },
    "../hooks": {
      command(def) {
        w.commands.set(def.name, def);
        return () => w.commands.delete(def.name);
      },
      copy: text => w.copied.push(text),
      currentChannelId: () => w.current,
      describeError: e => String(e?.message ?? e),
      generatedIcon: name => name === "CloudIcon" ? "CloudIconComponent" : undefined,
      getChannel: id => w.channels[id],
      insertText(channelId, text) {
        if (!w.chatBoxOpen) return false;
        w.inserted.push([channelId, text]);
        return true;
      },
      send: async (channelId, content) => void w.sent.push([channelId, content])
    },
    "../shared/navigation": {
      BUTTON_OPTIONS: [{ label: "Hidden", value: "none" }, { label: "Left of the message box", value: "left" }, { label: "Right of the message box", value: "right" }]
    },
    "../ui/dialogs": { prompt: options => w.prompts.push(options) },
    "./upload": upload
  });
  return w;
}

const loadUpload = w => nativeModule(UPLOAD, w.uploadModules, w.globals);

/** Starts the plugin with its settings' defaults, or the given ones */
async function start(w, settings = {}) {
  const upload = await loadUpload(w);
  const module = await nativeModule(INDEX, w.modules(upload), w.globals);
  const plugin = module.default;
  plugin.store = { ...Object.fromEntries(Object.entries(plugin.settings).map(([key, setting]) => [key, setting.default])), ...settings };
  const cleanups = [];
  await plugin.start({
    store: plugin.store,
    cleanup: (...fns) => cleanups.push(...fns.filter(fn => typeof fn === "function")),
    logger: { error: (...args) => w.errors.push(args), warn: () => { } }
  });
  return { plugin, module, store: plugin.store, stop: () => cleanups.splice(0).reverse().forEach(fn => fn()) };
}

const settingsFor = (overrides = {}) => ({
  fileUploader: "Catbox", gofileToken: "", catboxUserHash: "", litterboxTime: "1h", customUploaderRequestURL: "",
  customUploaderFileFormName: "", customUploaderResponseType: "Text", customUploaderURL: "", customUploaderHeaders: "{}",
  customUploaderArgs: "{}", ...overrides
});
const file = (overrides = {}) => ({ uri: "file:///cache/photo.jpg", name: "photo.jpg", type: "image/jpeg", size: 2048, ...overrides });
const MB = 1024 * 1024;

test("BigFileUpload keeps PC's name, description and setting keys with PC's defaults", async () => {
  const w = world();
  const { default: plugin } = await nativeModule(INDEX, w.modules(await loadUpload(w)), w.globals);
  same([plugin.id, plugin.name, plugin.description], [
    "moggcord.big-file-upload", "BigFileUpload",
    "Bypasses Discord's upload limit via GoFile, Catbox, or a custom uploader. Button in the right-click menu or /fileupload command."
  ]);
  assert.equal(plugin.enabledByDefault, undefined, "not on by default");
  assert.match(readFileSync("runtime/src/plugins/manifest.ts", "utf8"), new RegExp(`icon: "${plugin.icon}"`), "an icon the manifest already uses");
  const PLUGIN_TAGS = ["Appearance", "Chat", "Customisation", "Emotes", "Friends", "Fun", "Media", "Notifications", "Privacy", "Servers", "Utility", "Voice"]; // api.ts
  assert.ok(plugin.tags.length && plugin.tags.every(tag => PLUGIN_TAGS.includes(tag)));

  // Moggcord PC's settings, so a PC backup carries over
  const pc = {
    fileUploader: "Catbox", gofileToken: "", autoSend: "No", catboxUserHash: "", litterboxTime: "1h",
    customUploaderName: "", customUploaderRequestURL: "", customUploaderFileFormName: "", customUploaderResponseType: "Text",
    customUploaderURL: "", customUploaderThumbnailURL: "", customUploaderHeaders: "{}", customUploaderArgs: "{}"
  };
  for (const [key, value] of Object.entries(pc)) assert.equal(plugin.settings[key]?.default, value, key);
  same(Object.keys(plugin.settings).filter(key => !(key in pc)), ["button"]);
  assert.equal(plugin.settings.button.default, "left");
  same(plugin.settings.fileUploader.options.map(o => o.value), ["Custom", "Catbox", "Litterbox", "GoFile"]);
  same(plugin.settings.autoSend.options.map(o => o.value), ["Yes", "No"]);
  same(plugin.settings.litterboxTime.options.map(o => o.value), ["1h", "12h", "24h", "72h"]);
  same(plugin.settings.customUploaderResponseType.options.map(o => o.value), ["Text", "JSON"]);
});

test("the picker is asked for photos and videos, without base64, and backing out gives nothing", async () => {
  const w = world();
  const { pickFile } = await loadUpload(w);
  same(await pickFile(), { uri: "file:///cache/clip.mp4", name: "clip.mp4", type: "video/mp4", size: 1024 });
  const [options] = w.pickerCalls;
  assert.equal(options.mediaType, "mixed");
  assert.equal(options.includeBase64, false);
  assert.equal(options.selectionLimit, 1);
  assert.equal(options.quality, 1, "full quality, so the original is uploaded");
  same([options.maxWidth, options.maxHeight], [0, 0]);

  w.picked = { assets: [{ uri: "content://media/external/images/1234" }] };
  same(await pickFile(), { uri: "content://media/external/images/1234", name: "1234", type: "application/octet-stream", size: 0 });

  w.picked = { didCancel: true };
  assert.equal(await pickFile(), undefined);

  w.picked = { errorCode: "permission", errorMessage: "Permission denied" };
  await assert.rejects(pickFile(), /Permission denied/);

  delete w.native.ImagePickerManager;
  await assert.rejects(pickFile(), /Couldn't open the photo picker/);
});

test("Catbox gets PC's form, with the file streamed from its uri, and its text answer is the link", async () => {
  const w = world();
  const { uploadToCatbox, uploadFile } = await loadUpload(w);
  w.respond = () => reply("https://files.catbox.moe/abc.jpg\n");
  assert.equal(await uploadFile(file(), settingsFor({ catboxUserHash: "hash" })), "https://files.catbox.moe/abc.jpg ");
  const [{ url, init }] = w.requests;
  assert.equal(url, "https://catbox.moe/user/api.php");
  assert.equal(init.method, "POST");
  same(init.body.parts, [
    ["reqtype", "fileupload"],
    ["fileToUpload", { uri: "file:///cache/photo.jpg", name: "photo.jpg", type: "image/jpeg" }],
    ["userhash", "hash"]
  ]);

  // Big videos go through embeds.video, like on PC
  w.respond = () => reply("https://files.catbox.moe/abc.mp4");
  assert.equal(await uploadToCatbox(file({ name: "a.mp4", size: 150 * MB }), settingsFor()), "https://embeds.video/https://files.catbox.moe/abc.mp4 ");
  assert.equal(await uploadToCatbox(file({ name: "a.mp4", size: 149 * MB }), settingsFor()), "https://files.catbox.moe/abc.mp4 ");

  w.respond = () => reply("File too large");
  await assert.rejects(uploadToCatbox(file(), settingsFor()), /Catbox: File too large/);
});

test("Litterbox gets PC's form with the expiry time", async () => {
  const w = world();
  const { uploadFile } = await loadUpload(w);
  w.respond = () => reply("https://litter.catbox.moe/xyz.png");
  assert.equal(await uploadFile(file(), settingsFor({ fileUploader: "Litterbox", litterboxTime: "72h" })), "https://litter.catbox.moe/xyz.png");
  const [{ url, init }] = w.requests;
  assert.equal(url, "https://litterbox.catbox.moe/resources/internals/api.php");
  same(init.body.parts, [
    ["reqtype", "fileupload"],
    ["fileToUpload", { uri: "file:///cache/photo.jpg", name: "photo.jpg", type: "image/jpeg" }],
    ["time", "72h"]
  ]);

  w.respond = () => reply("<html>Error</html>");
  await assert.rejects(uploadFile(file(), settingsFor({ fileUploader: "Litterbox" })), /Litterbox/);
});

test("GoFile looks up a server first, then uploads to it and links its download page", async () => {
  const w = world();
  const { uploadFile } = await loadUpload(w);
  w.respond = url => url === "https://api.gofile.io/servers"
    ? reply({ status: "ok", data: { servers: [{ name: "store7" }] } })
    : reply({ status: "ok", data: { downloadPage: "https://gofile.io/d/AbC" } });
  assert.equal(await uploadFile(file(), settingsFor({ fileUploader: "GoFile", gofileToken: "tok" })), "https://gofile.io/d/AbC ");
  same(w.requests.map(r => r.url), ["https://api.gofile.io/servers", "https://store7.gofile.io/uploadFile"]);
  assert.equal(w.requests[1].init.method, "POST");
  same(w.requests[1].init.body.parts, [
    ["file", { uri: "file:///cache/photo.jpg", name: "photo.jpg", type: "image/jpeg" }],
    ["token", "tok"]
  ]);

  w.requests.length = 0;
  await uploadFile(file(), settingsFor({ fileUploader: "GoFile" }));
  same(w.requests[1].init.body.parts.map(([name]) => name), ["file"], "no token part without a token");

  w.respond = url => url === "https://api.gofile.io/servers"
    ? reply({ status: "ok", data: { servers: [{ name: "store1" }] } })
    : reply({ status: "error-rateLimit" });
  await assert.rejects(uploadFile(file(), settingsFor({ fileUploader: "GoFile" })), /error-rateLimit/);
});

test("the custom uploader sends PC's form and headers and reads the link from text or a JSON path", async () => {
  const w = world();
  const { uploadFile, jsonPath } = await loadUpload(w);
  const custom = overrides => settingsFor({
    fileUploader: "Custom", customUploaderRequestURL: "https://up.example/api",
    customUploaderArgs: JSON.stringify({ key: "secret", "": "" }),
    customUploaderHeaders: JSON.stringify({ Authorization: "Bearer x", "Content-Type": "multipart/form-data", "": "" }),
    ...overrides
  });

  w.respond = () => reply(" https://up.example/f/1.png \n");
  assert.equal(await uploadFile(file(), custom()), "https://up.example/f/1.png ");
  const [{ url, init }] = w.requests;
  assert.equal(url, "https://up.example/api");
  same(init.body.parts, [
    ["file[]", { uri: "file:///cache/photo.jpg", name: "photo.jpg", type: "image/jpeg" }],
    ["key", "secret"]
  ], "PC's default form name; the empty row isn't sent");
  same(init.headers, { Authorization: "Bearer x" }, "the form sets its own Content-Type");

  w.respond = () => reply({ data: { link: "https://up.example/f/2.mp4" } });
  assert.equal(await uploadFile(file({ name: "v.mp4" }), custom({ customUploaderFileFormName: "upload", customUploaderResponseType: "JSON", customUploaderURL: "data.link" })),
    "https://embeds.video/https://up.example/f/2.mp4 ", "any video goes through embeds.video for a custom uploader, like on PC");
  assert.equal(w.requests[1].init.body.parts[0][0], "upload");

  await assert.rejects(uploadFile(file(), custom({ customUploaderResponseType: "JSON", customUploaderURL: "data.url" })), /Invalid URL path: data\.url/);

  // A ShareX config's way of writing the path
  same(jsonPath("{json:files[0].url}"), { path: ["files", "0", "url"], sharex: true });
  w.respond = () => reply({ files: [{ url: "https://up.example/f/3.png" }] });
  assert.equal(await uploadFile(file(), custom({ customUploaderURL: "{json:files[0].url}" })), "https://up.example/f/3.png ");

  w.respond = () => reply("nope", { status: 500 });
  await assert.rejects(uploadFile(file(), custom()), /HTTP error! status: 500/);

  w.respond = () => reply("not a link");
  await assert.rejects(uploadFile(file(), custom()), /Not a link/);

  await assert.rejects(uploadFile(file(), settingsFor({ fileUploader: "Imgur" })), /Unknown uploader/);
});

test("/fileupload picks a file, uploads it and sends the link to the chat it was used in", async () => {
  const w = world();
  w.respond = () => reply("https://files.catbox.moe/abc.mp4");
  const { stop } = await start(w, { autoSend: "Yes" });
  const fileupload = w.commands.get("fileupload");
  assert.equal(fileupload.description, "Upload a file");
  assert.equal(fileupload.run({}, { channel: { id: "dm" } }), undefined, "answers nothing itself");
  await new Promise(resolve => setImmediate(resolve));
  same(w.sent, [["dm", "https://files.catbox.moe/abc.mp4"]]);
  same(w.toasts, ["Uploading clip.mp4…", "Uploaded to Catbox"]);
  assert.equal(w.pickerCalls[0].includeBase64, false);

  stop();
  assert.equal(w.commands.size + w.chatButtons.size + w.toolbox.size, 0, "stopping removes the command, button and toolbox entry");
});

test("without Auto-Send the link goes into the chat box, or the clipboard once the chat was left", async () => {
  const w = world();
  w.respond = () => reply("https://files.catbox.moe/abc.jpg");
  const { module, store } = await start(w);
  assert.equal(store.autoSend, "No");
  await module.uploadBigFile("chan", store, { error: () => { } });
  same(w.inserted, [["chan", "https://files.catbox.moe/abc.jpg "]]);
  assert.equal(w.sent.length, 0);

  w.chatBoxOpen = false;
  await module.uploadBigFile("chan", store, { error: () => { } });
  same(w.copied, ["https://files.catbox.moe/abc.jpg"]);
});

test("the chat bar button and toolbox entry upload to the chat you're in", async () => {
  const w = world();
  w.current = "here";
  w.respond = () => reply("https://files.catbox.moe/abc.jpg");
  const { store } = await start(w, { autoSend: "Yes" });

  const button = w.chatButtons.get("big-file-upload");
  assert.equal(button.side(), "left");
  store.button = "none";
  assert.equal(button.side(), "none");
  const element = button.render();
  assert.equal(element.type, "ActionButton");
  assert.equal(element.props.IconComponent, "CloudIconComponent", "the first upload icon Discord has");
  assert.equal(element.props.accessibilityLabel, "Upload a Big File");
  element.props.onPress();
  await new Promise(resolve => setImmediate(resolve));

  const entry = w.toolbox.get("big-file-upload");
  assert.equal(entry.label(), "Upload a Big File");
  await entry.run();
  same(w.sent, [["here", "https://files.catbox.moe/abc.jpg"], ["here", "https://files.catbox.moe/abc.jpg"]]);
});

test("backing out of the picker does nothing", async () => {
  const w = world();
  w.picked = { didCancel: true };
  const { module, store } = await start(w, { autoSend: "Yes" });
  await module.uploadBigFile("chan", store, { error: () => { } });
  same([w.requests.length, w.sent.length, w.inserted.length, w.toasts.length], [0, 0, 0, 0]);
});

test("failures are shown with PC's messages and nothing is sent", async () => {
  const w = world();
  const { module, store } = await start(w, { autoSend: "Yes" });
  const logger = { error: (...args) => w.errors.push(args) };

  w.respond = () => reply("Internal error");
  await module.uploadBigFile("chan", store, logger);
  assert.equal(w.toasts.at(-1), "Error uploading file. Check the console for more info.");
  assert.equal(w.errors.length, 1, "the reason is logged for the plugin's logs");

  store.fileUploader = "Custom";
  store.customUploaderRequestURL = "https://up.example";
  w.respond = () => reply("", { status: 413 });
  await module.uploadBigFile("chan", store, logger);
  assert.equal(w.toasts.at(-1), "Error uploading file: HTTP error! status: 413.");

  store.fileUploader = "Imgur";
  await module.uploadBigFile("chan", store, logger);
  assert.equal(w.toasts.at(-1), "Error: Unknown uploader selected.");

  store.fileUploader = "Catbox";
  delete w.native.ImagePickerManager;
  await module.uploadBigFile("chan", store, logger);
  assert.equal(w.toasts.at(-1), "Couldn't open the photo picker");
  assert.equal(w.sent.length, 0);
});

test("like PC, there's no upload where you can't send messages", async () => {
  const w = world();
  w.channels.locked = { id: "locked", guild_id: "g" };
  w.channels.open = { id: "open", guild_id: "g" };
  w.stores.PermissionStore = { can: (flag, channel) => { assert.equal(BigInt(flag), 2048n); return channel.id === "open"; } };
  w.respond = () => reply("https://files.catbox.moe/abc.jpg");
  const { module, store } = await start(w, { autoSend: "Yes" });
  await module.uploadBigFile("locked", store, { error: () => { } });
  assert.equal(w.pickerCalls.length, 0);
  assert.equal(w.toasts.at(-1), "You can't send messages in this channel");

  await module.uploadBigFile("open", store, { error: () => { } });
  same(w.sent, [["open", "https://files.catbox.moe/abc.jpg"]]);

  await module.uploadBigFile(undefined, store, { error: () => { } });
  assert.equal(w.toasts.at(-1), "Open a chat first");
});

test("a pasted ShareX config sets up the custom uploader like PC's import", async () => {
  const w = world();
  const { plugin, module, store } = await start(w);
  const settings = plugin.SettingsComponent({ store });
  settings.props.onPress();
  assert.equal(w.prompts[0].title, "Import ShareX Config");

  w.prompts[0].onSubmit(JSON.stringify({
    Name: "Mine", RequestURL: "https://up.example", FileFormName: "f", URL: "{json:url}", Headers: { A: "1" }, Arguments: { k: "v" }
  }));
  same([store.fileUploader, store.customUploaderName, store.customUploaderRequestURL, store.customUploaderFileFormName,
    store.customUploaderResponseType, store.customUploaderURL, store.customUploaderHeaders, store.customUploaderArgs],
  ["Custom", "Mine", "https://up.example", "f", "Text", "{json:url}", "{\"A\":\"1\"}", "{\"k\":\"v\"}"]);
  assert.equal(w.toasts.at(-1), "ShareX config imported successfully!");

  assert.throws(() => module.importShareX(store, "not json"), /Error importing ShareX config/);
});
