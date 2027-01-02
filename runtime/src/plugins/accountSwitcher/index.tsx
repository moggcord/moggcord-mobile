/* Copyright (c) 2027 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * The account switcher of More Alts! by Win8.1VMUser, John and cocobo1 (https://github.com/ApexTeamPL/Apex-Plugins,
 * CC0-1.0), in place of the list Discord has for its staff. Discord goes on keeping the accounts and their logins
 * itself: a login never gets into Moggcord's storage, its backups or its logs.
 */

import { t, tx } from "@core/i18n";
import { awaitStorage, createMMKVBackend, createStorage, useProxy, wrapSync } from "@core/vendetta/storage";
import { findAssetId } from "@lib/api/assets";
import { after, instead } from "@lib/api/patcher";
import { openAlert } from "@lib/ui/alerts";
import { showToast } from "@lib/ui/toasts";
import formatDate from "@lib/utils/formatDate";
import { findByProps } from "@metro";
import { NavigationNative } from "@metro/common";
import { AlertActionButton, AlertActions, AlertModal, TextInput } from "@metro/common/components";
import { semanticColorOf } from "@ui/color";
import { bottomBarPadding, useEdgeInsets } from "@ui/insets";
import { createStyles, TextStyleSheet } from "@ui/styles";
import { type ComponentType, useEffect, useState } from "react";
import { Image, Pressable, ScrollView, Text, View } from "react-native";

import { definePlugin } from "../api";
import { addSettingsPage, addToolboxAction, currentUserId, getStore, moduleAt, subscribe } from "../common";
import { copy, displayName, HTTP, toastError } from "../hooks";
import { openPage } from "../ui/pages";
import PluginSettings from "../ui/PluginSettings";

/** The name Discord gives the window with its own list, which its login for another account opens in too */
const DISCORDS_WINDOW = "switch-accounts-modal";
const OUR_WINDOW = "moggcord-account-switcher";
/** Discord's mark for an account whose login has run out */
const LOGGED_OUT = 0;
/** Discord drops an account when there are more */
const MAX_ACCOUNTS = 5;

interface Account {
    id: string;
    username: string;
    avatar?: string | null;
    tokenStatus?: number;
}

/** What Discord doesn't remember about the accounts: since when they are here, and the name they show */
const details = wrapSync(createStorage<{ accounts: Record<string, { addedAt: number; name?: string; }>; }>(createMMKVBackend("MOGGCORD_ACCOUNT_SWITCHER", { accounts: {} })));

const me = () => getStore("UserStore")?.getCurrentUser?.();

function savedAccounts(): Account[] {
    const accounts: Account[] = getStore("MultiAccountStore")?.getUsers?.() ?? [];
    const current = me();
    return !current || accounts.some(({ id }) => id === current.id) ? accounts : [current, ...accounts];
}

function rememberDetails() {
    const current = me();
    if (!current) return;
    const known = details.accounts;
    details.accounts = Object.fromEntries(savedAccounts().map(({ id }) => [id, {
        addedAt: known[id]?.addedAt ?? Date.now(),
        name: id === current.id ? displayName(current) : known[id]?.name,
    }]));
}

const nameOf = ({ id, username }: Account) => details.accounts[id]?.name ?? username;

function openLogin() {
    const open = moduleAt("modules/multi_account/native/openManageAccountsModal.tsx")?.default;
    const screen = findByProps("ManageAccountsScreens")?.ManageAccountsScreens?.LOGIN;
    if (typeof open !== "function" || !screen) throw new Error(t("Discord's login wasn't found"));
    open(screen);
}

const tooMany = () => new Error(t("Discord keeps {count} accounts at most. Remove one first.", { count: MAX_ACCOUNTS }));

function addAccount() {
    if (savedAccounts().length >= MAX_ACCOUNTS) throw tooMany();
    openLogin();
}

