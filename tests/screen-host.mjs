// A small React and React Native stand-in that renders the shared screen into a plain tree and lets tests press things.
import { nativeModule } from "./native-host.mjs";
import * as preferences from "../shared/preferences.js";

const same = (left, right) => left.length === right.length && left.every((value, index) => Object.is(value, right[index]));
// What each runtime's screen saved, so a remount reads it back the way Discord's storage would
const stored = new WeakMap();

class AnimatedValue {
  constructor(value) { this.value = value; }
  setValue(value) { this.value = value; }
  interpolate({ inputRange: [from, to], outputRange: [start, end] }) {
    return { interpolated: () => from === to ? start : start + (end - start) * (this.value - from) / (to - from) };
  }
}

export function animatedNumber(value) {
  if (value instanceof AnimatedValue) return value.value;
  if (typeof value?.interpolated === "function") return value.interpolated();
  return value;
}

function createReact() {
  const instances = new Map();
  let current = null;
  let effects = [];
  let dirty = false;

  class Component {
    constructor(props) { this.props = props; }
  }

  function slot(create) {
    const index = current.index++;
    if (!(index in current.slots)) current.slots[index] = create();
    return current.slots[index];
  }

  const React = {
    Fragment: "Fragment",
    Component,
    createElement(type, props, ...children) {
      const { key = null, ...rest } = props || {};
      if (children.length) rest.children = children.length === 1 ? children[0] : children;
      return { type, key, props: rest };
    },
    useState(initial) {
      const cell = slot(() => ({ value: typeof initial === "function" ? initial() : initial }));
      return [cell.value, next => {
        const value = typeof next === "function" ? next(cell.value) : next;
        if (!Object.is(value, cell.value)) { cell.value = value; dirty = true; }
      }];
    },
    useRef(initial) { return slot(() => ({ current: initial })); },
    useMemo(factory, deps) {
      const cell = slot(() => ({ deps: null, value: undefined }));
      if (!cell.deps || !deps || !same(cell.deps, deps)) { cell.value = factory(); cell.deps = deps; }
      return cell.value;
    },
    useCallback(callback, deps) { return React.useMemo(() => callback, deps); },
    useEffect(effect, deps) {
      const cell = slot(() => ({ deps: null, cleanup: null }));
      if (cell.deps && deps && same(cell.deps, deps)) return;
      cell.deps = deps || null;
      effects.push(() => {
        cell.cleanup?.();
        const cleanup = effect();
        cell.cleanup = typeof cleanup === "function" ? cleanup : null;
      });
    }
  };

  function render(element, path) {
    if (element == null || typeof element === "boolean") return [];
    if (typeof element === "string" || typeof element === "number") return [String(element)];
    if (Array.isArray(element)) return element.flatMap((child, index) => render(child, path + "/" + (child?.key ?? index)));
    const { type, props } = element;
    if (type === React.Fragment) return render(props.children, path + "/fragment");
    if (typeof type === "function") {
      const id = path + "/" + (type.name || "component");
      let record = instances.get(id);
      if (type.prototype instanceof Component) {
        if (!record) instances.set(id, record = { instance: new type(props) });
        record.instance.props = props;
        return render(record.instance.render(), id);
      }
      if (!record) instances.set(id, record = { slots: {}, index: 0 });
      record.index = 0;
      const previous = current;
      current = record;
      let output;
      try { output = type(props); } finally { current = previous; }
      return render(output, id);
    }
    return [{ type, props, children: render(props.children, path + "/" + type) }];
  }

  return {
    React,
    async settle(root) {
      let tree = [];
      for (let pass = 0; pass < 40; pass++) {
        dirty = false;
        tree = render(root, "root");
        const pending = effects;
        effects = [];
        for (const run of pending) run();
        await new Promise(resolve => setImmediate(resolve));
        if (!dirty && !effects.length) return tree;
      }
      throw new Error("The screen kept re-rendering");
    }
  };
}

function createNative(React) {
  const animation = (value, config) => ({ start(done) { value.setValue(config.toValue); done?.({ finished: true }); }, stop() {} });
  const idle = () => ({ start() {}, stop() {} });
  function FlatList({ data, renderItem, keyExtractor, ListHeaderComponent, ListEmptyComponent, style, contentContainerStyle }) {
    const items = data.map((item, index) => React.createElement(React.Fragment, { key: keyExtractor(item, index) }, renderItem({ item, index })));
    return React.createElement("ScrollView", { style, contentContainerStyle }, ListHeaderComponent ?? null, ...(items.length ? items : [ListEmptyComponent ?? null]));
  }
  return {
    View: "View", Text: "Text", Image: "Image", Pressable: "Pressable", ScrollView: "ScrollView", TextInput: "TextInput",
    ActivityIndicator: "ActivityIndicator", Modal: "Modal", SafeAreaView: "SafeAreaView", FlatList,
    Animated: { Value: AnimatedValue, View: "Animated.View", Text: "Animated.Text", timing: animation, spring: animation, loop: idle, sequence: idle },
    Easing: { out: easing => easing, cubic: value => value },
    AccessibilityInfo: { isReduceMotionEnabled: async () => false },
    Linking: { openURL: async () => {} }, Keyboard: { dismiss() {} }, Platform: { OS: "ios" }
  };
}

