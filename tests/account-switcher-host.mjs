// The account switcher against a stand-in for Discord that keeps accounts and logins the way the real one does.
import { nativeModule } from "./native-host.mjs";

const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
const fill = (text, vars) => vars ? text.replace(/\{(\w+)\}/g, (match, key) => key in vars ? String(vars[key]) : match) : text;

/** Draws components into plain nodes. Every read draws afresh, with the state and effects the last one left */
function createReact() {
  const states = new Map(), cleanups = new Map();
  let path = "", index = 0, redraws = 0;
  const slot = create => {
    const key = `${path}#${index++}`;
    if (!states.has(key)) states.set(key, create());
    return states.get(key);
  };
  const react = {
    useState(initial) {
      const cell = slot(() => ({ value: typeof initial === "function" ? initial() : initial }));
      return [cell.value, next => { redraws++; cell.value = typeof next === "function" ? next(cell.value) : next; }];
    },
    useEffect(effect) {
      const key = `${path}#${index++}`;
      if (!cleanups.has(key)) { cleanups.set(key, undefined); cleanups.set(key, effect()); }
    }
  };
  function draw(node, at = "0") {
    if (node === null || node === undefined || typeof node === "boolean") return [];
    if (typeof node !== "object") return [String(node)];
    if (Array.isArray(node)) return node.flatMap((child, position) => draw(child, `${at}.${child?.key ?? position}`));
    if (typeof node.type === "function") {
      const outer = [path, index];
      [path, index] = [`${at}:${node.type.name}`, 0];
      const drawn = node.type(node.props);
      [path, index] = outer;
      return draw(drawn, `${at}:${node.type.name}`);
    }
    return [{ type: node.type, props: node.props, children: draw(node.props.children, `${at}/${node.type}`) }];
  }
  return { react, draw, unmount: () => cleanups.forEach(cleanup => cleanup?.()), redraws: () => redraws };
}

export const textOf = node => typeof node === "string" ? node : node.children.map(textOf).join("");
export const all = (nodes, matches) => nodes.flatMap(node => typeof node === "string" ? [] : [...matches(node) ? [node] : [], ...all(node.children, matches)]);
export const styleOf = node => Object.assign({}, ...[typeof node.props.style === "function" ? node.props.style({ pressed: false }) : node.props.style].flat(3).filter(Boolean));

