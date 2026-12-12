// Renders the real Moggcord Mobile panel (shared/screen.js) through the test host into an HTML page that CI
// screenshots for the Discord development updates. It approximates React Native layout with CSS: close, not exact.
// When the push changed themes (or with --themes), the last frame shows Discord with the bundled themes instead.
//   node scripts/render-panel-preview.mjs dist/panel-preview.html [--themes]
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { galleryStyles, themePaths, themesFrame } from "./theme-gallery.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = path.resolve(process.argv[2] ?? "dist/panel-preview.html");
process.chdir(root);
const { animatedNumber, byTestID, createRuntime, mountScreen } = await import(pathToFileURL(path.join(root, "tests/screen-host.mjs")).href);
const read = file => readFileSync(path.join(root, file), "utf8");

// Every bundled plugin, as the runtime describes them
const descriptions = JSON.parse(read("runtime/src/plugins/descriptions.json"));
const plugins = read("runtime/src/plugins/manifest.ts").split("\n").flatMap(line => {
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
const enabled = plugins.filter(plugin => popular.has(plugin.title)).map(plugin => plugin.id);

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
const escape = value => String(value).replace(/[&<>"]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]);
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
        const value = animatedNumber(raw);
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
        const value = animatedNumber(raw);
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
            return `<div style="overflow:hidden;${style}"><div style="${props.horizontal ? "flex-direction:row;" : ""}${content}">${inner(children)}</div></div>`;
        }
        case "TextInput":
            return `<div style="${style}justify-content:center;color:${props.value ? "inherit" : "#666f87"}">${escape(props.value || props.placeholder || "")}</div>`;
        case "ActivityIndicator":
            return `<div style="width:18px;height:18px;border-radius:50%;border:2px solid ${props.color};border-right-color:transparent;${style}"></div>`;
        case "Modal":
            return props.visible === false ? "" : `<div style="position:absolute;top:0;left:0;right:0;bottom:0;z-index:50">${inner(children)}</div>`;
        default:
            return `<div style="${style}">${inner(children)}</div>`;
    }
}

const version = JSON.parse(read("package.json")).version;

async function frame(title, prepare) {
    const app = await mountScreen(createRuntime(plugins, enabled), { version });
    await app.layout(node => node.type === "View" && node.props?.accessibilityRole === "tablist" && node.props.onLayout, 360, 68);
    await prepare?.(app);
    return `<figure><figcaption>${escape(title)}</figcaption><div class="phone"><div class="bar">‹&nbsp; Moggcord Mobile</div>`
        + `<div class="root">${app.tree.map(node => html(node)).join("")}</div></div></figure>`;
}

const revision = /^(?!0{40}$)[a-f0-9]{40}$/;

/** Files changed between a commit and this checkout, fetching that commit when the shallow CI checkout lacks it */
function changedSince(base) {
    const git = args => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 30_000 });
    try {
        try {
            git(["cat-file", "-e", base + "^{commit}"]);
        } catch {
            git(["fetch", "--quiet", "--no-tags", "--depth=1", "origin", base]);
        }
        return git(["diff", "--name-only", base, "HEAD"]).split("\n").filter(Boolean);
    } catch {
        return [];
    }
}

/** The commit of the Android runtime that moggcord.cc serves now */
async function liveRevision() {
    try {
        const response = await fetch("https://raw.githubusercontent.com/moggcord/moggcord-mobile/updates/android/manifest.json", { signal: AbortSignal.timeout(10_000) });
        const manifest = JSON.parse(Buffer.from((await response.json()).payload, "base64").toString("utf8"));
        return revision.test(manifest.revision) ? manifest.revision : undefined;
    } catch {
        return undefined;
    }
}

/**
 * Whether the push this preview is for changed theme code, from the GitHub event CI runs in. The event can leave out
 * the commits' file lists, so in Actions git compares the pushed range. A push that sets a new runtime version counts
 * everything since the runtime that is live now, so a release's picture shows what it brings.
 */
async function pushChangedThemes() {
    let event;
    try {
        event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH ?? "", "utf8"));
    } catch {
        return false;
    }
    let files = (event?.commits ?? []).flatMap(commit => [...commit.added ?? [], ...commit.modified ?? [], ...commit.removed ?? []]);
    if (process.env.GITHUB_ACTIONS === "true" && revision.test(event?.before ?? "")) {
        if (!files.length) files = changedSince(event.before);
        const live = files.includes("package.json") ? await liveRevision() : undefined;
        if (live) files = [...files, ...changedSince(live)];
    }
    return files.some(file => typeof file === "string" && themePaths.test(file));
}

mkdirSync(path.dirname(output), { recursive: true });
const frames = [
    await frame("Home"),
    await frame("Plugins", app => app.press(byTestID("nav-plugins"))),
    process.argv.includes("--themes") || await pushChangedThemes() ? themesFrame(root, escape) : await frame("Plugin details", async app => {
        await app.press(byTestID("nav-plugins"));
        await app.press(byTestID("plugin-row-moggcord.message-logger"));
    }),
];
writeFileSync(output, `<!doctype html><meta charset="utf-8"><title>Moggcord Mobile ${escape(version)}</title><style>
body{margin:0;background:#030407;color:#9aa2b6;font:600 14px system-ui,sans-serif;display:flex;gap:24px;padding:22px 24px}
figure{margin:0}figcaption{margin:0 0 10px 6px}
.phone{width:390px;height:800px;position:relative;overflow:hidden;display:flex;flex-direction:column;background:#000;border-radius:34px;
  box-shadow:0 0 0 1px #ffffff1f,0 0 0 8px #0a0b10,0 30px 80px #000;font-family:"gg sans","Segoe UI",system-ui,sans-serif}
.bar{height:54px;flex:none;display:flex;align-items:center;padding:0 18px;color:#fff;font-weight:700;font-size:18px;border-bottom:1px solid #ffffff10}
.root{flex:1;min-height:0;display:flex;flex-direction:column;position:relative}
.root div{display:flex;flex-direction:column;position:relative;box-sizing:border-box;flex-shrink:0;min-width:0;min-height:0;border:0 solid transparent}
.root div.t{display:block}
.root img{display:block;flex-shrink:0}${galleryStyles}
</style>${frames.join("")}`);
console.log("Wrote " + path.relative(root, output) + " for Moggcord Mobile " + version);
