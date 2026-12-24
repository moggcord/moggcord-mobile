// A phone's screen with bundled themes from the Theme Library, each as its author's screenshot of Discord with the theme
// on. The pictures of an update that changed themes show it instead of the plugins.
import { readFileSync } from "node:fs";
import path from "node:path";

/** Paths whose changes put the gallery in the picture */
export const themePaths = /(^|\/)(themes|themeLibrary)\/|^scripts\/theme-gallery\.mjs$/i;

// Previews that show the theme itself, rather than mostly text or other people's chats
const favorites = ["purple-serenity", "ukiyo", "cutie-rikka", "glorious-sunset", "ataraxia", "rosiedark", "pyontheme", "dos-terminal"];

export const galleryStyles = `
.gallery{padding:16px 14px 0;color:#f5f7fb}.lead{margin:0}.lead b{display:block;font-size:24px;font-weight:800;letter-spacing:-.04em}
.lead span{display:block;margin-top:4px;color:#9aa2b6;font-weight:500;font-size:13px}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:12px 10px;margin-top:16px}
.tile img{display:block;width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:12px;border:1px solid #ffffff1f}
.tile.on img{border-color:#83a3ff;box-shadow:0 0 0 2px #83a3ff66,0 8px 24px -8px #8ea4ff}
.tile span{display:block;margin:6px 2px 0;font-size:12px;color:#e3e8fd;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}`;

export function themesScreen(root, escape) {
    const read = file => readFileSync(path.join(root, "runtime/src/plugins/themeLibrary", file));
    const source = read("bundled-previews.ts").toString("utf8");
    const files = new Map([...source.matchAll(/import (preview\d+) from "\.\/previews\/([\w-]+)\.jpg"/g)].map(match => [match[1], match[2]]));
    const byUrl = new Map([...source.matchAll(/\["([^"]+)", \{ image: (preview\d+) \}\]/g)].map(match => [match[1], files.get(match[2])]));
    const named = new Map(JSON.parse(read("bundled-catalog.json").toString("utf8"))
        .filter(theme => byUrl.has(theme.installUrl)).map(theme => [byUrl.get(theme.installUrl), theme.name]));
    const tiles = favorites.filter(file => named.has(file)).map((file, index) => {
        const image = "data:image/jpeg;base64," + read("previews/" + file + ".jpg").toString("base64");
        return `<div class="tile${index ? "" : " on"}"><img src="${image}" alt=""><span>${escape(named.get(file))}</span></div>`;
    });
    return `<div class="bar">‹&nbsp; Theme Library</div>`
        + `<div class="gallery"><p class="lead"><b>Themes for Discord</b><span>From the Theme Library. Pick one and restart Discord.</span></p>`
        + `<div class="grid">${tiles.join("")}</div></div>`;
}