export async function startSwitcher({
  users = [], current = users[0]?.id, logins = Object.fromEntries(users.map(({ id }) => [id, `login-of-${id}`])), settings = {},
  known = {}, now = Date.UTC(2026, 7, 11, 12), translate = (text, vars) => fill(text, vars), locale = "en-US", tokens = {}, broken = false, missing = []
} = {}) {
  const calls = [], loaders = [], toasts = [], alerts = [], copied = [], logs = [], pages = [], listeners = new Map(), settingsPages = new Map(), toolbox = new Map(), watchers = new Set();
  const ui = createReact();
  let clock = now, accounts = users.map(user => ({ tokenStatus: 2, ...user })), me = current;
  const profile = id => { const user = users.find(one => one.id === id); return user && { ...user, globalName: user.globalName }; };
  const changed = () => watchers.forEach(watch => watch());
  const send = type => (listeners.get(type) ?? []).forEach(listener => listener({ type }));

  const prototype = {
    getCanUseMultiAccountMobile: () => false,
    getUsers: () => accounts,
    addChangeListener: watch => watchers.add(watch),
    removeChangeListener: watch => watchers.delete(watch),
    get canUseMultiAccountNotifications() { return this.getCanUseMultiAccountMobile(); }
  };
  const stores = {
    MultiAccountStore: Object.create(prototype),
    UserStore: { getCurrentUser: () => profile(me), addChangeListener: watch => watchers.add(watch), removeChangeListener: watch => watchers.delete(watch) }
  };
  const windows = {
    pushLazy(...args) { calls.push(["pushLazy", this === windows, ...args.slice(1)]); loaders.push(args[0]); return Promise.resolve(); },
    popWithKey: key => calls.push(["close", key])
  };
  const actions = {
    async switchAccount(id, home, location) { calls.push(["switch", id, home, location]); me = id; send("LOGOUT"); send("CONNECTION_OPEN"); changed(); return true; },
    removeAccount(id) { calls.push(["remove", id]); accounts = accounts.filter(account => account.id !== id); changed(); },
    validateMultiAccountTokens: () => calls.push(["validate"])
  };
  const found = [
    windows, actions,
    { logout: () => { calls.push(["logout", me]); accounts = accounts.filter(({ id }) => id !== me); me = undefined; send("LOGOUT"); changed(); }, async switchAccountToken(token) { calls.push(["log in", token]); const { user } = tokens[token]; send("LOGOUT"); me = user.id; if (!users.includes(user)) users.push(user); if (!accounts.some(({ id }) => id === me)) accounts = [...accounts, { ...user, tokenStatus: 2 }]; send("CONNECTION_OPEN"); changed(); return true; } },
    { getToken: id => id ? logins[id] : logins[me], setToken() { }, removeToken() { } },
    { ManageAccountsScreens: { MANAGE_ACCOUNTS: "MANAGE_ACCOUNTS", LOGIN: "login-screen" } },
    { getUserAvatarURL() { }, getUserAvatarSource: (user, animate, size) => ({ uri: user.picture ?? `avatar:${user.id}:${size}` }) }
  ];
  const openManageAccounts = initialRouteName => windows.pushLazy(Promise.resolve({ default: "DiscordsLogin" }), { initialRouteName }, "switch-accounts-modal");

  const storage = new Map();
  const patch = (method, object, make) => {
    const own = Object.getOwnPropertyDescriptor(object, method), original = object[method];
    object[method] = make(original);
    return () => own ? Object.defineProperty(object, method, own) : delete object[method];
  };
  const modules = {
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "react": ui.react,
    "react-native": Object.fromEntries(["Image", "Pressable", "ScrollView", "Text", "View"].map(name => [name, name])),
    "@core/i18n": { t: translate, tx: text => text },
    "@core/vendetta/storage": {
      awaitStorage: async () => { }, useProxy: store => store, wrapSync: store => store, createMMKVBackend: (name, initial) => [name, initial],
      createStorage: ([name, initial]) => { storage.set(name, Object.keys(known).length ? { accounts: known } : initial); return storage.get(name); }
    },
    "@lib/api/assets": { findAssetId: name => name },
    "@lib/api/patcher": {
      after: (method, object, callback) => patch(method, object, original => function (...args) { const result = original.apply(this, args); return callback(args, result) ?? result; }),
      instead: (method, object, callback) => patch(method, object, original => function (...args) { return callback.call(this, args, original); })
    },
    "@lib/ui/alerts": { openAlert: (key, element) => alerts.push(element) },
    "@lib/ui/toasts": { showToast: text => toasts.push(text) },
    "@lib/utils/formatDate": { __esModule: true, default: (date, options) => new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }).format(date) },
    "@metro": { findByProps: (...names) => found.find(module => names.every(name => name in module) && !names.some(name => missing.includes(name))) },
    "@metro/common": { NavigationNative: { useNavigation: () => "settings-navigation" } },
    "@metro/common/components": new Proxy({}, { get: (_, name) => name }),
    "@ui/color": { semanticColorOf: (...names) => names[0] },
    "@ui/insets": { useEdgeInsets: () => ({ top: 24, right: 0, bottom: 0 }), bottomBarPadding: (insets, gap) => gap },
    "@ui/styles": { createStyles: sheet => () => sheet, TextStyleSheet: new Proxy({}, { get: (_, name) => ({ variant: name }) }) },
    "../api": { definePlugin: definition => Object.assign(definition, { store: { ...Object.fromEntries(Object.entries(definition.settings).map(([key, { default: value }]) => [key, value])), ...settings } }) },
    "../common": {
      addSettingsPage: (key, page) => { settingsPages.set(key, page); return () => settingsPages.delete(key); },
      addToolboxAction: (key, action) => { toolbox.set(key, action); return () => toolbox.delete(key); },
      currentUserId: () => me, getStore: name => missing.includes(name) ? undefined : stores[name],
      moduleAt: path => path === "modules/multi_account/native/openManageAccountsModal.tsx" && !missing.includes("login") ? { default: openManageAccounts } : undefined,
      subscribe: (type, listener) => { listeners.set(type, [...listeners.get(type) ?? [], listener]); return () => listeners.set(type, listeners.get(type).filter(one => one !== listener)); }
    },
    "../hooks": { HTTP: () => ({ async get({ url, headers }) { calls.push(["ask", url]); const answer = tokens[headers.authorization]; if (!answer) throw { status: 401, body: { message: "401: Unauthorized" } }; if (answer.fails) throw answer.fails; return { body: answer.user }; } }), copy: (text, message) => { copied.push(text); toasts.push(message); }, displayName: user => user.globalName ?? user.username, toastError: error => toasts.push(error.message ?? error.body.message) },
    "../ui/pages": { openPage: (title, Page, navigation, key) => { if (broken) throw new Error("Discord's screens weren't found"); pages.push({ title, Page, navigation, key }); } },
    "../ui/PluginSettings": { __esModule: true, default: "PluginSettings" }
  };
  const { default: plugin } = await nativeModule("runtime/src/plugins/accountSwitcher/index.tsx", modules, { Date: Object.assign(function () { }, { now: () => clock }) });
  const cleanups = [];
  const start = () => plugin.start({ store: plugin.store, cleanup: (...fns) => cleanups.push(...fns), logger: { error: (...args) => logs.push(args), warn: (...args) => logs.push(args) } });
  if (!missing.length || missing.every(name => !["MultiAccountStore", "pushLazy"].includes(name))) await start();

  const settle = () => new Promise(resolve => setImmediate(resolve));
  let shown;
  const nodes = () => ui.draw(shown);
  const buttons = () => all(nodes(), node => node.type === "Pressable");
  return {
    plugin, start, calls, loaders, toasts, alerts, copied, logs, pages, settingsPages, toolbox, windows, watchers, storage, stores, settle, openManageAccounts, send,
    redraws: ui.redraws, unmount: ui.unmount, nodes, buttons,
    stop: () => cleanups.splice(0).forEach(cleanup => cleanup()),
    later: ms => { clock += ms; },
    /** Shows the page in Discord's settings */
    async open() { shown = jsx(settingsPages.get("account-switcher").Page, {}); nodes(); await settle(); return nodes(); },
    /** The plugin's own part of its settings, with a token typed in */
    type(token) { shown = jsx(plugin.SettingsComponent, {}); all(nodes(), node => node.type === "TextInput")[0].props.onChange(token); return all(nodes(), node => node.type === "TextInput")[0]; },
    show(Page) { shown = jsx(Page, {}); return nodes(); },
    lines: () => all(nodes(), node => node.type === "Text").map(textOf),
    async press(text, position = 0) { const button = buttons().filter(node => textOf(node).includes(text) || node.props.accessibilityLabel === text)[position]; if (!button.props.disabled) button.props.onPress(); await settle(); await settle(); return button; },
    async answer(position) { alerts.at(-1).props.actions.props.children[position].props.onPress?.(); await settle(); await settle(); }
  };
}
