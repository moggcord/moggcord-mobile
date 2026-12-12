// The picture of a release for its Discord announcement: the version, how many plugins it has and what's new, in
// the moggcord.cc look. The Discord workflow turns the page into a PNG with Chrome:
//
//     node scripts/render-release-card.mjs <release.json> <card.html>
//
// release.json is what that workflow's lookup wrote, of which this reads { version, highlights }.
import { readFileSync, writeFileSync } from "node:fs";

const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error("Usage: node scripts/render-release-card.mjs <release.json> <card.html>");
const { version, highlights } = JSON.parse(readFileSync(input, "utf8"));
if (!/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version ?? "")) throw new Error("Invalid release version.");
const plugins = JSON.parse(readFileSync(new URL("../shared/mobile-plugin-ids.json", import.meta.url), "utf8")).length;
const escape = text => String(text).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
// Four fit; the announcement's text lists them all
const news = (Array.isArray(highlights) ? highlights : []).filter(item => typeof item === "string" && item.trim()).slice(0, 4);

// The Midnight palette of shared/preferences.js
writeFileSync(output, `<!doctype html>
<html><head><meta charset="utf-8"><style>
html,body{margin:0;width:1200px;height:630px;overflow:hidden;background:#030407}
body{position:relative;color:#f5f7fb;font-family:"gg sans","Segoe UI",system-ui,"DejaVu Sans",sans-serif}
.glow{position:absolute;border-radius:50%}
.glow.one{left:-200px;top:-260px;width:960px;height:960px;background:radial-gradient(circle,#8ea4ff45 0%,#8ea4ff17 36%,transparent 68%)}
.glow.two{left:780px;top:250px;width:720px;height:720px;background:radial-gradient(circle,#bcbbfb2b 0%,transparent 64%)}
.card{position:absolute;inset:44px;box-sizing:border-box;padding:54px 64px;display:flex;flex-direction:column;border:1px solid #232738;
  border-radius:28px;background:linear-gradient(160deg,#0c0e17f0,#05060bf0);box-shadow:0 0 0 1px #ffffff08 inset,0 30px 80px #000}
.brand{font-size:22px;font-weight:700;letter-spacing:6px;text-transform:uppercase;color:#9aa2b6}
.version{margin:16px 0 0;font-size:136px;font-weight:800;line-height:1;letter-spacing:-2px;color:#e6edff;
  text-shadow:0 0 40px #8ea4ffa0,0 0 96px #8ea4ff60}
.pills{position:absolute;top:52px;right:60px;display:flex;gap:12px}
.pill{padding:10px 20px;border:1px solid #8eaaff61;border-radius:999px;background:#151826;color:#e6edff;font-size:20px;font-weight:700}
.news{margin-top:auto}
.label{margin-bottom:14px;font-size:22px;font-weight:700;color:#83a3ff}
ul{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:12px}
li{position:relative;padding-left:28px;font-size:27px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
li::before{content:"";position:absolute;left:0;top:12px;width:11px;height:11px;border-radius:50%;background:#83a3ff;box-shadow:0 0 14px #8ea4ff}
</style></head><body>
<div class="glow one"></div><div class="glow two"></div>
<div class="card">
<div class="pills"><span class="pill">${plugins} plugins</span><span class="pill">iOS &amp; Android</span></div>
<div class="brand">Moggcord Mobile</div>
<div class="version">${version}</div>
${news.length ? `<div class="news"><div class="label">New in this release</div><ul>${news.map(item => `<li>${escape(item)}</li>`).join("")}</ul></div>` : ""}
</div>
</body></html>
`);
