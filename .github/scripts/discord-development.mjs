import { execFileSync } from "node:child_process";
import { createPublicKey, verify } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { themePaths } from "../../scripts/theme-gallery.mjs";

const env = process.env;
const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
const repo = env.GITHUB_REPOSITORY;
const mobile = repo.endsWith("/moggcord-mobile");
const project = mobile ? "Moggcord Mobile" : "Moggcord Desktop";
const repository = env.GITHUB_SERVER_URL + "/" + repo;
const revisionPattern = /^(?!0{40}$)[a-f0-9]{40}$/;
const versionPattern = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;
const messagePath = join(env.RUNNER_TEMP, "discord-message.json");
const releasePath = join(env.RUNNER_TEMP, "discord-release.json");
// The message a release already has, restored from the run that posted it
const postedPath = join(env.RUNNER_TEMP, "discord-release", "discord-message.json");
// Someone started the workflow to post the latest release as a new message
const again = String(event.inputs?.new_message) === "true";
const noMentions = { parse: [] };
const website = "https://moggcord.cc";
// Signed in-app updates, published by the Publish in-app update workflow
const updateOrigin = "https://raw.githubusercontent.com/moggcord/moggcord-mobile/updates/";
// What the update's picture shows, for scripts/render-release-card.mjs, and the picture it draws
const cardPath = join(env.RUNNER_TEMP, "discord-card.json");
const pictureName = "moggcord-mobile-update.png";
// The launcher in the Android emulator, from the build of this push
const launcherPreview = "moggcord-android-launcher.png";
/** What ends up in the app or its downloads. A push that changes nothing else is no news. */
const shipped = /^(?:android|ios|runtime|shared|tools)\/|^package(?:-lock)?\.json$|^scripts\/(?:build|embed)/;

async function request(url, label, options = {}) {
    try {
        return await fetch(url, { ...options, redirect: "error", signal: AbortSignal.timeout(15000) });
    } catch {
        throw new Error(label + " request failed.");
    }
}

async function json(response, label) {
    if (!response.ok) throw new Error(label + " returned HTTP " + response.status + ".");
    return response.json();
}

async function github(path) {
    const response = await request(env.GITHUB_API_URL + "/repos/" + repo + path, "GitHub", {
        headers: { Authorization: "Bearer " + env.GH_TOKEN, Accept: "application/vnd.github+json" }
    });
    return response.status === 404 ? null : json(response, "GitHub");
}

/** Sends a message to Discord or edits one. A picture replaces every file the message had. */
async function discord(suffix, method, payload, picture) {
    const webhook = env.DISCORD_WEBHOOK_URL ?? "";
    if (!/^https:\/\/discord\.com\/api\/webhooks\/\d+\/[\w-]+$/.test(webhook)) {
        throw new Error("Set DISCORD_DEVELOPMENT_WEBHOOK_URL to the Discord webhook URL.");
    }
    const options = { method };
    if (picture) {
        const form = new FormData();
        form.set("payload_json", JSON.stringify({
            ...payload,
            attachments: [{ id: 0, filename: pictureName, description: picture.description }]
        }));
        form.set("files[0]", new Blob([picture.image], { type: "image/png" }), pictureName);
        options.body = form;
    } else if (payload !== undefined) {
        options.headers = { "Content-Type": "application/json" };
        options.body = JSON.stringify(payload);
    }
    const response = await request(webhook + suffix, "Discord", options);
    return response.status === 404 && method === "GET" ? null : json(response, "Discord");
}

function changesUrl(before, after) {
    return repository + (revisionPattern.test(before) ? "/compare/" + before + "..." : "/commit/") + after;
}

