import assert from "node:assert/strict";
import test from "node:test";
import { nativeModule } from "./native-host.mjs";

const plain = value => JSON.parse(JSON.stringify(value));
const data = await nativeModule("runtime/src/plugins/customProfile/data.ts", { "@core/i18n": { tx: text => text } });
const format = await nativeModule("runtime/src/plugins/customProfile/profileMessage.ts", { "./data": data });

const audio = { base64ToBytes: text => Uint8Array.from(Buffer.from(text, "base64")) };
const CDN = "https://cdn.discordapp.com/avatars/123/abc.png?size=512";
const ME = "111111111111111111";
const OTHER = "222222222222222222";

test("a profile saved on the phone is written as Moggcord PC's mcp1 message and reads back the same", () => {
  const profile = {
    username: "neon", globalName: "Neon Night", bio: "line one\nline two", pronouns: "they/them", accentColor: 0x5865f2,
    accentColor2: 0, badgeFlags: 1 | 64, customBadgeIds: ["quest", "gift_hero"], tieredBadges: { streaming: 3 },
    nitro: true, nitroLevel: 4, boostMonths: 2, createdAt: "2016-05-13", decorationAsset: "a_1234", avatar: CDN,
    profileEffectId: "1139323098643333937", email: "me@example.com", phone: "+49 123", copiedUserId: OTHER
  };
  const { content, fits, picturesLeftOut } = format.writeProfileMessage(profile);
  assert(content.startsWith("mcp1 {"), "the same prefix and JSON as Moggcord PC");
  assert(fits && !picturesLeftOut);
  for (const secret of ["me@example.com", "+49 123", OTHER]) assert(!content.includes(secret), "never shared: " + secret);

  const { email, phone, copiedUserId, ...shared } = profile;
  assert.deepEqual(plain(format.readProfileMessage(content, [])), shared);
  assert(format.isProfileMessage(content));
  for (const other of ["mcp2 {}", " mcp1 {}", "mcp1 not json", "mcp1 [1,2]", "mcp1 {\"email\":\"x@y.z\"}", 42, null]) {
    assert.equal(format.readProfileMessage(other), null, "not a profile: " + String(other));
  }
});

test("pictures picked on the phone go along as files like on PC, other links stay, and a long bio is shortened, then left out", () => {
  const phone = format.writeProfileMessage({ avatar: "data:image/jpeg;base64,AAAA", banner: "file:///sdcard/b.png", bio: "hi" });
  assert(phone.picturesLeftOut, "a file link can't be shared");
  assert.deepEqual(plain(phone.files), [{ name: "avatar.jpg", type: "image/jpeg", base64: "AAAA" }]);
  assert.deepEqual(JSON.parse(phone.content.slice(5)), { avatar: "att:avatar.jpg", bio: "hi" });
  const url = "https://cdn.discordapp.com/attachments/1/2/avatar.jpg?ex=1&is=2&hm=3&";
  assert.deepEqual(plain(format.readProfileMessage(phone.content, [{ filename: "avatar.jpg", url }])), { avatar: url, bio: "hi" });
  const both = format.writeProfileMessage({ avatar: "data:image/png;base64,AAAA", banner: "data:image/webp;base64,BBBB" });
  assert(!both.picturesLeftOut);
  assert.deepEqual(plain(both.files.map(file => file.name)), ["avatar.png", "banner.webp"]);
  assert.equal(format.writeProfileMessage({ avatar: "data:text/html;base64,AAAA" }).picturesLeftOut, true, "only pictures");

  const long = format.writeProfileMessage({ globalName: "Long", bio: "x".repeat(400), pronouns: "p".repeat(40) });
  assert(long.fits && long.content.length <= format.MAX_CONTENT);

  const trimmed = format.writeProfileMessage({ globalName: "Huge", bio: "y".repeat(1990) });
  assert(trimmed.fits && trimmed.content.length <= format.MAX_CONTENT, "the bio gives way so the rest fits");
  assert(JSON.parse(trimmed.content.slice(5)).bio.length < 1990);
  const tooLong = format.writeProfileMessage({ globalName: "z".repeat(2100), bio: "y" });
  assert(!tooLong.fits && !tooLong.content.includes('"bio"'), "without the bio it still doesn't fit");
});

