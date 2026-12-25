import logo from "../runtime/src/assets/icons/moggcord.png";
import { DISCORD_SERVER } from "../runtime/src/lib/utils/constants";
import { uiIcons, uiImages } from "./icons.js";
import { bundledPluginId, libraryUrl, loadLibrary, origin } from "./community.js";
import { normalizePreferences, palettes, readBackup, toggleSaved } from "./preferences.js";

const success = "#61dca3";
const warning = "#ffcb84";
const error = "#ff9aa6";
const hot = "#f28bb7";
const tabs = ["Home", "Plugins", "Community", "Settings"];
// Category tabs of the plugin menu, drawn with Discord's own icons
const categories = [["All", ""], ["Chat", "ChatIcon"], ["Utility", "WrenchIcon"], ["Fun", "SparklesIcon"], ["Voice", "VoiceNormalIcon"],
  ["Privacy", "ShieldIcon"], ["Media", "ImageIcon"], ["Servers", "ServerIcon"], ["Friends", "FriendsIcon"],
  ["Appearance", "PaintPaletteIcon"], ["Customisation", "PencilIcon"], ["Notifications", "BellIcon"], ["Emotes", "ReactionIcon"]];
const categoryIcons = Object.fromEntries(categories);
const railItem = 66;
const emptyResults = { entries: [], total: 0, next: 0, error: "" };
const fill = { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 };
const digitRows = (() => {
  let seed = 11;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const glyphs = "0123456789SX$#";
  return Array.from({ length: 12 }, () => Array.from({ length: 40 }, () =>
    random() < 0.46 ? glyphs[Math.floor(random() * glyphs.length)] : " ").join(" "));
})();
// The hero's digits fall in a loop: rows repeat every block, and so does their shade, so no seam shows
const digitLine = 13;
const digitBlock = digitRows.length * digitLine;
const digitShade = digitRows.map((line, index) => 0.14 + 0.16 * ((index * 5) % digitRows.length) / (digitRows.length - 1));

function useResults(React, key, offset, retry, load, t) {
  const [value, setValue] = React.useState({ key: "", ...emptyResults, loading: false });
  React.useEffect(() => {
    if (!key) return;
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    let current = true;
    setValue(old => ({
      ...(offset > 0 && old.key === key ? old : emptyResults), key, error: "", loading: true
    }));
    const timeout = setTimeout(() => {
      current = false;
      controller?.abort();
      setValue(old => ({ ...old, loading: false, error: t("The catalog took too long to respond.") }));
    }, 10000);
    const timer = setTimeout(() => {
      load(controller?.signal).then(result => {
        if (!current) return;
        setValue(old => {
          const previous = offset > 0 && old.key === key ? old.entries : [];
          const seen = new Set(previous.map(entry => entry.id));
          return { ...result, key, entries: [...previous, ...result.entries.filter(entry => !seen.has(entry.id))],
            loading: false, error: "" };
        });
      }).catch(() => {
        if (current) setValue(old => ({ ...old, loading: false, error: t("Could not load the catalog.") }));
      }).finally(() => clearTimeout(timeout));
    }, offset ? 0 : 220);
    return () => {
      current = false;
      clearTimeout(timer);
      clearTimeout(timeout);
      controller?.abort();
    };
  }, [key, offset, retry]);
  return value.key === key ? value : { ...emptyResults, loading: !!key };
}

function duration(started, now) {
  const seconds = Math.floor(Math.max(0, now - started) / 1000);
  const pad = value => String(value).padStart(2, "0");
  const minutes = Math.floor(seconds / 60);
  const clock = pad(minutes % 60) + ":" + pad(seconds % 60);
  return minutes >= 60 ? Math.floor(minutes / 60) + ":" + clock : clock;
}

function pluginTags(plugin) {
  if (Array.isArray(plugin.tags) && plugin.tags.length) return plugin.tags;
  return String(plugin.category || "Utility").split(" · ").filter(Boolean);
}

