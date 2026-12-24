/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Endcord PC's ThemeLibrary: a page of themes to browse and install, in Endcord's settings and EndcordToolbox.
 */

import { t, tx } from "@core/i18n";
import { promptThemeRestart } from "@core/ui/settings/pages/Themes/restart";
import { useProxy } from "@core/vendetta/storage";
import { canApplyThemes, downloadTheme, installTheme, removeTheme, selectTheme, ThemeDownloadError, themes, themeUnavailableMessage } from "@lib/addons/themes";
import { marketplacePreview } from "@lib/addons/themes/marketplace";
import { findAssetId } from "@lib/api/assets";
import { showToast } from "@lib/ui/toasts";
import { safeFetch } from "@lib/utils";
import { Button, Card, Stack, Text } from "@metro/common/components";
import { semanticColorOf } from "@ui/color";
import { Search } from "@ui/components";
import { useEdgeInsets } from "@ui/insets";
import { createStyles } from "@ui/styles";
import { memo, useEffect, useMemo, useState } from "react";
import { Image, ScrollView, Text as NativeText, View } from "react-native";

import { definePlugin } from "../api";
import { addSettingsPage, addToolboxAction } from "../common";
import { describeError } from "../hooks";
import { openPage } from "../ui/pages";
import bundledCatalog from "./bundled-catalog.json";
import { bundledPreviews } from "./bundled-previews";
import { previewImageUrl, themePreviewPalette, type ThemePreviewPalette } from "./preview";

const useStyles = createStyles({
    preview: { width: "100%", aspectRatio: 16 / 9, borderRadius: 8, overflow: "hidden" },
    previewImage: { position: "absolute", top: 0, left: 0, width: "100%", height: "100%" },
    palette: { flex: 1, flexDirection: "row" },
    rail: { width: "19%", alignItems: "center", gap: 8, paddingTop: 14 },
    railIcon: { width: 19, height: 19, borderRadius: 7 },
    chat: { flex: 1, padding: 12, justifyContent: "space-between" },
    channel: { fontSize: 13, fontWeight: "700" },
    message: { flexDirection: "row", alignItems: "center", gap: 8 },
    avatar: { width: 22, height: 22, borderRadius: 11 },
    lines: { flex: 1, gap: 5 },
    line: { height: 4, borderRadius: 2, opacity: 0.4 },
    footer: { paddingHorizontal: 8, paddingVertical: 5, borderRadius: 5 },
    caption: { fontSize: 10, fontWeight: "600" },
    noPreview: {
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: semanticColorOf("BACKGROUND_MOD_SUBTLE", "BACKGROUND_MOD_NORMAL", "BACKGROUND_BASE_LOW"),
    },
    noPreviewIcon: { width: 40, height: 40, tintColor: semanticColorOf("TEXT_MUTED", "INTERACTIVE_NORMAL") },
});

interface LibraryTheme {
    name: string;
    description?: string;
    authors?: string[];
    installUrl: string;
    previewUrl?: string;
}

// A community-run list of mobile themes, checked by its maintainers
const MARKETPLACE = "https://raw.githubusercontent.com/kmmiio99o/theme-marketplace/main/themes.json";
const CATPPUCCIN = "https://raw.githubusercontent.com/catppuccin/vendetta/main/themes";

const catppuccin: LibraryTheme[] = [
    ["mocha", "Mocha"], ["macchiato", "Macchiato"], ["frappe", "Frappé"], ["latte", "Latte"]
].map(([id, name]) => ({
    name: `Catppuccin ${name}`,
    description: tx("Soothing pastel theme for the high-spirited!"),
    authors: ["Catppuccin"],
    installUrl: `${CATPPUCCIN}/${id}/mauve.json`,
    previewUrl: `https://raw.githubusercontent.com/catppuccin/vendetta/main/assets/${id}.webp`,
}));

// Cards share the row out evenly, never narrower than this, so a tablet shows a few side by side
const MIN_CARD_WIDTH = 300;
const GAP = 12;

const plugin = definePlugin({
    id: "moggcord.theme-library",
    name: "ThemeLibrary",
    description: tx("Browse and install themes for Discord on your phone without leaving the app."),
    popular: 7,
    icon: "PaintPaletteIcon",
    tags: ["Appearance", "Customisation"],
    start({ cleanup }) {
        cleanup(
            addSettingsPage("theme-library", { title: () => t("Theme Library"), icon: "PaintbrushThinIcon", Page: LibraryPage, after: "BUNNY_THEMES" }),
            addToolboxAction("theme-library", { label: () => t("Open Theme Library"), icon: "PaintbrushThinIcon", run: () => openPage(t("Theme Library"), LibraryPage) }),
        );
    },
    SettingsComponent: Library,
});

