import test from "node:test";
import assert from "node:assert/strict";
import { nativeModule } from "./native-host.mjs";

const same = (actual, expected, message) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected, message);
const element = (type, props, key) => ({ type, props: props ?? {}, key: key ?? null });
const jsx = { jsx: element, jsxs: element, Fragment: "Fragment" };
const LEFT = "modules/chat_input/native/action_buttons/ChatInputActions.tsx";
const RIGHT = "modules/chat_input/native/action_buttons/ChatInputRightActions.tsx";
const BUTTON = "modules/chat_input/native/action_buttons/ChatInputActionButton.tsx";

/** Hooks for calling a component as a function: each component keeps its state between calls, effects run once */
function hooks() {
  const all = new Map();
  let states, index;
  const slot = initial => {
    const at = index++;
    if (!(at in states)) states[at] = { value: initial(), fresh: true };
    else states[at].fresh = false;
    return states[at];
  };
  return {
    react: {
      useState(initial) {
        const state = slot(() => initial);
        return [state.value, next => { state.value = typeof next === "function" ? next(state.value) : next; }];
      },
      useRef(initial) { return slot(() => ({ current: initial })).value; },
      useEffect(effect) { if (slot(() => null).fresh) effect(); },
    },
    render(component, props) {
      if (!all.has(component)) all.set(component, []);
      states = all.get(component);
      index = 0;
      return component(props);
    },
  };
}

async function world() {
  // Discord's two rows of chat input buttons, each a memo whose render returns a row of buttons
  const rows = {
    [LEFT]: { default: { type: () => element("View", { children: [element("Attach", {}, "attach")] }) } },
    [RIGHT]: { default: { type: () => element("View", { children: [element("Emoji", {}, "emoji")] }) } },
    [BUTTON]: { default: "ActionButton" },
  };
  const patcher = { after(key, holder, callback) {
    const original = holder[key];
    holder[key] = function (...args) { return callback(args, original.apply(this, args)); };
    return () => { holder[key] = original; };
  } };
  const findInReactTree = (tree, filter) => filter(tree) ? tree : null;
  const common = await nativeModule("runtime/src/plugins/common.tsx", {
    "react/jsx-runtime": jsx, "@core/i18n": { Strings: {} }, "@lib/api/assets": { findAssetId: () => 1 },
    "@lib/api/flux": {}, "@lib/api/patcher": patcher, "@lib/utils": { findInReactTree },
    "@metro": { findByFilePath: path => rows[path] }, "@metro/common": {}, "@ui/settings": {},
  });
  const chosen = [];
  const overlays = new Map();
  const touches = new Set();
  const keyboard = new Map();
  const { react, render } = hooks();
  const plugin = (await nativeModule("runtime/src/plugins/backpack/index.tsx", {
    "react/jsx-runtime": jsx, react,
    "@core/i18n": { t: (text, values) => text.replace(/\{(\w+)\}/g, (_, key) => values[key]), tx: text => text },
    "@metro/common/components": { TableRow: "TableRow", TableRowGroup: "TableRowGroup", TableSwitchRow: "TableSwitchRow" },
    "../api": { definePlugin: definition => definition },
    "../common": common,
    "../hooks": { generatedIcon: name => name },
    "../manifest": { manifest: [{ id: "moggcord.focus-mode", name: "FocusMode" }, { id: "moggcord.channel-notes", name: "ChannelNotes" }] },
    "../ui/dialogs": { choose: (title, choices, onPick) => chosen.push({ title, choices, onPick }) },
    "@core/overlay": {
      addOverlay(key, component) { overlays.set(key, component); return () => overlays.delete(key); },
      onTouch(listener) { touches.add(listener); return () => touches.delete(listener); },
    },
    // The theme's surfaces: the first is see-through, like the redesign's chat input
    "@ui/color": { semanticColorOf: name => name, resolveSemanticColor: name => ({ BACKGROUND_SURFACE_HIGH: "#2b2d3199", BACKGROUND_BASE_LOWER: "#1e1f22" })[name] },
    "@ui/styles": { createStyles: sheet => () => sheet },
    "react-native": {
      View: "View", ScrollView: "ScrollView", StyleSheet: { absoluteFill: "fill" },
      Keyboard: { addListener(event, listener) { keyboard.set(event, listener); return { remove: () => keyboard.delete(event) }; } },
    },
  })).default;

  const sides = { "focus-mode": "right", "channel-notes": "left", "signature": "none" };
  for (const key of Object.keys(sides)) common.addChatButton({ key, side: () => sides[key], render: function Pressable() {} });
  const row = path => rows[path].default.type({}).props.children;

  const store = {};
  const cleanups = [];
  const start = () => plugin.start({ store, cleanup: (...fns) => cleanups.push(...fns) });
  const stop = () => cleanups.splice(0).forEach(fn => fn());
  const touch = (x, y) => [...touches].forEach(listener => listener(x, y));
  return { common, plugin, row, store, start, stop, render, chosen, sides, overlays, touch, keyboard };
}

/** Lays out a view as if it were drawn at this place on the screen */
const place = (view, x, y, width, height) => {
  view.props.ref.current = { measureInWindow: callback => callback(x, y, width, height) };
  view.props.onLayout?.();
};

