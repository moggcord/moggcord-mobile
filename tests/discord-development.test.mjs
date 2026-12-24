import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const filename = "moggcord-android-launcher.png";
const script = fileURLToPath(new URL("../.github/scripts/discord-development.mjs", import.meta.url));
const revision = "a".repeat(40);
const previous = "b".repeat(40);
const id = "123456789012345678";
const repository = "https://github.com/caedesdev/moggcord-mobile";
const changes = repository + "/compare/" + previous + "..." + revision;
const attachmentId = "123456789012345679";
const image = { url: "attachment://" + filename };
const oldMessage = {
    id,
    embeds: [{ title: "Moggcord Mobile updated", url: changes, description: "Update", image }],
    attachments: [{ id: attachmentId, filename }],
};
const mockFetch = "data:text/javascript," + encodeURIComponent(String.raw`
    import assert from "node:assert/strict";
    const { mode, filename, oldMessage } = JSON.parse(process.env.DISCORD_TEST);
    globalThis.fetch = async (url, { method, body }) => {
        assert.ok(url.startsWith("https://discord.com/api/webhooks/1234/test-webhook"));
        if (method === "GET") {
            assert.equal(mode, "edit");
            return Response.json(oldMessage);
        }
        if (method === "PATCH") {
            assert.equal(mode, "edit");
            const payload = JSON.parse(body);
            assert.deepEqual(payload.attachments, oldMessage.attachments);
            assert.deepEqual(payload.embeds[0].image, oldMessage.embeds[0].image);
            assert.match(payload.embeds[0].fields[0].value, /Android APK/);
            return Response.json({ id: oldMessage.id, ...payload });
        }
        assert.equal(method, "POST");
        if (mode === "preview") {
            assert.ok(body instanceof FormData);
            const payload = JSON.parse(body.get("payload_json"));
            assert.equal(payload.embeds[0].image.url, "attachment://" + filename);
            assert.equal(payload.attachments[0].filename, filename);
            assert.equal(body.get("files[0]").name, filename);
            assert.equal(body.get("files[0]").type, "image/png");
            assert.equal(body.get("files[0]").size, 9);
            // Discord answers with the file it received
            return Response.json({ ...oldMessage, attachments: [{ id: oldMessage.attachments[0].id, filename }],
                embeds: [{ ...oldMessage.embeds[0], image: { url: "attachment://" + filename } }] });
        }
        const payload = JSON.parse(body);
        assert.equal(payload.embeds[0].image, undefined);
        return Response.json({ id: oldMessage.id, ...payload });
    };
`);

const panel = "moggcord-mobile-panel.png";

function run(t, mode, { files = mode === "preview" ? [filename] : [], changed, expected = files[0] } = {}) {
    const folder = mkdtempSync(join(tmpdir(), "moggcord-discord-preview-"));
    const releaseFolder = join(folder, "discord-release");
    const event = join(folder, "event.json");
    const message = join(folder, "discord-message.json");
    const screenshots = files.map(name => join(folder, name));
    const release = join(folder, "discord-release.json");
    const reference = join(releaseFolder, "discord-message.json");
    t.after(() => {
        for (const path of [reference, event, message, ...screenshots, release]) rmSync(path, { force: true });
        if (mode === "edit") rmdirSync(releaseFolder);
        rmdirSync(folder);
    });

    writeFileSync(event, JSON.stringify({ before: previous, after: revision, head_commit: { message: "Launcher update" },
        ...(changed && { commits: [{ added: [], modified: changed, removed: [] }] }) }));
    for (const screenshot of screenshots) writeFileSync(screenshot, Buffer.from("89504e470d0a1a0a00", "hex"));
    if (mode === "edit") {
        mkdirSync(releaseFolder);
        writeFileSync(reference, JSON.stringify({ id, before: previous, sha: revision }));
        writeFileSync(release, JSON.stringify({
            version: "0.4.14", sha: revision, downloads: [{ label: "Android APK", url: repository + "/releases" }],
        }));
    }
    const result = spawnSync(process.execPath, ["--import", mockFetch, script, mode === "edit" ? "edit" : "post"], {
        encoding: "utf8",
        timeout: 10_000,
        env: {
            ...process.env,
            GITHUB_EVENT_PATH: event,
            // Keeps the test offline: in Actions the script would ask git for the files a push without lists changed
            GITHUB_ACTIONS: "",
            GITHUB_REPOSITORY: "caedesdev/moggcord-mobile",
            GITHUB_SERVER_URL: "https://github.com",
            GITHUB_SHA: revision,
            RUNNER_TEMP: folder,
            DISCORD_WEBHOOK_URL: "https://discord.com/api/webhooks/1234/test-webhook",
            DISCORD_TEST: JSON.stringify({ mode, filename: expected ?? filename, oldMessage }),
        },
    });
    assert.equal(result.status, 0, result.stderr);
    if (mode !== "edit") assert.equal(JSON.parse(readFileSync(message, "utf8")).id, id);
    return result.stdout;
}