function readPng(name) {
    try {
        const screenshot = readFileSync(join(env.RUNNER_TEMP, name));
        if (screenshot.length > 8 && screenshot.length <= 8 * 1024 * 1024 &&
            screenshot.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") return screenshot;
        console.warn(name + " was not a supported PNG.");
    } catch (error) {
        if (error.code !== "ENOENT") console.warn(name + " could not be read.");
    }
    return undefined;
}

/**
 * The files the push changed. The push event can leave out its commits' file lists, so in Actions git compares the
 * pushed range instead, fetching the commit before it into the shallow checkout.
 */
function changedFiles() {
    const listed = (event.commits ?? []).flatMap(commit => [...commit.added ?? [], ...commit.modified ?? [], ...commit.removed ?? []]);
    if (listed.length || env.GITHUB_ACTIONS !== "true" || !revisionPattern.test(event.before ?? "") || !revisionPattern.test(event.after ?? "")) {
        return listed;
    }
    try {
        const git = args => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 30_000 });
        git(["fetch", "--quiet", "--no-tags", "--depth=1", "origin", event.before]);
        return git(["diff", "--name-only", event.before, event.after]).split("\n").filter(Boolean);
    } catch {
        return [];
    }
}

/** The words written for this version's picture */
function cardWords(version) {
    try {
        const words = JSON.parse(readFileSync(new URL("../../docs/release-card.json", import.meta.url), "utf8"));
        return words.version === version ? words : undefined;
    } catch {
        console.warn("docs/release-card.json could not be read.");
        return undefined;
    }
}

const firstLine = text => typeof text === "string" ? text.split(/\r?\n/, 1)[0].trim() : "";
const shorten = (text, length) => text.length > length ? text.slice(0, length - 1).trimEnd() + "…" : text;
const sentence = text => /[.!?…]$/.test(text) ? text : text + ".";

/** A push without words of its own shows its commit's subject, next to what it changed */
function pushCard(version, files, released) {
    const subject = firstLine(event.head_commit?.message);
    if (!released && (!subject || subject.includes(version))) return { version, headline: [version + " is on its way."], screen: "home" };
    const headline = sentence(shorten(subject || "New changes", 120));
    const launcher = files.some(file => file.startsWith("android/") || file === "scripts/capture-android-launcher.sh");
    if (launcher && readPng(launcherPreview)) return { version, headline: [headline], image: launcherPreview };
    return { version, headline: [headline], ...(files.some(file => themePaths.test(file)) && { screen: "themes" }) };
}

/** A release without words of its own shows what its notes start with */
function releaseCard({ version, news = [] }) {
    const words = cardWords(version);
    if (words) return words;
    const [first, second, ...more] = news;
    if (!first) return { version, headline: ["Version " + version + " is here."] };
    const titles = more.slice(0, 3).map(item => item.title);
    const rest = more.length - titles.length;
    const last = rest ? rest + " more" : titles.length > 1 ? titles.pop() : "";
    return {
        version,
        headline: [first, second].filter(Boolean).map(item => sentence(shorten(item.title, 60))),
        text: more.length ? "Also new: " + titles.join(", ") + (last && " and " + last) + "." : first.text
    };
}

const output = (name, value) => appendFileSync(env.GITHUB_OUTPUT, name + "=" + value + "\n");

/** Whether a push is news, and what its picture shows */
async function plan() {
    const files = changedFiles().filter(file => typeof file === "string");
    if (files.length && !files.some(file => shipped.test(file))) {
        return console.log("This push changes nothing in the app, so it gets no Discord message.");
    }
    const { version } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
    // null when this version isn't out yet, undefined when GitHub doesn't say. Once it's out, its words are old news.
    const release = await github("/releases/tags/v" + version).catch(() => undefined);
    if (release && (await github("/commits/v" + version).catch(() => undefined))?.sha === event.after) {
        return console.log("v" + version + " is out already, so its release posts this update.");
    }
    writeFileSync(cardPath, JSON.stringify((release === null && cardWords(version)) || pushCard(version, files, Boolean(release))));
    output("send", "true");
}

/** The picture drawn for this update, described by what it says */
function readPicture() {
    const image = readPng(pictureName);
    if (!image) return undefined;
    const { version, headline } = JSON.parse(readFileSync(cardPath, "utf8"));
    return { image, description: project + " " + version + ": " + headline.join(" ") };
}

