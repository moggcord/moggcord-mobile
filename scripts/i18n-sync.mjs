// Builds Moggcord Mobile's translation tables in runtime/src/core/i18n/compiled/, one per language Discord offers.
//
// The English texts are every literal passed to t(), tx() or a badge's translate() in runtime/src and shared/, the
// plugin descriptions and default.json. Each is translated, in this order, from overrides.json (mobile's own
// wording), locales/<language>.json (translations kept in this repo) and Moggcord PC's translations of the same
// English text (src/moggcord/i18n/locales in the desktop repo). Run it after changing texts:
//
//     node scripts/i18n-sync.mjs [path to the moggcord desktop repo, default ../moggcord]
//
// It prints how many texts each language still lacks. Those show in English.

import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const i18n = path.join(root, "runtime/src/core/i18n");
const desktop = path.resolve(process.argv[2] ?? path.join(root, "../moggcord"));
const desktopLocales = path.join(desktop, "src/moggcord/i18n/locales");

/** Moggcord Mobile's language codes, Discord's own except Spanish, and the desktop file each reads */
const LANGUAGES = {
    bg: "bg", cs: "cs", da: "da", de: "de", el: "el", es: "es-ES", fi: "fi", fr: "fr", hi: "hi", hr: "hr", hu: "hu",
    id: "id", it: "it", ja: "ja", ko: "ko", lt: "lt", nl: "nl", no: "no", pl: "pl", "pt-BR": "pt-BR", ro: "ro",
    ru: "ru", "sv-SE": "sv-SE", th: "th", tr: "tr", uk: "uk", vi: "vi", "zh-CN": "zh-CN", "zh-TW": "zh-TW"
};

/** FNV-1a of the English text; must match textHash in runtime/src/core/i18n/index.ts */
function textHash(text) {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
    return (h >>> 0).toString(36);
}

async function* sources(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) yield* sources(file);
        else if (/\.(tsx?|js)$/.test(entry.name)) yield file;
    }
}

const readJson = async (file, fallback) => JSON.parse(await readFile(file, "utf8").catch(() => fallback === undefined ? Promise.reject(new Error(`${file} is missing`)) : JSON.stringify(fallback)));

const CALL = /(?<![\w.$])(?:t|tx|translate)\(\s*("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\$]|\\.)*`)/g;

function literal(text) {
    if (text[0] === "`") return text.slice(1, -1);
    if (text[0] === "'") return JSON.parse(`"${text.slice(1, -1).replace(/\\'/g, "'").replace(/"/g, "\\\"")}"`);
    return JSON.parse(text);
}

const english = new Set();
for (const dir of ["runtime/src", "shared"]) {
    for await (const file of sources(path.join(root, dir))) {
        for (const match of (await readFile(file, "utf8")).matchAll(CALL)) english.add(literal(match[1]));
    }
}
for (const text of Object.values(await readJson(path.join(root, "runtime/src/plugins/descriptions.json")))) english.add(text);
for (const text of Object.values(await readJson(path.join(i18n, "default.json")))) english.add(text);
english.delete("");

const hashes = new Map();
for (const text of english) {
    const hash = textHash(text);
    if (hashes.has(hash) && hashes.get(hash) !== text) throw new Error(`"${text}" and "${hashes.get(hash)}" have the same hash`);
    hashes.set(hash, text);
}

const overrides = await readJson(path.join(i18n, "overrides.json"));
const placeholders = text => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort().join();
/** A translation that keeps every {placeholder} of the English text, or undefined */
const usable = (text, translated) => typeof translated === "string" && translated.trim() && placeholders(translated) === placeholders(text) ? translated : undefined;

const report = [];
for (const [code, desktopFile] of Object.entries(LANGUAGES)) {
    const own = await readJson(path.join(i18n, "locales", `${code}.json`), {});
    const pc = await readJson(path.join(desktopLocales, `${desktopFile}.json`));
    const table = {};
    let missing = 0;
    for (const text of [...english].sort()) {
        const translated = usable(text, overrides[text]?.[code]) ?? usable(text, own[text]) ?? usable(text, pc[text]);
        if (translated === undefined) missing++;
        else if (translated !== text) table[textHash(text)] = translated;
    }
    await writeFile(path.join(i18n, "compiled", `${code}.json`), JSON.stringify(table) + "\n");
    report.push(`${code.padEnd(6)} ${String(english.size - missing).padStart(5)} translated, ${String(missing).padStart(5)} in English`);
}
console.log(`${english.size} texts\n${report.join("\n")}`);
