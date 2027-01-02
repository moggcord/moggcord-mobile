// The picture of an update on Discord, the sibling of the ones Moggcord Desktop posts: what's new on the left, a phone
// with this version's real panel on the right. It writes a PNG with Chrome or Edge, or the page itself:
//
//     node scripts/render-release-card.mjs docs/release-card.json card.png
//     node scripts/render-release-card.mjs docs/release-card.json card.html
//
// docs/release-card.json holds the words for a release's picture. Write them with the commit that sets its version. Without
// words for that version, the Discord workflow takes them from the push, and then from the release notes.
//
//     version   the version they are for
//     kind      "new" is violet, "fix" is green
//     headline  one or two short lines, the second one in color
//     text      a sentence or two under it
//     facts     up to two of { label, text }
//     screen    what the phone shows: "plugins", "home", "themes", "share" for sharing configs, "server" for the sheet of a
//               long-pressed server, "accounts" for the account switcher, "login" for its login, or the name of a plugin to open
//     first     names of the plugins at the top of its list
//
// Only the version and the headline are required.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { accountPage, accountStyles, loginPage } from "./account-page.mjs";
import { escape, openPlugins, panelStyles, plugins, renderPanel, root } from "./panel-frame.mjs";
import { serverSheet, sheetStyles } from "./server-sheet.mjs";
import { galleryStyles, themesScreen } from "./theme-gallery.mjs";

const [input, output] = process.argv.slice(2).map(file => path.resolve(file));
if (!input || !/\.(?:png|html)$/.test(output ?? "")) throw new Error("Usage: node scripts/render-release-card.mjs <card.json> <card.png|card.html>");
const card = JSON.parse(readFileSync(input, "utf8"));
const list = value => (Array.isArray(value) ? value : []).filter(item => typeof item === "string" && item.trim());
if (!/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(card.version ?? "")) throw new Error("Invalid release version.");
const headline = list(card.headline).slice(0, 2);
if (!headline.length) throw new Error("The picture needs a headline.");
const facts = (Array.isArray(card.facts) ? card.facts : []).filter(fact => fact?.label && fact?.text).slice(0, 2);
const png = file => "data:image/png;base64," + readFileSync(file).toString("base64");

/** What the phone shows. An `image` is a screenshot next to card.json, like the launcher's from the Android emulator. */
async function phoneScreen({ version, screen = "plugins", first, image }) {
    if (image) return `<img class="shot" src="${png(path.resolve(path.dirname(input), image))}" alt="">`;
    if (screen === "themes") return themesScreen(root, escape);
    if (screen === "server") return serverSheet();
    if (screen === "accounts") return accountPage();
    if (screen === "login") return loginPage();
    const unknown = list(first).find(name => !plugins.some(plugin => plugin.title === name));
    if (unknown) throw new Error("There is no plugin named " + unknown + ".");
    if (screen === "home") return renderPanel({ version, first: list(first) });
    if (screen === "share") return renderPanel({ version, can: ["shareConfig", "saveBackupFile"], prepare: (app, byTestID) => app.press(byTestID("nav-settings")) });
    const opened = plugins.find(plugin => plugin.title === screen);
    if (!opened && screen !== "plugins") throw new Error("The phone can't show " + screen + ".");
    return renderPanel({ version, first: list(first), prepare: openPlugins(opened?.id) });
}

