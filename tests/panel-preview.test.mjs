import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("the panel preview for Discord renders the real screen at the current version", t => {
  const folder = mkdtempSync(join(tmpdir(), "moggcord-panel-preview-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const output = join(folder, "panel.html");
  const result = spawnSync(process.execPath, ["scripts/render-panel-preview.mjs", output], { encoding: "utf8", timeout: 60_000 });
  assert.equal(result.status, 0, result.stderr);
  const html = readFileSync(output, "utf8");
  const { version } = JSON.parse(readFileSync("package.json", "utf8"));
  // Home, the plugin menu and an open plugin, with the version from package.json
  for (const text of ["plugins running", "Find a plugin and make it yours.", "Turn off", "v" + version]) {
    assert(html.includes(text), "the preview shows " + text);
  }
});
