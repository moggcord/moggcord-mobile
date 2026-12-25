import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { build } from "esbuild";
import vm from "node:vm";
import { replaceVideoControl } from "../shared/voice-controls.js";

async function nativeModule(entryPoint, modules) {
  const output = await build({
    entryPoints: [entryPoint],
    bundle: true, write: false, platform: "node", format: "cjs", logLevel: "silent",
    plugins: [{
      name: "mock-native-host",
      setup(builder) {
        builder.onResolve({ filter: /.*/ }, args =>
          args.kind === "entry-point" ? undefined : { path: args.path, external: true });
      }
    }]
  });
  const context = vm.createContext({
    module: { exports: {} }, exports: {}, console,
    require(name) {
      assert(Object.hasOwn(modules, name), "Unexpected native dependency " + name);
      return modules[name];
    },
    setTimeout(callback) { callback(); }
  });
  vm.runInContext(output.outputFiles[0].text, context);
  return context.module.exports;
}

const port = async (name, modules) => (await nativeModule("runtime/src/plugins/" + name + "/index.tsx", modules)).default;

test("every bundled plugin ID resolves to its own implementation", async () => {
  const manifest = await readFile("runtime/src/plugins/manifest.ts", "utf8");
  const ids = JSON.parse(await readFile("shared/mobile-plugin-ids.json", "utf8"));
  const loaders = new Map([...manifest.matchAll(/"(moggcord\.[a-z0-9-]+)": \(\) => require\("\.\/([^"]+)"\)/g)]
    .map(match => [match[1], match[2]]));
  assert.equal(ids.length, 395);
  assert.equal(loaders.size, ids.length);
  assert(!ids.some(id => /platform-?spoofer/.test(id)), "it gave Discord another device as it signed in, and accounts were signed out: it stays out, also when plugins are taken over from elsewhere");
  for (const id of ids) {
    const directory = loaders.get(id);
    assert(directory, id);
    let text;
    try { text = await readFile("runtime/src/plugins/" + directory + "/index.tsx", "utf8"); }
    catch { text = await readFile("runtime/src/plugins/" + directory + "/index.ts", "utf8"); }
    assert(text.includes('id: "' + id + '"'), "Incorrect implementation for " + id);
    assert.match(text, /\bstart\s*(?:\(|:)/, "No start operation for " + id);
  }
});

test("the shipped Message Logger keeps deleted messages and sends red native rows", async () => {
  const actions = new Map();
  const subscribers = new Map();
  const removals = [];
  const entries = new Map();
  const scheduled = [];
  const cleanups = [];
  let plugin;
  class RowManager {
    generate({ message }) {
      return { type: 1, message: { id: message.id, content: [{ type: "text", content: message.content }] } };
    }
  }
  const original = RowManager.prototype.generate;
  const current = "123456789";
  const store = { getMessage: (_, id) => entries.get(id) };
  const getStore = name => name === "MessageStore" ? store : undefined;
  // A list saved before a restart
  const saved = { items: [{ key: "old-1", id: "40", channelId: "60", author: "vale", deleted: true, content: "From yesterday", at: 1 }] };
  plugin = await port("messageLogger", {
    "@core/i18n": { t: text => text, tx: text => text },
    "@core/vendetta/storage": { awaitStorage: async () => {}, createMMKVBackend: () => ({}), createStorage: () => saved, wrapSync: value => value },
    "react/jsx-runtime": { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
    "@lib/api/assets": { findAssetId: () => 1 },
    "@lib/api/patcher": {
      instead(key, target, callback) {
        const fn = target[key];
        target[key] = function (...args) { return callback.call(this, args, fn); };
        return () => { target[key] = fn; };
      }
    },
    "@lib/ui/toasts": { showToast() {} },
    "@metro": { findByName: name => name === "RowManager" ? RowManager : null },
    "@metro/common": { tokens: {} },
    "@metro/common/components": { Button() {}, Text() {} },
    "react": { useState: value => [value, () => {}], useEffect() {} },
    "react-native": { processColor: () => 0xfff23f43, View: "View" },
    "../api": { definePlugin(definition) {
      definition.store = Object.fromEntries(Object.entries(definition.settings).map(([key, setting]) => [key, setting.default]));
      return definition;
    } },
    "../common": {
      currentUserId: () => current, getStore,
      onAction(type, callback) {
        actions.set(type, callback);
        return () => actions.delete(type);
      },
      subscribe(type, callback) {
        subscribers.set(type, callback);
        return () => subscribers.delete(type);
      },
      dispatchSoon(action) { scheduled.push(action); }
    },
    "../hooks": {
      addMessageAction() { return () => {}; },
      displayName: user => user?.globalName ?? user?.global_name ?? user?.username ?? user?.id,
      getChannel: id => id === "60" ? { id, name: "general", guild_id: "70" } : undefined,
      getGuild: id => id === "70" ? { name: "Moggcord" } : undefined,
      jumpTo() {}
    },
    "../shared/messages": { preview: text => text },
    "../ui/LogList": { default: function LogList() { return null; } }
  });
  const logged = () => {
    const children = [].concat(plugin.SettingsComponent().props.children);
    const list = children.find(child => child?.type?.name === "LoggedMessages");
    return list.type().props.entries;
  };
  const item = { id: "1", channel_id: "2", author: { id: "987654321" }, content: "Keep this text", state: "SENT", flags: 0 };
  entries.set(item.id, item);
  plugin.start({ store: plugin.store, cleanup: (...fns) => cleanups.push(...fns.filter(fn => typeof fn === "function")) });
  const change = actions.get("MESSAGE_DELETE")({ id: "1", channelId: "2" });
  assert.equal(saved.items.length, 1, "nothing overwrites the saved list before it is read back");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(saved.items.length, 2, "once read back, the list is saved together with the new delete");
  assert.equal(change.type, "MESSAGE_UPDATE");
  assert.equal(entries.get("1"), item);
  const row = new RowManager().generate({ message: item });
  assert.equal(row.message.textColor, 0xfff23f43);
  assert.equal(row.message.editedColor, 0xfff23f43);
  assert.equal(row.message.edited, "deleted");
  assert.equal(row.changeType, 2);

  actions.get("MESSAGE_UPDATE")({ message: { id: "1", channel_id: "2", content: "Edited text" } });
  item.content = "Edited text";
  const edited = new RowManager().generate({ message: item });
  assert(edited.message.content.some(part => part.content === "Keep this text"));
  assert(edited.message.content.some(part => part.content === "Edited text"));

  const bulk = actions.get("MESSAGE_DELETE_BULK")({ ids: ["1", "999"], channelId: "2" });
  assert.deepEqual([...bulk.ids], ["999"]);

  // Chats that were never opened aren't in Discord's store: the copy kept on delivery is logged instead
  const deliver = (id, content) => actions.get("MESSAGE_CREATE")({ message: { id, channel_id: "60", content, author: { id: "42", username: "nyx" } } });
  deliver("50", "Unopened chat");
  deliver("51", "Before");
  assert.equal(actions.get("MESSAGE_DELETE")({ id: "50", channelId: "60" }), undefined, "the delete still reaches Discord");
  actions.get("MESSAGE_UPDATE")({ message: { id: "51", channel_id: "60", content: "After" } });
  actions.get("MESSAGE_UPDATE")({ message: { id: "51", channel_id: "60", content: "After" } });
  const list = logged();
  assert.equal(list[0].label, "nyx: Before → After");
  assert.equal(list.filter(entry => entry.label === "nyx: Before → After").length, 1, "an unchanged update isn't another edit");
  assert(list.some(entry => entry.label === "nyx: Unopened chat" && entry.icon === "TrashIcon" && entry.subLabel.includes("#general · Moggcord")));
  assert(list.some(entry => entry.label === "987654321: Keep this text" && entry.subLabel.startsWith("Deleted")));
  assert(list.some(entry => entry.label === "vale: From yesterday"), "the saved list comes back after a restart");
  assert(saved.items.some(entry => entry.content === "Unopened chat"), "new entries are saved");

  // Deleted or edited while the phone paused Discord: no event arrived, the reloaded chat shows it
  deliver("1000", "Oldest");
  deliver("1005", "Vanished");
  deliver("1007", "Typo");
  deliver("1020", "Newer than the reload");
  actions.get("LOAD_MESSAGES_SUCCESS")({ channelId: "60", messages: [
    { id: "1000", channel_id: "60", content: "Oldest", author: { id: "42" } },
    { id: "1007", channel_id: "60", content: "Fixed", author: { id: "42" } },
    { id: "1010", channel_id: "60", content: "Unseen", author: { id: "42" } }
  ] });
  const later = logged();
  assert(later.some(entry => entry.label === "nyx: Vanished" && entry.subLabel.startsWith("Deleted while offline")));
  assert(later.some(entry => entry.label === "nyx: Typo → Fixed" && entry.subLabel.startsWith("Edited while offline")));
  assert(!later.some(entry => entry.label.includes("Newer than the reload")), "messages outside the reloaded stretch are left alone");
  actions.get("LOAD_MESSAGES_SUCCESS")({ channelId: "60", messages: [{ id: "1000", channel_id: "60", content: "Oldest" },
    { id: "1030", channel_id: "60", content: "Later" }] });
  assert.equal(logged().filter(entry => entry.label === "nyx: Vanished").length, 1, "a vanished message is logged once");
  deliver("1040", "Still here");
  actions.get("LOAD_MESSAGES_SUCCESS")({ channelId: "60", cached: true, messages: [{ id: "1030", channel_id: "60", content: "Later" },
    { id: "1050", channel_id: "60", content: "Cache" }] });
  assert(!logged().some(entry => entry.label.includes("Still here")), "Discord's own cache on the phone isn't trusted");

  for (const cleanup of cleanups.reverse()) cleanup();
  assert.equal(RowManager.prototype.generate, original);
  assert(scheduled.some(action => action.type === "MESSAGE_DELETE" && action.id === "1"));
  assert.equal(logged().length, 0, "turning the plugin off forgets what it logged");
});

test("NoCamera hides the camera control and keeps the camera off", async () => {
  const actions = new Map();
  const scheduled = [];
  const toasts = [];
  const cleanups = [];
  let fakeDeafen = false;
  const hooks = {
    useControlsButtons: () => [{ key: "connected-mute" }, { key: "connected-video", render() {} }, { key: "connected-disconnect" }]
  };
  const original = hooks.useControlsButtons;
  const plugin = await port("noCamera", {
    "@core/i18n": { t: text => text, tx: text => text },
    "@lib/addons/plugins": { isPluginEnabled: id => id === "moggcord.fake-mute" && fakeDeafen },
    "@lib/api/assets": { findAssetId: () => 1 },
    "@lib/api/patcher": {
      after(key, target, callback) {
        const fn = target[key];
        target[key] = (...args) => callback(args, fn(...args));
        return () => { target[key] = fn; };
      }
    },
    "@lib/ui/toasts": { showToast: text => toasts.push(text) },
    "../api": { definePlugin: definition => definition },
    "../common": {
      moduleAt: path => path === "modules/voice_panel/native/controls/useControlsButtons.tsx" ? hooks : undefined,
      getStore: name => name === "MediaEngineStore" ? { isVideoEnabled: () => true } : undefined,
      onAction(type, callback) {
        actions.set(type, callback);
        return () => actions.delete(type);
      },
      dispatchSoon: action => scheduled.push(action)
    }
  });
  plugin.start({ cleanup: (...fns) => cleanups.push(...fns.filter(fn => typeof fn === "function")) });
  assert.equal(scheduled.length, 1, "a camera that is on is turned off");
  assert.equal(scheduled[0].type, "MEDIA_ENGINE_SET_VIDEO_ENABLED");
  assert.equal(scheduled[0].enabled, false);

  assert.deepEqual([...hooks.useControlsButtons().map(button => button.key)], ["connected-mute", "connected-disconnect"]);
  fakeDeafen = true;
  assert(hooks.useControlsButtons().some(button => button.key === "connected-video"), "Fake Deafen keeps its button in that place");

  const camera = actions.get("MEDIA_ENGINE_SET_VIDEO_ENABLED");
  assert.equal(camera({ enabled: true }), false, "turning the camera on is blocked");
  assert.deepEqual(toasts, ["NoCamera kept your camera off"]);
  assert.equal(camera({ enabled: false }), undefined, "turning it off still works");

  for (const cleanup of cleanups.reverse()) cleanup();
  assert.equal(hooks.useControlsButtons, original);
  assert(!actions.has("MEDIA_ENGINE_SET_VIDEO_ENABLED"));
});

test("the mobile screen opens the real list without desktop catalog selectors", async () => {
  const screen = await readFile("shared/screen.js", "utf8");
  assert(!screen.includes("Desktop catalog"));
  assert(!screen.includes("Mobile ·"));
  assert(!screen.includes("loadPluginCatalog"));
  assert(screen.includes('heading(t("Plugins"), t("Find a plugin and make it yours."))'));
  assert(screen.includes("plugin.busy"));
});


test("Silent Typing centers its slash on the native keyboard image at the chat button's icon size", async () => {
  const jsx = (type, props) => ({ type, props });
  const nativeIcon = () => {};
  const store = { isEnabled: true, button: "right" };
  let control;
  const plugin = await port("silentTyping", {
    "@core/i18n": { t: value => value, tx: value => value },
    "@core/vendetta/storage": { useProxy: value => value },
    "@lib/api/assets": { findAssetId: () => 1 },
    "@lib/api/commands": { registerCommand: () => () => {} },
    "@lib/api/commands/types": { ApplicationCommandOptionType: { BOOLEAN: 5 } },
    "@lib/ui/toasts": { showToast() {} },
    "@metro/common": { messageUtil: {} },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "react-native": {
      View: "View",
      StyleSheet: {
        create: styles => styles,
        flatten: style => Array.isArray(style) ? Object.assign({}, ...style) : style,
        absoluteFillObject: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 }
      }
    },
    "../api": { definePlugin: definition => ({ ...definition, store }) },
    "../common": {
      moduleAt: () => ({ KeyboardIcon: nativeIcon }),
      getChatInputActionButton: () => "ChatInputActionButton",
      addChatButton: button => { control = button; return () => {}; },
      onAction: () => () => {}
    }
  });
  plugin.start({ store, cleanup() {} });
  const button = control.render();
  for (const size of [20, 24]) {
    const style = [{ width: size, height: size }, { tintColor: "#b0b0b5" }];
    const component = button.props.IconComponent({ style, size: "custom" });
    const frame = component.type(component.props);
    const [keyboard, overlay] = frame.props.children;
    assert.equal(keyboard.type, nativeIcon);
    assert.equal(keyboard.props.size, "custom");
    assert.equal(keyboard.props.style[0], style);
    assert.equal(keyboard.props.style[1], frame.props.style);
    assert.equal(frame.props.style.width, size);
    assert.equal(frame.props.style.height, size);
    assert.deepEqual({ ...overlay.props.style }, {
      position: "absolute", top: 0, right: 0, bottom: 0, left: 0, alignItems: "center", justifyContent: "center"
    });
    assert.equal(overlay.props.children.props.style[1].width, size * 0.9);
  }
  button.props.onPress();
  assert.equal(control.render().props.IconComponent, nativeIcon);
});

test("the camera slot uses the fake control without changing other call buttons", () => {
  const camera = { key: "connected-video", width: 48, x: 16, render: () => "camera" };
  const mic = { key: "connected-mic", render: () => "microphone" };
  const hangup = { key: "connected-disconnect", render: () => "hangup" };
  const controls = Object.freeze([Object.freeze(camera), Object.freeze(mic), Object.freeze(hangup)]);
  let original;
  const next = replaceVideoControl(controls, render => {
    original = render;
    return () => "fake-deafen";
  });
  assert.equal(next.length, 3);
  assert.equal(next[0].render(), "fake-deafen");
  assert.equal(next[0].width, camera.width);
  assert.equal(next[0].x, camera.x);
  assert.equal(original(), "camera");
  assert.equal(next[1], mic);
  assert.equal(next[2], hangup);
  assert.equal(camera.render(), "camera");
});

for (const [platform, socketExport] of [["ios", "socket"], ["ios", "default"], ["android", "store"]]) {
  test(`Fake Deafen updates ${platform} calls through the ${socketExport} gateway export`, async () => {
    const android = platform === "android";
    let channel = "existing-call", muted = !android, deafened = false;
    let refreshes = 0;
    const updates = [], cleanups = [];
    const audioQueue = [];
    const flushAudio = async () => {
      await new Promise(resolve => setImmediate(resolve));
      while (audioQueue.length) {
        audioQueue.splice(0).forEach(run => run());
        await new Promise(resolve => setImmediate(resolve));
      }
    };
    class GatewaySocket {
      voiceStateUpdate(state, extra) { updates.push({ ...state, extra }); }
    }
    const connection = new GatewaySocket();
    const settings = { mute: muted };
    const audio = {
      setSelfMute(context, value, playSound) {
        assert.equal(context, "default");
        assert.equal(playSound, false);
        audioQueue.push(() => { settings.mute = muted = value; });
      },
      toggleSelfDeaf(options) {
        assert.equal(options.syncRemote, false);
        assert.equal(settings.mute, true);
        audioQueue.push(() => { deafened = !deafened; });
      }
    };
    const icons = { withLocalSelfMuteDeaf: state => state };
    const stores = {
      SelectedChannelStore: { getVoiceChannelId: () => channel },
      ChannelStore: { getChannel: id => ({ guild_id: id + "-server" }) },
      GatewayConnectionStore: android ? { getSocket: () => connection } : undefined,
      MediaEngineStore: { isSelfMute: () => muted || deafened, isSelfDeaf: () => deafened, isVideoEnabled: () => false, getSettings: () => settings },
      VoiceStateStore: { emitChange: () => { refreshes++; } },
    };
    let toggle, changed;
    const store = new Proxy({ fakeDeafen: android, fakeMute: false, button: "none" }, {
      set(target, key, value) {
        target[key] = value;
        changed?.(key);
        return true;
      }
    });
    const plugin = await port("fakeMute", {
      "@core/i18n": { t: text => text, tx: text => text },
      "react/jsx-runtime": {},
      "react-native": { Platform: { OS: platform } },
      "@core/vendetta/storage": {},
      "@lib/api/assets": { findAssetId() {} },
      "@lib/api/commands": { registerCommand: () => () => {} },
      "@lib/api/commands/types": { ApplicationCommandOptionType: { BOOLEAN: 5 } },
      "@lib/api/patcher": { after(key, target, patch) {
        const original = target[key];
        target[key] = (...args) => {
          const result = original(...args);
          return patch(args, result) ?? result;
        };
        return () => { target[key] = original; };
      }, before(key, target, patch) {
        const original = target[key];
        target[key] = function (...args) { return original.apply(this, patch.call(this, args) ?? args); };
        return () => { target[key] = original; };
      } },
      "@lib/ui/toasts": { showToast() {} },
      "@metro/common": { FluxDispatcher: { wait: callback => audioQueue.push(callback) } },
      "../api": {
        definePlugin: definition => ({ ...definition, store }),
        onSettingChange(_store, callback) { changed = callback; return () => { changed = undefined; }; }
      },
      "../common": {
        addChatButton: () => () => {},
        currentUserId: () => "me",
        getStore: name => stores[name],
        moduleAt(path) {
          if (path.includes("Singleton")) return android ? undefined : { [socketExport]: connection };
          if (path.includes("AudioActionCreators")) return { default: audio };
          if (path.includes("useLocalSelfMuteDeaf")) return icons;
          return { default: GatewaySocket };
        }
      },
      "../shared/calls": { myVoiceChannel: () => channel },
      "../silentTyping": {},
      "./controls": { installFakeDeafenControls(_plugin, callback) { toggle = callback; return () => {}; } }
    });
    plugin.start({ store, cleanup: (...callbacks) => cleanups.push(...callbacks), logger: { warn: assert.fail } });
    assert.equal(store.fakeDeafen, false);
    assert.equal(muted, !android);
    toggle();
    if (android) {
      assert.equal(updates.length, 0);
      assert.equal(muted, false);
      await flushAudio();
    }
    assert.equal(updates.length, 1);
    assert.equal(updates[0].channelId, channel);
    assert.equal(updates[0].selfMute, true);
    assert.equal(updates[0].selfDeaf, true);
    const row = {
      channelId: channel, userId: "me", sessionId: "session", selfMute: true, selfDeaf: false,
      merge(update) { return { ...this, ...update }; }
    };
    const local = { sessionId: row.sessionId };
    assert.equal(icons.withLocalSelfMuteDeaf(row, local).selfDeaf, android);
    assert.equal(icons.withLocalSelfMuteDeaf(row, { sessionId: "different" }), row);
    const other = { ...row, userId: "someone-else" };
    assert.equal(icons.withLocalSelfMuteDeaf(other, local), other);
    assert.equal(row.selfDeaf, false);
    toggle();
    assert.equal(updates[1].selfDeaf, false);
    assert.equal(icons.withLocalSelfMuteDeaf(row, local).selfDeaf, false);
    assert.equal(refreshes, android ? 2 : 0);
    muted = settings.mute = false;
    channel = "other-call";
    deafened = android;
    toggle();
    if (android) await flushAudio();
    assert.equal(updates[2].channelId, channel);
    assert.equal(updates[2].selfMute, android);
    assert.equal(updates[2].selfDeaf, android);
    assert.equal(deafened, false);
    if (android) {
      const payload = Object.freeze({ channelId: channel, guildId: "server", selfMute: true, selfDeaf: false, flags: 4 });
      connection.voiceStateUpdate(payload, "preserved");
      assert.equal(payload.selfDeaf, false);
      assert.equal(updates.at(-1).extra, "preserved");
      muted = false;
      toggle();
      assert.equal(updates.at(-1).selfMute, false);
      assert.equal(updates.at(-1).selfDeaf, false);
      assert.equal(updates.at(-1).flags, 4);
      deafened = true;
      toggle();
      toggle();
      await flushAudio();
      assert.equal(deafened, true);
      assert.equal(store.fakeDeafen, false);
    }
    const previous = updates.length;
    channel = undefined;
    store.fakeDeafen = false;
    cleanups.reverse().forEach(stop => stop());
    assert.equal(updates.length, previous);
  });
}

test("the real fake control follows native muted styles and keeps its slash inside its icon", async () => {
  const patches = new Map();
  const buttonProps = Object.freeze({ width: 48, height: 48 });
  const wrapperSpecs = { value: { drawerMode: false } };
  let openedCamera = 0;
  let activeChannel = "voice-room";
  const camera = () => { openedCamera++; };
  const tree = { type: "AnimatedButtonWrapper", props: { props: buttonProps, onPress: camera, style: { backgroundColor: "white" } } };
  const styles = {
    iconBg: { backgroundColor: "transparent" },
    iconBgVoiceMuted: { backgroundColor: "native-muted-background", borderWidth: 1 },
    iconFill: { color: "native-normal" }, iconFillRed: { color: "native-muted-red" }
  };
  const video = { default() {} }, hooks = { useControlsButtons() {} };
  const voiceRows = { HideSelfVideo() {}, AudioRouteButton() {} };
  const groups = { TableRowGroup() {} };
  const modules = {
    "modules/voice_panel/native/controls/useControlsButtons.tsx": hooks,
    "modules/voice_panel/native/controls/buttons/VoicePanelVideoButton.tsx": video,
    "modules/voice_panel/native/controls/VoicePanelVoiceControlsButtons.tsx": voiceRows,
    "design/components/TableRow/native/TableRowGroup.native.tsx": groups,
    "modules/voice_panel/native/controls/buttons/VoicePanelStyles.tsx": {
      useVoicePanelButtonStyles(specs) { assert.equal(specs, wrapperSpecs); return styles; }
    }
  };
  const jsx = (type, props, key) => ({ type, props, key });
  const api = await nativeModule("runtime/src/plugins/fakeMute/controls.tsx", {
    "@core/i18n": { t: value => value },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "react": {
      createContext: () => ({ Consumer: "Consumer", Provider: "Provider" }),
      isValidElement: value => !!value?.type,
      cloneElement: (value, props) => ({ ...value, props: { ...value.props, ...props } })
    },
    "react-native": { Text: "Text", StyleSheet: { flatten: value => value } },
    "@core/vendetta/storage": { useProxy: value => value },
    "@lib/api/assets": { findAssetId: () => 123 },
    "@lib/api/patcher": {
      after: () => () => {},
      before(key, target, callback) {
        assert.equal(key, "TableRowGroup");
        assert.equal(target, groups);
        patches.set(target, callback);
        return () => patches.delete(target);
      }
    },
    "@metro": { findByProps: () => ({ Svg: "Svg", Path: "Path" }) },
    "@metro/common/components": { TableRow: Object.assign(() => {}, { Arrow: "Arrow", Icon: "RowIcon" }) },
    "@lib/utils": { findInReactTree: () => null },
    "../../../../shared/voice-controls": { replaceVideoControl },
    "../shared/calls": { myVoiceChannel: () => activeChannel },
    "../common": {
      moduleAt: path => modules[path],
      afterRender(module, key, callback) { patches.set(module, callback); return () => patches.delete(module); }
    }
  });
  const stop = api.installFakeDeafenControls({ store: {} }, () => {});
  const consumer = patches.get(video)({ wrapperSpecs }, tree);
  assert.equal(consumer.props.children(null), tree);
  for (const on of [false, true]) {
    let toggles = 0;
    const element = consumer.props.children({ on, toggle: () => toggles++ });
    const button = element.type(element.props);
    assert.equal(button.type, tree.type);
    assert.equal(button.props.props, buttonProps);
    assert.equal(button.props.style.at(-1), on ? styles.iconBgVoiceMuted : styles.iconBg);
    button.props.onPress();
    assert.equal(toggles, 1);
    const icon = button.props.children;
    assert.equal(icon.props.color, on ? "native-muted-red" : "native-normal");
    const svg = icon.type(icon.props);
    assert.equal(svg.type, "Svg");
    assert.equal(typeof svg.props.width, "number");
    assert(svg.props.width > 24 && svg.props.width < buttonProps.width);
    assert.equal(svg.props.height, svg.props.width);
    assert.equal(svg.props.children.filter(Boolean).length, on ? 2 : 1);
    assert(svg.props.children.filter(Boolean).every(child => child.type === "Path"));
  }
  const applyGroup = patches.get(groups);
  const ownCamera = jsx(voiceRows.HideSelfVideo, {});
  const audioOutput = jsx(voiceRows.AudioRouteButton, { channel: { id: activeChannel }, connected: true });
  const invite = jsx("InviteButton", {});
  const group = Object.freeze({ title: "Sprach-Einstellungen", children: Object.freeze([audioOutput, ownCamera, invite]) });
  const [modified] = applyGroup([group]);
  const row = modified.children[2];
  assert.equal(modified.children[1], ownCamera);
  assert.equal(modified.children[3], invite);
  assert.equal(group.children.length, 3);
  assert.equal(row.props.label, "Camera");
  assert.equal(row.props.icon.props.source, 123);
  assert.equal(row.props.disabled, false);
  row.props.onPress();
  assert.equal(openedCamera, 1);
  assert.equal(applyGroup([modified]), undefined);
  assert.equal(applyGroup([{ children: [audioOutput, invite] }]), undefined);
  activeChannel = "different-room";
  const [disconnected] = applyGroup([{ children: [jsx(voiceRows.AudioRouteButton, {
    channel: { id: "voice-room" }, connected: false
  }), ownCamera] }]);
  assert.equal(disconnected.children[2].props.disabled, true);
  row.props.onPress();
  assert.equal(openedCamera, 1);
  stop();
  assert.equal(patches.size, 0);
  assert.equal(tree.props.onPress, camera);
});