test("a profile written by Moggcord PC, with uploaded pictures and its own fields, reads on the phone", () => {
  const message = 'mcp1 {"globalName":"PC user","avatar":"att:avatar.png","banner":"att:missing.png","nitroSince":"2020-01-31",'
    + '"profileFrameId":"1400000000000000000","nameplate":{"skuId":"1349849614353829990","asset":"nameplates/koi_pond/","label":"Koi","palette":"bubble_gum"},'
    + '"displayNameStyles":{"fontId":11,"effectId":2,"colors":[16711680,"red",255]}}';
  const read = format.readProfileMessage(message, [{ filename: "avatar.png", url: "https://cdn.discordapp.com/attachments/1/2/avatar.png?ex=1&is=2&hm=3&" }]);
  assert.deepEqual(plain(read), {
    globalName: "PC user", avatar: "https://cdn.discordapp.com/attachments/1/2/avatar.png?ex=1&is=2&hm=3&", nitroSince: "2020-01-31",
    profileFrameId: "1400000000000000000",
    nameplate: { skuId: "1349849614353829990", asset: "nameplates/koi_pond/", label: "Koi", palette: "bubble_gum" },
    displayNameStyles: { fontId: 11, effectId: 2, colors: [16711680, 255] }
  });
});

test("every field of someone else's profile is checked as strictly as on Moggcord PC", () => {
  const read = format.sanitizeShared({
    username: "x".repeat(33), globalName: String.fromCharCode(0x202E) + "evil" + String.fromCharCode(0x200B) + " name", bio: "keeps\nnew lines\u0007", pronouns: "   ",
    avatar: "https://cdn.discordapp.com/a.png\")", banner: "https://evil.example/b.png", oldName: 5,
    accentColor: 0x1000000, accentColor2: 1.5, badgeFlags: 1 | 4096 | (1 << 20), nitroLevel: 21, boostMonths: -1,
    createdAt: "2023-02-30", nitroSince: "soon", nitro: "yes", decorationAsset: "a b", profileEffectId: "12ab",
    profileFrameId: "1".repeat(26), email: "x@y.z", phone: "1", copiedUserId: "1",
    customBadgeIds: ["quest", "constructor", "__proto__", "toString", "1", "64", "quest", 7],
    tieredBadges: { streaming: 9, game_time: 10, account_age: -1, constructor: 1, __proto__: { polluted: 1 } },
    nameplate: { skuId: "1", asset: "../../x" }, displayNameStyles: { fontId: 1, effectId: 1, colors: [1, 2, 3, 4, 5] }
  });
  assert.deepEqual(plain(read), {
    globalName: "evil name", bio: "keeps\nnew lines", badgeFlags: 1, customBadgeIds: ["quest", "1", "64"], tieredBadges: { streaming: 9 }
  });
  assert.equal({}.polluted, undefined);
  assert.equal(format.sanitizeShared({ email: "x@y.z", avatar: "javascript:alert(1)" }), null, "nothing left is no profile");
  for (const raw of [null, "text", [], 1]) assert.equal(format.sanitizeShared(raw), null);
});

/** Starts sharing with Discord's API and stores stood in for, recording what was posted and deleted */
async function startSharing({ channel = [], published = {}, member = true, mine = () => null, adopt, downloads = {} } = {}) {
  const state = { posts: [], deletes: [], changes: [], uploads: [], adopted: [], listeners: new Map(), storage: { published } };
  const sharing = await nativeModule("runtime/src/plugins/customProfile/sharing.ts", {
    "@core/vendetta/storage": {
      awaitStorage: async () => { }, createMMKVBackend: () => ({}), createStorage: async () => state.storage, wrapSync: () => state.storage
    },
    "../common": {
      getStore: () => undefined,
      subscribe: (type, listener) => { state.listeners.set(type, listener); return () => state.listeners.delete(type); }
    },
    "../hooks": {
      getGuild: id => member && id === format.PROFILES_GUILD_ID ? { id } : undefined,
      async api(method, url, body) {
        if (method === "get") {
          const query = new URL(url, "https://discord.com");
          const after = query.searchParams.get("after");
          return after ? channel.filter(message => BigInt(message.id) > BigInt(after)) : channel;
        }
        if (method === "post" && url.endsWith("/attachments")) {
          return { attachments: body.files.map(file => ({ id: file.id, upload_url: `https://upload.example/${file.filename}`, upload_filename: `up/${file.filename}` })) };
        }
        if (method === "post") {
          state.posts.push({ url, body });
          const attachments = (body.attachments ?? []).map(file => ({ filename: file.filename, url: `https://cdn.discordapp.com/attachments/1/2/${file.filename}?ex=1&` }));
          return { id: "900000000000000000", content: body.content, attachments };
        }
        state.deletes.push(url);
      }
    },
    "./profileMessage": format,
    "../shared/audio": audio
  }, {
    setInterval: () => 0, clearInterval() { }, clearTimeout() { },
    async fetch(url, init) {
      if (init?.method === "PUT") {
        state.uploads.push({ url, type: init.headers["Content-Type"], bytes: [...init.body] });
        return { ok: true, status: 200 };
      }
      if (!(url in downloads)) return { ok: false, status: 404 };
      return { ok: true, status: 200, blob: async () => ({ data: downloads[url] }) };
    },
    FileReader: class {
      readAsDataURL(blob) { this.result = blob.data; this.onload(); }
    }
  });
  await sharing.startSharing({
    read: true, mine, changed: ids => state.changes.push(...ids), logger: { warn() { }, error(...args) { throw args[1]; } },
    adopt: adopt ?? (value => { state.adopted.push(value); return true; })
  });
  return { sharing, state };
}