test("Backpack is on by default and packs every shown chat bar button into one button that opens a second bar above", async () => {
  const { plugin, row, start, render, sides, overlays, touch, keyboard } = await world();
  assert.equal(plugin.enabledByDefault, true);

  // Before Backpack: the buttons sit on their sides, the hidden one nowhere
  same(row(RIGHT).map(child => child.key), ["moggcord-focus-mode", "emoji"]);
  same(row(LEFT).map(child => child.key), ["attach", "moggcord-channel-notes"]);

  start();
  const right = row(RIGHT);
  same(right.map(child => child.key), ["moggcord-chat-button-group", "moggcord-focus-mode", "emoji"]);
  const [bar, slot] = right;
  assert.equal(render(slot.type, slot.props), null, "packed buttons leave the bar");
  const left = row(LEFT).find(child => child.key === "moggcord-channel-notes");
  assert.equal(render(left.type, left.props), null, "from either side");

  const packed = bar.props.buttons().map(button => button.key);
  same(packed, ["focus-mode", "channel-notes"], "the hidden button stays hidden");
  let drawn = render(bar.type, bar.props);
  const toggle = drawn.props.children;
  assert.equal(toggle.type, "ActionButton");
  assert.equal(toggle.props.IconComponent, "ChevronSmallUpIcon");
  assert.equal(toggle.props.accessibilityLabel, "Open the backpack (2)");
  assert.equal(overlays.size, 0, "it starts closed");

  // The backpack sits in the chat bar at the bottom of an 800 point high screen
  place(drawn, 300, 740, 40, 40);
  toggle.props.onPress();
  assert.equal(overlays.size, 1, "tapped, it opens a bar over the screen");
  drawn = render(bar.type, bar.props);
  assert.equal(drawn.props.children.props.IconComponent, "ChevronSmallDownIcon");
  assert.equal(drawn.props.children.props.accessibilityLabel, "Close the backpack");

  const Shelf = [...overlays.values()][0];
  let layer = render(Shelf, {});
  place(layer, 0, 0, 400, 800);
  layer = render(Shelf, {});
  const shelf = layer.props.children;
  assert.equal(shelf.props.style[1].bottom, 800 - 740 + 6, "the second bar sits right above the chat bar");
  same(shelf.props.children.props.children.map(child => child.key), ["focus-mode", "channel-notes"], "with the packed buttons in it");
  assert.equal(shelf.props.style[1].backgroundColor, "#1e1f22", "on a background that hides the chat behind it");
  place(shelf, 8, 690, 384, 44);

  touch(100, 700);
  touch(310, 750);
  assert.equal(overlays.size, 1, "touching the bar or the backpack leaves it open");
  const finger = (x, y) => ({ nativeEvent: { pageX: x, pageY: y } });
  shelf.props.onTouchStart(finger(100, 700));
  shelf.props.onTouchEnd(finger(160, 702));
  assert.equal(overlays.size, 1, "scrolling the bar leaves it open");
  shelf.props.onTouchStart(finger(100, 700));
  shelf.props.onTouchEnd(finger(102, 701));
  assert.equal(overlays.size, 0, "tapping a button in it closes it, so what the button opens isn't under the bar");
  render(bar.type, bar.props).props.children.props.onPress();
  render([...overlays.values()][0], {});
  assert.equal(overlays.size, 1);
  touch(100, 400);
  assert.equal(overlays.size, 0, "touching anywhere else closes it");

  drawn = render(bar.type, bar.props);
  drawn.props.children.props.onPress();
  assert.equal(overlays.size, 1);
  render(bar.type, bar.props).props.children.props.onPress();
  assert.equal(overlays.size, 0, "tapping the backpack again closes it");
  render(bar.type, bar.props).props.children.props.onPress();
  render([...overlays.values()][0], {});
  keyboard.get("keyboardDidShow")();
  assert.equal(overlays.size, 0, "so does the keyboard moving the message box");

  sides["focus-mode"] = "none";
  same(bar.props.buttons().map(button => button.key), ["channel-notes"], "a button hidden later leaves it");
});

test("what stays in the bar is chosen by holding the backpack or in its settings, and saved", async () => {
  const { plugin, row, store, start, stop, render, chosen } = await world();
  start();
  const [bar, slot] = row(RIGHT);
  render(bar.type, bar.props).props.children.props.onLongPress();
  const [{ title, choices, onPick }] = chosen;
  assert.equal(title, "Backpack");
  same(choices.map(choice => [choice.label, choice.subLabel]), [["FocusMode", "In the backpack"], ["ChannelNotes", "In the backpack"]]);

  onPick("focus-mode");
  assert.equal(store.kept, "focus-mode");
  assert.equal(render(slot.type, slot.props).type.name, "Pressable", "a kept button is back in the bar");
  assert.equal(render(bar.type, bar.props).props.children.props.accessibilityLabel, "Open the backpack (1)");

  const settings = render(plugin.SettingsComponent, {});
  const [focus, notes] = settings.props.children;
  assert.equal(focus.props.value, false);
  notes.props.onValueChange(false);
  assert.equal(store.kept, "focus-mode,channel-notes");
  assert.equal(render(bar.type, bar.props), null, "with nothing packed there is no backpack");

  stop();
  start();
  assert.equal(render(bar.type, bar.props), null, "the choice is kept");
  stop();
  store.kept = "";
  start();
  stop();
  assert.equal(render(slot.type, slot.props).type.name, "Pressable", "once Backpack stops, every button is back");
  assert.equal(render(bar.type, bar.props), null);
});
