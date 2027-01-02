import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const host = new URL("discord-host.mjs", import.meta.url).href;
const revision = "a".repeat(40);
const previous = "b".repeat(40);
const repository = "https://github.com/moggcord/moggcord-mobile";
const picture = "moggcord-mobile-update.png";
const words = { version: "0.6.1", kind: "fix", headline: ["Themes load", "on iOS again."], screen: "themes" };
const notes = [
    "## Moggcord Mobile 0.6.1", "", "You get this release as an in-app update:", "- **Android:** 0.5.11 or newer.", "",
    "### New in 0.6.1", "", "- **Smooth plugin header:** The `title` slides **away**. It comes back when you scroll up.",
    "- **No more box <around> the number:** It glows.", "- **MessageLogger** was not the cause.", "- **Third:** One more.",
    "- **Fourth:** One more.", "", "### Downloads", "", "- **Android:** the launcher.",
].join("\r\n");

/** A checkout with the script, and a runner whose steps share its folder, GitHub and Discord */
function checkout(t, { version = "0.6.1", card, changed, subject = "Set the runtime version to 0.6.1", ...known } = {}) {
    const folder = mkdtempSync(join(tmpdir(), "moggcord-discord-"));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    for (const file of [".github/scripts/discord-development.mjs", "scripts/theme-gallery.mjs"]) cpSync(join(root, file), join(folder, file));
    for (const name of ["docs", "ios", "temp"]) mkdirSync(join(folder, name));
    writeFileSync(join(folder, "package.json"), JSON.stringify({ type: "module", version }));
    writeFileSync(join(folder, "docs/release-card.json"), JSON.stringify(card ?? { ...words, version: "0.0.1" }));
    const temp = name => join(folder, "temp", name);
    const state = { messages: [], releases: {}, commits: {}, artifacts: [], ...known };
    const files = { event: temp("event.json"), output: temp("output.txt"), state: temp("state.json") };
    writeFileSync(files.state, JSON.stringify(state));
    const push = { before: previous, after: revision, head_commit: { message: subject }, ...(changed && { commits: [{ modified: changed }] }) };
    const json = file => JSON.parse(readFileSync(file, "utf8"));
    const runner = {
        folder, temp, push,
        get state() { return json(files.state); },
        set state(value) { writeFileSync(files.state, JSON.stringify(value)); },
        get card() { return json(temp("discord-card.json")); },
        /** The picture Chrome would have drawn, or the launcher from the emulator */
        drawn(name = picture) { writeFileSync(temp(name), Buffer.from("89504e470d0a1a0a00", "hex")); },
        step(operation, event = push, fails = false) {
            writeFileSync(files.event, JSON.stringify(event));
            writeFileSync(files.output, "");
            const result = spawnSync(process.execPath, ["--import", host, join(folder, ".github/scripts/discord-development.mjs"), operation], {
                encoding: "utf8",
                timeout: 20_000,
                env: {
                    ...process.env, FAKE_STATE: files.state, RUNNER_TEMP: join(folder, "temp"), GITHUB_EVENT_PATH: files.event, GITHUB_OUTPUT: files.output,
                    // Keeps the test offline: in Actions the script would ask git for the files a push without lists changed
                    GITHUB_ACTIONS: "", GITHUB_API_URL: "https://api.github.test", GH_TOKEN: "test-token", GITHUB_REPOSITORY: "moggcord/moggcord-mobile",
                    GITHUB_REPOSITORY_ID: "1", GITHUB_SERVER_URL: "https://github.com", GITHUB_SHA: revision,
                    DISCORD_WEBHOOK_URL: "https://discord.com/api/webhooks/1234/test-webhook",
                },
            });
            assert.equal(result.status !== 0, fails, result.stderr);
            return { log: result.stdout + result.stderr, output: Object.fromEntries(readFileSync(files.output, "utf8").split("\n").filter(Boolean).map(line => line.split("="))) };
        },
        /** What the workflow does with a posted message's ID: it keeps it as an artifact and restores it for the release */
        remember(branch = "main", repositoryId = 1) {
            const state = runner.state;
            const id = 7 + state.artifacts.length;
            // GitHub lists the latest first
            state.artifacts.unshift({ id, name: "discord-message-" + revision, expired: false,
                workflow_run: { id: id + 100, head_branch: branch, head_repository_id: repositoryId } });
            runner.state = state;
            mkdirSync(temp("discord-release"), { recursive: true });
            cpSync(temp("discord-message.json"), temp("discord-release/discord-message.json"));
        },
        publish(names = ["Moggcord-Android.apk", "Moggcord.ipa"], body = notes) {
            const state = runner.state;
            const base = repository + "/releases/download/v0.6.1/";
            state.releases["v0.6.1"] = { tag_name: "v0.6.1", draft: false, published_at: "2026-12-24T08:00:00Z", body,
                assets: names.map(name => ({ name, state: "uploaded", size: 10, browser_download_url: base + name })) };
            state.commits["v0.6.1"] = { sha: revision, commit: { message: subject + "\n\nDetails" } };
            runner.state = state;
            return { release: { tag_name: "v0.6.1" } };
        },
    };
    return runner;
}