test("reading the profiles channel keeps everyone's newest valid profile and follows new and deleted messages", async () => {
  const channel = [
    { id: "500000000000000003", author: { id: OTHER }, content: 'mcp1 {"globalName":"Newest"}' },
    { id: "500000000000000002", author: { id: ME }, content: "hello, not a profile" },
    { id: "500000000000000001", author: { id: OTHER }, content: 'mcp1 {"globalName":"Older"}' },
    { id: "500000000000000000", author: { id: ME }, content: 'mcp1 {"bio":"mine","email":"me@example.com"}' }
  ];
  const { sharing, state } = await startSharing({ channel });
  await sharing.syncSoon();
  assert.deepEqual(plain(sharing.getSharedProfile(OTHER)), { globalName: "Newest" });
  assert.deepEqual(plain(sharing.getSharedProfile(ME)), { bio: "mine" });
  assert.deepEqual(plain(state.storage.cache.profiles[OTHER]), { m: "500000000000000003", d: { globalName: "Newest" } });

  state.listeners.get("MESSAGE_CREATE")({ channelId: format.PROFILES_CHANNEL_ID,
    message: { id: "500000000000000004", author: { id: OTHER }, content: 'mcp1 {"globalName":"Live"}' } });
  assert.equal(sharing.getSharedProfile(OTHER).globalName, "Live");
  state.listeners.get("MESSAGE_CREATE")({ channelId: "1", message: { id: "500000000000000005", author: { id: OTHER }, content: 'mcp1 {"bio":"elsewhere"}' } });
  assert.equal(sharing.getSharedProfile(OTHER).globalName, "Live", "only the profiles channel counts");

  state.listeners.get("MESSAGE_DELETE")({ channelId: format.PROFILES_CHANNEL_ID, id: "500000000000000004" });
  assert.equal(sharing.getSharedProfile(OTHER), null);
  assert(state.changes.includes(OTHER));

  sharing.stopSharing();
  assert.equal(sharing.getSharedProfile(ME), null);
  assert.equal(state.listeners.size, 0);
});

test("saving posts one quiet mcp1 message, deletes the one it replaces, and taking the profile back deletes it", async () => {
  const channel = [{ id: "500000000000000000", author: { id: ME }, content: 'mcp1 {"bio":"old"}' }];
  const { sharing, state } = await startSharing({ channel, published: { [ME]: { f: "x", m: "400000000000000000" } } });
  await sharing.syncSoon();

  assert.equal(await sharing.publishProfile(ME, { bio: "new", email: "me@example.com", avatar: "data:image/png;base64,AAEC" }), "published");
  assert.equal(state.posts.length, 1);
  const [{ url, body }] = state.posts;
  assert.equal(url, `/channels/${format.PROFILES_CHANNEL_ID}/messages`);
  assert.deepEqual(plain(body), {
    content: 'mcp1 {"bio":"new","avatar":"att:avatar.png"}', flags: 4 | 4096, allowed_mentions: { parse: [] },
    attachments: [{ id: "0", filename: "avatar.png", uploaded_filename: "up/avatar.png" }]
  });
  assert.deepEqual(state.uploads, [{ url: "https://upload.example/avatar.png", type: "image/png", bytes: [0, 1, 2] }], "the picture's own bytes");
  assert.deepEqual(state.deletes.sort(), [
    `/channels/${format.PROFILES_CHANNEL_ID}/messages/400000000000000000`,
    `/channels/${format.PROFILES_CHANNEL_ID}/messages/500000000000000000`
  ]);
  assert.deepEqual(plain(sharing.getSharedProfile(ME)), { bio: "new", avatar: "https://cdn.discordapp.com/attachments/1/2/avatar.png?ex=1&" });
  assert.equal(state.storage.published[ME].m, "900000000000000000");

  state.deletes.length = 0;
  assert.equal(await sharing.publishProfile(ME, null), "published");
  assert.deepEqual(state.deletes, [`/channels/${format.PROFILES_CHANNEL_ID}/messages/900000000000000000`]);
  assert.equal(sharing.getSharedProfile(ME), null);

});