/** Discord says whose token it is before the account in use is left, then keeps the login like any other */
async function logInWithToken(text: string) {
    const token = text.trim().replace(/^"(.*)"$/, "$1");
    if (!/^(mfa\.[\w-]{20,}|[\w-]{18,}\.[\w-]{4,}\.[\w-]{20,})$/.test(token)) throw new Error(t("This isn't a token"));

    const user = await HTTP().get({ url: "/users/@me", headers: { authorization: token }, retries: 1, rejectWithError: false }).then(({ body }: any) => body, (e: any) => {
        throw e?.status === 401 || e?.status === 403 ? new Error(t("This token is wrong or has expired")) : e;
    });
    if (user.id === currentUserId()) throw new Error(t("You are already logged in as {name}", { name: user.global_name ?? user.username }));
    const accounts = savedAccounts();
    if (accounts.length >= MAX_ACCOUNTS && !accounts.some(({ id }) => id === user.id)) throw tooMany();
    await findByProps("logout", "switchAccountToken").switchAccountToken(token);
}

const accountActions = () => findByProps("switchAccount", "removeAccount");

async function switchTo({ id, tokenStatus }: Account) {
    if (tokenStatus === LOGGED_OUT) return openLogin();
    await accountActions().switchAccount(id, undefined, "manage_accounts_modal");
}

function remove({ id }: Account) {
    const removed = id === currentUserId() ? findByProps("logout", "switchAccountToken").logout() : accountActions().removeAccount(id);
    delete details.accounts[id];
    return removed;
}

function copyToken(account: Account) {
    const logins = findByProps("getToken", "setToken", "removeToken");
    const token = logins?.getToken(account.id) ?? (account.id === currentUserId() ? logins?.getToken() : undefined);
    if (token) copy(token, t("Token copied. Don't send it to anyone."));
    else showToast(t("Log in to {name} again first", { name: nameOf(account) }), findAssetId("CircleXIcon-primary"));
}

const attempt = (action: () => unknown) => void Promise.resolve().then(action).catch(toastError);

function ask(title: string, content: string, button: string, action: () => unknown) {
    openAlert("moggcord-account-switcher", <AlertModal
        title={title}
        content={content}
        actions={<AlertActions>
            <AlertActionButton text={button} variant="destructive" onPress={() => attempt(action)} />
            <AlertActionButton text={t("Cancel")} variant="secondary" />
        </AlertActions>}
    />);
}

function askToRemove(account: Account) {
    if (!plugin.store.confirmRemove) return attempt(() => remove(account));
    const name = nameOf(account);
    if (account.id === currentUserId()) ask(t("Remove current account?"), t("This logs you out of {name}. To use it on this phone again, you have to log in.", { name }), t("Log out"), () => remove(account));
    else ask(t("Remove account?"), t("This takes {name} off this phone. To use it here again, you have to log in.", { name }), t("Remove"), () => remove(account));
}

const askToCopyToken = (account: Account) => ask(
    t("Copy the token?"),
    t("Whoever has this token is logged in as {name}, without a password or a code. Never send it to anyone, also not to someone who says they are from Discord or Moggcord.", { name: nameOf(account) }),
    t("Copy Token"),
    () => copyToken(account),
);

const BLURPLE = "#7289da";
const WHITE = "#ffffff";
const TEXT = semanticColorOf("TEXT_DEFAULT", "TEXT_NORMAL");
const QUIET = semanticColorOf("TEXT_MUTED", "TEXT_SUBTLE");
const BAR = semanticColorOf("BACKGROUND_BASE_LOWEST", "BACKGROUND_TERTIARY");
const LINE = semanticColorOf("BORDER_SUBTLE", "BACKGROUND_MOD_NORMAL");