/** The files a reader sees in the message: those its embed shows and Discord still has */
const visible = message => message.files.filter(file => message.embeds[0].image?.url.includes("/" + file.id + "/")).map(file => file.filename);
const releaseOf = message => message.embeds[0].fields?.find(field => field.name === "Release")?.value;

test("an update stays one message from its push to its last download, and keeps its picture", t => {
    const runner = checkout(t, { card: words, changed: ["package.json"] });
    assert.equal(runner.step("plan").output.send, "true");
    assert.deepEqual(runner.card, words);
    runner.drawn();
    assert.match(runner.step("post").log, /confirmed one update with its picture/);
    const [posted] = runner.state.messages;
    const [embed] = posted.embeds;
    assert.equal(embed.title, "Moggcord Mobile updated");
    assert.equal(embed.url, repository + "/compare/" + previous + "..." + revision);
    assert.equal(embed.description, "`Set the runtime version to 0.6.1`\n\n[View changes](" + embed.url + ")");
    assert.equal(embed.color, 0x808080);
    assert.equal(embed.footer.text, "main · aaaaaaa");
    assert.deepEqual(visible(posted), [picture]);
    assert.equal(posted.files[0].description, "Moggcord Mobile 0.6.1: Themes load on iOS again.");

    // Published: the same message gets the downloads, and its link leads to the release notes
    runner.remember();
    const event = runner.publish();
    assert.deepEqual(runner.step("lookup", event).output, { artifact_id: "7", run_id: "107" });
    assert.equal(runner.step("check", event).output.update, "true");
    assert.match(runner.step("edit", event).log, /Updated the Discord message for v0\.6\.1 with its picture/);
    let { messages } = runner.state;
    assert.equal(messages.length, 1);
    const base = repository + "/releases/download/v0.6.1/";
    assert.equal(releaseOf(messages[0]), "**v0.6.1**\n[Android APK](" + base + "Moggcord-Android.apk) · [iOS IPA](" + base + "Moggcord.ipa)");
    assert.equal(messages[0].embeds[0].description, "`Set the runtime version to 0.6.1`\n\n[View changes](" + repository + "/releases/tag/v0.6.1)");
    assert.equal(messages[0].embeds[0].url, embed.url);
    assert.deepEqual(visible(messages[0]), [picture]);
    assert.equal(messages[0].files.length, 1);
    assert.deepEqual(runner.step("check", event).output, {}, "nothing is left to add");

    // The iOS kit comes later, when no picture is drawn
    rmSync(runner.temp(picture));
    runner.publish(["Moggcord-Android.apk", "Moggcord.ipa", "Moggcord-Mobile-iOS-v0.6.1-kit.zip"]);
    runner.step("lookup", event);
    assert.equal(runner.step("check", event).output.update, "true");
    assert.match(runner.step("edit", event).log, /with its picture/);
    ({ messages } = runner.state);
    assert.match(releaseOf(messages[0]), /\[iOS kit\]\([^)]+-kit\.zip\)$/);
    assert.deepEqual(visible(messages[0]), [picture]);
});