function ThemePreview({ imageUrl, localImage, palette }: {
    imageUrl?: string; localImage?: string; palette?: ThemePreviewPalette;
}) {
    const styles = useStyles();
    const [failed, setFailed] = useState<string[]>([]);
    const image = [localImage, imageUrl].find(uri => uri && !failed.includes(uri));
    return <View style={[styles.preview, !palette && styles.noPreview]} accessible accessibilityLabel={t("Theme preview")}>
        {palette ? <View style={[styles.palette, { backgroundColor: palette.chat }]}>
            <View style={[styles.rail, { backgroundColor: palette.sidebar }]}>
                <View style={[styles.railIcon, { backgroundColor: palette.accent }]} />
                <View style={[styles.railIcon, { backgroundColor: palette.text, opacity: 0.2 }]} />
                <View style={[styles.railIcon, { backgroundColor: palette.text, opacity: 0.12 }]} />
            </View>
            <View style={styles.chat}>
                <NativeText style={[styles.channel, { color: palette.text }]}># general</NativeText>
                <View style={styles.message}>
                    <View style={[styles.avatar, { backgroundColor: palette.accent }]} />
                    <View style={styles.lines}>
                        <View style={[styles.line, { backgroundColor: palette.text, width: "30%" }]} />
                        <View style={[styles.line, { backgroundColor: palette.text, width: "76%" }]} />
                    </View>
                </View>
                <View style={styles.message}>
                    <View style={[styles.avatar, { backgroundColor: palette.text, opacity: 0.2 }]} />
                    <View style={styles.lines}>
                        <View style={[styles.line, { backgroundColor: palette.text, width: "36%" }]} />
                        <View style={[styles.line, { backgroundColor: palette.text, width: "57%" }]} />
                    </View>
                </View>
                <View style={[styles.footer, { backgroundColor: palette.panel }]}>
                    <NativeText style={[styles.caption, { color: palette.text }]}>{t("Color preview")}</NativeText>
                </View>
            </View>
        </View> : <Image source={findAssetId("PaintPaletteIcon")!} style={styles.noPreviewIcon} />}
        {image && <Image
            source={image === localImage ? { uri: image, width: 480, height: 270 } : { uri: image }}
            style={styles.previewImage}
            resizeMode="cover"
            resizeMethod={image === localImage ? "auto" : "resize"}
            fadeDuration={0}
            onError={() => setFailed(previous => [...previous, image])}
        />}
    </View>;
}

