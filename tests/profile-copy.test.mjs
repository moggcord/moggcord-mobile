import assert from "node:assert/strict";
import test from "node:test";
import { nativeModule } from "./native-host.mjs";

const plain = value => JSON.parse(JSON.stringify(value));
const t = (text, vars = {}) => text.replace(/\{(\w+)\}/g, (_, key) => String(vars[key]));
const data = await nativeModule("runtime/src/plugins/customProfile/data.ts", { "@core/i18n": { tx: text => text } });
const card = await nativeModule("runtime/src/plugins/customProfile/card.ts", { "@core/i18n": { t }, "./data": data });

const ME = "111111111111111111";
const OTHER = "222222222222222222";
const DAY = 24 * 60 * 60 * 1000;
const monthsAgo = months => new Date(Date.now() - months * 30 * DAY - DAY).toISOString();
const createdOn = id => new Date(Math.floor(Number(id) / 4194304) + 1420070400000).toISOString().slice(0, 10);

function world(overrides = {}) {
  return { me: ME, stores: {}, sharedProfiles: {}, kept: [], saved: [], resets: [], toasts: [], errors: [], shared: 0, ...overrides };
}

const copyModule = state => nativeModule("runtime/src/plugins/customProfile/copy.ts", {
  "@core/i18n": { t },
  "@lib/api/assets": { findAssetId: name => name },
  "@lib/ui/toasts": { showToast: text => state.toasts.push(text) },
  "@metro": { findByProps: name => name === "fetchProfile" ? state.fetcher : undefined },
  "../common": { getStore: name => state.stores[name] },
  "../hooks": { snowflakeTime: id => Math.floor(Number(id) / 4194304) + 1420070400000, toastError: e => state.errors.push(e) },
  "./data": data,
  "./share": { shareMyProfile: async () => { state.shared++; } },
  "./store": {
    getProfileDataFor: id => state.sharedProfiles[id] ?? null,
    keepAsPreset: (id, name) => state.kept.push([id, name]),
    myId: () => state.me,
    resetAccount: id => state.resets.push(id),
    saveAccount: (id, saved) => state.saved.push([id, plain(saved)]),
  },
});

test("Copy this profile takes someone's Discord profile like Moggcord PC does", async () => {
  const { lookOfUser } = await copyModule(world());
  const user = {
    id: OTHER, username: "neon", globalName: "Neon", avatar: "a_" + "1".repeat(32), publicFlags: 64 | 2 ** 30,
    avatarDecorationData: { asset: "a_deco", skuId: "1144058844004233369" },
    collectibles: { nameplate: { skuId: "1349849614353829990", asset: "nameplates/x/", label: "Koi", palette: "crimson" } },
    displayNameStyles: { fontId: 2, effectId: 1, colors: [0xff0000] },
  };
  const profile = {
    bio: "hi there", pronouns: "they/them", banner: "b".repeat(32), themeColors: [0x112233, 0x445566], premiumType: 2,
    premiumSince: monthsAgo(13), premiumGuildSince: monthsAgo(7), profileEffect: { skuId: "1139323098643333937" },
    profileFrame: { skuId: "1385050947985342534" },
  };
  assert.deepEqual(plain(lookOfUser(user, profile, null)), {
    username: "neon", globalName: "Neon",
    avatar: `https://cdn.discordapp.com/avatars/${OTHER}/a_${"1".repeat(32)}.gif?size=512`,
    bio: "hi there", pronouns: "they/them", badgeFlags: 64, nitro: true, nitroLevel: 4, boostMonths: 3,
    createdAt: createdOn(OTHER),
    banner: `https://cdn.discordapp.com/banners/${OTHER}/${"b".repeat(32)}.png?size=600`,
    accentColor: 0x112233, accentColor2: 0x445566, decorationAsset: "1144058844004233369",
    profileEffectId: "1139323098643333937", profileFrameId: "1385050947985342534",
    nameplate: { skuId: "1349849614353829990", asset: "nameplates/x/", label: "Koi", palette: "crimson" },
    displayNameStyles: { fontId: 2, effectId: 1, colors: [0xff0000] },
  });
});