/** Plugins as the Moggcord runtime describes them, with a runtime that switches them like the real one */
export function createRuntime(plugins, enabledIds = []) {
  const enabled = new Set(enabledIds);
  const listeners = new Set();
  const calls = [];
  let pluginRestart = "idle";
  const notify = () => listeners.forEach(listener => listener());
  const runtime = {
    calls,
    snapshot: () => ({
      plugins: plugins.map(plugin => ({ mark: plugin.title.replace(/[^A-Z]/g, "").slice(0, 2), priority: 10000, category: (plugin.tags || ["Utility"]).join(" · "),
        description: "", available: true, failed: false, busy: false, hasSettings: false, ...plugin,
        enabled: enabled.has(plugin.id), active: enabled.has(plugin.id) })),
      log: [], callStarted: null, fakeStatus: "", pluginRestart, canRestartDiscord: true,
      updater: { supported: true, platform: "ios", phase: "current", version: "0.5.0", availableVersion: "", message: "Moggcord is up to date.", recoveryNotice: "" }
    }),
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    currentEnabled: () => [...enabled],
    async setEnabled(ids) { enabled.clear(); ids.forEach(id => enabled.add(id)); notify(); return true; },
    async setPluginEnabled(id, value) {
      calls.push(["setPluginEnabled", id, value]);
      if (value) enabled.add(id); else enabled.delete(id);
      pluginRestart = "pending";
      notify();
      return true;
    },
    iconSource: name => name ? { uri: "icon:" + name } : undefined,
    settingsComponent: () => () => null,
    openThemeLibrary: async () => calls.push(["openThemeLibrary"]),
    openInvite: async url => calls.push(["openInvite", url]),
    checkForUpdates: async () => calls.push(["checkForUpdates"]),
    installUpdate: async () => {},
    restartApp: async () => {},
    restartForPluginChanges: async () => calls.push(["restartForPluginChanges"])
  };
  return runtime;
}

export async function mountScreen(runtime, { palette = "midnight", uploads = [], version = "0.5.0" } = {}) {
  const { React, settle } = createReact();
  const RN = createNative(React);
  const community = {
    origin: "https://moggcord.cc",
    libraryUrl: (kind, name) => "https://moggcord.cc/" + kind + "/" + name,
    bundledPluginId: () => null,
    loadLibrary: async () => uploads
  };
  const { createMobileScreen } = await nativeModule("shared/screen.js", {
    "../runtime/src/assets/icons/moggcord.png": "data:image/png;base64,logo",
    "../runtime/src/lib/utils/constants": { DISCORD_SERVER: "https://discord.gg/moggcord" },
    "./icons.js": {
      uiIcons: Object.fromEntries(["home", "plugins", "community", "appearance", "backup", "update", "settings", "arrow", "external",
        "chevron", "clock", "status"].map(name => [name, "ui:" + name])),
      uiImages: { ramp: "ui:ramp", glow: "ui:glow" }
    },
    "./community.js": community,
    "./preferences.js": preferences
  }, { MOGGCORD_MOBILE_VERSION: version, setTimeout: (callback, delay) => { if (delay <= 300) callback(); return 0; }, clearTimeout() {},
    setInterval: () => 0, clearInterval() {} });
  const store = { persistent: true, load: async () => stored.get(runtime) ?? { schema: 1, palette, saved: [], enabledPlugins: runtime.currentEnabled() },
    save: async value => { stored.set(runtime, value); } };
  const Screen = createMobileScreen(React, RN, store, runtime);
  const root = React.createElement(Screen);
  let tree = await settle(root);

  const walk = function* (nodes) {
    for (const node of nodes) {
      if (typeof node === "string") continue;
      yield node;
      yield* walk(node.children);
    }
  };
  const app = {
    get tree() { return tree; },
    async refresh() { tree = await settle(root); return tree; },
    find: predicate => [...walk(tree)].find(predicate),
    findAll: predicate => [...walk(tree)].filter(predicate),
    text: node => (node ? [node] : tree).flatMap(function texts(item) { return typeof item === "string" ? [item] : item.children.flatMap(texts); }).join(""),
    async press(predicate, method = "onPress") {
      const node = typeof predicate === "function" ? app.find(predicate) : predicate;
      if (!node) throw new Error("Nothing to press");
      await node.props[method]();
      return app.refresh();
    },
    async layout(predicate, width, height) {
      for (const node of app.findAll(predicate)) node.props.onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width, height } } });
      return app.refresh();
    }
  };
  return app;
}

export const byTestID = id => node => node.props?.testID === id;
export const byLabel = label => node => node.props?.accessibilityLabel === label;