const ThemeCard = memo(function ThemeCard({ theme, width, palette }: {
    theme: LibraryTheme; width: number; palette?: ThemePreviewPalette;
}) {
    const installed = useProxy(themes);
    const [busy, setBusy] = useState<"apply" | "remove" | null>(null);
    const entry = installed[theme.installUrl];
    const savedPalette = useMemo(() => entry?.data ? themePreviewPalette(entry.data) : undefined, [entry?.data]);
    const preview = bundledPreviews.get(theme.installUrl);
    const canApply = canApplyThemes();
    const applied = canApply && !!entry?.selected;

    const apply = async () => {
        setBusy("apply");
        try {
            if (!entry) await installTheme(theme.installUrl);
            if (!canApplyThemes()) {
                showToast(t("Theme downloaded"), findAssetId("CheckmarkLargeIcon"));
                return;
            }
            await selectTheme(themes[theme.installUrl]);
            promptThemeRestart();
        } catch (e) {
            showToast(t("Couldn't install the theme: {error}", { error: describeError(e) }), findAssetId("CircleXIcon-primary"));
        } finally {
            setBusy(null);
        }
    };

    // Back to Discord's own colors, keeping the theme to apply again later
    const turnOff = async () => {
        setBusy("apply");
        try {
            await selectTheme(null);
            promptThemeRestart();
        } catch (e) {
            showToast(describeError(e), findAssetId("CircleXIcon-primary"));
        } finally {
            setBusy(null);
        }
    };

    const remove = async () => {
        setBusy("remove");
        try {
            const wasInUse = await removeTheme(theme.installUrl);
            showToast(t("Theme removed"), findAssetId("TrashIcon"));
            if (wasInUse) promptThemeRestart();
        } catch (e) {
            showToast(t("Couldn't remove the theme: {error}", { error: describeError(e) }), findAssetId("CircleXIcon-primary"));
        } finally {
            setBusy(null);
        }
    };

    return <Card style={{ width, justifyContent: "space-between", gap: 10 }}>
        <Stack spacing={10}>
            <ThemePreview imageUrl={theme.previewUrl} localImage={preview?.image} palette={savedPalette ?? palette ?? preview?.palette} />
            <View>
                <Text variant="heading-md/semibold">{theme.name}</Text>
                {applied && <Text variant="text-sm/semibold" color="text-strong">{t("In use")}</Text>}
                {!!theme.authors?.length && <Text variant="text-sm/medium" color="text-muted">
                    {t("by {authors}", { authors: theme.authors.join(", ") })}
                </Text>}
            </View>
            {!!theme.description && <Text variant="text-md/medium">{t(theme.description)}</Text>}
        </Stack>
        <Stack spacing={8}>
            <Button
                text={applied ? t("Turn off")
                    : entry ? t(canApply ? "Apply" : "Downloaded") : t(canApply ? "Download and apply" : "Download")}
                variant={applied ? "secondary" : "primary"}
                size="md"
                disabled={busy !== null || !applied && !!entry && !canApply}
                loading={busy === "apply"}
                onPress={applied ? turnOff : apply}
            />
            {entry && <Button
                text={t("Remove")}
                variant="destructive"
                size="md"
                icon={findAssetId("TrashIcon")}
                disabled={busy !== null}
                loading={busy === "remove"}
                onPress={remove}
            />}
        </Stack>
    </Card>;
});

/** A theme installed from outside the library, such as by link, described from what was saved */
function installedTheme(url: string, info: any): LibraryTheme {
    const data = info?.data && typeof info.data === "object" ? info.data : {};
    const display = data.display && typeof data.display === "object" ? data.display : data;
    const authors = Array.isArray(display.authors)
        ? display.authors.map((a: any) => typeof a === "string" ? a : a?.name).filter((name: unknown): name is string => typeof name === "string")
        : undefined;
    return {
        name: typeof display.name === "string" && display.name.trim() ? display.name.trim().slice(0, 100) : t("Installed theme"),
        description: typeof display.description === "string" ? display.description.slice(0, 600) : undefined,
        authors,
        installUrl: url,
    };
}

/** Installed themes first, the one in use on top, then the rest of the library without them */
export function arrangeLibrary(listed: LibraryTheme[], installed: Record<string, { selected?: boolean; } | undefined>) {
    const fromLibrary = new Map(listed.map(theme => [theme.installUrl, theme]));
    const mine = Object.keys(installed).filter(url => installed[url] && typeof installed[url] === "object")
        .map(url => fromLibrary.get(url) ?? installedTheme(url, installed[url]))
        .sort((a, b) => Number(!!installed[b.installUrl]?.selected) - Number(!!installed[a.installUrl]?.selected) || a.name.localeCompare(b.name));
    return { mine, others: listed.filter(theme => !installed[theme.installUrl]) };
}