const useStyles = createStyles({
    page: { flex: 1, backgroundColor: semanticColorOf("BACKGROUND_BASE_LOW", "BACKGROUND_SECONDARY") },
    header: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        padding: 16,
        backgroundColor: BAR,
        borderBottomWidth: 1,
        borderBottomColor: LINE,
    },
    title: { ...TextStyleSheet["text-lg/bold"], fontSize: 20, lineHeight: 26, color: TEXT },
    settings: { padding: 8, borderRadius: 6, backgroundColor: "#4f545c" },
    settingsIcon: { width: 20, height: 20, tintColor: WHITE },
    accounts: { padding: 16, paddingBottom: 4 },
    section: { ...TextStyleSheet["text-sm/bold"], textTransform: "uppercase", marginBottom: 12, color: QUIET },
    card: {
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        padding: 12,
        marginBottom: 12,
        borderRadius: 12,
        borderWidth: 2,
        borderColor: "transparent",
        backgroundColor: semanticColorOf("BACKGROUND_MOD_SUBTLE", "BACKGROUND_PRIMARY"),
    },
    currentCard: { borderColor: BLURPLE, backgroundColor: `${BLURPLE}20` },
    account: { flex: 1, flexDirection: "row", alignItems: "center", gap: 12 },
    avatar: { width: 48, height: 48, borderRadius: 24 },
    words: { flex: 1 },
    name: { ...TextStyleSheet["text-md/bold"], color: TEXT },
    status: { ...TextStyleSheet["text-xs/medium"], marginTop: 2, color: QUIET },
    currentStatus: { color: "#43b581" },
    buttons: { alignItems: "flex-end", gap: 6 },
    button: { minWidth: 80, alignItems: "center", paddingHorizontal: 12, paddingVertical: 6, borderRadius: 6 },
    copyButton: { backgroundColor: "#4f545c" },
    removeButton: { backgroundColor: "#f04747" },
    buttonText: { ...TextStyleSheet["text-xs/bold"], color: WHITE },
    bottom: { paddingTop: 12, paddingHorizontal: 16, backgroundColor: BAR, borderTopWidth: 1, borderTopColor: LINE },
    add: { alignItems: "center", paddingVertical: 16, paddingHorizontal: 20, borderRadius: 8, backgroundColor: BLURPLE },
    addText: { ...TextStyleSheet["text-lg/bold"], fontSize: 18, lineHeight: 24, color: WHITE },
    dimmed: { opacity: 0.7 },
    login: { alignItems: "center", marginTop: 12, paddingVertical: 12, paddingHorizontal: 20, borderRadius: 8, backgroundColor: BLURPLE },
    loginText: { ...TextStyleSheet["text-md/bold"], color: WHITE },
    window: { flex: 1 },
    close: { position: "absolute", width: 40, height: 40, alignItems: "center", justifyContent: "center", borderRadius: 20, backgroundColor: semanticColorOf("BACKGROUND_MOD_NORMAL", "BACKGROUND_TERTIARY") },
    closeIcon: { width: 24, height: 24, tintColor: TEXT },
});

function CardButton({ text, style, onPress }: { text: string; style: object; onPress(): void; }) {
    const styles = useStyles();
    return <Pressable accessibilityRole="button" hitSlop={{ left: 8, right: 8 }} style={({ pressed }) => [styles.button, style, pressed && styles.dimmed]} onPress={onPress}>
        <Text style={styles.buttonText}>{text}</Text>
    </Pressable>;
}

function AccountCard({ account, position, switching, onSwitch }: { account: Account; position: number; switching: boolean; onSwitch(): void; }) {
    const styles = useStyles();
    const { copyToken: showCopyToken } = useProxy(plugin.store);
    const isCurrent = account.id === currentUserId();
    const { addedAt } = details.accounts[account.id] ?? {};
    const status = isCurrent ? `✓ ${t("Current Account")}`
        : switching ? t("Switching...")
            : account.tokenStatus === LOGGED_OUT ? t("Logged out. Tap avatar to log in") : t("Tap avatar to switch");

    return <View style={[styles.card, isCurrent && styles.currentCard]}>
        <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: isCurrent, disabled: isCurrent || switching }}
            disabled={isCurrent || switching}
            style={({ pressed }) => [styles.account, pressed && styles.dimmed]}
            onPress={onSwitch}
        >
            <Image source={findByProps("getUserAvatarURL", "getUserAvatarSource")?.getUserAvatarSource(account, false, 48)} style={[styles.avatar, (isCurrent || switching) && styles.dimmed]} />
            <View style={styles.words}>
                <Text numberOfLines={1} style={styles.name}>{position}. {nameOf(account)}</Text>
                <Text style={[styles.status, isCurrent && styles.currentStatus]}>{status}</Text>
                {addedAt && <Text style={styles.status}>{t("Added: {date}", { date: formatDate(addedAt, { year: "numeric", month: "short", day: "numeric" }) })}</Text>}
            </View>
        </Pressable>
        <View style={styles.buttons}>
            {showCopyToken && <CardButton text={t("Copy Token")} style={styles.copyButton} onPress={() => askToCopyToken(account)} />}
            <CardButton text={t("Remove")} style={styles.removeButton} onPress={() => askToRemove(account)} />
        </View>
    </View>;
}