test("the Android screenshot is uploaded in the original development embed", t => {
    assert.match(run(t, "preview"), /with the Android screenshot/);
});

test("a change to the app shows a fresh panel screenshot instead of the launcher", t => {
    assert.match(run(t, "preview", { files: [filename, panel], changed: ["shared/screen.js"], expected: panel }), /with the panel screenshot/);
});

test("a change to the Android launcher shows the launcher screenshot", t => {
    assert.match(run(t, "preview", { files: [filename, panel], changed: ["android/loader/src/main/res/layout/launcher.xml"], expected: filename }),
        /with the Android screenshot/);
});

test("a change to how the launcher is captured shows the launcher screenshot", t => {
    assert.match(run(t, "preview", { files: [filename, panel], changed: ["scripts/capture-android-launcher.sh"], expected: filename }),
        /with the Android screenshot/);
});

test("development updates still post when no screenshot was produced", t => {
    assert.match(run(t, "text"), /one development update/);
});

test("adding release links keeps the original screenshot attachment", t => {
    assert.match(run(t, "edit"), /Updated the existing Discord announcement/);
});

// A published release: lookup reads it from GitHub, then announce posts it as a new message with its picture
const releaseFetch = "data:text/javascript," + encodeURIComponent(String.raw`
    import assert from "node:assert/strict";
    const { mode, notes, version, revision, repository, extra } = JSON.parse(process.env.DISCORD_TEST);
    const base = repository + "/releases/download/v" + version + "/";
    globalThis.fetch = async (url, { method, body }) => {
        if (mode === "lookup") {
            assert.equal(method, undefined);
            const path = url.replace("https://api.github.test/repos/caedesdev/moggcord-mobile", "");
            if (path === "/releases/tags/v" + version) return Response.json({
                tag_name: "v" + version, draft: false, published_at: "2026-12-12T00:00:00Z", body: notes,
                assets: ["Moggcord-Android.apk", "Moggcord-Mobile-iOS-v" + version + "-kit.zip", ...extra].map(name =>
                    ({ name, state: "uploaded", size: 10, browser_download_url: base + name })),
            });
            if (path === "/commits/v" + version) return Response.json({ sha: revision });
            if (path.startsWith("/actions/artifacts?")) return Response.json({ artifacts: [] });
            throw new Error("Unexpected request " + url);
        }
        assert.ok(url.startsWith("https://discord.com/api/webhooks/1234/test-webhook"));
        assert.equal(method, "POST");
        const card = body instanceof FormData;
        const payload = card ? JSON.parse(body.get("payload_json")) : JSON.parse(body);
        const [embed] = payload.embeds;
        assert.equal(embed.title, "Moggcord Mobile " + version + " released");
        assert.equal(embed.url, repository + "/releases/tag/v" + version);
        assert.equal(embed.description, "• Smooth plugin header\n• No more box <around> the number");
        assert.equal(embed.fields[0].value, "[Android APK](" + base + "Moggcord-Android.apk) · [iOS kit](" + base + "Moggcord-Mobile-iOS-v" + version + "-kit.zip)");
        assert.deepEqual(payload.allowed_mentions, { parse: [] });
        if (card) {
            assert.equal(embed.image.url, "attachment://moggcord-mobile-release.png");
            assert.equal(body.get("files[0]").name, "moggcord-mobile-release.png");
        } else assert.equal(embed.image, undefined);
        return Response.json({ id: "123456789012345680", embeds: [{ url: embed.url }] });
    };
`);

const notes = [
    "## Moggcord Mobile 0.4.14", "", "You get this release as an in-app update:", "- **Android:** 0.5.11 or newer.", "",
    "### New in 0.4.14", "", "- **Smooth plugin header:** The title slides away.", "- **No more box <around> the number:** It glows.",
    "", "### Downloads", "", "- **Android:** the launcher.",
].join("\r\n");