test("a message that lost its picture gets it back", t => {
    const runner = checkout(t, { card: words, changed: ["package.json"] });
    runner.step("plan");
    runner.step("post");
    runner.remember();
    const event = runner.publish();
    runner.step("lookup", event);
    assert.match(runner.step("edit", event).log, /without a picture/);
    assert.equal(runner.step("check", event).output.update, "true");
    assert.match(runner.step("edit", event).log, /The next check tries again/);
    runner.drawn();
    runner.step("edit", event);
    assert.deepEqual(visible(runner.state.messages[0]), [picture]);
    assert.deepEqual(runner.step("check", event).output, {});
});

test("a push that changes nothing in the app gets no message", t => {
    const quiet = checkout(t, { changed: [".github/scripts/discord-development.mjs", "tests/screen.test.mjs", "docs/release-card.json", "README.md", "scripts/render-release-card.mjs"] });
    const { log, output } = quiet.step("plan");
    assert.match(log, /changes nothing in the app/);
    assert.deepEqual(output, {});
    assert(!existsSync(quiet.temp("discord-card.json")));
    for (const file of ["shared/screen.js", "runtime/src/index.ts", "android/loader/build.gradle", "ios/Loader.m", "package.json", "scripts/build.mjs", "tools/ipa-kit/src/main.rs"]) {
        assert.equal(checkout(t, { changed: ["README.md", file] }).step("plan").output.send, "true", file);
    }
});

test("a push without words of its own shows its subject and what it changed", t => {
    const released = { releases: { "v0.6.1": { tag_name: "v0.6.1", draft: false } }, commits: { "v0.6.1": { sha: previous } } };
    // The words belong to a version that is out, so they are old news
    const plan = (options, launcher) => {
        const runner = checkout(t, { ...released, card: words, subject: "Close the restore question", ...options });
        if (launcher) runner.drawn("moggcord-android-launcher.png");
        assert.equal(runner.step("plan").output.send, "true");
        return runner.card;
    };
    const card = { version: "0.6.1", headline: ["Close the restore question."] };
    assert.deepEqual(plan({ changed: ["shared/screen.js"] }), card);
    assert.deepEqual(plan({ changed: ["android/loader/src/main/res/layout/launcher.xml"] }, true), { ...card, image: "moggcord-android-launcher.png" });
    assert.deepEqual(plan({ changed: ["android/loader/src/main/res/layout/launcher.xml"] }), card, "the emulator had no screenshot");
    assert.deepEqual(plan({ changed: ["runtime/src/plugins/themeLibrary/bundled-catalog.json"] }), { ...card, screen: "themes" });
    assert.deepEqual(plan({}), card, "GitHub left out what the push changed");
    assert.deepEqual(plan({ subject: "Read backups from 0.6.1" }).headline, ["Read backups from 0.6.1."], "0.6.1 is out, so it isn't on its way");
    // Nobody wrote words for the next version yet
    const onItsWay = { version: "0.6.1", headline: ["0.6.1 is on its way."], screen: "home" };
    assert.deepEqual(plan({ releases: {}, card: undefined, subject: undefined, changed: ["package.json"] }), onItsWay);
    // GitHub's answer decides whether the words are old news; without one they stay out
    assert.deepEqual(plan({ githubDown: true, subject: undefined, changed: ["package.json"] }), onItsWay);
});

test("a release published before its push had a message posts it, once", t => {
    const runner = checkout(t, { changed: ["package.json"] });
    const event = runner.publish(["Moggcord-Android.apk", "Moggcord-Mobile-iOS-v0.6.1-kit.zip"]);
    assert.deepEqual(runner.step("lookup", event).output, { announce: "true", sha: revision });
    runner.drawn();
    assert.match(runner.step("announce", event).log, /confirmed one update with its picture/);
    const [message] = runner.state.messages;
    assert.equal(message.embeds[0].title, "Moggcord Mobile updated");
    assert.equal(message.embeds[0].url, repository + "/commit/" + revision);
    assert.equal(message.embeds[0].description, "`Set the runtime version to 0.6.1`\n\n[View changes](" + repository + "/releases/tag/v0.6.1)");
    assert.match(releaseOf(message), /^\*\*v0\.6\.1\*\*\n\[Android APK\]\([^)]+\) · \[iOS kit\]\([^)]+\)$/);
    assert.deepEqual(visible(message), [picture]);

    // The push comes too late, and the release finds its own message from then on
    assert.match(runner.step("plan").log, /its release posts this update/);
    runner.remember("v0.6.1");
    assert.deepEqual(runner.step("lookup", event).output, { artifact_id: "7", run_id: "107" });
    assert.deepEqual(runner.step("check", event).output, {});
    assert.equal(runner.state.messages.length, 1);
});

