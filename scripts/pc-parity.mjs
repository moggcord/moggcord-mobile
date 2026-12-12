// Compares the plugins of Moggcord Mobile with those of Moggcord PC: node scripts/pc-parity.mjs ../desktop
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const desktop = process.argv[2];
if (!desktop || !existsSync(path.join(desktop, "src"))) {
    console.error("Usage: node scripts/pc-parity.mjs <path to a Moggcord PC checkout>");
    process.exit(1);
}

const manifest = readFileSync("runtime/src/plugins/manifest.ts", "utf8");
const mobile = [...manifest.matchAll(/id: "(moggcord\.[^"]+)", name: "([^"]+)"/g)].map(match => match[2]);

/** The plugin names Moggcord PC defines, from its plugin folders and their single-file plugins */
const pc = new Set();
const read = file => {
    const match = /definePlugin\(\{[\s\S]{0,400}?\bname:\s*"([^"]+)"/.exec(readFileSync(file, "utf8"));
    if (match) pc.add(match[1]);
};
for (const folder of ["src/plugins", "src/moggcordplugins", "src/equicordplugins", "src/userplugins"]) {
    const root = path.join(desktop, folder);
    if (!existsSync(root)) continue;
    for (const entry of readdirSync(root)) {
        const full = path.join(root, entry);
        if (!statSync(full).isDirectory()) {
            if (/\.tsx?$/.test(entry)) read(full);
            continue;
        }
        const index = ["index.ts", "index.tsx"].map(name => path.join(full, name)).find(existsSync);
        if (index) read(index);
        // Folders of single-file plugins, like the core plugins
        else for (const file of readdirSync(full)) if (/\.tsx?$/.test(file)) read(path.join(full, file));
    }
}

// Backups match plugins by name without case or spaces, and know the few that the apps spell differently
const key = name => name.toLowerCase().replace(/[^a-z0-9]/g, "");
const renamed = { favouriteanything: "favoriteanything" };
const pcKeys = new Set([...pc].map(name => renamed[key(name)] ?? key(name)));
const mobileKeys = new Set(mobile.map(key));
const shared = mobile.filter(name => pcKeys.has(key(name)));
const mobileOnly = mobile.filter(name => !pcKeys.has(key(name)));
const pcOnly = [...pc].filter(name => !mobileKeys.has(renamed[key(name)] ?? key(name)));

const list = names => [...names].sort((a, b) => a.localeCompare(b)).join(", ");
console.log(`Moggcord Mobile: ${mobile.length} plugins, Moggcord PC: ${pc.size}`);
console.log(`\nOn both (${shared.length})`);
console.log(`\nOnly on the phone (${mobileOnly.length}): ${list(mobileOnly)}`);
console.log(`\nOnly on PC (${pcOnly.length}): ${list(pcOnly)}`);
