// A phone with the page of AccountSwitcher, drawn like runtime/src/plugins/accountSwitcher, with made-up names, and Discord's login with the button the plugin adds
const person = (from, to) => `<i style="background:linear-gradient(140deg,${from},${to})"><svg viewBox="0 0 48 48" fill="#fff" opacity=".88"><circle cx="24" cy="19" r="8"/><path d="M8 48a16 14 0 0 1 32 0z"/></svg></i>`;
const gear = `<svg viewBox="0 0 24 24" width="20" height="20" fill="#fff"><path d="M19.400 13a7.500 7.500 0 0 0 0-2l2.100-1.600-2-3.500-2.500 1a7.600 7.600 0 0 0-1.700-1L15 3.300h-4l-.4 2.600a7.600 7.600 0 0 0-1.700 1l-2.500-1-2 3.500L6.600 11a7.500 7.500 0 0 0 0 2l-2.100 1.600 2 3.500 2.500-1a7.600 7.600 0 0 0 1.700 1l.4 2.600h4l.4-2.600a7.600 7.600 0 0 0 1.700-1l2.500 1 2-3.500zM13 15.500a3.500 3.500 0 1 1 0-7 3.500 3.500 0 0 1 0 7z"/></svg>`;
const accounts = [["Mia", "#6a7cff", "#c58bff", "Aug 11, 2026"], ["mia.alt", "#ff7ab0", "#ffb36b", "Aug 20, 2026"], ["sleepyfox", "#27c2a0", "#3a6bff", "Aug 29, 2026"], ["nightshift", "#4a4e69", "#9a8c98", "Sep 7, 2026"]];

export const accountStyles = `
.switcher{flex:1;min-height:0;display:flex;flex-direction:column;background:#1c1d22;color:#dfe0e2}
.switcher nav{position:relative;padding:12px;background:#121214;text-align:center;font-size:17px;font-weight:700}
.switcher nav svg{position:absolute;left:18px;top:13px;width:20px;height:20px}
.switcher header{display:flex;align-items:center;justify-content:space-between;padding:12px 16px 16px;background:#121214;border-bottom:1px solid #2b2c32;font-size:20px;font-weight:750}
.switcher header span{display:grid;padding:8px;border-radius:6px;background:#4f545c}
.saved{flex:1;min-height:0;padding:14px 16px 0}
.saved h4{margin:0 0 12px;color:#96979e;font-size:14px;font-weight:700}
.saved section{display:flex;align-items:center;gap:12px;margin-bottom:11px;padding:11px 12px;border:2px solid transparent;border-radius:12px;background:#26272d}
.saved section.now{border-color:#7289da;background:#7289da20}
.saved i{width:48px;height:48px;flex:none;border-radius:50%;overflow:hidden}.saved i svg{display:block}
.saved p{flex:1;min-width:0;margin:0;color:#96979e;font-size:12px;font-weight:500;line-height:18px}
.saved p b{display:block;color:#dfe0e2;font-size:16px;font-weight:700;line-height:20px}.saved p em{color:#43b581;font-style:normal}
.saved div{display:grid;gap:6px;justify-items:end;color:#fff;font-size:12px;font-weight:700;line-height:16px}
.saved div span{min-width:56px;padding:6px 12px;border-radius:6px;background:#4f545c;text-align:center}.saved div span+span{background:#f04747}
.switcher footer{padding:12px 16px 24px;background:#121214;border-top:1px solid #2b2c32}
.switcher footer span{display:block;padding:15px;border-radius:8px;background:#7289da;color:#fff;text-align:center;font-size:18px;font-weight:700}
.login{position:relative;flex:1;min-height:0;padding:84px 16px 0;background:#1c1d22;color:#dfe0e2;text-align:center;font-size:14px}
.login u{position:absolute;right:12px;top:12px;display:grid;place-items:center;width:40px;height:40px;border-radius:50%;background:#3a3b43;box-shadow:0 0 0 5px #7289da40}
.login h3{margin:0 0 8px;color:#fff;font-size:26px;font-weight:800}.login p{margin:0 0 30px;color:#b5b6bc;font-size:15px}
.login label{display:block;margin-bottom:22px;color:#b5b6bc;text-align:left;font-weight:600}.login label i{display:block;height:50px;margin-top:8px;border:1px solid #3a3b43;border-radius:12px;background:#121214}
.login small{display:block;margin:-10px 0 26px;color:#7da2ff;text-align:left;font-size:13px}
.login b{display:block;padding:15px;border-radius:12px;background:#5865f2;color:#fff;font-size:16px}.login b+em{display:block;margin:16px 0;color:#96979e;font-style:normal}.login em+b{background:#2b2c33}`;

export const accountPage = () => `<div class="switcher"><nav><svg viewBox="0 0 24 24" fill="none" stroke="#b5b6bc" stroke-width="2.200" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12H4M11 5l-7 7 7 7"/></svg>Account Switcher</nav>`
    + `<header>Account Switcher<span>${gear}</span></header><div class="saved"><h4>SAVED ACCOUNTS (${accounts.length})</h4>`
    + accounts.map(([name, from, to, date], index) => `<section${index ? "" : ` class="now"`}>${person(from, to)}<p><b>${index + 1}. ${name}</b>${index ? "Tap avatar to switch" : "<em>✓ Current Account</em>"}<br>Added: ${date}</p><div><span>Copy Token</span><span>Remove</span></div></section>`).join("")
    + `</div><footer><span>+ Add Account</span></footer></div>`;

export const loginPage = () => `<div class="login"><u><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="#fff" stroke-width="2.600" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></u>`
    + `<h3>Welcome back!</h3><p>We're so excited to see you again!</p><label>Email or Phone Number<i></i></label><label>Password<i></i></label><small>Forgot your password?</small>`
    + `<b>Log In</b><em>or</em><b>Log in with Passkey</b></div>`;