function useSavedAccounts() {
    const [, redraw] = useState(0);
    useProxy(details);
    useEffect(() => {
        const stores = [getStore("MultiAccountStore"), getStore("UserStore")];
        const watch = () => redraw(n => n + 1);
        stores.forEach(store => store?.addChangeListener?.(watch));
        rememberDetails();
        // Asks Discord which logins still work, as its own list does
        attempt(() => findByProps("validateMultiAccountTokens")?.validateMultiAccountTokens());
        return () => stores.forEach(store => store?.removeChangeListener?.(watch));
    }, []);
    return savedAccounts();
}

/** Inside Discord's settings with their navigation, anywhere else in a window of its own */
function SwitcherPage({ navigation }: { navigation?: any; }) {
    const styles = useStyles();
    const insets = useEdgeInsets();
    const accounts = useSavedAccounts();
    const [switchingTo, setSwitchingTo] = useState<string>();

    const onSwitch = (account: Account) => {
        setSwitchingTo(account.id);
        attempt(() => switchTo(account).finally(() => setSwitchingTo(undefined)));
    };

    return <View style={styles.page}>
        <View style={styles.header}>
            <Text accessibilityRole="header" style={styles.title}>{t("Account Switcher")}</Text>
            <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("Settings")}
                hitSlop={8}
                style={({ pressed }) => [styles.settings, pressed && styles.dimmed]}
                onPress={() => openPage(t("Settings"), () => <PluginSettings plugin={plugin} />, navigation)}
            >
                <Image source={findAssetId("SettingsIcon") ?? findAssetId("WrenchIcon")} style={styles.settingsIcon} />
            </Pressable>
        </View>
        <ScrollView contentContainerStyle={styles.accounts}>
            <Text style={styles.section}>{t("Saved accounts ({count})", { count: accounts.length })}</Text>
            {accounts.map((account, index) => <AccountCard
                key={account.id}
                account={account}
                position={index + 1}
                switching={switchingTo === account.id}
                onSwitch={() => onSwitch(account)}
            />)}
        </ScrollView>
        <View style={[styles.bottom, { paddingBottom: bottomBarPadding(insets, 12) }]}>
            <Pressable accessibilityRole="button" style={({ pressed }) => [styles.add, pressed && styles.dimmed]} onPress={() => attempt(addAccount)}>
                <Text style={styles.addText}>+ {t("Add Account")}</Text>
            </Pressable>
        </View>
    </View>;
}

function TokenLogin() {
    const styles = useStyles();
    const [token, setToken] = useState("");
    const [checking, setChecking] = useState(false);
    const disabled = checking || !token.trim();

    const logIn = () => {
        setChecking(true);
        attempt(() => logInWithToken(token).then(() => setToken("")).finally(() => setChecking(false)));
    };

    return <View>
        <Text style={styles.section}>{t("Add account via token")}</Text>
        <TextInput
            placeholder={t("Paste account token here")}
            description={t("Only for your own accounts. You are logged in to it right away, and this account stays in the list.")}
            value={token}
            onChange={setToken}
            secureTextEntry={true}
            autoCapitalize="none"
            autoCorrect={false}
            isClearable={true}
        />
        <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} style={({ pressed }) => [styles.login, (pressed || disabled) && styles.dimmed]} onPress={logIn}>
            <Text style={styles.loginText}>{checking ? t("Checking...") : t("Log in with token")}</Text>
        </Pressable>
    </View>;
}