test("sharing waits for the Moggcord server and the channel's slow mode", async () => {
  const outside = await startSharing({ member: false });
  assert.equal(await outside.sharing.publishProfile(ME, { bio: "hi" }), "not-member");
  assert.equal(outside.state.posts.length, 0);

  const hooks = { attempts: 0 };
  const slow = await nativeModule("runtime/src/plugins/customProfile/sharing.ts", {
    "@core/vendetta/storage": { awaitStorage: async () => { }, createMMKVBackend: () => ({}), createStorage: async () => ({ published: {} }), wrapSync: () => ({ published: {} }) },
    "../common": { getStore: () => undefined, subscribe: () => () => { } },
    "../hooks": {
      getGuild: () => ({}),
      async api() {
        hooks.attempts++;
        throw { status: 429, body: { retry_after: 30 } };
      }
    },
    "./profileMessage": format,
    "../shared/audio": audio
  }, { setTimeout: () => 0, setInterval: () => 0, clearInterval() { }, clearTimeout() { } });
  assert.equal(await slow.publishProfile(ME, { bio: "hi" }), "later");
  assert(slow.sharingRetryAt() > Date.now() + 30000);
  assert.equal(hooks.attempts, 1);
});

test("a decoration is drawn from its shop product, and a 0.5.4 or 0.5.5 pick's asset is looked up for it", async () => {
  const SKU = "1144307957425778779";
  const BUNDLE = "1144307957425778000";
  const decoration = { type: 0, skuId: SKU, asset: "a_shopasset" };
  // Like Discord's catalog: a bundle lists the decoration among its items, with the decoration's own skuId
  const products = new Map([[BUNDLE, { skuId: BUNDLE, items: [{ type: 1, skuId: "1139323093991575696" }, decoration] }], [SKU, { skuId: SKU, items: [decoration] }]]);
  const drawn = [];
  // Like Discord: a decoration with a shop product is drawn from the shop, one without from its asset
  const getAvatarDecorationURL = opts => {
    drawn.push(opts);
    const { skuId, asset } = opts.avatarDecoration;
    return skuId ? `collectibles-shop/${skuId}/static` : `avatar-decoration-presets/${asset}.png`;
  };
  const decorations = await nativeModule("runtime/src/plugins/customProfile/decorations.ts", {
    "@metro": { findByProps: () => ({ getAvatarDecorationURL }) },
    "../common": { getStore: () => ({ products }) }
  });

  assert.deepEqual(plain(decorations.avatarDecoration(SKU)), { asset: "a_shopasset", skuId: SKU });
  assert.deepEqual(plain(decorations.avatarDecoration("a_shopasset")), { asset: "a_shopasset", skuId: SKU }, "a 0.5.4 or 0.5.5 pick finds its product, not a bundle with it");
  assert.deepEqual(plain(decorations.avatarDecoration("a_unknown")), { asset: "a_unknown" }, "an asset the shop doesn't have is drawn from the asset");
  assert.deepEqual(plain(decorations.avatarDecoration("1232071712695386162")), { asset: "1232071712695386162", skuId: "1232071712695386162" });

  assert.equal(decorations.decorationUrl(SKU, 48), `collectibles-shop/${SKU}/static`);
  assert.equal(decorations.decorationUrl("a_shopasset"), `collectibles-shop/${SKU}/static`);
  assert.equal(decorations.decorationUrl("a_unknown"), "avatar-decoration-presets/a_unknown.png");
  assert.deepEqual(plain(drawn[0]), { avatarDecoration: { asset: "a_shopasset", skuId: SKU }, size: 48, canAnimate: false });

  const shared = format.readProfileMessage(format.writeProfileMessage({ decorationAsset: SKU }).content, []);
  assert.equal(decorations.decorationUrl(shared.decorationAsset), `collectibles-shop/${SKU}/static`, "a shared profile's decoration reaches Discord");
});

