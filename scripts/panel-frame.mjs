// Renders the real Moggcord Mobile panel (shared/screen.js) through the test host into HTML, for the release pictures on
// Discord and the preview in pull requests. It approximates React Native layout with CSS: close, not exact.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const root = fileURLToPath(new URL("../", import.meta.url));
const read = file => readFileSync(path.join(root, file), "utf8");
// tests/screen-host.mjs, loaded with the first panel
let host;

/** Every bundled plugin, as the runtime describes them */
const descriptions = JSON.parse(read("runtime/src/plugins/descriptions.json"));
export const plugins = read("runtime/src/plugins/manifest.ts").split("\n").flatMap(line => {
    const id = line.match(/id: "([^"]+)"/)?.[1];
    const title = line.match(/name: "([^"]+)"/)?.[1];
    if (!id || !title || !line.trim().startsWith("{")) return [];
    const tags = [...(line.match(/tags: \[([^\]]*)\]/)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map(match => match[1]);
    return [{ id, title, tags: tags.length ? tags : ["Utility"], description: descriptions[id] ?? "", hasSettings: /hasSettings: true/.test(line),
        priority: Number(line.match(/popular: (\d+)/)?.[1] ?? 10000), iconName: line.match(/icon: "([^"]+)"/)?.[1],
        mark: (title.replace(/[^A-Z]/g, "").slice(0, 2) || title.slice(0, 2)).toUpperCase() }];
});
const popular = new Set(["MessageLogger", "CallTimer", "FakeDeafen", "CustomProfile", "SmoothType", "ViewIcons", "PlatformIndicators",
    "SilentTyping", "RelationshipNotifier", "ClearURLs", "BetterSessions", "PinDMs", "Translate", "NoTrack", "NoCamera", "ThemeLibrary"]);

// Line icons from the design file stand in for Discord's own icons
const design = read("design/moggcord-mobile-redesign.html");
const iconPaths = {};
for (const match of design.matchAll(/^\s{4}(\w+): '(<[^']+)'/gm)) iconPaths[match[1]] ??= match[2];
const ui = JSON.parse(read("shared/assets/ui/source.json")).icons;
const svgUrl = paths => "data:image/svg+xml," + encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.9' stroke-linecap='round' stroke-linejoin='round'>${paths}</svg>`);
const pngUrl = file => "data:image/png;base64," + readFileSync(path.join(root, file)).toString("base64");
const images = { "ui:ramp": pngUrl("shared/assets/ui/ramp.png"), "ui:glow": pngUrl("shared/assets/ui/glow.png") };
const logo = pathToFileURL(path.join(root, "docs/assets/moggcord-logo.png")).href;
function sourceUrl(source) {
    const uri = typeof source === "object" ? source?.uri : source;
    if (!uri) return "";
    if (images[uri]) return images[uri];
    if (uri.startsWith("data:image/png;base64,logo")) return logo;
    if (uri.startsWith("ui:")) return svgUrl(ui[uri.slice(3)] ?? ui.plugins);
    if (uri === "icon:SettingsIcon") return svgUrl(ui.settings);
    if (uri.startsWith("icon:")) return svgUrl(iconPaths[uri.slice(5)] ?? ui.plugins);
    return uri;
}

const unitless = new Set(["opacity", "flex", "flexGrow", "flexShrink", "zIndex", "fontWeight", "aspectRatio"]);
const skip = new Set(["tintColor", "resizeMode", "shadowColor", "shadowOpacity", "shadowRadius", "shadowOffset", "elevation",
    "textShadowColor", "textShadowRadius", "textShadowOffset", "fontVariant", "transform", "flex", "textAlignVertical"]);