test("a copy without a picture gets Discord's default avatar, skips Custom Profile markers and keeps a shared look", async () => {
  const { lookOfUser } = await copyModule(world());
  const look = plain(lookOfUser({ id: OTHER, username: "plain", accentColor: 0xabcdef }, { banner: "moggcord_custom_banner", bio: "real" }, null));
  assert.equal(look.avatar, `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(OTHER) >> 22n) % 6n)}.png`);
  assert.equal(look.banner, undefined, "the marker of someone's Custom Profile banner isn't a picture");
  assert.equal(look.accentColor, 0xabcdef);
  assert.equal(look.nitroLevel, -1);
  assert.equal(look.boostMonths, -1);

  const shared = { bio: "their shared bio", banner: "https://cdn.discordapp.com/attachments/1/2/b.png", globalName: "Shared" };
  const copied = plain(lookOfUser({ id: OTHER, username: "plain" }, { bio: "real" }, shared));
  assert.equal(copied.bio, "their shared bio");
  assert.equal(copied.banner, shared.banner);
  assert.equal(copied.globalName, "Shared", "a profile someone shares is what everyone sees on them, so it's copied");
});

test("copying loads a profile that wasn't opened, keeps your own as a preset and isn't shared as yours", async () => {
  const state = world();
  let loaded;
  const real = { id: OTHER, username: "real", globalName: "Real Name", avatar: null };
  const clone = { ...real, username: "fake", __cp_origUser: real };
  state.stores.UserStore = { getUser: id => id === OTHER ? clone : undefined };
  state.stores.UserProfileStore = { getUserProfile: id => id === OTHER ? loaded : undefined };
  state.fetcher = { fetchProfile: async id => { loaded = { bio: "loaded for " + id }; } };
  const { copyUserProfile, removeCopy } = await copyModule(state);

  await copyUserProfile({ id: OTHER });
  assert.deepEqual(state.kept, [[ME, "My profile before copying"]]);
  assert.equal(state.saved.length, 1);
  const [id, saved] = state.saved[0];
  assert.equal(id, ME);
  assert.equal(saved.copiedUserId, OTHER);
  assert.equal(saved.username, "real", "the real user, not CustomProfile's clone of them");
  assert.equal(saved.bio, "loaded for " + OTHER);
  assert.deepEqual(state.toasts, ["Profile copied"]);
  assert.equal(state.shared, 1, "sharing runs again, which takes back the profile shared before the copy");

  removeCopy();
  assert.deepEqual(state.resets, [ME]);
  assert.deepEqual(state.toasts, ["Profile copied", "Profile Reset"]);

  const signedOut = world({ me: undefined });
  const copy = await copyModule(signedOut);
  await assert.rejects(copy.copyUserProfile({ id: OTHER }), /No account is logged in/);
  assert.throws(() => copy.removeCopy(), /No account is logged in/);
  assert.equal(signedOut.saved.length, 0);
});

test("your own profile is kept once as a preset before a copy replaces it, and a copy is never kept", async () => {
  const saved = { accounts: {}, enabled: {}, presets: {}, layouts: {} };
  const store = await nativeModule("runtime/src/plugins/customProfile/store.ts", {
    "@core/vendetta/storage": { awaitStorage: async () => { }, createMMKVBackend: () => saved, createStorage: backend => backend, wrapSync: storage => storage },
    "../common": { getStore: () => ({ getId: () => ME }) },
    "./data": data,
  });
  store.keepAsPreset(ME, "Before");
  assert.deepEqual(plain(store.presetsOf(ME)), [], "nothing set up, nothing to keep");

  store.saveAccount(ME, { bio: "mine", accentColor: 5 });
  store.keepAsPreset(ME, "My profile before copying, with a long name");
  store.keepAsPreset(ME, "Again");
  assert.deepEqual(plain(store.presetsOf(ME)), [{ name: "My profile before copying, with ", data: { bio: "mine", accentColor: 5 } }]);

  store.saveAccount(ME, { bio: "theirs", copiedUserId: OTHER });
  store.keepAsPreset(ME, "Copy");
  assert.equal(store.presetsOf(ME).length, 1);
});

