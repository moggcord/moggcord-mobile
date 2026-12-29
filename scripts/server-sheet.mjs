// A phone with the sheet Discord opens when you long-press a server, and the row Moggcord adds to it. The sheet is
// Discord's own and not part of Moggcord's panel, so unlike the other screens it is drawn here, with made-up names.
const solid = path => `<svg viewBox="0 0 24 24" fill="currentColor"><path d="${path}"/></svg>`;
const line = paths => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;

const speaker = line(`<path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.500 8.500a5 5 0 0 1 0 7M18.500 5.500a9 9 0 0 1 0 13"/>`);
const hangUp = solid("M12 8.500c-3.600 0-7 .9-9.700 2.700-.8.500-1 1.500-.6 2.300l1.500 2.900c.4.800 1.300 1.100 2.100.8l3-1.200c.6-.2 1-.8 1-1.500v-1.800c1.800-.4 3.600-.4 5.400 0v1.800c0 .7.4 1.300 1 1.500l3 1.200c.8.300 1.700 0 2.100-.8l1.500-2.900c.4-.8.200-1.800-.6-2.300C19 9.400 15.600 8.500 12 8.500z");
const rows = {
    "Mark As Read": line(`<path d="m2.500 12.500 4.500 4.500L16 7.500M12 16.500l1 .5 8.500-9.500"/>`),
    "Invite People": line(`<circle cx="10" cy="8" r="3.500"/><path d="M3.500 19.500c.6-3.600 3-5.500 6.500-5.500s5.900 1.900 6.500 5.500M18.500 8v6M15.500 11h6"/>`),
    "Notification Settings": line(`<path d="M6 16.500V11a6 6 0 0 1 12 0v5.500l1.500 2h-15zM10 21h4"/>`),
    "Privacy Settings": line(`<path d="M12 3 5 6v5.500c0 4.500 2.900 7.700 7 9.500 4.100-1.800 7-5 7-9.500V6z"/>`)
};
const colors = ["#5865f2", "#757e8a", "#3ba55c", "#faa61a", "#ed4245", "#eb459f"];
const avatar = color => `<i style="background:${color}">${solid("M12 12.500a3.700 3.700 0 1 0 0-7.400 3.700 3.700 0 0 0 0 7.400zM5 19.500c.500-3.600 3.200-5.400 7-5.400s6.500 1.800 7 5.400z")}</i>`;

export const sheetStyles = `
.server{flex:1;min-height:0;position:relative;display:flex;background:#121318;color:#dfe1e6;font-size:15px;font-weight:500}
.server svg{width:20px;height:20px;display:block;flex:none}
.rail{width:66px;flex:none;padding:12px 0;display:flex;flex-direction:column;align-items:center;gap:10px;background:#0b0c10}
.rail b{width:46px;height:46px;border-radius:15px;display:grid;place-items:center;font-size:15px;font-weight:700;color:#fff}
.channels{flex:1;min-width:0;padding:16px 14px 0;background:#17181e;border-radius:22px 0 0 0}
.channels h2{margin:0 0 14px;font-size:18px;font-weight:750;letter-spacing:-.02em}
.voice{display:flex;align-items:center;gap:8px;color:#fff;font-weight:600}
.voice em{margin-left:auto;padding:3px 9px;border-radius:9px;background:#ed42452e;color:#ff8b8f;font-style:normal;font-size:13px;font-weight:700}
.people{margin:9px 0 0 28px;display:grid;gap:7px;color:#a9adb8;font-size:14px}
.people div{display:flex;align-items:center;gap:9px}
.people i{width:24px;height:24px;flex:none;border-radius:50%;display:grid;place-items:center;color:#fff}.people i svg{width:18px;height:18px}
.shade{position:absolute;inset:0;background:#0000005c}
.pull{position:absolute;left:0;right:0;bottom:0;padding:10px 14px 26px;border-radius:26px 26px 0 0;background:#1f2027;box-shadow:0 -18px 50px #000a}
.pull>u{display:block;width:38px;height:4px;margin:0 auto 14px;border-radius:9px;background:#4a4c57}
.about{display:flex;align-items:center;gap:13px;margin:0 4px 15px}
.about b{width:52px;height:52px;border-radius:17px;display:grid;place-items:center;font-size:19px;font-weight:800;color:#fff}
.about h3{margin:0;font-size:20px;font-weight:750;letter-spacing:-.02em;color:#fff}.about p{margin:3px 0 0;color:#9a9da8;font-size:14px}
.group{margin-top:11px;border-radius:17px;background:#2a2b33}
.group div{display:flex;align-items:center;gap:14px;height:49px;padding:0 16px}
.group div+div{border-top:1px solid #ffffff0c}.group svg{color:#b9bcc6}
.group.ours{color:#ff7a80;font-weight:650;box-shadow:0 0 0 2px #8a94fe,0 0 34px #606cf48c}.group.ours svg{color:#ff7a80;width:22px;height:22px}`;

export function serverSheet() {
    const logo = `style="background:linear-gradient(140deg,#8a94fe,#b585fd)"`;
    const group = names => `<div class="group">${names.map(name => `<div>${rows[name]}${name}</div>`).join("")}</div>`;
    return `<div class="server"><div class="rail"><b ${logo}>NF</b><b style="background:#2c5f4a">CT</b><b style="background:#6a3f2a">B</b><b style="background:#2b3a63">LK</b></div>`
        + `<div class="channels"><h2>Nightfall</h2><div class="voice">${speaker}Lounge<em>47</em></div>`
        + `<div class="people">${["user48210", "user51377", "user09466", "user73518", "user20894", "user66105"].map((name, index) => `<div>${avatar(colors[index])}${name}</div>`).join("")}</div></div>`
        + `<div class="shade"></div><div class="pull"><u></u><div class="about"><b ${logo}>NF</b><div><h3>Nightfall</h3><p>47 people in voice</p></div></div>`
        + group(["Mark As Read", "Invite People", "Notification Settings"])
        + `<div class="group ours"><div>${hangUp}Disconnect All Voice</div></div>${group(["Privacy Settings"])}</div></div>`;
}
