// The account switcher that stands in for Discord's own list: what it shows, whom it switches to, and that a login
// stays where Discord keeps it.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { all, startSwitcher, styleOf, textOf } from "./account-switcher-host.mjs";

const mia = { id: "1", username: "mia", globalName: "Mia" }, second = { id: "2", username: "mia.alt" }, third = { id: "3", username: "sleepy" };
const three = [mia, second, third];
/** Compares values made in the plugin's realm, whose arrays and objects aren't this realm's */
const same = (actual, expected, message) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected, message);
const day = 24 * 60 * 60 * 1000;

test("the page lists every account with its number, state, date and buttons", async () => {
  const app = await startSwitcher({ users: three });
  const nodes = await app.open();
  assert.deepEqual(app.lines(), [
    "Account Switcher", "Saved accounts (3)",
    "1. Mia", "✓ Current Account", "Added: Aug 11, 2026", "Copy Token", "Remove",
    "2. mia.alt", "Tap avatar to switch", "Added: Aug 11, 2026", "Copy Token", "Remove",
    "3. sleepy", "Tap avatar to switch", "Added: Aug 11, 2026", "Copy Token", "Remove",
    "+ Add Account"
  ]);
  const cards = all(nodes, node => node.type === "View" && styleOf(node).borderRadius === 12).map(styleOf);
  assert.deepEqual(cards.map(({ borderColor }) => borderColor), ["#7289da", "transparent", "transparent"], "only the account in use has the blue frame");
  assert.deepEqual(all(nodes, node => node.type === "Image").map(node => node.props.source), ["SettingsIcon", ...three.map(({ id }) => ({ uri: `avatar:${id}:48` }))]);
  assert(app.calls.some(([call]) => call === "validate"), "Discord checks which logins still work");

  await app.press("Settings");
  assert.equal(app.pages.at(-1).navigation, "settings-navigation");
  assert.equal(all(app.show(app.pages.at(-1).Page), node => node.type === "PluginSettings").length, 1);
});

test("it opens where Discord's own list would, and Discord's login still opens", async () => {
  const app = await startSwitcher({ users: three });
  app.openManageAccounts();
  assert.deepEqual(app.pages.map(({ title, key, navigation }) => [title, key, navigation]), [["Account Switcher", "moggcord-account-switcher", undefined]]);
  assert.deepEqual(app.calls, [], "Discord's own list stays closed");
  app.show(app.pages[0].Page);
  assert(app.lines().includes("Saved accounts (3)"));

  app.openManageAccounts("login-screen");
  app.windows.pushLazy("loader", undefined, "some-other-window");
  same(app.calls.filter(([call]) => call === "pushLazy"), [["pushLazy", true, { initialRouteName: "login-screen" }, "switch-accounts-modal"], ["pushLazy", true, null, "some-other-window"]]);
  assert.equal(app.pages.length, 1);

  app.toolbox.get("account-switcher").run();
  assert.equal(app.pages.length, 2);
  app.send("LOGOUT");
  assert.deepEqual(app.calls.at(-1), ["close", "moggcord-account-switcher"], "the window goes away as the account changes");

  const broken = await startSwitcher({ users: three, broken: true });
  broken.openManageAccounts();
  assert.equal(broken.calls[0][0], "pushLazy", "Discord's own list opens when ours can't");
  assert.equal(broken.logs.length, 1);
});

test("Discord's login has a way out, however Discord loads it", async () => {
  const app = await startSwitcher({ users: three });
  app.openManageAccounts("login-screen");
  app.windows.pushLazy(async () => "DiscordsLogin", { initialRouteName: "login-screen" }, "switch-accounts-modal");
  const loaded = [(await app.loaders[0]).default, await app.loaders[1]()];

  for (const Login of loaded) {
    const nodes = app.show(props => ({ type: Login, props: { ...props, initialRouteName: "login-screen" } }));
    assert.equal(all(nodes, node => node.type === "DiscordsLogin")[0].props.initialRouteName, "login-screen", "the login itself stays as it is");
    const [close] = app.buttons();
    assert.equal(close.props.accessibilityLabel, "Close");
    const { position, top, right, width, height } = styleOf(close);
    assert.deepEqual([position, top > 24, right > 0, width >= 40, height >= 40], ["absolute", true, true, true, true], "below the status bar and big enough to hit");
    await app.press("Close");
    assert.deepEqual(app.calls.at(-1), ["close", "switch-accounts-modal"]);
  }
  assert(!app.calls.some(([call]) => call === "logout"), "leaving it logs nobody out");

  app.windows.pushLazy("loader", undefined, "some-other-window");
  assert.equal(app.loaders.at(-1), "loader", "Discord's other windows stay as they are");
});