/** Discord's login has no way back unless it was opened from Discord's own list. Its page for a code has a button on the left */
function withCloseButton(Window: ComponentType<any>) {
    return function LoginWindow(props: any) {
        const styles = useStyles();
        const { top, right } = useEdgeInsets();
        return <View style={styles.window}>
            <Window {...props} />
            <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("Close")}
                hitSlop={8}
                style={({ pressed }) => [styles.close, { top: top + 12, right: right + 12 }, pressed && styles.dimmed]}
                onPress={() => findByProps("pushLazy").popWithKey(DISCORDS_WINDOW)}
            >
                <Image source={findAssetId("XSmallIcon")} style={styles.closeIcon} />
            </Pressable>
        </View>;
    };
}

/** Discord takes a window as a module that is loading, or as a function that loads the component */
const loadWithCloseButton = (window: any) => typeof window === "function"
    ? () => window().then(withCloseButton)
    : window.then((module: any) => ({ ...module, default: withCloseButton(module.default) }));

const SettingsPage = () => <SwitcherPage navigation={NavigationNative.useNavigation()} />;
const openSwitcher = () => openPage(t("Account Switcher"), () => <SwitcherPage />, undefined, OUR_WINDOW);

const plugin = definePlugin({
    id: "moggcord.account-switcher",
    name: "AccountSwitcher",
    description: tx("Switch between your accounts without logging in again. You find it in Discord's settings, under Moggcord."),
    icon: "UserPlusIcon",
    tags: ["Utility", "Customisation"],
    enabledByDefault: true,
    settings: {
        confirmRemove: { type: "boolean", label: tx("Ask before removing an account"), default: true },
        copyToken: { type: "boolean", label: tx("Show Copy Token"), description: tx("A token opens your account without a password. Never send it to anyone."), default: true },
    },
    SettingsComponent: TokenLogin,
    async start({ cleanup, logger }) {
        const store = getStore("MultiAccountStore");
        const windows = findByProps("pushLazy");
        if (typeof store?.getCanUseMultiAccountMobile !== "function" || typeof windows?.pushLazy !== "function") throw new Error("Discord's own account switcher wasn't found");
        await awaitStorage(details);

        // Discord reads the same switch for how it signs up for push messages. That stays as Discord has it, so nobody misses any
        let asDiscordHasIt = false;
        Object.defineProperty(store, "canUseMultiAccountNotifications", {
            configurable: true,
            get() {
                asDiscordHasIt = true;
                try {
                    return store.getCanUseMultiAccountMobile();
                } finally {
                    asDiscordHasIt = false;
                }
            },
        });

        cleanup(
            () => void delete store.canUseMultiAccountNotifications,
            after("getCanUseMultiAccountMobile", store, (_, allowed) => asDiscordHasIt ? allowed : true),
            instead("pushLazy", windows, function (this: any, args: any[], original: Function) {
                const [window, props, key, ...rest] = args;
                if (key !== DISCORDS_WINDOW) return original.apply(this, args);
                if (!props?.initialRouteName) {
                    try {
                        return void openSwitcher();
                    } catch (e) {
                        logger.error("Couldn't open the account switcher, so Discord's own opens", e);
                        return original.apply(this, args);
                    }
                }
                return original.call(this, loadWithCloseButton(window), props, key, ...rest);
            }),
            subscribe("CONNECTION_OPEN", rememberDetails),
            // Also sent as Discord switches accounts
            subscribe("LOGOUT", () => windows.popWithKey?.(OUR_WINDOW)),
            addSettingsPage("account-switcher", { title: () => t("Account Switcher"), icon: "UserPlusIcon", Page: SettingsPage, after: "BUNNY_PLUGINS" }),
            addToolboxAction("account-switcher", { label: () => t("Account Switcher"), icon: "UserPlusIcon", run: openSwitcher }),
        );
        rememberDetails();
    },
});

export default plugin;