test("a shared profile in the profiles channel reads as a card instead of its JSON", () => {
  const look = {
    globalName: "Neon Night", username: "neon", pronouns: "they/them", badgeFlags: 64, customBadgeIds: ["quest"], nitroLevel: 2,
    decorationAsset: "1144058844004233369", createdAt: "2016-05-13", bio: "line one\nline two " + "x".repeat(200),
  };
  const lines = card.profileCard(look, { username: "author" }).split("\n");
  assert.deepEqual(lines.slice(0, 3), ["🎨 Neon Night", "@neon · they/them", "2 badges · Nitro · Avatar decoration · Member since 2016-05-13"]);
  assert(lines[3].startsWith("“line one line two x") && lines[3].endsWith("…”"), lines[3]);
  assert.equal(lines[3].length, 142, "the bio is cut to its start");
  assert.equal(lines[4], "Long-press to copy or preview it.");

  assert.equal(card.profileCard({}, { username: "yu", globalName: "Yu" }), "🎨 Yu\n@yu\nLong-press to copy or preview it.");
  assert.deepEqual(plain(card.profileDetails({ nitro: true, profileEffectId: "1", profileFrameId: "2" })), ["Nitro", "Profile effect", "Profile frame"]);
});

test("a shared profile in the profiles channel is drawn as an embed like Moggcord PC's card", () => {
  const banner = "https://cdn.discordapp.com/attachments/1/2/banner.png?ex=1&is=2&hm=3";
  const attachments = [{ filename: "banner.png", url: banner, proxy_url: "https://media.discordapp.net/attachments/1/2/banner.png", width: 960, height: 384 }];
  const look = { globalName: "Neon Night", username: "neon", pronouns: "they/them", nitro: true, bio: "  line one\nline two  ", accentColor: 0x112233, banner };
  const embed = plain(card.profileEmbed(look, { id: OTHER, username: "author", avatar: "a".repeat(32) }, attachments));
  assert.equal(embed.type, "rich");
  assert.equal(embed.title, "Neon Night");
  assert.equal(embed.description, "@neon · they/them\nNitro\n\nline one\nline two");
  assert.equal(embed.color, 0x112233);
  assert.deepEqual(embed.thumbnail, { url: `https://cdn.discordapp.com/avatars/${OTHER}/${"a".repeat(32)}.png?size=128`, proxy_url: `https://cdn.discordapp.com/avatars/${OTHER}/${"a".repeat(32)}.png?size=128`, width: 128, height: 128 });
  assert.deepEqual(embed.image, { url: banner, proxy_url: attachments[0].proxy_url, width: 960, height: 384 }, "an uploaded banner keeps its own size and preview link");
  assert.equal(embed.footer.text, "Long-press to copy or preview it.");

  // Unset parts come from the author's own Discord profile, as on PC
  const own = plain(card.profileEmbed({}, { id: OTHER, username: "yu", globalName: "Yu", avatar: null }, [], "a_" + "b".repeat(32)));
  assert.equal(own.title, "Yu");
  assert.equal(own.description, "@yu");
  assert.equal(own.color, 0x5865f2);
  assert.equal(own.thumbnail, undefined, "no avatar of their own: Discord's default shows in the profile, not in the card");
  assert.equal(own.image.url, `https://cdn.discordapp.com/banners/${OTHER}/a_${"b".repeat(32)}.gif?size=600`);
  assert.equal(plain(card.profileEmbed({}, { id: OTHER, username: "yu" }, [], "not a hash")).image, undefined);
});
