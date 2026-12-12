import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { animatedNumber, byTestID, createRuntime, mountScreen } from "./screen-host.mjs";

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const plugins = Array.from({ length: 40 }, (_, index) => ({ id: "moggcord.p" + index, title: "Plugin" + index, tags: ["Chat"] }));
const scrolled = (y, content = 4000) => ({ nativeEvent: { contentOffset: { y }, contentSize: { height: content }, layoutMeasurement: { height: 600 } } });

async function plugin() {
  const app = await mountScreen(createRuntime(plugins, []));
  await app.press(byTestID("nav-plugins"));
  await app.layout(byTestID("plugin-head"), 360, 180);
  const head = () => {
    const style = [app.find(byTestID("plugin-head")).props.style].flat().find(part => part && "marginTop" in part);
    return { top: animatedNumber(style.marginTop), opacity: animatedNumber(style.opacity) };
  };
  const scroll = async (y, content) => {
    app.find(byTestID("plugin-list")).props.onScroll(scrolled(y, content));
    await app.refresh();
  };
  return { app, head, scroll };
}

test("the plugins' search and filters slide away while scrolling down and come back on the way up", async () => {
  const { head, scroll } = await plugin();
  assert.deepEqual(head(), { top: 0, opacity: 1 });

  await scroll(120);
  assert.deepEqual(head(), { top: -180, opacity: 0 }, "scrolling down hides them");
  await scroll(110);
  assert.equal(head().top, -180, "the list moving as the header leaves isn't taken for scrolling up");

  await wait(340);
  await scroll(90);
  assert.deepEqual(head(), { top: 0, opacity: 1 }, "a little scroll up brings them back");

  await wait(340);
  await scroll(300);
  assert.equal(head().top, -180);
  await scroll(10);
  assert.equal(head().top, 0, "back at the top they always show");
});

test("a list that fits without the header keeps it", async () => {
  const { head, scroll } = await plugin();
  await scroll(120, 760);
  assert.equal(head().top, 0);
});

test("the header comes back when the list changes", async () => {
  const { app, head, scroll } = await plugin();
  await scroll(200);
  assert.equal(head().top, -180);
  await app.press(byTestID("category-chat"));
  assert.equal(head().top, 0);
});

test("on Android the big count has room for its glow, which Android cuts off at the text's edges", async () => {
  const source = await readFile("shared/screen.js", "utf8");
  assert.match(source, /textShadowRadius: 26[\s\S]{0,260}\.\.\.ios \? null : \{ padding: 30, margin: -30 \}/);
});