const statusBar = `<div class="status"><span>9:41</span><svg viewBox="0 0 52 12" fill="#fff"><rect y="8" width="3" height="4" rx="1"/><rect x="5" y="5" width="3" height="7" rx="1"/><rect x="10" y="2.500" width="3" height="9.500" rx="1"/><rect x="15" width="3" height="12" rx="1"/><rect x="24.500" y=".5" width="23" height="11" rx="3.500" fill="none" stroke="#fff" opacity=".45"/><rect x="26" y="2" width="17" height="8" rx="2.200"/><rect x="49" y="4" width="1.800" height="4" rx=".9" opacity=".5"/></svg></div>`;
const page = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Moggcord Mobile ${card.version}</title><style>${panelStyles}
html,body{margin:0}
body{position:relative;width:1431px;height:878px;overflow:hidden;background:#0b0d12;color:#f2f2f4;font-family:Geist,"Segoe UI",sans-serif;
  --shine:linear-gradient(90deg,#8a94fe,#606cf4 48%,#b585fd);--corner:#8e4fd63d}
body.fix{--shine:linear-gradient(90deg,#6be4a4,#2aab61 46%,#526be2);--corner:#1d9a5a38}
.ground{position:absolute;inset:0;background:
  radial-gradient(circle at 110px 860px,var(--corner),transparent 430px),
  radial-gradient(circle at 1130px 420px,#606cf42e,transparent 560px)}
.raster{position:absolute;inset:0;background:linear-gradient(#ffffff09 1px,transparent 1px) 0 0/48px 48px,linear-gradient(90deg,#ffffff09 1px,transparent 1px) 0 0/48px 48px}
.brand{position:absolute;left:84px;top:76px;display:flex;align-items:center;gap:18px;color:#9aa0ad;font-size:27px;font-weight:450;letter-spacing:-.01em}
.brand img{height:100px;margin:-6px 0 -6px -5px}
.brand b{color:#fff;font-weight:700}
.copy{position:absolute;left:84px;bottom:84px;width:716px}
h1{margin:0;font-size:96px;font-weight:800;line-height:1.03;letter-spacing:-.05em}
h1 span{display:block;width:fit-content;padding-bottom:.12em;margin-bottom:-.12em}
h1 span+span{color:transparent;background:var(--shine);background-clip:text}
.text{margin:30px 0 0;color:#b8bdc9;font-size:30px;font-weight:420;line-height:1.42;letter-spacing:-.015em;text-wrap:pretty}
.facts{display:flex;gap:44px;margin:42px 0 0}
.facts dt{color:#a9b0ff;font-size:22px;font-weight:500;letter-spacing:-.01em}
.facts dd{margin:6px 0 0;font-size:26px;font-weight:650;letter-spacing:-.02em}
.device{position:absolute;left:884px;top:76px;width:463px;height:900px;box-sizing:border-box;padding:13px;border-radius:72px;background:#000;
  box-shadow:0 0 0 2px #3b4157,0 0 0 3px #11131b,0 0 90px #606cf426,0 40px 90px #000c}
.phone{width:390px;height:780px;border-radius:53px;zoom:1.1205}
/* A sheet opens from the bottom and a page can have a bar there, so here the phone's screen ends where the picture does */
.sheet .phone{height:705px;border-radius:53px 53px 0 0}
.status{height:44px;flex:none;display:flex;align-items:center;justify-content:space-between;padding:6px 24px 0 30px;color:#fff;font-size:15px;font-weight:650}
.status svg{height:12px}
.shot{width:100%;display:block}${galleryStyles}${sheetStyles}${accountStyles}
</style></head><body class="${card.kind === "fix" ? "fix" : "new"}${["server", "accounts", "login"].includes(card.screen) || plugins.some(plugin => plugin.title === card.screen) ? " sheet" : ""}">
<div class="ground"></div><div class="raster"></div>
<div class="brand"><img src="${png(path.join(root, "docs/assets/moggcord-logo.png"))}" alt=""><span>Moggcord <b>${card.version}</b> · Mobile</span></div>
<div class="copy">
<h1>${headline.map(line => `<span>${escape(line)}</span>`).join("")}</h1>
${card.text ? `<p class="text">${escape(card.text)}</p>` : ""}
${facts.length ? `<dl class="facts">${facts.map(({ label, text }) => `<div><dt>${escape(label)}</dt><dd>${escape(text)}</dd></div>`).join("")}</dl>` : ""}
</div>
<div class="device"><div class="phone">${card.image ? "" : statusBar}${await phoneScreen(card)}</div></div>
<script>
// A headline of any length: one line per part if that fits, otherwise wrapped, always inside its space. Its size only
// counts once the font is there.
document.fonts.load("800 96px Geist").then(() => {
  const title = document.querySelector("h1");
  const fit = (largest, smallest) => {
    for (let size = largest; size >= smallest; size--) {
      title.style.fontSize = size + "px";
      if (title.scrollWidth <= title.clientWidth && title.offsetHeight <= 330) return true;
    }
  };
  title.style.whiteSpace = "nowrap";
  if (fit(96, 66)) return;
  title.style.whiteSpace = "";
  fit(84, 40);
});
// The settings page starts at the section the picture is about
const section = document.querySelector("[data-id=settings-share]"), page = section?.closest(".scroll");
if (page) page.scrollTop = (section.getBoundingClientRect().top - page.getBoundingClientRect().top) * page.offsetHeight / page.getBoundingClientRect().height;
</script>
</body></html>
`;

/** Takes the picture with the first browser there is; CHROME names another one */
function draw(file, target) {
    const browsers = [process.env.CHROME, "google-chrome", "C:/Program Files/Google/Chrome/Application/chrome.exe",
        "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].filter(Boolean);
    const flags = ["--headless=new", "--no-sandbox", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=2", "--window-size=1431,878",
        "--virtual-time-budget=2000", "--user-data-dir=" + path.join(path.dirname(file), "browser"), "--screenshot=" + target, pathToFileURL(file).href];
    for (const browser of browsers) {
        try {
            return execFileSync(browser, flags, { stdio: ["ignore", "ignore", "pipe"], timeout: 60_000 });
        } catch (error) {
            if (error.code !== "ENOENT") throw new Error("The browser could not draw the picture: " + error.message);
        }
    }
    throw new Error("Drawing the picture needs Chrome or Edge.");
}

if (output.endsWith(".html")) {
    writeFileSync(output, page);
} else {
    const folder = mkdtempSync(path.join(tmpdir(), "moggcord-release-card-"));
    try {
        writeFileSync(path.join(folder, "card.html"), page);
        draw(path.join(folder, "card.html"), output);
        if (!statSync(output).size) throw new Error("The picture is empty.");
    } finally {
        rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
}
console.log("Wrote the picture of Moggcord Mobile " + card.version);
