import test from "node:test";
import assert from "node:assert/strict";
import { nativeModule } from "./native-host.mjs";

const same = (actual, expected, message) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected, message);
const element = (type, props, key) => ({ type, props: props ?? {}, key: key ?? null });
const jsx = { jsx: element, jsxs: element, Fragment: "Fragment" };
const LEFT = "modules/chat_input/native/action_buttons/ChatInputActions.tsx";
const RIGHT = "modules/chat_input/native/action_buttons/ChatInputRightActions.tsx";
const BUTTON = "modules/chat_input/native/action_buttons/ChatInputActionButton.tsx";

/** Hooks for calling a component as a function: state survives between calls, effects run at once */
function hooks() {
  const states = [];
  let index = 0;
  return {
    react: {
      useState(initial) {
        const at = index++;
        if (!(at in states)) states[at] = initial;
        return [states[at], next => { states[at] = typeof next === "function" ? next(states[at]) : next; }];
      },
      useEffect(effect) { effect(); },
    },
    render(component, props) {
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
  })).default;

  const sides = { "focus-mode": "right", "channel-notes": "left", "signature": "none" };
  for (const key of Object.keys(sides)) common.addChatButton({ key, side: () => sides[key], render: function Pressable() {} });
  const row = path => rows[path].default.type({}).props.children;

  const store = {};
  const cleanups = [];
  const start = () => plugin.start({ store, cleanup: (...fns) => cleanups.push(...fns) });
  const stop = () => cleanups.splice(0).forEach(fn => fn());
  return { common, plugin, row, store, start, stop, render, chosen, sides };
}

test("Backpack is on by default and packs every shown chat bar button into one button that opens and closes them", async () => {
  const { plugin, row, start, render, sides } = await world();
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
  const [toggle, contents] = drawn.props.children;
  assert.equal(toggle.type, "ActionButton");
  assert.equal(toggle.props.IconComponent, "ChevronSmallUpIcon");
  assert.equal(toggle.props.accessibilityLabel, "Open the backpack (2)");
  assert.equal(contents, null, "it starts closed");

  toggle.props.onPress();
  drawn = render(bar.type, bar.props);
  assert.equal(drawn.props.children[0].props.IconComponent, "ChevronSmallDownIcon");
  same(drawn.props.children[1].map(child => child.key), ["focus-mode", "channel-notes"], "open, it shows them in the bar");

  sides["focus-mode"] = "none";
  same(bar.props.buttons().map(button => button.key), ["channel-notes"], "a button hidden later leaves it");
});

test("what stays in the bar is chosen by holding the backpack or in its settings, and saved", async () => {
  const { plugin, row, store, start, stop, render, chosen } = await world();
  start();
  const [bar, slot] = row(RIGHT);
  render(bar.type, bar.props).props.children[0].props.onLongPress();
  const [{ title, choices, onPick }] = chosen;
  assert.equal(title, "Backpack");
  same(choices.map(choice => [choice.label, choice.subLabel]), [["FocusMode", "In the backpack"], ["ChannelNotes", "In the backpack"]]);

  onPick("focus-mode");
  assert.equal(store.kept, "focus-mode");
  assert.equal(render(slot.type, slot.props).type.name, "Pressable", "a kept button is back in the bar");
  assert.equal(render(bar.type, bar.props).props.children[0].props.accessibilityLabel, "Open the backpack (1)");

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