function release(t, mode, { card = false, published = true, extra = [] } = {}) {
    const folder = mkdtempSync(join(tmpdir(), "moggcord-discord-release-"));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const event = join(folder, "event.json");
    const output = join(folder, "output.txt");
    writeFileSync(event, JSON.stringify(published ? { release: { tag_name: "v0.4.14" } } : {}));
    writeFileSync(output, "");
    if (mode === "announce") writeFileSync(join(folder, "discord-release.json"), JSON.stringify({
        version: "0.4.14", sha: revision, tag: "v0.4.14", highlights: ["Smooth plugin header", "No more box <around> the number"],
        downloads: [{ label: "Android APK", url: repository + "/releases/download/v0.4.14/Moggcord-Android.apk" },
            { label: "iOS kit", url: repository + "/releases/download/v0.4.14/Moggcord-Mobile-iOS-v0.4.14-kit.zip" }],
    }));
    if (card) writeFileSync(join(folder, "moggcord-mobile-release.png"), Buffer.from("89504e470d0a1a0a00", "hex"));
    const result = spawnSync(process.execPath, ["--import", releaseFetch, script, mode], {
        encoding: "utf8",
        timeout: 10_000,
        env: {
            ...process.env,
            GITHUB_EVENT_PATH: event,
            GITHUB_OUTPUT: output,
            GITHUB_ACTIONS: "",
            GITHUB_API_URL: "https://api.github.test",
            GH_TOKEN: "test-token",
            GITHUB_REPOSITORY: "caedesdev/moggcord-mobile",
            GITHUB_REPOSITORY_ID: "1",
            GITHUB_SERVER_URL: "https://github.com",
            GITHUB_SHA: revision,
            RUNNER_TEMP: folder,
            DISCORD_WEBHOOK_URL: "https://discord.com/api/webhooks/1234/test-webhook",
            DISCORD_TEST: JSON.stringify({ mode, notes, version: "0.4.14", revision, repository, extra }),
        },
    });
    assert.equal(result.status, 0, result.stderr);
    const written = join(folder, "discord-release.json");
    return { stdout: result.stdout, output: readFileSync(output, "utf8"),
        release: mode === "lookup" ? JSON.parse(readFileSync(written, "utf8")) : undefined };
}

test("a published release is looked up with what's new in its notes and both downloads", t => {
    const found = release(t, "lookup");
    assert.match(found.stdout, /No Discord announcement for v0\.4\.14/);
    assert.match(found.output, /^announce=true$/m, "a new release gets its own announcement even without the push message");
    assert.deepEqual(found.release.highlights, ["Smooth plugin header", "No more box <around> the number"]);
    assert.deepEqual(found.release.downloads.map(download => download.label), ["Android APK", "iOS kit"]);
    assert.equal(found.release.tag, "v0.4.14");
});

test("a finished IPA is linked under its name without a version", t => {
    const found = release(t, "lookup", { extra: ["Moggcord.ipa"] });
    assert.deepEqual(found.release.downloads.map(({ label, url }) => [label, url.split("/").pop()]), [
        ["Android APK", "Moggcord-Android.apk"], ["iOS IPA", "Moggcord.ipa"], ["iOS kit", "Moggcord-Mobile-iOS-v0.4.14-kit.zip"],
    ]);
});

test("a published release is announced as a new message with its picture", t => {
    assert.match(release(t, "announce", { card: true }).stdout, /release announcement with the release picture/);
});

test("a release is still announced when its picture couldn't be drawn", t => {
    assert.match(release(t, "announce").stdout, /confirmed the release announcement\./);
});

test("the release picture shows the version, the plugin count and what's new, escaped", t => {
    const folder = mkdtempSync(join(tmpdir(), "moggcord-release-card-"));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const input = join(folder, "release.json");
    const output = join(folder, "card.html");
    const card = fileURLToPath(new URL("../scripts/render-release-card.mjs", import.meta.url));
    writeFileSync(input, JSON.stringify({ version: "0.4.14", highlights: ["One", "<b>Two</b> & more", "Three", "Four", "Five"] }));
    const drawn = spawnSync(process.execPath, [card, input, output], { encoding: "utf8" });
    assert.equal(drawn.status, 0, drawn.stderr);
    const html = readFileSync(output, "utf8");
    const plugins = JSON.parse(readFileSync(new URL("../shared/mobile-plugin-ids.json", import.meta.url), "utf8")).length;
    assert.match(html, />0\.4\.14</);
    assert.match(html, new RegExp(">" + plugins + " plugins<"));
    assert.match(html, /<li>&lt;b&gt;Two&lt;\/b&gt; &amp; more<\/li>/);
    assert.equal(html.match(/<li>/g).length, 4, "four fit on the picture");

    writeFileSync(input, JSON.stringify({ version: "0.4.14\"><script>" }));
    assert.notEqual(spawnSync(process.execPath, [card, input, output], { encoding: "utf8" }).status, 0);
});
