import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// Renders the preview as CI would for a push event; without one it is the regular panel, also when tests run in CI
function render(t, event) {
  const folder = mkdtempSync(join(tmpdir(), "moggcord-panel-preview-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const output = join(folder, "panel.html");
  let eventPath = "";
  if (event) {
    eventPath = join(folder, "event.json");
    writeFileSync(eventPath, JSON.stringify(event));
  }
  const result = spawnSync(process.execPath, ["scripts/render-panel-preview.mjs", output],
    { encoding: "utf8", timeout: 60_000, env: { ...process.env, GITHUB_EVENT_PATH: eventPath, GITHUB_ACTIONS: "" } });
  assert.equal(result.status, 0, result.stderr);
  return readFileSync(output, "utf8");
}

test("the panel preview for Discord renders the real screen at the current version", t => {
  const html = render(t);
  const { version } = JSON.parse(readFileSync("package.json", "utf8"));
  // Home, the plugin menu and an open plugin, with the version from package.json
  for (const text of ["plugins running", "Find a plugin and make it yours.", "Turn off", "v" + version]) {
    assert(html.includes(text), "the preview shows " + text);
  }
  assert(!html.includes("Themes for Discord"));
});

test("a push that changed themes shows Discord with the bundled themes instead of an open plugin", t => {
  const html = render(t, { commits: [{ modified: ["runtime/src/lib/addons/themes/colors/mobile.ts"] }] });
  for (const text of ["plugins running", "Themes for Discord", "Purple Serenity", "Ukiyo", "data:image/jpeg;base64,"]) {
    assert(html.includes(text), "the preview shows " + text);
  }
  assert(!html.includes("Turn off"));
  assert.equal(html.match(/class="tile/g)?.length, 8);
  // A change to the gallery itself shows it; other pushes keep the open plugin
  assert(render(t, { commits: [{ added: ["scripts/theme-gallery.mjs"] }] }).includes("Themes for Discord"));
  assert(render(t, { commits: [{ modified: ["shared/screen.js"] }] }).includes("Turn off"));
});