test("a release is posted as a new message on request, which later downloads go to", t => {
    const runner = checkout(t, { card: words, changed: ["package.json"] });
    runner.step("plan");
    runner.step("post");
    runner.remember();
    // The iOS key isn't part of this checkout, so the release itself tells the script what is out
    const event = { ...runner.publish(["Moggcord-Android.apk"]), inputs: { new_message: "true" } };
    assert.deepEqual(runner.step("lookup", event).output, { artifact_id: "7", run_id: "107", announce: "true", sha: revision });
    assert.match(runner.step("announce", event, true).log, /nothing was posted/);
    assert.equal(runner.state.messages.length, 1);
    runner.drawn();
    assert.match(runner.step("announce", event).log, /confirmed one update with its picture/);
    const [old, fresh] = runner.state.messages;
    assert.equal(fresh.embeds[0].url, old.embeds[0].url);
    assert.deepEqual(visible(fresh), [picture]);
    assert.deepEqual(visible(old), []);

    runner.remember();
    const later = runner.publish();
    assert.deepEqual(runner.step("lookup", { ...later, inputs: { new_message: "false" } }).output, { artifact_id: "8", run_id: "108" });
    runner.step("edit", later);
    assert.deepEqual(runner.state.messages[0], old, "the old message stays as it is");
    assert.match(releaseOf(runner.state.messages[1]), /iOS IPA/);
});

test("a release without words of its own shows what its notes start with", t => {
    const cardOf = body => {
        const runner = checkout(t);
        runner.step("lookup", runner.publish(undefined, body));
        return runner.card;
    };
    assert.deepEqual(cardOf(notes), { version: "0.6.1", headline: ["Smooth plugin header.", "No more box <around> the number."], text: "Also new: Third and Fourth." });
    const items = (...titles) => ["### New in 0.6.1", ...titles.map(title => "- **" + title + ":** The `title` slides **away**, see [the guide](https://example.com). More.")].join("\n");
    assert.deepEqual(cardOf(items("One")), { version: "0.6.1", headline: ["One."], text: "The title slides away, see the guide." });
    assert.deepEqual(cardOf(items("One", "Two", "Three")).text, "Also new: Three.");
    assert.deepEqual(cardOf(items("One", "Two", "Three", "Four", "Five", "Six", "Seven")).text, "Also new: Three, Four, Five and 2 more.");
    assert.deepEqual(cardOf("Small fixes."), { version: "0.6.1", headline: ["Version 0.6.1 is here."] });
});

test("scheduled checks find the message through the signed update, but never post one", t => {
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const { x, y } = publicKey.export({ format: "jwk" });
    const point = Buffer.concat([Buffer.from([4]), Buffer.from(x, "base64url"), Buffer.from(y, "base64url")]);
    const payload = Buffer.from(JSON.stringify({ schema: 1, platform: "ios", version: "0.6.1", revision }));
    const manifest = { payload: payload.toString("base64"), signature: sign("sha256", payload, privateKey).toString("base64") };
    const runner = checkout(t, { changed: ["package.json"], manifest });
    writeFileSync(join(runner.folder, "ios/UpdatePublicKey.h"), 'static const char *moggcord_update_key = "' + point.toString("base64") + '";\n');
    runner.publish();
    const { log, output } = runner.step("lookup", {});
    assert.match(log, /No Discord message for v0\.6\.1/);
    assert.deepEqual(output, {});
    runner.step("plan");
    runner.step("announce", {});
    // An artifact of another repository or branch is not this message
    runner.remember("someone-elses-branch");
    runner.remember("main", 2);
    assert.deepEqual(runner.step("lookup", {}).output, {});
    runner.remember("v0.6.1");
    assert.deepEqual(runner.step("lookup", {}).output, { artifact_id: "9", run_id: "109" });
});