test("a profile with only a display name style, nameplate or frame counts, so it is shown and shared like on PC", () => {
  assert.equal(data.hasAnyCustomData({}), false);
  const styles = { fontId: 16, effectId: 1, colors: [0x7a0906] };
  assert.equal(data.hasAnyCustomData({ displayNameStyles: styles }), true);
  assert.equal(data.hasAnyCustomData({ nameplate: { skuId: "1", asset: "a" } }), true);
  assert.equal(data.hasAnyCustomData({ profileFrameId: "2" }), true);
  const look = format.readProfileMessage(format.writeProfileMessage({ displayNameStyles: styles }).content, []);
  assert.equal(JSON.stringify(look.displayNameStyles), JSON.stringify(styles));
});

test("a profile saved on another device is taken in here, with its pictures kept, when nothing here waits to go out", async () => {
  const PICTURE = "https://cdn.discordapp.com/attachments/1/2/avatar.png?ex=1&";
  const channel = [{ id: "600000000000000000", author: { id: ME }, content: 'mcp1 {"bio":"from the PC","avatar":"att:avatar.png"}', attachments: [{ filename: "avatar.png", url: PICTURE }] }];
  let local = null;
  const { sharing, state } = await startSharing({
    channel, mine: () => ({ id: ME, data: local }), downloads: { [PICTURE]: "data:image/png;base64,iVBO" },
    adopt: value => { state.adopted.push(value); local = value; return true; }
  });
  await sharing.syncSoon();
  assert.deepEqual(plain(state.adopted), [{ bio: "from the PC", avatar: "data:image/png;base64,iVBO" }], "the picture outlives the PC's message");
  assert.equal(state.storage.published[ME].m, "600000000000000000");
  assert.equal(state.posts.length, 0, "nothing goes out again");

  // The PC saves again: the new message arrives live
  state.listeners.get("MESSAGE_CREATE")({ channelId: format.PROFILES_CHANNEL_ID,
    message: { id: "600000000000000001", author: { id: ME }, content: 'mcp1 {"bio":"changed"}' } });
  await sharing.syncSoon();
  assert.deepEqual(plain(state.adopted.at(-1)), { bio: "changed" });

  // Taken back on the PC: turned off here once the whole channel shows it's gone
  state.listeners.get("MESSAGE_DELETE")({ channelId: format.PROFILES_CHANNEL_ID, id: "600000000000000001" });
  await sharing.syncSoon();
  assert.equal(state.adopted.at(-1), null);
  assert.equal(state.storage.published[ME].m, undefined);
  sharing.stopSharing();
});

test("a change saved here that hasn't gone out, an older message or a copied look is never replaced from another device", async () => {
  const channel = [{ id: "600000000000000000", author: { id: ME }, content: 'mcp1 {"bio":"from the PC"}' }];
  const waiting = await startSharing({ channel, mine: () => ({ id: ME, data: { bio: "saved on the phone" } }) });
  await waiting.sharing.syncSoon();
  assert.deepEqual(waiting.state.adopted, [], "the phone's change goes out instead");

  const published = { [ME]: { f: await sharedFingerprint(null), m: "700000000000000000", c: format.PROFILES_CHANNEL_ID } };
  const older = await startSharing({ channel, mine: () => ({ id: ME, data: null }), published });
  await older.sharing.syncSoon();
  assert.deepEqual(older.state.adopted, [], "the phone shared later");

  const copied = await startSharing({ channel, mine: () => ({ id: ME, data: null }), adopt: () => false });
  await copied.sharing.syncSoon();
  assert.equal(copied.state.storage.published[ME], undefined, "a look copied from someone else stays, and nothing is noted as taken in");
});

/** What sharing notes for a profile it shared, worked out the way it does */
async function sharedFingerprint(data) {
  const probe = await startSharing({ mine: () => ({ id: ME, data }) });
  await probe.sharing.publishProfile(ME, data);
  return probe.state.storage.published[ME].f;
}
