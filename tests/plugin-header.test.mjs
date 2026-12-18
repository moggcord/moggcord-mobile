import assert from "node:assert/strict";
import test from "node:test";
import { animatedNumber, byTestID, createRuntime, mountScreen } from "./screen-host.mjs";

const plugins = Array.from({ length: 40 }, (_, index) => ({ id: "moggcord.p" + index, title: "Plugin" + index, tags: ["Chat"] }));
const scrolled = (y, content = 4000) => ({ nativeEvent: { contentOffset: { y }, contentSize: { height: content }, layoutMeasurement: { height: 600 } } });
const part = (style, key) => [style].flat(Infinity).filter(Boolean).findLast(item => key in item);

async function plugin() {
  const app = await mountScreen(createRuntime(plugins, []));
  await app.press(byTestID("nav-plugins"));
  await app.layout(byTestID("plugin-head"), 360, 180);
  const slid = id => animatedNumber(part(app.find(byTestID(id)).props.style, "transform").transform[0].translateY);
  const head = () => ({ y: slid("plugin-head"), opacity: animatedNumber(part(app.find(byTestID("plugin-head")).props.style, "opacity").opacity),
    rail: slid("plugin-rail") });
  const scroll = async (y, content) => {
    app.find(byTestID("plugin-list")).props.onScroll(scrolled(y, content));
    await app.refresh();
  };
  return { app, head, scroll };
}

test("measured, the plugins' header lies over the list, so sliding it never lays the list out again", async () => {
  const { app, head } = await plugin();
  assert.equal(part(app.find(byTestID("plugin-head")).props.style, "position").position, "absolute");
  assert.equal(part(app.find(byTestID("plugin-list")).props.contentContainerStyle, "paddingTop").paddingTop, 6 + 180, "the list starts under it");
  assert.deepEqual(head(), { y: 0, opacity: 1, rail: 0 });
});

test("the plugins' search and filters slide away while scrolling down and come back on a short scroll up", async () => {
  const { head, scroll } = await plugin();
  await scroll(120);
  assert.deepEqual(head(), { y: -180, opacity: 0, rail: -180 }, "scrolling down hides them, and the categories move up with them");
  await scroll(300);
  assert.equal(head().y, -180);
  await scroll(290);
  assert.deepEqual(head(), { y: 0, opacity: 1, rail: 0 }, "a little scroll up brings them back");
  await scroll(600);
  assert.equal(head().y, -180);
  await scroll(10);
  assert.equal(head().y, 0, "back at the top they always show");
});

test("a list that fits without the header keeps it, and bouncing at the list's end doesn't bring it back", async () => {
  const short = await plugin();
  await short.scroll(120, 760);
  assert.equal(short.head().y, 0);

  const { head, scroll } = await plugin();
  await scroll(3380);
  assert.equal(head().y, -180);
  await scroll(3440);
  await scroll(3400);
  assert.equal(head().y, -180);
});

test("the header comes back when the list changes, and the next scroll up doesn't hide it", async () => {
  const { app, head, scroll } = await plugin();
  await scroll(500);
  assert.equal(head().y, -180);
  await app.press(byTestID("category-chat"));
  assert.equal(head().y, 0);
  await scroll(490);
  assert.equal(head().y, 0);
});

test("on Android the big count glows from an image behind it, since Android cuts a text's glow off at its letters, and the image isn't cut either", async () => {
  const runtime = createRuntime(plugins, []);
  const android = await mountScreen(runtime, { os: "android" });
  assert.equal(part(android.find(byTestID("home-enabled-count")).props.style, "fontSize").textShadowRadius, undefined);
  const glow = part(android.find(byTestID("home-count-glow")).props.style, "transform");
  // Android cut the round glow off when it was stretched into a wider box: it's square, widened by a transform
  assert.equal(glow.width, glow.height);
  assert.equal(glow.transform[0].scaleX, 340 / 196);

  const ios = await mountScreen(runtime);
  assert.equal(part(ios.find(byTestID("home-enabled-count")).props.style, "fontSize").textShadowRadius, 26);
  assert(!ios.find(byTestID("home-count-glow")));
});

test("the home screen fills the height and puts the count and its buttons in the middle of the space, not right under the logo", async () => {
  const app = await mountScreen(createRuntime(plugins, []), { os: "android" });
  const fill = app.find(byTestID("home-fill"));
  assert.equal(part(fill.props.style, "flexGrow").flexGrow, 1);

  await app.press(byTestID("nav-settings"));
  assert(!app.find(byTestID("home-fill")), "the other tabs keep their own layout");
});