function catalogEntries(items: unknown): LibraryTheme[] {
    if (!Array.isArray(items)) return [];
    return items.slice(0, 128)
        .filter(i => typeof i?.name === "string" && typeof i.installUrl === "string" && /^https:\/\//.test(i.installUrl))
        .map(i => ({
            name: i.name.slice(0, 100),
            description: typeof i.description === "string" ? i.description.slice(0, 600) : undefined,
            authors: Array.isArray(i.authors) ? i.authors.slice(0, 12).map((a: any) => typeof a === "string" ? a : a?.name)
                .filter((name: unknown): name is string => typeof name === "string").map((name: string) => name.slice(0, 80)) : undefined,
            installUrl: i.installUrl,
            previewUrl: previewImageUrl(i.previewUrl, i.preview, i.imageUrl, marketplacePreview(i.name)),
        }));
}

function useMarketplace() {
    const [list, setList] = useState(() => catalogEntries(bundledCatalog));

    useEffect(() => {
        let live = true;
        safeFetch(MARKETPLACE, { cache: "no-store", credentials: "omit" })
            .then(r => r.json())
            .then(catalogEntries)
            .then(entries => { if (live && entries.length) setList(entries); })
            .catch(() => { /* The bundled catalog remains available offline. */ });
        return () => { live = false; };
    }, []);

    return list;
}

type CheckResult = ThemePreviewPalette | ThemeDownloadError["kind"];

// Marketplace links go stale when authors move or delete a theme. Each one is tried once per app start, a few at a
// time, so the library can leave out the themes that can't be installed
const MAX_CHECKS = 6;
const checks = new Map<string, Promise<CheckResult>>();
const waiting: Array<() => void> = [];
let checking = 0;

function checkTheme(url: string) {
    let result = checks.get(url);
    if (!result) {
        checks.set(url, result = new Promise<CheckResult>(resolve => {
            const run = () => {
                checking++;
                downloadTheme(url)
                    .then(themePreviewPalette)
                    .then(resolve, e => resolve(e instanceof ThemeDownloadError ? e.kind : "invalid"))
                    .finally(() => {
                        checking--;
                        waiting.shift()?.();
                    });
            };
            if (checking < MAX_CHECKS) run();
            else waiting.push(run);
        }));
    }
    return result;
}

/** The links that don't lead to an installable theme */
function useThemeChecks(urls: string[]) {
    const [results, setResults] = useState<Record<string, CheckResult>>({});

    useEffect(() => {
        let live = true;
        for (const url of urls) checkTheme(url).then(result => live && setResults(r => ({ ...r, [url]: result })));
        return () => void (live = false);
    }, [urls]);

    return useMemo(() => {
        const unavailable = new Set(Object.entries(results)
            .filter(([url, result]) => !bundledPreviews.has(url) && (result === "gone" || result === "invalid"))
            .map(([url]) => url));
        return { results, unavailable };
    }, [results]);
}

/** The library: Catppuccin's themes, then the marketplace's, searchable by name, author and description */
function Library() {
    const list = useMarketplace();
    const installed = useProxy(themes);
    const [query, setQuery] = useState("");
    const [width, setWidth] = useState(0);
    const columns = Math.max(1, Math.floor((width + GAP) / (MIN_CARD_WIDTH + GAP)));
    const cardWidth = (width - GAP * (columns - 1)) / columns;

    const listed = useMemo(() => [...catppuccin, ...list], [list]);
    const { results, unavailable } = useThemeChecks(useMemo(() => listed.map(theme => theme.installUrl), [listed]));

    // Not memoized: `installed` is the same object as it changes, and the list is a few dozen themes
    const { mine, others } = arrangeLibrary(listed, installed);
    const q = query.trim().toLowerCase();
    const shown = others.filter(theme => !unavailable.has(theme.installUrl)
        && (!q || [theme.name, theme.description && t(theme.description), ...theme.authors ?? []]
            .some(text => text?.toLowerCase().includes(q))));
    const card = (theme: LibraryTheme) => {
        const result = results[theme.installUrl];
        return <ThemeCard key={theme.installUrl} theme={theme} width={cardWidth} palette={typeof result === "string" ? undefined : result} />;
    };

    return <Stack spacing={12}>
        <Text variant="text-sm/medium" color="text-muted">
            {canApplyThemes()
                ? t("Download mobile color themes. Restart Discord to apply them.")
                : themeUnavailableMessage()}
        </Text>
        {/* Installed themes stay listed, since they apply from what was saved when they were installed */}
        {width > 0 && mine.length > 0 && <Stack spacing={8}>
            <Text variant="heading-lg/bold">{t("Your themes")}</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: GAP }}>{mine.map(card)}</View>
        </Stack>}
        {mine.length > 0 && <Text variant="heading-lg/bold">{t("More themes")}</Text>}
        <Search placeholder={t("Search for a theme...")} onChangeText={setQuery} />
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: GAP }} onLayout={e => setWidth(e.nativeEvent.layout.width)}>
            {width > 0 && shown.map(card)}
        </View>
        {!shown.length && <Text variant="text-md/medium" color="text-muted" style={{ textAlign: "center" }}>{t("No results")}</Text>}
    </Stack>;
}

/** Exported for the self-test, which opens it as the toolbox does */
export function LibraryPage() {
    const { bottom } = useEdgeInsets();
    return <ScrollView contentContainerStyle={{ padding: 12, paddingBottom: 38 + bottom }} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
        <Library />
    </ScrollView>;
}

export default plugin;
