// Three screens of the real Moggcord Mobile panel in an HTML page that CI screenshots, for reviewing pull requests.
// When the push changed themes (or with --themes), the last frame shows Discord with the bundled themes instead.
//   node scripts/render-panel-preview.mjs dist/panel-preview.html [--themes]
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { escape, openPlugins, panelStyles, renderPanel, root } from "./panel-frame.mjs";
import { galleryStyles, themePaths, themesScreen } from "./theme-gallery.mjs";

const output = path.resolve(process.argv[2] ?? "dist/panel-preview.html");
const { version } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));

const phone = (title, screen) => `<figure><figcaption>${escape(title)}</figcaption><div class="phone">${screen}</div></figure>`;
const frame = async (title, prepare) => phone(title, await renderPanel({ version, prepare }));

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
    await frame("Plugins", openPlugins()),
    process.argv.includes("--themes") || await pushChangedThemes() ? phone("Themes", themesScreen(root, escape))
        : await frame("Plugin details", openPlugins("moggcord.message-logger")),
];
writeFileSync(output, `<!doctype html><meta charset="utf-8"><title>Moggcord Mobile ${escape(version)}</title><style>${panelStyles}
body{margin:0;background:#030407;color:#9aa2b6;font:600 14px Geist,system-ui,sans-serif;display:flex;gap:24px;padding:22px 24px}
figure{margin:0}figcaption{margin:0 0 10px 6px}
.phone{width:390px;height:800px;border-radius:34px;box-shadow:0 0 0 1px #ffffff1f,0 0 0 8px #0a0b10,0 30px 80px #000}${galleryStyles}
</style>${frames.join("")}`);
console.log("Wrote " + path.relative(root, output) + " for Moggcord Mobile " + version);