const kebab = key => key.replace(/[A-Z]/g, char => "-" + char.toLowerCase());
const px = value => typeof value === "number" ? value + "px" : value;
const flatten = style => Array.isArray(style) ? Object.assign({}, ...style.map(flatten)) : style && typeof style === "object" ? style : {};
export const escape = value => String(value).replace(/[&<>"]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]);
function rgba(hex, alpha) {
    const value = hex.replace("#", "");
    const [r, g, b] = [0, 2, 4].map(index => parseInt(value.slice(index, index + 2), 16));
    const base = value.length === 8 ? parseInt(value.slice(6, 8), 16) / 255 : 1;
    return `rgba(${r},${g},${b},${(base * alpha).toFixed(3)})`;
}

function css(style) {
    const flat = flatten(style);
    let text = "";
    for (const [key, raw] of Object.entries(flat)) {
        if (skip.has(key)) continue;
        const value = host.animatedNumber(raw);
        if (value == null) continue;
        if (key === "marginHorizontal" || key === "paddingHorizontal") {
            const side = key.startsWith("margin") ? "margin" : "padding";
            text += `${side}-left:${px(value)};${side}-right:${px(value)};`;
        } else if (key === "marginVertical" || key === "paddingVertical") {
            const side = key.startsWith("margin") ? "margin" : "padding";
            text += `${side}-top:${px(value)};${side}-bottom:${px(value)};`;
        } else text += `${kebab(key)}:${typeof value === "number" && !unitless.has(key) ? value + "px" : value};`;
    }
    if (flat.flex != null) text += flat.flex > 0 ? `flex:${flat.flex} ${flat.flex} 0%;` : "flex:0 0 auto;";
    if (flat.fontVariant) text += "font-variant-numeric:tabular-nums;";
    if (flat.transform) text += "transform:" + flat.transform.map(item => {
        const [name, raw] = Object.entries(item)[0];
        const value = host.animatedNumber(raw);
        return name.startsWith("translate") ? `${name}(${value}px)` : `${name}(${value})`;
    }).join(" ") + ";";
    if (flat.shadowColor && flat.shadowOpacity) {
        const offset = flat.shadowOffset ?? { width: 0, height: 0 };
        text += `box-shadow:${offset.width}px ${offset.height}px ${flat.shadowRadius ?? 0}px ${rgba(flat.shadowColor, flat.shadowOpacity)};`;
    }
    if (flat.textShadowColor) text += `text-shadow:0 0 ${flat.textShadowRadius ?? 0}px ${rgba(flat.textShadowColor, 1)};`;
    return { text, flat };
}

function html(node, inText = false) {
    if (typeof node === "string") return escape(node);
    const { type, props, children } = node;
    const { text: style, flat } = css(typeof props.style === "function" ? props.style({ pressed: false }) : props.style);
    const inner = (nodes, text = false) => nodes.map(child => html(child, text)).join("");
    switch (type) {
        case "Text": case "Animated.Text": {
            const lines = props.numberOfLines;
            const clamp = lines === 1 ? "white-space:nowrap;overflow:hidden;text-overflow:" + (props.ellipsizeMode === "clip" ? "clip" : "ellipsis") + ";"
                : lines ? `display:-webkit-box;-webkit-line-clamp:${lines};-webkit-box-orient:vertical;overflow:hidden;` : "";
            return inText ? `<span style="${style}">${inner(children, true)}</span>` : `<div class="t" style="${style}${clamp}">${inner(children, true)}</div>`;
        }
        case "Image": {
            const url = sourceUrl(props.source);
            const fit = (props.resizeMode ?? flat.resizeMode) === "stretch" ? "100% 100%" : "contain";
            return flat.tintColor
                ? `<div style="${style}-webkit-mask:url(&quot;${url}&quot;) center/${fit} no-repeat;mask:url(&quot;${url}&quot;) center/${fit} no-repeat;background:${flat.tintColor};"></div>`
                : `<img src="${url}" style="${style}object-fit:contain;" alt="">`;
        }
        case "ScrollView": {
            const content = css(props.contentContainerStyle).text;
            return `<div class="scroll" style="overflow:hidden;${style}"><div style="${props.horizontal ? "flex-direction:row;" : ""}${content}">${inner(children)}</div></div>`;
        }
        case "TextInput":
            return `<div style="${style}justify-content:center;color:${props.value ? "inherit" : "#666f87"}">${escape(props.value || props.placeholder || "")}</div>`;
        case "ActivityIndicator":
            return `<div style="width:18px;height:18px;border-radius:50%;border:2px solid ${props.color};border-right-color:transparent;${style}"></div>`;
        case "Modal":
            return props.visible === false ? "" : `<div style="position:absolute;top:0;left:0;right:0;bottom:0;z-index:50">${inner(children)}</div>`;
        default:
            return `<div${props.testID ? ` data-id="${escape(props.testID)}"` : ""} style="${style}">${inner(children)}</div>`;
    }
}

/**
 * A screen of the panel at the given version. The plugins named in `first` lead the plugin list and are on; `prepare`
 * gets the mounted panel to open what the picture should show. The panel hides what its runtime can't do, so `can` names
 * what it should be able to do besides.
 */
export async function renderPanel({ version, first = [], prepare, can = [] } = {}) {
    // The test host reads the panel's sources relative to the repository
    process.chdir(root);
    host ??= await import("../tests/screen-host.mjs");
    const shown = plugins.map(plugin => first.includes(plugin.title) ? { ...plugin, priority: first.indexOf(plugin.title) - first.length } : plugin);
    const enabled = shown.filter(plugin => popular.has(plugin.title) || first.includes(plugin.title)).map(plugin => plugin.id);
    const runtime = Object.assign(host.createRuntime(shown, enabled), Object.fromEntries(can.map(name => [name, () => {}])));
    const app = await host.mountScreen(runtime, { version });
    await app.layout(node => node.type === "View" && node.props?.accessibilityRole === "tablist" && node.props.onLayout, 360, 68);
    await prepare?.(app, host.byTestID);
    return `<div class="bar">‹&nbsp; Moggcord Mobile</div><div class="root">${app.tree.map(node => html(node)).join("")}</div>`;
}

/** Opens the plugin list, and a plugin in it when given its ID */
export const openPlugins = id => async (app, byTestID) => {
    await app.press(byTestID("nav-plugins"));
    if (id) await app.press(byTestID("plugin-row-" + id));
};

/** Moggcord's own font, so the pictures look the same on every machine, and the layout of a panel inside a phone */
export const panelStyles = `
@font-face{font-family:Geist;font-weight:100 900;src:url(data:font/woff2;base64,${readFileSync(path.join(root, "design/fonts/GeistVariable.woff2")).toString("base64")}) format("woff2")}
.phone{position:relative;overflow:hidden;display:flex;flex-direction:column;background:#000;font-family:Geist,"Segoe UI",system-ui,sans-serif}
.bar{height:54px;flex:none;display:flex;align-items:center;padding:0 18px;color:#fff;font-weight:700;font-size:18px;border-bottom:1px solid #ffffff10}
.root{flex:1;min-height:0;display:flex;flex-direction:column;position:relative}
.root div{display:flex;flex-direction:column;position:relative;box-sizing:border-box;flex-shrink:0;min-width:0;min-height:0;border:0 solid transparent}
.root div.t{display:block}
.root img{display:block;flex-shrink:0}`;