/**
 * The picture a message shows. Discord leaves a file shown in the embed out of the message's attachments, but deletes
 * it when an edit lists attachments without it.
 */
function shownPicture(embed) {
    const [, id, filename] = /^https:\/\/(?:cdn|media)\.discordapp\.(?:com|net)\/attachments\/\d+\/(\d+)\/([^/?#]+)/.exec(embed?.image?.url ?? "") ?? [];
    return id ? { id, filename } : undefined;
}

const link = (label, url) => "[" + label + "](" + url + ")";
const notesUrl = release => repository + "/releases/tag/" + encodeURIComponent(release.tag);
const releaseField = release => ({
    name: "Release",
    value: "**v" + release.version + "**\n" + release.downloads.map(({ label, url }) => link(label, url)).join(" · ")
});

/** Posts the one message an update gets. A release that had none yet brings its downloads along. */
async function send({ before, sha, subject, release }) {
    const url = changesUrl(before, sha);
    const backtick = String.fromCharCode(96);
    const summary = subject ? backtick + subject.replaceAll(backtick, "'").slice(0, 220) + backtick : "New changes on main.";
    const picture = readPicture();
    const message = await discord("?wait=true", "POST", {
        allowed_mentions: noMentions,
        embeds: [{
            title: project + " updated",
            url,
            description: summary + "\n\n" + link("View changes", release ? notesUrl(release) : url),
            color: 0x808080,
            footer: { text: "main · " + sha.slice(0, 7) },
            ...(release && { fields: [releaseField(release)] }),
            ...(picture && { image: { url: "attachment://" + pictureName } })
        }]
    }, picture);
    if (!/^\d{17,20}$/.test(message.id) || message.embeds?.[0]?.url !== url) {
        throw new Error("Discord did not confirm the update.");
    }
    writeFileSync(messagePath, JSON.stringify({ id: message.id, before, sha }));
    console.log("Discord confirmed one update" + (shownPicture(message.embeds[0]) ? " with its picture." : " without a picture."));
}

async function post() {
    const { before, after } = event;
    if (!revisionPattern.test(after) || after !== env.GITHUB_SHA) throw new Error("Invalid push revision.");
    await send({ before, sha: after, subject: firstLine(event.head_commit?.message) });
}

function tagVersion(tag) {
    const version = typeof tag === "string" && tag.replace(mobile ? /^(?:(?:ios|android)-)?v/ : /^v/, "");
    return version && versionPattern.test(version) ? version : null;
}

async function githubRelease() {
    const build = event.workflow_run;
    const tag = event.release?.tag_name ?? (tagVersion(build?.head_branch) ? build.head_branch : null);
    if (tag && !tagVersion(tag)) return null;
    const release = await github(tag ? "/releases/tags/" + encodeURIComponent(tag) : "/releases/latest");
    const version = tagVersion(release?.tag_name);
    if (!version || release.draft || !release.published_at) return null;
    const expected = mobile
        ? [["Android APK", ["Moggcord-Android.apk", "Moggcord-Mobile-Android-v" + version + ".apk"]],
           ["iOS IPA", ["Moggcord.ipa", "Moggcord-Mobile-iOS-v" + version + ".ipa"]], ["iOS kit", "Moggcord-Mobile-iOS-v" + version + "-kit.zip"]]
        : [["Windows", "Moggcord-Installer.exe"], ["macOS", "Moggcord-Installer-macOS.dmg"],
           ["Linux AppImage", "Moggcord-Installer-Linux.AppImage"], ["Linux DEB", "Moggcord-Installer-Linux.deb"]];
    const downloads = expected.flatMap(([label, names]) => {
        const base = repository + "/releases/download/" + encodeURIComponent(release.tag_name) + "/";
        const name = [].concat(names).find(name => release.assets?.some(asset =>
            asset.name === name && asset.state === "uploaded" && asset.size > 0 && asset.browser_download_url === base + name));
        return name ? [{ label, url: base + name }] : [];
    });
    if (!downloads.length) return null;
    const commit = await github("/commits/" + encodeURIComponent(release.tag_name));
    if (!revisionPattern.test(commit?.sha) || (build && build.head_sha !== commit.sha)) return null;
    return { version, sha: commit.sha, downloads, tag: release.tag_name, subject: firstLine(commit.commit?.message), news: news(release.body) };
}

/** What's new in a release: the bold start and the first sentence of each item under its notes' "New in" heading */
function news(notes) {
    const lines = typeof notes === "string" ? notes.split(/\r?\n/) : [];
    const start = lines.findIndex(line => /^#{2,3}\s+New in\b/i.test(line));
    const items = [];
    for (const line of start < 0 ? [] : lines.slice(start + 1)) {
        if (/^#{1,3}\s/.test(line)) break;
        const [, title, rest] = /^\s*[-*]\s+\*\*(.+?)(?::\*\*|\*\*:)(.*)$/.exec(line) ?? [];
        if (!title) continue;
        const text = rest.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/[*`]/g, "").trim();
        items.push({ title: title.slice(0, 120), text: shorten(/^.*?[.!?](?=\s|$)/.exec(text)?.[0] ?? text, 170) });
    }
    return items;
}

async function websiteRelease() {
    const envelope = await json(await request(updateOrigin + "ios/manifest.json", "Moggcord updates"), "Moggcord updates");
    const header = readFileSync(new URL("../../ios/UpdatePublicKey.h", import.meta.url), "utf8");
    const raw = Buffer.from(/moggcord_update_key\s*=\s*"([A-Za-z0-9+/=]+)"/.exec(header)?.[1] ?? "", "base64");
    const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: raw.subarray(1, 33).toString("base64url"),
        y: raw.subarray(33, 65).toString("base64url") }, format: "jwk" });
    const payload = Buffer.from(envelope.payload, "base64");
    if (!verify("sha256", payload, key, Buffer.from(envelope.signature, "base64"))) {
        throw new Error("The mobile release signature is invalid.");
    }
    const { schema, platform, version, revision } = JSON.parse(payload);
    if (schema !== 1 || platform !== "ios" || !versionPattern.test(version) || !revisionPattern.test(revision)) {
        throw new Error("Invalid mobile release metadata.");
    }
    const downloads = await Promise.all([["Android APK", "Android", "apk"], ["iOS IPA", "iOS", "ipa"]]
        .map(async ([label, target, extension]) => {
            const name = "Moggcord-Mobile-" + target + "-v" + version + "." + extension;
            const url = website + "/downloads/" + name;
            const response = await request(url, "Mobile download", { method: "HEAD" });
            return response.ok && Number(response.headers.get("content-length")) > 0 &&
                response.headers.get("content-disposition") === 'attachment; filename="' + name + '"'
                ? { label, url } : null;
        }));
    const found = downloads.filter(Boolean);
    // Downloads are on GitHub since the updates moved there; the website only mirrors some versions
    const published = await githubRelease();
    if (!found.length || published?.sha === revision) return published && { ...published, ...(found.length && { downloads: found }) };
    return { version, sha: revision, downloads: found };
}

async function lookup() {
    const release = mobile && !event.release ? await websiteRelease() : await githubRelease();
    if (!release?.downloads.length) return console.log("No published downloads to attach.");
    writeFileSync(releasePath, JSON.stringify(release));
    writeFileSync(cardPath, JSON.stringify(releaseCard(release)));
    const name = "discord-message-" + release.sha;
    const result = await github("/actions/artifacts?name=" + name + "&per_page=30");
    // Kept by a run on main or, when the release came first, by the one its tag started. The latest message counts.
    const [artifact] = (result?.artifacts ?? []).filter(item => item.name === name && !item.expired &&
        ["main", release.tag].includes(item.workflow_run?.head_branch) &&
        String(item.workflow_run.head_repository_id) === env.GITHUB_REPOSITORY_ID).sort((a, b) => b.id - a.id);
    if (artifact) {
        output("artifact_id", artifact.id);
        output("run_id", artifact.workflow_run.id);
    } else console.log("No Discord message for v" + release.version + " (" + release.sha.slice(0, 7) + ").");
    // Only a release that was just published posts one by itself, never the scheduled checks
    if (mobile && (again || (event.release && !artifact))) {
        output("announce", "true");
        output("sha", release.sha);
    }
}

function isNewer(version, reference) {
    const parts = version.split(".").map(Number);
    const other = reference.split(".").map(Number);
    const firstDifference = parts.findIndex((part, index) => part !== other[index]);
    return firstDifference !== -1 && parts[firstDifference] > other[firstDifference];
}

/** The message of a release, when its download links or its picture are still missing */
async function outdated() {
    const release = JSON.parse(readFileSync(releasePath, "utf8"));
    const { id, before, sha } = JSON.parse(readFileSync(postedPath, "utf8"));
    if (!/^\d{17,20}$/.test(id) || sha !== release.sha) throw new Error("Invalid Discord announcement reference.");
    const path = "/messages/" + id;
    const message = await discord(path, "GET");
    if (!message) return console.log("The Discord message was removed.");
    const [embed] = message.embeds ?? [];
    if (embed?.title !== project + " updated" || embed.url !== changesUrl(before, sha)) {
        throw new Error("The Discord message does not match the release.");
    }
    const field = releaseField(release);
    const current = embed.fields?.find(({ name }) => name === field.name)?.value ?? "";
    const previous = /^\*\*v(\d+\.\d+\.\d+)\*\*/.exec(current)?.[1];
    if (previous && isNewer(previous, release.version)) return undefined;
    const links = current !== field.value;
    return links || !embed.image?.url?.includes(pictureName) ? { id, path, embed, release, field, links } : undefined;
}

async function check() {
    if (await outdated()) return output("update", "true");
    console.log("Nothing to add to the Discord message.");
}

async function edit() {
    const found = await outdated();
    if (!found) return;
    const { id, path, embed, release, field, links } = found;
    const picture = readPicture();
    if (!picture && !links) return console.log("The picture is missing and could not be drawn. The next check tries again.");
    const { title, url, footer } = embed;
    // Without a new picture, the message keeps the one it shows
    const shown = picture ? undefined : shownPicture(embed);
    const image = picture ? "attachment://" + pictureName : shown ? "attachment://" + shown.filename : embed.image?.url;
    const updated = await discord(path, "PATCH", {
        allowed_mentions: noMentions,
        ...(shown && { attachments: [{ id: shown.id }] }),
        embeds: [{
            title,
            url,
            // Once it's out, a release's notes say more than its commits
            description: release.tag ? embed.description?.replace(/(?<=\[View changes\]\()[^)]+/, () => notesUrl(release)) : embed.description,
            color: 0x808080,
            footer,
            fields: (embed.fields ?? []).filter(({ name }) => name !== field.name).concat(field),
            image: image && { url: image }
        }]
    }, picture);
    if (updated.id !== id || !updated.embeds?.[0]?.fields?.some(({ name, value }) => name === field.name && value === field.value)) {
        throw new Error("Discord did not confirm the release links.");
    }
    console.log("Updated the Discord message for v" + release.version + (shownPicture(updated.embeds[0]) ? " with its picture." : " without a picture."));
}

/** Posts a release as a new message: its push has none because the release came first, or someone asked for one */
async function announce() {
    const release = JSON.parse(readFileSync(releasePath, "utf8"));
    if (!versionPattern.test(release.version) || !revisionPattern.test(release.sha) || tagVersion(release.tag) !== release.version) {
        throw new Error("Invalid release to announce.");
    }
    if (again && !readPng(pictureName)) throw new Error("The picture could not be drawn, so nothing was posted. Run this again.");
    // A new message links to the same changes as the one before it
    const { before } = existsSync(postedPath) ? JSON.parse(readFileSync(postedPath, "utf8")) : {};
    await send({ before, sha: release.sha, subject: release.subject, release });
}

const operations = { plan, post, lookup, check, edit, announce };
const operation = operations[process.argv[2]];
if (typeof operation !== "function") throw new Error("Unknown Discord notification operation.");
await operation();