function stylesFor(color, ios) {
  const glow = (opacity, radius, y = 6) => ios ? { shadowColor: color.glow, shadowOpacity: opacity, shadowRadius: radius, shadowOffset: { width: 0, height: y } } : {};
  return {
    page: { flex: 1, backgroundColor: color.background },
    content: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 140, width: "100%", maxWidth: 680, alignSelf: "center" },
    row: { flexDirection: "row", alignItems: "center" },
    between: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
    grow: { flex: 1, minWidth: 0 },
    heading: { color: color.text, fontSize: 32, fontWeight: "800", letterSpacing: -1.5, marginTop: 18 },
    subtitle: { color: color.muted, fontSize: 14, lineHeight: 20, marginTop: 3 },
    intro: { marginBottom: 16 },
    sectionHead: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", marginTop: 28, marginBottom: 12, paddingHorizontal: 2 },
    sectionTitle: { color: color.text, fontSize: 17, fontWeight: "700", letterSpacing: -0.5 },
    link: { color: color.accent, fontSize: 13, fontWeight: "600" },
    hint: { color: color.faint, fontSize: 12 },
    label: { color: color.text, fontSize: 15, fontWeight: "600", letterSpacing: -0.25 },
    text: { color: color.muted, fontSize: 13.5, lineHeight: 20 },
    caption: { color: color.muted, fontSize: 12, lineHeight: 17 },
    panel: { backgroundColor: color.panel, borderRadius: 22, borderWidth: 1, borderColor: color.line, marginBottom: 14, overflow: "hidden" },
    padded: { padding: 16 },
    divider: { borderTopWidth: 1, borderTopColor: color.line },
    filters: { flexDirection: "row", flexWrap: "wrap", marginBottom: 12 },
    filter: { marginRight: 8, marginBottom: 8 },
    input: { color: color.text, backgroundColor: color.panel, borderColor: color.border, borderWidth: 1, borderRadius: 15,
      minHeight: 48, paddingHorizontal: 14, paddingVertical: 10, fontSize: 15, marginBottom: 12 },
    button: { flexDirection: "row", alignItems: "center", justifyContent: "center", alignSelf: "flex-start", minHeight: 44,
      borderRadius: 999, paddingHorizontal: 18, borderWidth: 1, borderColor: color.border, backgroundColor: color.raised, overflow: "hidden" },
    buttonText: { color: color.text, fontWeight: "600", fontSize: 13.5, letterSpacing: -0.2 },
    primary: { backgroundColor: color.primary, borderColor: color.primaryLight, ...glow(0.5, 14) },
    primaryText: { color: color.onPrimary, fontWeight: "700" },
    selectedTab: { backgroundColor: color.accent + "26", borderColor: color.accent + "66" },
    selectedTabText: { color: color.text },
    pressed: { opacity: 0.86, transform: [{ scale: 0.97 }] },
    disabled: { opacity: 0.45 },
    badge: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", borderRadius: 999, paddingHorizontal: 10, height: 24 },
    badgeDot: { width: 6, height: 6, borderRadius: 3, marginRight: 6 },
    badgeText: { fontSize: 11.5, fontWeight: "700" },
    // Hero
    // It fills the screen and the count sits in the middle of the space under the planet, not right under the logo
    hero: { flexGrow: 1, marginHorizontal: -16, paddingHorizontal: 20, paddingTop: 12, paddingBottom: 28, overflow: "hidden" },
    // Taller than the space above the planet, which hides the field's lower edge
    digits: { position: "absolute", top: 0, left: 0, right: 0, height: 230, overflow: "hidden" },
    digitRow: { fontFamily: ios ? "Menlo" : "monospace", fontSize: 9, lineHeight: digitLine, height: digitLine, letterSpacing: 0.4 },
    planet: { position: "absolute", top: 96, left: "50%", marginLeft: -460, width: 920, height: 920, borderRadius: 460,
      backgroundColor: color.background, borderWidth: 1.5, borderColor: color.accent + "cc",
      ...(ios ? { shadowColor: color.glow, shadowOpacity: 0.9, shadowRadius: 26, shadowOffset: { width: 0, height: -6 } } : {}) },
    planetGlow: { position: "absolute", top: 20, left: "50%", marginLeft: -230, width: 460, height: 170 },
    planetHaze: { position: "absolute", top: 70, left: "50%", marginLeft: -170, width: 340, height: 120 },
    brandRow: { flexDirection: "row", alignItems: "center" },
    logo: { width: 40, height: 40, marginRight: 10, resizeMode: "contain" },
    wordmark: { color: color.text, fontSize: 19, fontWeight: "800", letterSpacing: -1.1 },
    brandTag: { color: color.muted, fontSize: 13, fontWeight: "600", marginLeft: 10, paddingLeft: 10, borderLeftWidth: 1, borderLeftColor: color.border },
    heroBody: { flexGrow: 1, alignItems: "center", justifyContent: "center", paddingTop: 70 },
    heroCenter: { alignItems: "center" },
    countRow: { flexDirection: "row", alignItems: "flex-end", marginTop: 14 },
    count: { color: color.primaryLight, fontSize: 88, lineHeight: 92, fontWeight: "800", letterSpacing: -5, fontVariant: ["tabular-nums"],
      // Android cuts a text's glow off at the edges of its letters, which drew a box around the number: there the glow is an image
      ...ios ? { textShadowColor: color.glow + "aa", textShadowRadius: 26, textShadowOffset: { width: 0, height: 0 } } : null },
    countGlow: { position: "absolute", top: -38, left: "50%", marginLeft: -170, width: 340, height: 196 },
    countTotal: { color: color.faint, fontSize: 24, fontWeight: "700", letterSpacing: -1, marginLeft: 6, marginBottom: 14 },
    countLabel: { color: color.muted, fontSize: 15, marginTop: 4, marginBottom: 22 },
    heroActions: { flexDirection: "row", justifyContent: "center", flexWrap: "wrap" },
    // Support server
    risk: { flexDirection: "row", alignItems: "center", padding: 12, borderRadius: 14, marginTop: 14, marginBottom: 14, backgroundColor: warning + "1c", borderWidth: 1, borderColor: warning + "55" },
    supportCard: { padding: 18, borderRadius: 24, marginTop: 4, backgroundColor: color.panel, borderWidth: 1, borderColor: color.lineBright, overflow: "hidden" },
    supportIcon: { width: 48, height: 48, borderRadius: 15, marginRight: 13, alignItems: "center", justifyContent: "center",
      backgroundColor: color.primary, ...glow(0.5, 12, 4) },
    // List rows
    listRow: { flexDirection: "row", alignItems: "center", minHeight: 68, paddingHorizontal: 16, paddingVertical: 13 },
    rowIcon: { width: 38, height: 38, borderRadius: 12, marginRight: 14, alignItems: "center", justifyContent: "center",
      backgroundColor: color.accent + "1a", borderWidth: 1, borderColor: color.accent + "29" },
    // Plugin menu
    pluginHead: { paddingHorizontal: 16, paddingBottom: 12 },
    pluginHeadOver: { position: "absolute", top: 0, left: 0, right: 0, backgroundColor: color.background, borderBottomWidth: 1, borderBottomColor: color.line },
    meter: { alignItems: "flex-end" },
    meterValue: { color: color.text, fontSize: 22, fontWeight: "800", letterSpacing: -1, fontVariant: ["tabular-nums"] },
    meterTotal: { color: color.faint, fontSize: 12, fontWeight: "600", letterSpacing: 0 },
    meterBar: { width: 92, height: 4, borderRadius: 2, marginTop: 6, backgroundColor: color.line, overflow: "hidden" },
    meterFill: { height: 4, borderRadius: 2, backgroundColor: color.primary },
    search: { flexDirection: "row", alignItems: "center", height: 48, borderRadius: 15, paddingLeft: 14, paddingRight: 6,
      backgroundColor: color.panel, borderWidth: 1, borderColor: color.border },
    searchInput: { flex: 1, minWidth: 0, color: color.text, fontSize: 15, paddingVertical: 8, paddingHorizontal: 0 },
    clear: { height: 32, paddingHorizontal: 11, borderRadius: 10, justifyContent: "center", backgroundColor: color.raised },
    segment: { flexDirection: "row", padding: 4, borderRadius: 15, marginTop: 10, backgroundColor: color.panel, borderWidth: 1, borderColor: color.line },
    segmentIndicator: { position: "absolute", top: 4, bottom: 4, left: 4, borderRadius: 11, backgroundColor: color.raised,
      borderWidth: 1, borderColor: color.border },
    segmentItem: { flex: 1, height: 34, borderRadius: 11, alignItems: "center", justifyContent: "center", flexDirection: "row" },
    segmentText: { color: color.muted, fontSize: 13, fontWeight: "600" },
    segmentCount: { color: color.faint, fontSize: 11, fontWeight: "600", marginLeft: 4, fontVariant: ["tabular-nums"] },
    menu: { flex: 1, flexDirection: "row", borderTopWidth: 1, borderTopColor: color.line },
    rail: { width: 74, flexGrow: 0, borderRightWidth: 1, borderRightColor: color.line },
    railContent: { paddingTop: 10, paddingLeft: 8, paddingBottom: 140 },
    railIndicator: { position: "absolute", top: 10, left: 8, width: 58, height: 62, borderRadius: 17,
      backgroundColor: color.accent + "22", borderWidth: 1, borderColor: color.accent + "4d" },
    railBar: { position: "absolute", left: -9, top: 19, width: 3, height: 24, borderTopRightRadius: 3, borderBottomRightRadius: 3,
      backgroundColor: color.accent, ...(ios ? { shadowColor: color.accent, shadowOpacity: 1, shadowRadius: 8, shadowOffset: { width: 0, height: 0 } } : {}) },
    railButton: { width: 58, height: 62, marginBottom: 4, borderRadius: 17, alignItems: "center", justifyContent: "center" },
    railText: { color: color.faint, fontSize: 10.5, fontWeight: "600", marginTop: 5, letterSpacing: -0.2 },
    railBadge: { position: "absolute", top: 5, right: 5, minWidth: 16, height: 16, paddingHorizontal: 4, borderRadius: 8,
      alignItems: "center", justifyContent: "center", backgroundColor: color.accent },
    railBadgeText: { color: color.onPrimary, fontSize: 9.5, fontWeight: "800" },
    list: { flex: 1 },
    listContent: { paddingTop: 6, paddingLeft: 8, paddingRight: 10, paddingBottom: 140 },
    listMeta: { flexDirection: "row", justifyContent: "space-between", paddingHorizontal: 6, paddingTop: 6, paddingBottom: 8 },
    plugin: { flexDirection: "row", alignItems: "center", paddingVertical: 11, paddingLeft: 10, paddingRight: 8, borderRadius: 16, marginBottom: 2, overflow: "hidden" },
    pluginOn: { backgroundColor: color.accent + "14" },
    pluginBar: { position: "absolute", left: 0, top: 18, bottom: 18, width: 2, borderRadius: 1, backgroundColor: color.accent },
    pluginIcon: { width: 38, height: 38, borderRadius: 12, marginRight: 11, alignItems: "center", justifyContent: "center",
      backgroundColor: color.text + "09", borderWidth: 1, borderColor: color.line, overflow: "hidden" },
    pluginIconOn: { borderColor: color.primaryLight + "99", ...glow(0.55, 10, 4) },
    pluginName: { color: color.text, fontSize: 14.5, fontWeight: "600", letterSpacing: -0.35, flexShrink: 1 },
    pluginDescription: { color: color.muted, fontSize: 12.5, marginTop: 2 },
    toggle: { width: 50, height: 30, borderRadius: 15, marginLeft: 8, justifyContent: "center", backgroundColor: color.text + "12",
      borderWidth: 1, borderColor: color.text + "17", overflow: "hidden" },
    toggleOn: { ...fill, borderRadius: 15, overflow: "hidden" },
    thumb: { position: "absolute", left: 3, width: 22, height: 22, borderRadius: 11, backgroundColor: color.onPrimary,
      alignItems: "center", justifyContent: "center", overflow: "hidden" },
    thumbOff: { ...fill, borderRadius: 11, backgroundColor: "#8d95ab" },
    emptyList: { alignItems: "center", paddingHorizontal: 12, paddingVertical: 40 },
    // Community
    libraryCard: { padding: 16, borderRadius: 22, marginTop: 14, backgroundColor: color.panel, borderWidth: 1, borderColor: color.lineBright, overflow: "hidden" },
    upload: { padding: 15, borderRadius: 20, marginBottom: 10, backgroundColor: color.panel, borderWidth: 1, borderColor: color.line },
    uploadName: { color: color.text, fontSize: 15.5, fontWeight: "700", letterSpacing: -0.4 },
    metaRow: { flexDirection: "row", flexWrap: "wrap", marginTop: 7 },
    meta: { height: 22, paddingHorizontal: 8, marginRight: 6, marginBottom: 4, borderRadius: 999, justifyContent: "center",
      backgroundColor: color.text + "0b", borderWidth: 1, borderColor: color.line },
    metaText: { color: color.muted, fontSize: 11, fontWeight: "600" },
    save: { flexDirection: "row", alignItems: "center", height: 36, paddingHorizontal: 12, borderRadius: 12, marginLeft: 10,
      backgroundColor: color.raised, borderWidth: 1, borderColor: color.border, overflow: "hidden" },
    // Settings
    updateCard: { padding: 18, borderRadius: 24, marginTop: 2, marginBottom: 8, backgroundColor: color.panel, borderWidth: 1, borderColor: color.lineBright, overflow: "hidden" },
    updateLogo: { width: 48, height: 48, borderRadius: 15, marginRight: 13, alignItems: "center", justifyContent: "center",
      backgroundColor: color.background, borderWidth: 1, borderColor: color.border },
    cardTitle: { color: color.text, fontSize: 16.5, fontWeight: "700", letterSpacing: -0.5 },
    palettes: { flexDirection: "row", marginBottom: 8 },
    palette: { flex: 1, padding: 7, paddingBottom: 10, borderRadius: 19, backgroundColor: color.panel, borderWidth: 1, borderColor: color.line },
    paletteSelected: { borderColor: color.accent, ...glow(0.45, 10, 0) },
    palettePreview: { height: 78, borderRadius: 13, overflow: "hidden" },
    paletteArc: { position: "absolute", top: 32, left: -60, right: -60, height: 300, borderRadius: 150, borderWidth: 1.2 },
    paletteToggle: { position: "absolute", left: 10, top: 44, width: 26, height: 15, borderRadius: 8, overflow: "hidden" },
    paletteThumb: { position: "absolute", right: 2, top: 2, width: 11, height: 11, borderRadius: 6 },
    paletteLine: { position: "absolute", left: 42, right: 10, top: 47, height: 6, borderRadius: 3, backgroundColor: "#ffffff24" },
    paletteLineShort: { position: "absolute", left: 42, width: 34, top: 59, height: 6, borderRadius: 3, backgroundColor: "#ffffff14" },
    paletteName: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 9, paddingHorizontal: 3 },
    about: { color: color.faint, fontSize: 12, lineHeight: 18, textAlign: "center", marginTop: 18 },
    // Floating layers
    dockSafe: { backgroundColor: color.background },
    dock: { flexDirection: "row", height: 68, padding: 4, marginBottom: 8, width: "93%", maxWidth: 680, alignSelf: "center",
      borderRadius: 26, backgroundColor: color.panel, borderWidth: 1, borderColor: color.border,
      ...(ios ? { shadowColor: "#000", shadowOpacity: 0.5, shadowRadius: 20, shadowOffset: { width: 0, height: 10 } } : { elevation: 12 }) },
    dockIndicator: { position: "absolute", top: 4, bottom: 4, left: 4, borderRadius: 21, backgroundColor: color.accent + "24",
      borderWidth: 1, borderColor: color.accent + "4d" },
    tab: { flex: 1, minWidth: 0, alignItems: "center", justifyContent: "center", borderRadius: 21 },
    tabText: { color: color.faint, fontSize: 11, fontWeight: "600", marginTop: 5 },
    restart: { position: "absolute", left: 14, right: 14, flexDirection: "row", alignItems: "center", paddingVertical: 9, paddingLeft: 14,
      paddingRight: 9, borderRadius: 21, backgroundColor: color.raised, borderWidth: 1, borderColor: hot + "55",
      ...(ios ? { shadowColor: hot, shadowOpacity: 0.3, shadowRadius: 18, shadowOffset: { width: 0, height: 8 } } : { elevation: 14 }) },
    restartInline: { flexDirection: "row", alignItems: "center", padding: 12, margin: 16, marginTop: 0, borderRadius: 18,
      backgroundColor: color.raised, borderWidth: 1, borderColor: hot + "55" },
    toast: { position: "absolute", top: 10, alignSelf: "center", maxWidth: "88%", flexDirection: "row", alignItems: "center",
      paddingHorizontal: 16, paddingVertical: 10, borderRadius: 999, backgroundColor: color.raised, borderWidth: 1, borderColor: color.border,
      ...(ios ? { shadowColor: "#000", shadowOpacity: 0.45, shadowRadius: 16, shadowOffset: { width: 0, height: 8 } } : { elevation: 16 }) },
    toastText: { color: color.text, fontSize: 13, fontWeight: "600", flexShrink: 1 },
    backdrop: { ...fill, backgroundColor: "#020306b3" },
    sheet: { position: "absolute", left: 0, right: 0, bottom: 0, paddingHorizontal: 20, paddingTop: 10, paddingBottom: 34,
      borderTopLeftRadius: 30, borderTopRightRadius: 30, backgroundColor: color.raised, borderTopWidth: 1, borderColor: color.lineBright },
    grab: { width: 40, height: 5, borderRadius: 3, alignSelf: "center", marginBottom: 20, backgroundColor: color.text + "2e" },
    sheetIcon: { width: 60, height: 60, borderRadius: 19, marginRight: 14, alignItems: "center", justifyContent: "center", overflow: "hidden",
      backgroundColor: color.text + "09", borderWidth: 1, borderColor: color.line },
    sheetTitle: { color: color.text, fontSize: 22, fontWeight: "800", letterSpacing: -0.9 },
    sheetDescription: { color: color.text + "c7", fontSize: 14.5, lineHeight: 22, marginTop: 12, marginBottom: 20 },
    wide: { alignSelf: "stretch", minHeight: 48, marginBottom: 10 }
  };
}