test("everyone may switch, and Discord's push messages stay as they were", async () => {
  const app = await startSwitcher({ users: three });
  const store = app.stores.MultiAccountStore;
  assert.equal(store.getCanUseMultiAccountMobile(), true);
  assert.equal(store.canUseMultiAccountNotifications, false);
  assert.equal(store.getCanUseMultiAccountMobile(), true, "also after Discord asked about the messages");

  app.stop();
  assert.equal(store.getCanUseMultiAccountMobile(), false);
  assert.deepEqual(Object.keys(store), []);
  app.openManageAccounts();
  assert.equal(app.calls.at(-1)[0], "pushLazy");
  assert.equal(app.settingsPages.size + app.toolbox.size, 0);

  const other = await startSwitcher({ users: three, missing: ["MultiAccountStore"] });
  await assert.rejects(other.start(), /wasn't found/);
});

test("a tap switches with Discord's own function, and an account that is logged out gets Discord's login", async () => {
  const app = await startSwitcher({ users: [mia, second, { ...third, tokenStatus: 0 }] });
  await app.open();
  assert(app.lines().includes("Logged out. Tap avatar to log in"));
  const current = await app.press("1. Mia");
  assert.equal(current.props.disabled, true);

  await app.press("3. sleepy");
  same(app.calls.at(-1), ["pushLazy", true, { initialRouteName: "login-screen" }, "switch-accounts-modal"]);

  await app.press("2. mia.alt");
  same(app.calls.find(([call]) => call === "switch"), ["switch", "2", null, "manage_accounts_modal"]);
  assert.deepEqual(app.lines().slice(2, 4), ["1. Mia", "Tap avatar to switch"], "the name stays when the account isn't in use");
  assert.deepEqual(app.lines().slice(7, 9), ["2. mia.alt", "✓ Current Account"]);

  const stuck = await startSwitcher({ users: three, missing: ["switchAccount"] });
  await stuck.open();
  await stuck.press("2. mia.alt");
  assert.equal(stuck.toasts.length, 1, "an error is shown");
  assert(!stuck.lines().includes("Switching..."), "and it can be tried again");
});

test("removing asks first: others leave the phone, the one in use is logged out", async () => {
  const app = await startSwitcher({ users: three });
  await app.open();
  await app.press("Remove", 1);
  const [alert] = app.alerts;
  assert.equal(alert.props.title, "Remove account?");
  assert.match(alert.props.content, /mia\.alt/);
  await app.answer(1);
  assert(!app.calls.some(([call]) => call === "remove"), "Cancel leaves everything");
  await app.answer(0);
  assert.deepEqual(app.calls.at(-1), ["remove", "2"]);
  assert(app.lines().includes("Saved accounts (2)"));
  assert.deepEqual(Object.keys(app.storage.get("MOGGCORD_ACCOUNT_SWITCHER").accounts), ["1", "3"], "and nothing of it is kept");

  await app.press("Remove", 0);
  assert.equal(app.alerts.at(-1).props.title, "Remove current account?");
  assert.match(app.alerts.at(-1).props.content, /logs you out of Mia/);
  await app.answer(0);
  assert(app.calls.some(([call, id]) => call === "logout" && id === "1"));

  const quick = await startSwitcher({ users: three, settings: { confirmRemove: false } });
  await quick.open();
  await quick.press("Remove", 2);
  assert.equal(quick.alerts.length, 0);
  assert.deepEqual(quick.calls.at(-1), ["remove", "3"]);
});

test("a token is only copied after the warning, and is never kept or logged", async () => {
  const app = await startSwitcher({ users: three, logins: { 1: "login-of-1", 2: "login-of-2" } });
  await app.open();
  await app.press("Copy Token", 1);
  assert.match(app.alerts[0].props.content, /logged in as mia\.alt.*Never send it to anyone/);
  assert.deepEqual(app.copied, []);
  await app.answer(1);
  assert.deepEqual(app.copied, []);
  await app.answer(0);
  assert.deepEqual(app.copied, ["login-of-2"]);

  await app.press("Copy Token", 2);
  await app.answer(0);
  assert.deepEqual(app.copied, ["login-of-2"]);
  assert.equal(app.toasts.at(-1), "Log in to sleepy again first");

  const kept = JSON.stringify([[...app.storage], app.logs, app.toasts, app.lines(), app.plugin.store]);
  assert(!kept.includes("login-of"), "no login outside of what was copied");
  const backup = await readFile("runtime/src/core/backup.ts", "utf8");
  assert([...app.storage.keys()].every(name => !backup.includes(name)), "a backup doesn't say which accounts you have");

  const hidden = await startSwitcher({ users: three, settings: { copyToken: false } });
  await hidden.open();
  assert(!hidden.lines().includes("Copy Token"));
});

test("Add Account opens Discord's login until Discord would drop an account", async () => {
  const app = await startSwitcher({ users: three });
  await app.open();
  await app.press("Add Account");
  same(app.calls.at(-1), ["pushLazy", true, { initialRouteName: "login-screen" }, "switch-accounts-modal"]);

  const full = await startSwitcher({ users: [...three, { id: "4", username: "four" }, { id: "5", username: "five" }] });
  await full.open();
  await full.press("Add Account");
  assert(!full.calls.some(([call]) => call === "pushLazy"));
  assert.equal(full.toasts.at(-1), "Discord keeps 5 accounts at most. Remove one first.");

  const changed = await startSwitcher({ users: three, missing: ["login"] });
  await changed.open();
  await changed.press("Add Account");
  assert.equal(changed.toasts.at(-1), "Discord's login wasn't found");
});

test("it remembers since when an account is there, and forgets the ones that are gone", async () => {
  const added = Date.UTC(2025, 7, 11, 12);
  const app = await startSwitcher({ users: [mia, second], known: { 1: { addedAt: added, name: "Old name" }, 9: { addedAt: added, name: "Gone" } }, now: added + 400 * day });
  const { accounts } = app.storage.get("MOGGCORD_ACCOUNT_SWITCHER");
  same(accounts, { 1: { addedAt: added, name: "Mia" }, 2: { addedAt: added + 400 * day } });
  await app.open();
  assert.equal(app.lines()[4], "Added: Aug 11, 2025");

  const before = app.redraws();
  app.watchers.forEach(watch => watch());
  assert(app.redraws() > before, "the page follows Discord's list");
  app.unmount();
  assert.equal(app.watchers.size, 0);

  const signedOut = await startSwitcher({ users: [mia], current: null, known: { 1: { addedAt: added, name: "Mia" } } });
  same(signedOut.storage.get("MOGGCORD_ACCOUNT_SWITCHER").accounts, { 1: { addedAt: added, name: "Mia" } }, "nothing is forgotten before Discord has signed in");
});

test("a token logs in once Discord has said whose it is, and the account in use stays in the list", async () => {
  const token = name => `${name}AAAAAAAAAAAAAAAAAAAAAA.BBBBBB.cccccccccccccccccccccccccccccc`;
  const fresh = { id: "7", username: "fresh" };
  const tokens = { [token("fresh")]: { user: fresh }, [token("mia")]: { user: { ...mia, global_name: "Mia" } }, [token("slow")]: { fails: { status: 429, body: { message: "You are being rate limited." } } } };
  const app = await startSwitcher({ users: [...three], tokens });
  const field = app.type("hello");
  assert.equal(field.props.secureTextEntry, true, "it isn't readable over your shoulder");
  for (const [typed, said] of [["hello", "This isn't a token"], [token("gone"), "This token is wrong or has expired"], [token("mia"), "You are already logged in as Mia"], [token("slow"), "You are being rate limited."]]) {
    app.type(typed);
    await app.press("Log in with token");
    assert.equal(app.toasts.at(-1), said);
  }
  assert(!app.calls.some(([call]) => call === "log in" || call === "close"), "nobody is logged out by a token that doesn't work");
  assert.equal(app.calls.filter(([call]) => call === "ask").length, 3, "what isn't a token isn't sent");

  app.type(` "${token("fresh")}"\n`);
  await app.press("Log in with token");
  assert.deepEqual(app.calls.find(([call]) => call === "log in"), ["log in", token("fresh")]);
  assert.equal(all(app.nodes(), node => node.type === "TextInput")[0].props.value, "", "the field is empty afterwards");
  await app.open();
  assert.deepEqual(app.lines().filter(line => /^\d\. /.test(line)), ["1. Mia", "2. mia.alt", "3. sleepy", "4. fresh"]);
  assert(!JSON.stringify([[...app.storage], app.logs, app.toasts, app.lines(), app.plugin.store]).includes("cccccc"), "the token is nowhere in Moggcord");

  const five = [...three, { id: "4", username: "four" }, { id: "5", username: "five" }];
  const full = await startSwitcher({ users: five, tokens: { ...tokens, [token("five")]: { user: five[4] } } });
  full.type(token("fresh"));
  await full.press("Log in with token");
  assert.equal(full.toasts.at(-1), "Discord keeps 5 accounts at most. Remove one first.");
  full.type(token("five"));
  await full.press("Log in with token");
  assert(full.calls.some(([call]) => call === "log in"), "one that is in the list already can log in again");
});