/** Draws a card's page the way the workflow does, without the browser */
function draw(t, card, fails = false) {
    const folder = mkdtempSync(join(tmpdir(), "moggcord-release-card-"));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    writeFileSync(join(folder, "launcher.png"), Buffer.from("89504e470d0a1a0a00", "hex"));
    writeFileSync(join(folder, "card.json"), JSON.stringify(card));
    const drawn = spawnSync(process.execPath, [join(root, "scripts/render-release-card.mjs"), join(folder, "card.json"), join(folder, "card.html")], { encoding: "utf8" });
    assert.equal(drawn.status !== 0, fails, drawn.stderr);
    return fails ? drawn.stderr : readFileSync(join(folder, "card.html"), "utf8");
}

test("the picture shows its words, escaped, next to the panel of its version", t => {
    const html = draw(t, { version: "9.8.7", kind: "fix", headline: ["<b>One</b> & more", "Two", "Three"], text: "\"Text\"",
        facts: [{ label: "When?", text: "Now" }, { label: "No text" }], first: ["Decor", "MoreStickers"] });
    const count = JSON.parse(readFileSync(join(root, "shared/mobile-plugin-ids.json"), "utf8")).length;
    assert(html.includes("Moggcord <b>9.8.7</b> · Mobile"));
    assert(html.includes("<h1><span>&lt;b&gt;One&lt;/b&gt; &amp; more</span><span>Two</span></h1>"));
    assert(html.includes("&quot;Text&quot;"));
    assert.equal(html.match(/<dt>/g).length, 1);
    assert(html.includes('<body class="fix">'));
    assert(html.includes("Search " + count + " plugins"));
    assert(html.indexOf(">Decor<") > 0 && html.indexOf(">Decor<") < html.indexOf(">MoreStickers<") && html.indexOf(">MoreStickers<") < html.indexOf(">CustomProfile<"));
    assert(!/(?:src|href)="(?!data:)|url\((?!data:|&quot;data:|&quot;file:)/.test(html), "the page loads nothing from the internet");
});

test("the phone on the picture shows what the update is about", t => {
    const card = { version: "9.8.7", headline: ["One"] };
    assert(draw(t, { ...card, screen: "home" }).includes("v9.8.7"));
    assert(draw(t, { ...card, screen: "themes" }).includes("Themes for Discord"));
    assert(draw(t, { ...card, screen: "MessageLogger" }).includes("Turn off"));
    assert(draw(t, { ...card, screen: "server" }).includes("Disconnect All Voice"));
    assert(draw(t, { ...card, screen: "accounts" }).includes("Account Switcher"));
    assert(draw(t, { ...card, screen: "login" }).includes("Welcome back!"));
    assert(draw(t, { ...card, image: "launcher.png" }).includes('<img class="shot" src="data:image/png;base64,iVBORw0KGgoA"'));
    assert.match(draw(t, { ...card, screen: "NoSuchPlugin" }, true), /The phone can't show NoSuchPlugin/);
    assert.match(draw(t, { ...card, first: ["NoSuchPlugin"] }, true), /no plugin named NoSuchPlugin/);
    assert.match(draw(t, { ...card, version: "9.8.7\"><script>" }, true), /Invalid release version/);
    assert.match(draw(t, { version: "9.8.7", headline: [] }, true), /needs a headline/);
});

test("the words for the latest release can be drawn and fit the picture", t => {
    const card = JSON.parse(readFileSync(join(root, "docs/release-card.json"), "utf8"));
    draw(t, card);
    assert(card.headline.length <= 2 && card.headline.every(line => line.length <= 40), "two short lines");
    assert((card.text ?? "").length <= 170, "the text takes three lines at most");
    assert((card.facts ?? []).length <= 2 && (card.facts ?? []).every(({ label, text }) => label.length <= 26 && text.length <= 26), "two short facts side by side");
});