export function createMobileScreen(React, RN, store, runtime) {
  const t = runtime.t ?? ((text, vars) => vars ? text.replace(/\{(\w+)\}/g, (match, key) => key in vars ? String(vars[key]) : match) : text);
  const h = React.createElement;
  const { View, Text, Image, Pressable, ScrollView, TextInput, ActivityIndicator, Linking, Modal } = RN;
  const ios = RN.Platform?.OS === "ios";
  const Animated = typeof RN.Animated?.Value === "function" && typeof RN.Animated.timing === "function" ? RN.Animated : null;
  const AView = Animated?.View || View;
  const AText = Animated?.Text || Text;
  const FlatList = RN.FlatList;
  let reduceMotion = false;
  try {
    RN.AccessibilityInfo?.isReduceMotionEnabled?.()?.then?.(value => { reduceMotion = value === true; }, () => {});
  } catch {
    // Motion stays on when the setting cannot be read.
  }

  function useValue(initial) {
    const ref = React.useRef(null);
    if (!ref.current && Animated) ref.current = new Animated.Value(initial);
    return ref.current;
  }

  function animate(value, toValue, { spring = false, duration = 320, delay = 0 } = {}) {
    if (!value) return;
    if (reduceMotion) { value.setValue(toValue); return; }
    const easing = RN.Easing?.out && RN.Easing.cubic ? RN.Easing.out(RN.Easing.cubic) : undefined;
    (spring ? Animated.spring(value, { toValue, delay, friction: 8, tension: 70, useNativeDriver: true })
      : Animated.timing(value, { toValue, duration, delay, easing, useNativeDriver: true })).start();
  }

  function mix(value, from, to, fallback) {
    return value ? value.interpolate({ inputRange: [0, 1], outputRange: [from, to] }) : fallback;
  }

  function Fill({ from, to, radius = 0 }) {
    return h(View, { pointerEvents: "none", style: [fill, { backgroundColor: to, borderRadius: radius, overflow: "hidden" }] },
      h(Image, { source: { uri: uiImages.ramp }, resizeMode: "stretch", accessible: false,
        style: [fill, { width: "100%", height: "100%", tintColor: from }] }));
  }

  function Glow({ color, style, opacity = 0.5, testID, width, height }) {
    const image = imageStyle => h(Image, { source: { uri: uiImages.glow }, resizeMode: "stretch", accessible: false, pointerEvents: "none", testID,
      style: [imageStyle, { tintColor: color, opacity }] });
    if (!width || !height || width === height) return image(style);
    // Android doesn't always stretch the round glow into a wider box: it scales it up and cuts off its top and bottom,
    // which drew the glow with hard edges. A square image, widened by a transform, has nothing to cut.
    const side = Math.min(width, height);
    return h(View, { pointerEvents: "none", style: [style, { width, height }] },
      image({ position: "absolute", left: (width - side) / 2, top: (height - side) / 2, width: side, height: side,
        transform: [{ scaleX: width / side }, { scaleY: height / side }] }));
  }

  function Rise({ delay = 0, children, style }) {
    const value = useValue(0);
    React.useEffect(() => { animate(value, 1, { duration: 760, delay }); }, []);
    return h(AView, { style: [style, value ? { opacity: value, transform: [{ translateY: mix(value, 14, 0) }] } : null], children });
  }

  function Toggle({ value, onChange, disabled, busy, label, testID, color, s }) {
    const progress = useValue(value ? 1 : 0);
    const first = React.useRef(true);
    React.useEffect(() => {
      if (first.current) { first.current = false; return; }
      animate(progress, value ? 1 : 0, { spring: true });
    }, [value]);
    return h(Pressable, {
      onPress: () => onChange(!value), disabled, hitSlop: 8, testID,
      accessibilityRole: "switch", accessibilityLabel: label, accessibilityState: { checked: value, disabled: !!disabled, busy: !!busy },
      style: ({ pressed }) => [s.toggle, disabled && !busy && s.disabled, pressed && { transform: [{ scale: 0.94 }] }]
    },
    h(AView, { style: [s.toggleOn, { opacity: progress || (value ? 1 : 0) }] }, h(Fill, { from: color.primaryLight, to: color.primary, radius: 15 })),
    h(AView, { style: [s.thumb, { transform: [{ translateX: mix(progress, 0, 20, value ? 20 : 0) }] }] },
      h(AView, { style: [s.thumbOff, { opacity: mix(progress, 1, 0, value ? 0 : 1) }] }),
      busy ? h(ActivityIndicator, { size: "small", color: value ? color.primaryLight : color.background, style: { transform: [{ scale: 0.6 }] } }) : null));
  }

  function Segmented({ items, value, onChange, s, color }) {
    const [width, setWidth] = React.useState(0);
    const index = Math.max(0, items.findIndex(item => item[0] === value));
    const position = useValue(index);
    React.useEffect(() => { animate(position, index, { spring: true }); }, [index]);
    const item = width ? (width - 10) / items.length : 0;
    const last = Math.max(1, items.length - 1);
    return h(View, { style: s.segment, accessibilityRole: "tablist", onLayout: event => setWidth(event.nativeEvent.layout.width) },
      item ? h(AView, { pointerEvents: "none", style: [s.segmentIndicator, { width: item, transform: [{ translateX: position
        ? position.interpolate({ inputRange: [0, last], outputRange: [0, item * last] }) : index * item }] }] }) : null,
      items.map(([id, label, count]) => h(Pressable, {
        key: id, onPress: () => onChange(id), accessibilityRole: "tab", accessibilityLabel: label, accessibilityState: { selected: id === value },
        style: ({ pressed }) => [s.segmentItem, !item && id === value && { backgroundColor: color.raised }, pressed && { opacity: 0.7 }]
      }, h(Text, { style: [s.segmentText, id === value && { color: color.text }] }, label),
      count == null ? null : h(Text, { style: [s.segmentCount, id === value && { color: color.accent }] }, String(count)))));
  }

  function Badge({ label, tone, s }) {
    return h(View, { style: [s.badge, { backgroundColor: tone + "1f" }] },
      h(View, { style: [s.badgeDot, { backgroundColor: tone }] }),
      h(Text, { style: [s.badgeText, { color: tone }] }, label));
  }

  function Hero({ count, total, ready, color, s, children }) {
    const drift = useValue(0);
    const pulse = useValue(0);
    const fall = useValue(0);
    React.useEffect(() => {
      if (!drift || reduceMotion || typeof Animated.loop !== "function") return;
      const swing = (value, duration) => Animated.loop(Animated.sequence([
        Animated.timing(value, { toValue: 1, duration, useNativeDriver: true }),
        Animated.timing(value, { toValue: 0, duration, useNativeDriver: true })
      ]));
      const loops = [
        swing(drift, 7000),
        swing(pulse, 2600),
        // The digits fall by one block of rows and start over on the same picture, so the loop never jumps
        Animated.loop(Animated.timing(fall, { toValue: 1, duration: 14000, easing: RN.Easing?.linear, useNativeDriver: true }))
      ];
      loops.forEach(loop => loop.start());
      return () => loops.forEach(loop => loop.stop());
    }, []);
    const pop = useValue(1);
    const last = React.useRef(count);
    React.useEffect(() => {
      if (!pop || last.current === count) return;
      last.current = count;
      if (reduceMotion) return;
      pop.setValue(1.08);
      Animated.spring(pop, { toValue: 1, friction: 4, tension: 120, useNativeDriver: true }).start();
    }, [count]);
    return h(View, { style: s.hero },
      h(View, { style: s.digits, pointerEvents: "none", accessible: false },
        h(AView, { style: fall ? { transform: [{ translateY: mix(fall, -digitBlock, 0) }] } : null },
          [...digitRows, ...digitRows, ...digitRows].map((line, index) => h(Text, { key: index, numberOfLines: 1, ellipsizeMode: "clip",
            style: [s.digitRow, { color: color.accent, opacity: digitShade[index % digitRows.length] }] }, line)))),
      h(AView, { pointerEvents: "none", style: [fill, drift ? { transform: [{ translateX: mix(drift, -6, 6) }, { translateY: mix(drift, -2, 3) }] } : null] },
        h(AView, { style: [s.planetGlow, pulse ? { opacity: mix(pulse, 0.65, 1) } : null] },
          h(Glow, { color: color.glow, style: fill, width: 460, height: 170, opacity: 0.6 })),
        h(View, { style: s.planet }),
        h(Glow, { color: color.accent, style: s.planetHaze, width: 340, height: 120, opacity: 0.2 })),
      h(Rise, { style: s.brandRow },
        h(Image, { source: { uri: logo }, style: s.logo, accessibilityIgnoresInvertColors: true, accessible: false }),
        h(Text, { style: s.wordmark }, "moggcord."),
        h(Text, { style: s.brandTag }, "mobile"),
        h(View, { style: s.grow }),
        h(Badge, { label: "v" + MOGGCORD_MOBILE_VERSION, tone: color.accent, s })),
      h(View, { style: s.heroBody }, h(View, { style: s.heroCenter },
        // Behind the count, outside the views that fade in: Android draws a fading view into a layer cut to its own size,
        // which showed the glow as a box
        ios ? null : h(Glow, { color: color.glow, style: s.countGlow, width: 340, height: 196, opacity: 0.45, testID: "home-count-glow" }),
        h(Rise, { delay: 120, style: s.countRow },
          h(View, null,
            h(AText,{ style: [s.count, pop ? { transform: [{ scale: pop }] } : null], testID: "home-enabled-count", accessibilityLiveRegion: "polite",
              accessibilityLabel: ready ? t("{count} of {total} plugins running", { count, total }) : t("Loading") }, ready ? String(count) : "–")),
          h(Text, { style: s.countTotal }, "/ " + total)),
        h(Rise, { delay: 230 }, h(Text, { style: s.countLabel }, t("plugins running"))),
        h(Rise, { delay: 320, style: s.heroActions }, children))));
  }

  // Icons are looked up when a plugin is drawn, so opening the panel never searches Discord's assets for every plugin at once.
  function lookupIcon(name) {
    if (!name || typeof runtime.iconSource !== "function") return undefined;
    try { return runtime.iconSource(name) ?? undefined; } catch { return undefined; }
  }

  function PluginIcon({ plugin, size = 20, on, color, style }) {
    const source = lookupIcon(plugin.iconName) ?? lookupIcon(categoryIcons[plugin.tags[0]]);
    const tint = on ? color.onPrimary : color.muted;
    return h(View, { style }, on ? h(Fill, { from: color.primaryLight, to: color.primary }) : null,
      source != null ? h(Image, { source, accessible: false, style: { width: size, height: size, tintColor: tint, resizeMode: "contain" } })
        : h(Text, { style: { color: tint, fontSize: size * 0.62, fontWeight: "800", letterSpacing: -0.5 } }, plugin.mark || plugin.title.slice(0, 2)));
  }

  function PluginRow({ plugin, ready, restarting, color, s, onToggle, onOpen, gear }) {
    const unavailable = !plugin.available && !plugin.enabled;
    const highlight = useValue(plugin.enabled ? 1 : 0);
    const first = React.useRef(true);
    React.useEffect(() => {
      if (first.current) { first.current = false; return; }
      animate(highlight, plugin.enabled ? 1 : 0, { duration: 280 });
    }, [plugin.enabled]);
    const detail = plugin.busy ? [t("Applying…"), warning] : plugin.failed ? [t("Could not start"), error]
      : unavailable ? [t("Waiting for Discord"), color.faint] : [t(plugin.description), color.muted];
    return h(Pressable, {
      onPress: () => onOpen(plugin), onLongPress: () => onOpen(plugin), accessibilityRole: "button",
      accessibilityLabel: plugin.title, accessibilityHint: t("Shows details"), testID: "plugin-row-" + plugin.id,
      style: ({ pressed }) => [s.plugin, pressed && { backgroundColor: color.text + "08" }]
    },
    h(AView, { pointerEvents: "none", style: [fill, s.pluginOn, { opacity: highlight || (plugin.enabled ? 1 : 0) }] }),
    h(AView, { pointerEvents: "none", style: [s.pluginBar, { opacity: highlight || (plugin.enabled ? 1 : 0) }] }),
    h(PluginIcon, { plugin, on: plugin.enabled, color, style: [s.pluginIcon, plugin.enabled && s.pluginIconOn] }),
    h(View, { style: s.grow },
      h(View, { style: s.row },
        h(Text, { style: s.pluginName, numberOfLines: 1 }, plugin.title),
        plugin.hasSettings && gear != null ? h(Image, { source: gear, accessible: false,
          style: { width: 12, height: 12, marginLeft: 6, tintColor: color.faint, resizeMode: "contain" } }) : null),
      h(Text, { style: [s.pluginDescription, { color: detail[1] }], numberOfLines: 1 }, detail[0])),
    h(Toggle, { value: plugin.enabled, onChange: value => onToggle(plugin, value), busy: plugin.busy, color, s,
      disabled: !ready || unavailable || plugin.busy || restarting, label: plugin.title, testID: "plugin-" + plugin.id }));
  }

  function Screen() {
    const scrollRef = React.useRef(null);
    const settingsTarget = React.useRef("");
    const [tab, setTab] = React.useState("Home");
    const [pluginSettings, setPluginSettings] = React.useState(null);
    const [search, setSearch] = React.useState("");
    const [pluginFilter, setPluginFilter] = React.useState("all");
    const [category, setCategory] = React.useState("All");
    const [section, setSection] = React.useState("plugin");
    const [communitySearch, setCommunitySearch] = React.useState("");
    const [retry, setRetry] = React.useState(0);
    const [preferences, setPreferences] = React.useState(normalizePreferences);
    const [ready, setReady] = React.useState(false);
    const [state, setState] = React.useState(() => runtime.snapshot());
    const [notice, setNotice] = React.useState("");
    const [backup, setBackup] = React.useState("");
    const [backupOpen, setBackupOpen] = React.useState(false);
    const [safeOpen, setSafeOpen] = React.useState(false);
    const [sheet, setSheet] = React.useState(null);
    const [dockHeight, setDockHeight] = React.useState(84);
    const [dockWidth, setDockWidth] = React.useState(0);
    const [time, setTime] = React.useState(Date.now);
    const preferencesRef = React.useRef(preferences);
    const writeId = React.useRef(0);
    const order = React.useRef({ key: "", ids: [] });
    const color = palettes[preferences.palette];
    const s = React.useMemo(() => stylesFor(color, ios), [color]);
    const community = tab === "Community" && section !== "saved";
    const requestKey = community ? JSON.stringify(["community", section, communitySearch]) : "";
    const results = useResults(React, requestKey, 0, retry, async signal =>
      ({ entries: await loadLibrary(section, communitySearch, { signal }), total: 0, next: 0 }), t);
    const enter = useValue(1);
    const dockPosition = useValue(0);
    const railPosition = useValue(0);
    const restartShown = useValue(0);
    const sheetShown = useValue(0);
    const toastShown = useValue(0);
    // The plugins' header (title, search and filters) slides away while scrolling down the list, and back on the way up.
    // Once measured it lies over the list, so sliding it only moves it on the native thread: the list is never laid out again.
    const headShift = useValue(0);
    const [headHeight, setHeadHeight] = React.useState(0);
    const headShown = React.useRef(true);
    const lastListY = React.useRef(0);
    // Back in view whenever the list changes or is opened again
    React.useEffect(() => { showHead(true); }, [tab, category, pluginFilter, search]);

    const iconSource = lookupIcon;
    const plugins = React.useMemo(() => state.plugins.map(plugin => ({ ...plugin, tags: pluginTags(plugin) })), [state.plugins]);
    const byId = React.useMemo(() => new Map(plugins.map(plugin => [plugin.id, plugin])), [plugins]);
    const gear = iconSource("SettingsIcon") ?? { uri: uiIcons.settings };

    React.useEffect(() => {
      if (tab === "Settings" && state.updater?.platform === "android" && state.updater.phase === "idle")
        void runtime.checkForUpdates();
    }, [tab, state.updater?.platform, state.updater?.phase]);

    React.useEffect(() => {
      let mounted = true;
      const refresh = () => setState(runtime.snapshot());
      const unsubscribe = runtime.subscribe(refresh);
      refresh();
      store.load().then(value => {
        if (!mounted) return;
        const next = normalizePreferences({
          ...value, enabledPlugins: runtime.currentEnabled?.() ?? value.enabledPlugins
        });
        preferencesRef.current = next;
        setPreferences(next);
      }).catch(() => {
        if (mounted) setNotice(t("Could not load saved preferences."));
      }).finally(() => {
        if (mounted) setReady(true);
      });
      return () => { mounted = false; unsubscribe(); };
    }, []);

    React.useEffect(() => {
      if (state.callStarted == null || tab !== "Home" && tab !== "Plugins") return;
      setTime(Date.now());
      const timer = setInterval(() => setTime(Date.now()), 1000);
      return () => clearInterval(timer);
    }, [state.callStarted, tab]);

    React.useEffect(() => {
      if (enter) { enter.setValue(0); animate(enter, 1, { duration: 360 }); }
      if (dockWidth) animate(dockPosition, tabs.indexOf(tab) * ((dockWidth - 8) / tabs.length), { spring: true });
    }, [tab]);

    React.useEffect(() => {
      if (dockWidth && dockPosition) dockPosition.setValue(tabs.indexOf(tab) * ((dockWidth - 8) / tabs.length));
    }, [dockWidth]);

    React.useEffect(() => {
      animate(railPosition, Math.max(0, categories.findIndex(item => item[0] === category)) * railItem, { spring: true });
    }, [category]);

    const pendingRestart = !!state.pluginRestart && state.pluginRestart !== "idle";
    React.useEffect(() => { animate(restartShown, pendingRestart ? 1 : 0, { spring: pendingRestart, duration: 200 }); }, [pendingRestart]);

    React.useEffect(() => {
      if (!notice) return;
      if (toastShown) { toastShown.setValue(0); animate(toastShown, 1, { spring: true }); }
      let clear;
      const timer = setTimeout(() => {
        if (toastShown) animate(toastShown, 0, { duration: 220 });
        clear = setTimeout(() => setNotice(current => current === notice ? "" : current), 240);
      }, 3200);
      return () => { clearTimeout(timer); clearTimeout(clear); };
    }, [notice]);

    async function apply(input, message = "", updatePlugins = false) {
      if (!ready) return false;
      const current = ++writeId.current;
      const next = normalizePreferences(input);
      if (!updatePlugins) next.enabledPlugins = runtime.currentEnabled?.() ?? next.enabledPlugins;
      preferencesRef.current = next;
      setPreferences(next);
      setNotice("");
      try {
        const restored = !updatePlugins || await runtime.setEnabled(next.enabledPlugins);
        await store.save(next);
        if (current === writeId.current) setNotice(store.persistent ? message : t("Changes apply for this session."));
        return restored !== false;
      } catch {
        if (current === writeId.current) setNotice(t("Preferences could not be saved."));
        return false;
      }
    }

    function go(next, target = "") {
      setNotice("");
      settingsTarget.current = target;
      if (next === "Settings" && target === "backup" && !runtime.saveBackupFile) setBackupOpen(true);
      if (next === "Settings" && state.updater?.phase === "idle") void runtime.checkForUpdates();
      setTab(next);
      scrollRef.current?.scrollTo?.({ y: 0, animated: false });
    }

    function sectionLayout(id) {
      return event => {
        if (settingsTarget.current !== id) return;
        settingsTarget.current = "";
        scrollRef.current?.scrollTo?.({ y: Math.max(0, event.nativeEvent.layout.y - 12), animated: true });
      };
    }

    function icon(name, size = 24, tint = color.text) {
      return h(Image, { source: { uri: uiIcons[name] || uiIcons.plugins }, accessible: false,
        style: { width: size, height: size, tintColor: tint, resizeMode: "contain", flexShrink: 0 } });
    }

    function discordIcon(name, fallback, size = 20, tint = color.text) {
      const source = iconSource(name);
      return source != null ? h(Image, { source, accessible: false, style: { width: size, height: size, tintColor: tint, resizeMode: "contain" } })
        : fallback ? icon(fallback, size, tint) : null;
    }

    async function open(url) {
      try { await Linking.openURL(url); }
      catch { setNotice(t("Could not open this link.")); }
    }

    // Discord shows its own invite screen and the user decides there whether to join. Nothing here accepts an invite.
    async function openSupportServer() {
      try { await (runtime.openInvite ? runtime.openInvite(DISCORD_SERVER) : Linking.openURL(DISCORD_SERVER)); }
      catch { setNotice(t("Could not open the invite.")); return; }
      if (!preferencesRef.current.supportCardDismissed) void apply({ ...preferencesRef.current, supportCardDismissed: true });
    }

    function button(label, onPress, { selected = false, primary = false, disabled = false, filter = false, key = label,
      accessibilityLabel = label, wide = false, leading = null, testID } = {}) {
      return h(Pressable, {
        key, onPress, disabled, accessibilityRole: "button", accessibilityLabel, testID,
        accessibilityState: { selected, disabled },
        style: ({ pressed }) => [s.button, filter && s.filter, wide && s.wide, selected && s.selectedTab, primary && s.primary,
          pressed && s.pressed, disabled && s.disabled]
      }, primary ? h(Fill, { from: color.primaryLight, to: color.primary }) : null,
      leading, h(Text, { style: [s.buttonText, leading && { marginLeft: 8 }, selected && s.selectedTabText, primary && s.primaryText] }, label));
    }

    function badge(label, tone = color.accent) {
      return h(Badge, { label, tone, s });
    }

    const restarting = state.pluginRestart === "restarting";

    function restartContent() {
      const text = restarting ? t("Saving changes and restarting Discord…")
        : state.pluginRestart === "failed" ? t("Could not restart. Try again or reopen Discord.")
        : state.canRestartDiscord ? t("Apply your plugin changes.") : t("Close and reopen Discord to apply your plugin changes.");
      return [
        restarting ? h(ActivityIndicator, { key: "icon", color: hot, size: "small" }) : h(View, { key: "icon" }, icon("update", 20, hot)),
        h(View, { key: "text", style: [s.grow, { marginLeft: 12, marginRight: 8 }] },
          h(Text, { style: [s.label, { fontSize: 13.5 }] }, restarting ? t("Restarting Discord") : t("Restart Discord")),
          h(Text, { style: s.caption, numberOfLines: 2, accessibilityLiveRegion: "polite" }, text)),
        state.canRestartDiscord ? h(View, { key: "action" }, button(t("Restart"), () => {
          RN.Keyboard?.dismiss?.();
          void runtime.restartForPluginChanges();
        }, { primary: true, disabled: restarting, accessibilityLabel: t("Restart now") })) : null
      ];
    }

    function restartBar() {
      if (!pendingRestart && !restartShown) return null;
      return h(AView, {
        testID: "plugin-restart-banner", pointerEvents: pendingRestart ? "auto" : "none",
        accessibilityElementsHidden: !pendingRestart, importantForAccessibility: pendingRestart ? "auto" : "no-hide-descendants",
        style: [s.restart, { bottom: dockHeight + 6 }, restartShown ? { opacity: restartShown,
          transform: [{ translateY: mix(restartShown, 24, 0) }, { scale: mix(restartShown, 0.96, 1) }] } : null]
      }, ...restartContent());
    }

    function heading(title, description) {
      return h(View, { style: s.intro },
        h(Text, { style: s.heading, accessibilityRole: "header" }, title),
        description ? h(Text, { style: s.subtitle }, description) : null);
    }

    function sectionHead(title, action) {
      return h(View, { style: s.sectionHead }, h(Text, { style: s.sectionTitle, accessibilityRole: "header" }, title), action);
    }

    function searchBox(value, onChangeText, placeholder, testID) {
      return h(View, { style: s.search },
        discordIcon("MagnifyingGlassIcon", null, 18, color.faint),
        h(TextInput, {
          value, onChangeText, placeholder, placeholderTextColor: color.faint, accessibilityLabel: placeholder,
          autoCorrect: false, autoCapitalize: "none", returnKeyType: "search", maxLength: 100,
          style: [s.searchInput, { marginLeft: 10 }], testID
        }),
        value ? h(Pressable, { onPress: () => onChangeText(""), accessibilityRole: "button", accessibilityLabel: t("Clear search"),
          style: ({ pressed }) => [s.clear, pressed && s.pressed] }, h(Text, { style: [s.caption, { fontWeight: "600" }] }, t("Clear"))) : null);
    }

    function status(text) {
      return h(Text, { style: [s.caption, { marginVertical: 7 }] }, text);
    }

    function actionRow(name, label, description, onPress, { key = label, divider = false, trailing = "chevron", expanded, testID } = {}) {
      return h(Pressable, {
        key, onPress, accessibilityRole: "button", accessibilityState: { expanded }, testID,
        style: ({ pressed }) => [s.listRow, divider && s.divider, pressed && { backgroundColor: color.text + "08" }]
      }, h(View, { style: s.rowIcon }, icon(name, 20, color.accent)),
      h(View, { style: s.grow }, h(Text, { style: s.label }, label),
        description ? h(Text, { style: [s.caption, { marginTop: 2 }], numberOfLines: 1 }, description) : null),
      h(View, { style: { marginLeft: 10, transform: [{ rotate: expanded ? "90deg" : "0deg" }] } }, icon(trailing, 17, color.faint)));
    }

    function changePlugin(plugin, enable, warned = false) {
      // Its details say what Discord can punish, and turn it on from there
      if (enable && !plugin.enabled && plugin.risk && !warned) return openSheet(plugin);
      if (runtime.setPluginEnabled) {
        void runtime.setPluginEnabled(plugin.id, enable).then(() => apply(preferencesRef.current))
          .catch(() => setNotice(t("Could not save this plugin change.")));
        return;
      }
      const current = preferencesRef.current;
      const live = runtime.currentEnabled?.() ?? current.enabledPlugins;
      const enabledPlugins = enable ? [...live, plugin.id] : live.filter(id => id !== plugin.id);
      void apply({ ...current, enabledPlugins }, "", true);
    }

    function pluginLocked(plugin) {
      return !ready || (!plugin.available && !plugin.enabled) || plugin.busy || restarting;
    }

    function openSheet(plugin) {
      setSheet(plugin.id);
      if (sheetShown) { sheetShown.setValue(0); animate(sheetShown, 1, { spring: true }); }
    }

    function closeSheet(then) {
      const done = () => { setSheet(null); then?.(); };
      if (!sheetShown || reduceMotion) { done(); return; }
      Animated.timing(sheetShown, { toValue: 0, duration: 200, useNativeDriver: true }).start(done);
    }

    function openPluginSettings(plugin) {
      try { setPluginSettings(() => runtime.settingsComponent(plugin.id)); }
      catch { setNotice(t("Could not open this plugin's settings.")); }
    }

    function pluginStatus(plugin) {
      if (plugin.busy) return [t("Applying…"), warning];
      if (plugin.failed) return [t("Could not start"), error];
      if (plugin.active) return [t("Running"), success];
      if (state.safeMode && plugin.enabled) return [t("Paused by Safe Mode"), warning];
      if (!plugin.available) return [t("Waiting for Discord"), color.muted];
      if (plugin.enabled) return [t("Waiting to start"), warning];
      return [t("Off"), color.muted];
    }

    function pluginSheet() {
      const plugin = sheet && byId.get(sheet);
      if (!plugin || !Modal) return null;
      const [label, tone] = pluginStatus(plugin);
      const extra = plugin.active && plugin.id === "calltimer" ? (state.callStarted == null ? t("No active call") : duration(state.callStarted, time))
        : plugin.active && plugin.id === "fakedeafen" ? state.fakeStatus : "";
      return h(Modal, { visible: true, transparent: true, animationType: "none", statusBarTranslucent: true, onRequestClose: () => closeSheet() },
        h(AView, { style: [s.backdrop, sheetShown ? { opacity: sheetShown } : null] },
          h(Pressable, { style: fill, onPress: () => closeSheet(), accessibilityRole: "button", accessibilityLabel: t("Close details") })),
        h(AView, { style: [s.sheet, sheetShown ? { transform: [{ translateY: mix(sheetShown, 420, 0) }] } : null], accessibilityViewIsModal: true },
          h(View, { style: s.grab }),
          h(View, { style: s.row },
            h(PluginIcon, { plugin, size: 30, on: plugin.enabled, color, style: [s.sheetIcon, plugin.enabled && s.pluginIconOn] }),
            h(View, { style: s.grow },
              h(Text, { style: s.sheetTitle, numberOfLines: 2, accessibilityRole: "header" }, plugin.title),
              h(View, { style: [s.metaRow, { marginTop: 6 }] }, plugin.tags.map(tag =>
                h(View, { key: tag, style: s.meta }, h(Text, { style: s.metaText }, t(tag))))))),
          h(View, { style: [s.row, { marginTop: 18 }] }, badge(label, tone),
            extra ? h(Text, { style: [s.caption, { marginLeft: 10 }] }, extra) : null),
          h(Text, { style: s.sheetDescription }, plugin.description ? t(plugin.description) : t("No description yet.")),
          plugin.risk ? h(View, { style: s.risk, testID: "plugin-risk" },
            discordIcon("WarningIcon", "status", 18, warning),
            h(Text, { style: [s.caption, s.grow, { marginLeft: 10, color: color.text }] }, plugin.risk)) : null,
          button(plugin.enabled ? t("Turn off") : plugin.risk ? t("Turn on anyway") : t("Turn on"), () => changePlugin(plugin, !plugin.enabled, true), {
            primary: !plugin.enabled, wide: true, disabled: pluginLocked(plugin),
            accessibilityLabel: plugin.enabled ? t("Turn off {name}", { name: plugin.title }) : t("Turn on {name}", { name: plugin.title })
          }),
          plugin.hasSettings ? button(t("Plugin settings"), () => closeSheet(() => setTimeout(() => openPluginSettings(plugin), 60)), {
            wide: true, leading: h(Image, { source: gear, style: { width: 17, height: 17, tintColor: color.text, resizeMode: "contain" } })
          }) : null));
    }

    function showHead(shown) {
      if (headShown.current === shown) return;
      headShown.current = shown;
      if (!headShift) return;
      if (reduceMotion) headShift.setValue(shown ? 0 : 1);
      else Animated.timing(headShift, { toValue: shown ? 0 : 1, duration: 220, useNativeDriver: true }).start();
    }

    function onListScroll(event) {
      const { contentOffset, contentSize, layoutMeasurement } = event?.nativeEvent ?? {};
      const y = contentOffset?.y ?? 0;
      const delta = y - lastListY.current;
      lastListY.current = y;
      if (y <= 24) return showHead(true);
      // A list that would fit without the header keeps it, and bouncing at the end isn't scrolling back up
      const room = (contentSize?.height ?? 0) - (layoutMeasurement?.height ?? 0);
      if (y >= room - 2) return;
      if (delta > 6 && room > headHeight + 48) showHead(false);
      else if (delta < -6) showHead(true);
    }

    function pluginView() {
      const term = search.trim().toLowerCase();
      const passes = plugin => (category === "All" || plugin.tags.includes(category))
        && (pluginFilter === "all" || (pluginFilter === "on" ? plugin.enabled : pluginFilter === "off" ? !plugin.enabled : plugin.hasSettings))
        && (!term || (plugin.title + " " + plugin.description + " " + plugin.tags.join(" ")).toLowerCase().includes(term));
      const key = JSON.stringify([category, pluginFilter, term, plugins.length]);
      // The order is kept until the filters change, so switching a plugin never moves rows under the finger.
      if (order.current.key !== key) {
        order.current = { key, ids: plugins.filter(passes).sort((a, b) => Number(b.enabled) - Number(a.enabled)
          || (a.priority ?? 10000) - (b.priority ?? 10000) || a.title.localeCompare(b.title)).map(plugin => plugin.id) };
      }
      const visible = order.current.ids.map(id => byId.get(id)).filter(Boolean);
      const enabledCount = plugins.filter(plugin => plugin.enabled).length;
      const counts = { all: plugins.length, on: enabledCount, off: plugins.length - enabledCount, settings: plugins.filter(plugin => plugin.hasSettings).length };
      const row = ({ item }) => h(PluginRow, { plugin: item, ready, restarting, color, s, gear, onToggle: changePlugin, onOpen: openSheet });
      const meta = h(View, { key: "meta", style: s.listMeta },
        h(Text, { style: [s.caption, { fontWeight: "600" }] }, category === "All" ? t("All plugins") : t(category)),
        h(Text, { style: [s.caption, { color: color.faint }] }, visible.length === 1
          ? t("{count} plugin", { count: visible.length }) : t("{count} plugins", { count: visible.length })));
      const empty = h(View, { style: s.emptyList },
        h(Text, { style: [s.label, { marginBottom: 6 }] }, t("No plugins match")),
        h(Text, { style: [s.text, { textAlign: "center", marginBottom: 14 }] }, t("Try another name or category.")),
        button(t("Show all plugins"), () => { setSearch(""); setCategory("All"); setPluginFilter("all"); }));
      // Measured, the header lies over the list (and the categories start under it), so both only move when it slides
      const over = headHeight > 0;
      const headY = over && headShift ? headShift.interpolate({ inputRange: [0, 1], outputRange: [0, -headHeight] }) : null;
      const listContent = over ? [s.listContent, { paddingTop: 6 + headHeight }] : s.listContent;
      const head = h(AView, { key: "head", testID: "plugin-head", style: [s.pluginHead, over && s.pluginHeadOver,
        headY && { opacity: headShift.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }), transform: [{ translateY: headY }] }],
        onLayout: event => {
          const height = Math.round(event?.nativeEvent?.layout?.height ?? 0);
          if (height > 0 && height !== headHeight) setHeadHeight(height);
        } },
          h(View, { style: [s.between, { alignItems: "flex-end" }] },
            h(View, { style: s.grow }, heading(t("Plugins"), t("Find a plugin and make it yours."))),
            h(View, { style: [s.meter, { marginBottom: 22 }] },
              h(Text, { style: s.meterValue }, String(enabledCount), h(Text, { style: s.meterTotal }, " / " + t("{count} on", { count: plugins.length }))),
              h(View, { style: s.meterBar }, h(View, { style: [s.meterFill, { width: Math.max(3, enabledCount / Math.max(1, plugins.length) * 100) + "%" }] })))),
          searchBox(search, setSearch, t("Search {count} plugins", { count: plugins.length }), "plugin-search"),
          h(Segmented, { s, color, value: pluginFilter, onChange: setPluginFilter,
            items: [["all", t("All")], ["on", t("On")], ["off", t("Off")], ["settings", t("Settings")]].map(([id, label]) => [id, label, counts[id]]) }));
      const menu = h(View, { key: "menu", style: [s.menu, over && { borderTopWidth: 0 }] },
        h(AView, { testID: "plugin-rail", style: [s.rail, over && { marginTop: headHeight, marginBottom: -headHeight }, headY && { transform: [{ translateY: headY }] }] },
          h(ScrollView, { style: s.grow, contentContainerStyle: [s.railContent, over && { paddingBottom: 140 + headHeight }],
            showsVerticalScrollIndicator: false, accessibilityRole: "tablist" },
            h(AView, { pointerEvents: "none", style: [s.railIndicator, { transform: [{ translateY: railPosition
              || Math.max(0, categories.findIndex(item => item[0] === category)) * railItem }] }] }, h(View, { style: s.railBar })),
            categories.map(([name, iconName]) => {
              const selected = name === category;
              const active = name === "All" ? 0 : plugins.filter(plugin => plugin.enabled && plugin.tags.includes(name)).length;
              const tint = selected ? color.accent : color.faint;
              return h(Pressable, { key: name, onPress: () => setCategory(name), accessibilityRole: "tab", accessibilityLabel: t(name),
                accessibilityState: { selected }, testID: "category-" + name.toLowerCase(), style: ({ pressed }) => [s.railButton, pressed && { opacity: 0.7 }] },
              iconName ? discordIcon(iconName, "plugins", 21, tint) : icon("plugins", 21, tint),
              h(Text, { style: [s.railText, selected && { color: color.text }], numberOfLines: 1 },
                name === "Customisation" ? t("Custom") : name === "Notifications" ? t("Alerts") : t(name)),
              active ? h(View, { style: s.railBadge }, h(Text, { style: s.railBadgeText }, String(active))) : null);
            }))),
          FlatList ? h(FlatList, { style: s.list, contentContainerStyle: listContent, data: visible, renderItem: row,
            keyExtractor: item => item.id, extraData: state, initialNumToRender: 12, maxToRenderPerBatch: 12, windowSize: 9,
            keyboardShouldPersistTaps: "handled", keyboardDismissMode: "on-drag", ListHeaderComponent: visible.length ? meta : null,
            ListEmptyComponent: empty, showsVerticalScrollIndicator: false, onScroll: onListScroll, scrollEventThrottle: 16, testID: "plugin-list" })
            : h(ScrollView, { style: s.list, contentContainerStyle: listContent, keyboardShouldPersistTaps: "handled",
              onScroll: onListScroll, scrollEventThrottle: 16, testID: "plugin-list" },
              visible.length ? [meta, ...visible.slice(0, 60).map(item => h(React.Fragment, { key: item.id }, row({ item })))] : empty));
      // Drawn after the list once it lies over it
      return h(View, { style: [s.grow, { overflow: "hidden" }] }, over ? [menu, head] : [head, menu]);
    }

    function communityView() {
      const entries = section === "saved" ? preferences.saved : results.entries;
      const bookmark = iconSource("BookmarkIcon");
      return h(React.Fragment, null,
        heading(t("Community"), t("Browse uploads and save your favorites on this device.")),
        h(Segmented, { s, color, value: section, onChange: id => { setCommunitySearch(""); setSection(id); },
          items: [["plugin", t("Plugins")], ["theme", t("Themes")], ["saved", t("Saved")]].map(([id, label]) => [id, label, id === "saved" && preferences.saved.length ? preferences.saved.length : null]) }),
        section === "theme" && runtime.openThemeLibrary ? h(View, { style: s.libraryCard },
          h(Glow, { color: color.accent, opacity: 0.25, style: { position: "absolute", top: -90, right: -90, width: 240, height: 240 } }),
          h(Text, { style: [s.label, { fontWeight: "700" }] }, t("Mobile themes")),
          h(Text, { style: [s.text, { marginTop: 4, marginBottom: 14 }] }, t("Download colors for Discord on Android and iOS. Restart Discord to apply a theme.")),
          button(t("Open Theme Library"), () => void runtime.openThemeLibrary().catch(() => setNotice(t("Could not open Theme Library."))),
            { primary: true, wide: true, disabled: restarting })) : null,
        community ? h(View, { style: { marginTop: 14 } }, searchBox(communitySearch, setCommunitySearch, t("Search uploads"), "community-search")) : null,
        h(View, { style: { height: 14 } }),
        results.loading ? h(ActivityIndicator, { color: color.accent, accessibilityLabel: t("Loading uploads"), style: { marginVertical: 16 } }) : null,
        results.error ? h(View, { style: [s.panel, s.padded] }, status(results.error), button(t("Try again"), () => setRetry(value => value + 1))) : null,
        entries.map(entry => {
          const saved = preferences.saved.some(item => item.id === entry.id);
          const bundledId = bundledPluginId(entry);
          const plugin = bundledId && byId.get(bundledId);
          const canEnable = plugin && plugin.available && !plugin.enabled;
          return h(View, { key: entry.id, style: s.upload },
            h(View, { style: [s.row, { alignItems: "flex-start" }] },
              h(View, { style: s.grow },
                h(Text, { style: s.uploadName }, entry.name),
                h(View, { style: s.metaRow }, [entry.kind === "theme" ? t("Theme") : t("Plugin"), entry.version && "v" + entry.version,
                  entry.author && t("by {author}", { author: entry.author })].filter(Boolean).map(text => h(View, { key: text, style: s.meta }, h(Text, { style: s.metaText }, text))))),
              h(Pressable, {
                onPress: () => void apply(toggleSaved(preferencesRef.current, entry)), disabled: !ready || restarting,
                accessibilityRole: "button", accessibilityLabel: saved ? t("Remove {name}", { name: entry.name }) : t("Save {name}", { name: entry.name }), accessibilityState: { selected: saved },
                style: ({ pressed }) => [s.save, saved && { borderColor: color.primaryLight }, pressed && s.pressed]
              }, saved ? h(Fill, { from: color.primaryLight, to: color.primary }) : null,
              bookmark != null ? h(Image, { source: bookmark, style: { width: 15, height: 15, marginRight: 6, resizeMode: "contain",
                tintColor: saved ? color.onPrimary : color.muted } }) : null,
              h(Text, { style: [s.buttonText, { fontSize: 12.5 }, saved && { color: color.onPrimary }] }, saved ? t("Saved") : t("Save")))),
            entry.description ? h(Text, { style: [s.text, { marginTop: 10 }], numberOfLines: 4 }, entry.description) : null,
            h(View, { style: [s.filters, { marginTop: 12, marginBottom: -8 }] },
              plugin ? button(canEnable ? t("Enable mobile plugin") : t("View mobile plugin"), () => {
                setSearch(plugin.title);
                setCategory("All");
                setPluginFilter("all");
                go("Plugins");
                if (canEnable) changePlugin(plugin, true);
              }, { primary: true, filter: true, disabled: !ready || plugin.busy }) : null,
              button(t("View upload"), () => void open(libraryUrl(entry.kind, entry.name)), { filter: true,
                leading: icon("external", 15, color.muted) })));
        }),
        !entries.length && !results.loading && !results.error
          ? status(section === "saved" ? t("Your saved uploads will appear here. Tap Save on any upload to keep it.") : t("No uploads found.")) : null);
    }

    // Safe Mode leaves out every plugin and theme but keeps the choices, so leaving it brings them all back
    async function changeSafeMode(to) {
      setNotice(t("Restarting Discord…"));
      try { await runtime.setSafeMode(to); }
      catch { setNotice(t("Could not change Safe Mode.")); }
    }

    function safeModeCard() {
      if (!state.safeMode || !runtime.setSafeMode) return null;
      return h(View, { style: [s.updateCard, { borderColor: warning + "66" }], testID: "safe-mode-card" },
        h(View, { style: s.row }, discordIcon("ShieldIcon", "status", 22, warning),
          h(Text, { style: [s.cardTitle, s.grow, { marginLeft: 10 }], accessibilityRole: "header" }, t("Safe Mode is on"))),
        h(Text, { style: [s.text, { marginTop: 10 }] }, t("Your plugins and themes are paused. What you turned on is kept and comes back when you leave Safe Mode.")),
        h(View, { style: [s.filters, { marginTop: 14, marginBottom: -8 }] },
          button(t("Leave Safe Mode"), () => void changeSafeMode(false), { primary: true, filter: true, disabled: restarting, testID: "safe-mode-off" })));
    }

    function settingsView() {
      const update = state.updater;
      const updating = update && ["checking", "downloading", "restarting"].includes(update.phase);
      const updateTone = update?.phase === "error" ? error : update?.phase === "available" || update?.phase === "pending" ? color.accent
        : update?.supported ? success : color.muted;
      const updatePill = update?.phase === "available" ? t("Version {version} available", { version: update.availableVersion })
        : update?.phase === "pending" ? t("Restart to finish") : t("v{version} installed", { version: update?.version });
      const check = iconSource("CheckmarkLargeIcon");
      return h(React.Fragment, null,
        heading(t("Settings"), t("Personalize Moggcord and back up your preferences.")),
        safeModeCard(),
        update ? h(View, { style: s.updateCard, onLayout: sectionLayout("updates"), testID: "settings-updates" },
          h(Glow, { color: color.accent, opacity: 0.22, style: { position: "absolute", top: -120, right: -110, width: 300, height: 300 } }),
          h(View, { style: s.row },
            h(View, { style: s.updateLogo }, h(Image, { source: { uri: logo }, style: { width: 38, height: 38, resizeMode: "contain" }, accessible: false })),
            h(View, { style: s.grow },
              h(Text, { style: s.cardTitle }, t("Moggcord updates")),
              h(View, { style: { marginTop: 6 } }, badge(updatePill, updateTone)))),
          h(Text, { style: [s.text, { marginTop: 14 }], accessibilityLiveRegion: "polite" }, update.message),
          update.recoveryNotice ? h(Text, { style: [s.caption, { marginTop: 8 }] }, update.recoveryNotice) : null,
          h(View, { style: [s.filters, { marginTop: 16, marginBottom: -8, alignItems: "center" }] },
            updating ? h(ActivityIndicator, { color: color.accent, style: { marginRight: 12, marginBottom: 8 } }) : null,
            update.supported ? update.phase === "available" ? null : button(t("Check for updates"), () => void runtime.checkForUpdates(), {
              filter: true, disabled: updating || update.phase === "pending", leading: icon("update", 17, color.text)
            }) : button(t("Downloads"), () => void open(origin + "/#download"), { filter: true, leading: icon("external", 15, color.muted) }),
            update.phase === "available" ? button(t("Update and restart"), () => void runtime.installUpdate(), { primary: true, filter: true }) : null,
            update.phase === "pending" ? button(t("Restart now"), () => void runtime.restartApp(), { primary: true, filter: true }) : null)) : null,
        h(View, { onLayout: sectionLayout("appearance"), testID: "settings-appearance" },
          sectionHead(t("Appearance"), h(Text, { style: s.hint }, t("Colors for this panel"))),
          h(View, { style: s.palettes, accessibilityRole: "radiogroup" }, Object.entries(palettes).map(([id, palette], index) => {
            const selected = preferences.palette === id;
            return h(Pressable, {
              key: id, disabled: !ready,
              onPress: () => void apply({ ...preferencesRef.current, palette: id }, t("{name} selected.", { name: palette.name })),
              accessibilityRole: "radio", accessibilityLabel: palette.name, accessibilityState: { checked: selected, selected, disabled: !ready },
              style: ({ pressed }) => [s.palette, index > 0 && { marginLeft: 10 }, selected && s.paletteSelected, pressed && s.pressed]
            }, h(View, { style: [s.palettePreview, { backgroundColor: palette.background }] },
              h(View, { style: [s.paletteArc, { borderColor: palette.accent, backgroundColor: palette.panel }] }),
              h(View, { style: s.paletteToggle }, h(Fill, { from: palette.primaryLight, to: palette.primary }),
                h(View, { style: [s.paletteThumb, { backgroundColor: palette.background }] })),
              h(View, { style: s.paletteLine }), h(View, { style: s.paletteLineShort })),
            h(View, { style: s.paletteName },
              h(Text, { style: [s.label, { fontSize: 13 }] }, palette.name),
              selected ? check != null ? h(Image, { source: check, style: { width: 15, height: 15, tintColor: color.accent, resizeMode: "contain" } })
                : h(View, { style: [s.badgeDot, { backgroundColor: color.accent, marginRight: 0 }] }) : null));
          }))),
        h(View, { style: { height: 20 } }),
        // Like Moggcord PC: a line about each, then its buttons. A config is only posted after the user has seen the post
        // and confirms it, and imports and restores show what changes first
        runtime.shareConfig ? h(View, { onLayout: sectionLayout("share"), testID: "settings-share" },
          sectionHead(t("Share & import"), null),
          h(View, { style: [s.panel, { marginBottom: 20 }] },
            h(View, { style: s.padded },
              h(Text, { style: [s.caption, { marginBottom: 12 }] }, t("Show others your setup in #configs on the Moggcord server, or pick one up there.")),
              h(View, { style: [s.filters, { marginBottom: -8 }] },
                button(t("Share my config"), () => runtime.shareConfig(), { primary: true, filter: true, testID: "share-config" }),
                button(t("Browse configs"), () => runtime.browseConfigs(), { filter: true, testID: "browse-configs" }))),
            actionRow("import", t("Import a config"), t("From copied text or a file"), () => runtime.importConfig(), { divider: true, testID: "import-config" }),
            actionRow("copy", t("Copy or save my config"), t("To send it to a friend or keep it"), () => runtime.keepConfig(), { divider: true, testID: "keep-config" }),
            actionRow("community", t("Share my Custom Profile"), t("In #profiles, without email and phone"), () => runtime.shareProfile(), { divider: true, testID: "share-profile" }))) : null,
        // A backup is one .json file with everything. Text is one tap away, for when files aren't an option
        runtime.saveBackupFile ? h(View, { onLayout: sectionLayout("backup"), testID: "settings-backup" },
          sectionHead(t("Backup & Restore"), null),
          h(View, { style: [s.panel, s.padded, { marginBottom: 20 }] },
            h(Text, { style: [s.caption, { marginBottom: 12 }] },
              t("Import and export your Moggcord settings as a JSON file. This allows you to easily transfer your settings to another device, or recover them after reinstalling Moggcord or Discord.")),
            h(View, { style: [s.filters, { marginBottom: -8 }] },
              button(t("Export Settings"), () => runtime.saveBackupFile(), { primary: true, filter: true, testID: "backup-save" }),
              button(t("Import Settings"), () => runtime.restoreBackupFile(), { filter: true, testID: "backup-open" }),
              runtime.restoreEarlierSettings ? button(t("Earlier settings"), () => runtime.restoreEarlierSettings(), { filter: true, testID: "backup-earlier" }) : null),
            h(Pressable, { onPress: () => setBackupOpen(value => !value), accessibilityRole: "button", accessibilityState: { expanded: backupOpen },
              hitSlop: 8, testID: "backup-text", style: { alignSelf: "flex-start", marginTop: 14 } },
              h(Text, { style: s.link }, backupOpen ? t("Hide text options") : t("Use text instead"))),
            backupOpen ? h(View, { style: [s.filters, { marginTop: 12, marginBottom: -8 }] },
              button(t("Copy backup as text"), () => runtime.copyBackupText(), { filter: true, testID: "backup-copy" }),
              button(t("Restore copied backup"), () => runtime.restoreBackupText(), { filter: true, testID: "backup-paste" })) : null)) : null,
        h(View, { style: s.panel, onLayout: runtime.saveBackupFile ? undefined : sectionLayout("backup"), testID: runtime.saveBackupFile ? "settings-help" : "settings-backup" },
          runtime.saveBackupFile ? null : actionRow("backup", t("Backup & Restore"), t("Color, saved items and plugin switches."), () => setBackupOpen(value => !value), {
            expanded: backupOpen
          }),
          !runtime.saveBackupFile && backupOpen ? h(View, { style: [s.padded, s.divider] },
            h(TextInput, {
              style: [s.input, { minHeight: 118, textAlignVertical: "top", fontSize: 12.5 }], value: backup, onChangeText: setBackup,
              multiline: true, maxLength: 65536, autoCapitalize: "none", autoCorrect: false, placeholder: t("Paste your mobile backup"),
              placeholderTextColor: color.faint, accessibilityLabel: t("Moggcord Mobile backup JSON")
            }),
            h(View, { style: [s.filters, { marginBottom: -8 }] },
              button(t("Show backup"), () => setBackup(JSON.stringify(preferencesRef.current, null, 2)), { filter: true, disabled: !ready }),
              button(t("Restore"), () => {
                try { void apply(readBackup(backup), t("Mobile settings restored."), true); }
                catch { setNotice(t("Choose valid Moggcord Mobile backup JSON.")); }
              }, { primary: true, filter: true, disabled: !ready || !backup.trim() }))) : null,
          runtime.setSafeMode && !state.safeMode ? actionRow("plugins", t("Safe Mode"), t("Start Discord without plugins and themes"), () => setSafeOpen(value => !value), {
            expanded: safeOpen, divider: !runtime.saveBackupFile, testID: "settings-safe-mode"
          }) : null,
          runtime.setSafeMode && !state.safeMode && safeOpen ? h(View, { style: [s.padded, s.divider] },
            h(Text, { style: [s.caption, { marginBottom: 12 }] }, t("Use it to find out whether a plugin or theme causes a problem. Discord restarts, and you can leave Safe Mode here at any time.")),
            h(View, { style: [s.filters, { marginBottom: -8 }] },
              button(t("Turn on Safe Mode"), () => void changeSafeMode(true), { filter: true, disabled: restarting, testID: "safe-mode-on" }))) : null,
          actionRow("status", t("Service status"), t("Moggcord services"), () => void open(origin + "/status"), { trailing: "external", divider: !runtime.saveBackupFile || (!!runtime.setSafeMode && !state.safeMode) }),
          actionRow("community", t("Support server"), t("Help, update news and bug reports"), () => void openSupportServer(), {
            divider: true, testID: "settings-support"
          })),
        h(Text, { style: s.about }, "Moggcord Mobile " + MOGGCORD_MOBILE_VERSION + "\n" + t("An independent project. Not affiliated with Discord.")));
    }

    function homeView() {
      const enabled = plugins.filter(plugin => plugin.enabled)
        .sort((a, b) => (a.priority ?? 10000) - (b.priority ?? 10000) || a.title.localeCompare(b.title));
      const update = state.updater;
      const updateLabel = update?.phase === "available" ? t("Update available")
        : update?.phase === "pending" ? t("Update ready") : t("Check for updates");

      // Offered until the user acts on it. Settings keeps a link to the server after that.
      function supportCard() {
        if (!ready || preferences.supportCardDismissed) return null;
        return h(Rise, { delay: 80 }, h(View, { style: s.supportCard, testID: "home-support" },
          h(Glow, { color: color.accent, opacity: 0.28, style: { position: "absolute", top: -120, right: -110, width: 300, height: 300 } }),
          h(View, { style: s.row },
            h(View, { style: s.supportIcon }, h(Fill, { from: color.primaryLight, to: color.primary, radius: 15 }),
              discordIcon("ClydeIcon", "community", 24, color.onPrimary)),
            h(View, { style: s.grow },
              h(Text, { style: s.cardTitle, accessibilityRole: "header" }, t("Join the Moggcord server")),
              h(Text, { style: [s.caption, { marginTop: 2 }] }, DISCORD_SERVER.replace(/^https:\/\//, "")))),
          h(View, { style: [s.metaRow, { marginTop: 14 }] }, [t("Help"), t("Update news"), t("Bug reports")].map(text =>
            h(View, { key: text, style: s.meta }, h(Text, { style: s.metaText }, text)))),
          h(View, { style: [s.filters, { marginTop: 12, marginBottom: -8 }] },
            button(t("Join server"), () => void openSupportServer(), { primary: true, filter: true, accessibilityLabel: t("Join the Moggcord server") }),
            button(t("Not now"), () => void apply({ ...preferencesRef.current, supportCardDismissed: true }, t("You can join later from Settings.")),
              { filter: true })),
          h(Text, { style: [s.hint, { marginTop: 10 }] }, t("Opens Discord's invite screen. You decide there whether to join."))));
      }

      return h(React.Fragment, null,
        h(Hero, { count: enabled.length, total: plugins.length, ready, color, s },
          button(t("Open plugins"), () => go("Plugins"), { primary: true, filter: true, accessibilityLabel: t("Browse plugins") }),
          button(updateLabel, () => {
            go("Settings", "updates");
            if (update?.supported && update.phase !== "idle") void runtime.checkForUpdates();
          }, { filter: true, selected: update?.phase === "available" || update?.phase === "pending" })),
        state.safeMode ? h(View, { style: { marginTop: 4 } }, safeModeCard()) : null,
        state.callStarted == null ? null : h(View, { style: [s.panel, { marginTop: 4 }] },
          actionRow("clock", "Call Timer", t("Current call · {duration}", { duration: duration(state.callStarted, time) }), () => go("Plugins"))),
        supportCard());
    }

    const tabLabels = { Home: t("Home"), Plugins: t("Plugins"), Community: t("Community"), Settings: t("Settings") };
    const content = tab === "Plugins" ? pluginView() : tab === "Community" ? communityView()
      : tab === "Settings" ? settingsView() : homeView();
    const motion = enter ? { opacity: enter, transform: [{ translateY: mix(enter, 10, 0) }] } : null;
    return h(View, { style: s.page },
      tab === "Plugins" ? h(AView, { style: [s.grow, motion] }, content)
        : h(ScrollView, { ref: scrollRef, style: s.page, contentContainerStyle: tab === "Home" ? [s.content, { flexGrow: 1 }] : s.content,
          keyboardShouldPersistTaps: "handled", keyboardDismissMode: "on-drag", showsVerticalScrollIndicator: false },
        h(AView, { style: tab === "Home" ? [{ flexGrow: 1 }, motion] : motion, testID: tab === "Home" ? "home-fill" : undefined }, content)),
      restartBar(),
      notice ? h(AView, { pointerEvents: "none", style: [s.toast, toastShown ? { opacity: toastShown,
        transform: [{ translateY: mix(toastShown, -12, 0) }] } : null] },
      h(Text, { style: s.toastText, accessibilityLiveRegion: "polite" }, notice)) : null,
      h(RN.SafeAreaView || View, { style: s.dockSafe, onLayout: event => setDockHeight(event.nativeEvent.layout.height) },
        h(View, { style: s.dock, accessibilityRole: "tablist", onLayout: event => setDockWidth(event.nativeEvent.layout.width - 2) },
          dockWidth ? h(AView, { pointerEvents: "none", style: [s.dockIndicator, { width: (dockWidth - 8) / tabs.length,
            transform: [{ translateX: dockPosition || tabs.indexOf(tab) * ((dockWidth - 8) / tabs.length) }] }] }) : null,
          tabs.map(name => h(Pressable, {
            key: name, onPress: () => go(name), accessibilityRole: "tab", accessibilityLabel: tabLabels[name], accessibilityState: { selected: name === tab },
            testID: "nav-" + name.toLowerCase(), style: ({ pressed }) => [s.tab, pressed && { opacity: 0.7 }]
          }, icon(name.toLowerCase(), 23, name === tab ? color.accent : color.faint),
          h(Text, { numberOfLines: 1, style: [s.tabText, name === tab && { color: color.text }] }, tabLabels[name]))))),
      pluginSheet(),
      pluginSettings && Modal ? h(Modal, {
        visible: true, animationType: "slide", presentationStyle: "pageSheet", onRequestClose: () => setPluginSettings(null)
      }, h(View, { style: s.page },
        h(View, { style: [s.between, s.padded] }, h(Text, { style: s.cardTitle }, t("Plugin settings")),
          button(t("Done"), () => setPluginSettings(null), { primary: true })),
        pendingRestart ? h(View, { style: s.restartInline }, ...restartContent()) : null,
        h(View, { style: s.grow, pointerEvents: restarting ? "none" : "auto" }, h(pluginSettings)))) : null);
  }

  class ScreenBoundary extends React.Component {
    state = { failed: false };

    static getDerivedStateFromError() {
      return { failed: true };
    }

    render() {
      return this.state.failed
        ? h(View, { style: { flex: 1, padding: 18, backgroundColor: palettes.midnight.background } },
          h(Text, { accessibilityRole: "alert", style: { color: palettes.midnight.text } }, t("Moggcord settings could not open in this Discord build.")))
        : h(Screen);
    }
  }
  return ScreenBoundary;
}
