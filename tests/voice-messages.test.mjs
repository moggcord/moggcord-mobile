// VoiceMessages turns sound into Ogg Opus on the phone and sends it the way Discord sends voice messages; VoiceDownload
// saves them as MP3, MP4 or the original. The converter runs here as the app runs it: bundled with libopus in asm.js,
// in a context without Node, so the build takes the same path it takes in Hermes.
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import { nativeModule } from "./native-host.mjs";

const i18n = {
  t: (text, vars) => vars ? text.replace(/\{(\w+)\}/g, (match, key) => key in vars ? String(vars[key]) : match) : text,
  tx: text => text
};
const jsx = (type, props, key) => ({ type, props, key });
const same = (actual, expected, message) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected, message);

/** shared/transcode.ts with everything it uses, as the app bundles it, run without Node's globals */
async function loadTranscode() {
  const output = await build({
    entryPoints: ["runtime/src/plugins/shared/transcode.ts"], bundle: true, write: false, format: "cjs", platform: "neutral",
    mainFields: ["main"], logLevel: "silent", define: { window: "globalThis" },
    alias: { fs: "./runtime/shims/emptyModule.ts", path: "./runtime/shims/emptyModule.ts" },
    plugins: [{ name: "i18n", setup(builder) {
      builder.onResolve({ filter: /^@core\/i18n$/ }, () => ({ path: "i18n", namespace: "i18n" }));
      builder.onLoad({ filter: /.*/, namespace: "i18n" }, () => ({
        contents: "export const t = (s, v) => v ? s.replace(/\\{(\\w+)\\}/g, (m, k) => k in v ? String(v[k]) : m) : s;", loader: "js"
      }));
    } }]
  });
  const context = vm.createContext({ module: { exports: {} }, console, setTimeout, Uint8Array, Float32Array, Int16Array });
  context.exports = context.module.exports;
  vm.runInContext(output.outputFiles[0].text, context);
  return context.module.exports;
}

const audio = await nativeModule("runtime/src/plugins/shared/audio.ts", {});
const transcode = await loadTranscode();

/** A WAV file of a tone that rises and falls, so a shifted or garbled copy doesn't match it */
function wav({ rate = 44100, channels = 2, bits = 16, seconds = 1.5 } = {}) {
  const frames = Math.round(rate * seconds);
  const bytes = bits / 8;
  const data = Buffer.alloc(frames * channels * bytes);
  const signal = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    const time = i / rate;
    signal[i] = 0.5 * Math.sin(2 * Math.PI * (300 + 200 * Math.sin(2 * Math.PI * 1.3 * time)) * time) * Math.min(1, time * 8);
    for (let c = 0; c < channels; c++) {
      const at = (i * channels + c) * bytes;
      if (bits === 16) data.writeInt16LE(Math.round(signal[i] * 32767), at);
      else data[at] = Math.round(signal[i] * 127) + 128;
    }
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0); header.writeUInt32LE(36 + data.length, 4); header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * channels * bytes, 28); header.writeUInt16LE(channels * bytes, 32);
  header.writeUInt16LE(bits, 34); header.write("data", 36); header.writeUInt32LE(data.length, 40);
  return { file: new Uint8Array(Buffer.concat([header, data])), signal, rate };
}

/** Every page of an Ogg file, its checksum checked against the specification's CRC */
function oggPages(bytes) {
  const b = Buffer.from(bytes);
  const crc = page => {
    let c = 0;
    for (const x of page) {
      c ^= x << 24;
      for (let j = 0; j < 8; j++) c = c & 0x80000000 ? (c << 1) ^ 0x04C11DB7 : c << 1;
      c >>>= 0;
    }
    return c;
  };
  const pages = [];
  for (let at = 0; at < b.length;) {
    assert.equal(b.toString("latin1", at, at + 4), "OggS", "a page starts at " + at);
    const count = b[at + 26];
    let size = 27 + count;
    for (let i = 0; i < count; i++) size += b[at + 27 + i];
    const page = Buffer.from(b.subarray(at, at + size));
    const stored = page.readUInt32LE(22);
    page.writeUInt32LE(0, 22);
    assert.equal(crc(page), stored, "page " + pages.length + "'s checksum");
    pages.push({ flags: b[at + 5], granule: Number(b.readBigUInt64LE(at + 6)), serial: b.readUInt32LE(at + 14), sequence: b.readUInt32LE(at + 18) });
    at += size;
  }
  return pages;
}

/** How alike two signals are at the best shift up to `maxLag` samples, from -1 to 1 */
function likeness(a, b, maxLag = 0) {
  let best = -1;
  for (let lag = 0; lag <= maxLag; lag++) {
    let xy = 0, xx = 0, yy = 0;
    for (let i = 2000; i < Math.min(a.length, b.length - lag) - 2000; i++) {
      xy += a[i] * b[i + lag]; xx += a[i] * a[i]; yy += b[i + lag] * b[i + lag];
    }
    best = Math.max(best, xy / Math.sqrt(xx * yy));
  }
  return best;
}

test("a WAV file becomes the Ogg Opus voice message Discord's apps record: one channel at 48 kHz, every page checked", async () => {
  const { file, signal, rate } = wav();
  const steps = [];
  const voice = await transcode.toVoiceMessage(file, done => steps.push(done));
  assert.equal(voice.converted, true);
  assert.ok(Math.abs(voice.duration - 1.5) < 0.001, "length " + voice.duration);
  assert.ok(steps.length > 0 && steps.every((s, i) => i === 0 || s >= steps[i - 1]) && steps.at(-1) === 1, "progress only goes up, to 1");

  const pages = oggPages(voice.bytes);
  assert.equal(pages[0].flags, 2, "the first page begins the stream");
  assert.equal(pages.at(-1).flags & 4, 4, "the last page ends it");
  assert.ok(pages.every(p => p.serial === pages[0].serial));
  same(pages.map(p => p.sequence), pages.map((_, i) => i));
  const { packets, granule } = audio.readOgg(voice.bytes);
  const head = audio.opusHead(packets[0]);
  same([head.channels, head.preSkip, head.inputRate, head.family], [1, 312, 48000, 0]);
  assert.equal(Buffer.from(packets[1].subarray(0, 8)).toString(), "OpusTags");
  assert.equal(granule, 312 + 72000, "the last granule ends the sound where the file ended");
  assert.ok(packets.slice(2).every(p => audio.opusSamples(p) === 960), "20 ms packets");

  const waveform = Buffer.from(voice.waveform, "base64");
  assert.ok(waveform.length >= 32 && waveform.length <= 256, "Discord's waveform size");
  assert.ok(Math.max(...waveform) > 200, "the waveform's loudest bar is near the top");

  // Decoded again, it's the same sound, starting where the file started
  const back = await transcode.decodeOggOpus(voice.bytes, () => { });
  assert.equal(back.rate, 48000);
  assert.equal(back.samples.length, 72000);
  const source = transcode.resample({ rate, samples: signal });
  assert.ok(likeness(source, back.samples) > 0.97, "the voice message sounds like the file");
});

test("8-bit and other rates convert too, and Ogg Opus is sent as it is", async () => {
  const { file } = wav({ rate: 22050, channels: 1, bits: 8, seconds: 1 });
  const voice = await transcode.toVoiceMessage(file);
  assert.ok(Math.abs(voice.duration - 1) < 0.001);
  oggPages(voice.bytes);

  const again = await transcode.toVoiceMessage(voice.bytes);
  assert.equal(again.converted, false);
  assert.equal(again.bytes, voice.bytes, "not converted twice");
  assert.ok(Math.abs(again.duration - 1) < 0.01);
});

test("files that aren't sound Moggcord reads are refused with a message to show", async () => {
  await assert.rejects(transcode.toVoiceMessage(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])), /can't be turned into a voice message/);
  const flac = new Uint8Array(64);
  flac.set([0x66, 0x4C, 0x61, 0x43]);
  await assert.rejects(transcode.toVoiceMessage(flac), /Use MP3, WAV, OGG, M4A, MP4 or MOV/);
  // A video without a sound track
  const box = (type, ...parts) => {
    const body = Buffer.concat(parts.map(p => Buffer.from(p)));
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length + 8);
    head.write(type, 4);
    return Buffer.concat([head, body]);
  };
  const silent = box("ftyp", Buffer.from("isom\0\0\0\0isom"));
  await assert.rejects(transcode.toVoiceMessage(new Uint8Array(Buffer.concat([silent, box("moov"), box("mdat")]))), /no sound|can't be turned/);
});

test("a voice message saves as an MP3 that decodes to the same sound, and as an MP4 with the same Opus packets", async () => {
  const { file, signal, rate } = wav({ seconds: 2 });
  const voice = await transcode.toVoiceMessage(file);
  const mp3 = await transcode.toMp3(voice.bytes);
  assert.equal(audio.sniffAudio(mp3), "mp3");
  const info = audio.audioInfo(mp3);
  assert.ok(Math.abs(info.duration - 2) < 0.1, "MP3 length " + info.duration);
  const decoded = await transcode.decodeSound(mp3, () => { });
  // LAME's encoder delay shifts the sound by about a thousand samples
  assert.ok(likeness(transcode.resample({ rate, samples: signal }), transcode.resample(decoded), 2000) > 0.95, "the MP3 sounds like the file");
  assert.equal(await transcode.toMp3(mp3), mp3, "an MP3 stays as it is");

  const mp4 = audio.oggOpusToMp4(voice.bytes);
  const mp4Info = audio.audioInfo(mp4);
  assert.equal(mp4Info.kind, "mp4");
  // The track's own length counts the encoder's look-ahead, which the edit list skips when it plays
  assert.ok(Math.abs(mp4Info.duration - 2) < 0.05, "MP4 length " + mp4Info.duration);
  const text = Buffer.from(mp4).toString("latin1");
  assert.ok(text.includes("Opus") && text.includes("dOps") && text.includes("elst"), "an Opus track that skips the pre-skip");
});

// ---------------------------------------------------------------------------------------------------------------------
// The plugins
// ---------------------------------------------------------------------------------------------------------------------

function world() {
  const w = {
    toasts: [], api: [], fetches: [], dispatched: [], chooses: [], alerts: [], commands: new Map(), chatButtons: new Map(),
    toolbox: new Map(), actions: new Map(), saved: [], channels: { chan: { id: "chan", guild_id: "guild" }, dm: { id: "dm" } },
    stores: {}, current: "chan",
    respond: (method, url) => url.endsWith("/attachments")
      ? { attachments: [{ id: 0, upload_url: "https://upload.example/slot", upload_filename: "uploads/abc/voice-message.ogg" }] }
      : { id: "sent" },
  };
  w.globals = {
    async fetch(url, init) {
      w.fetches.push({ url, init });
      return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array([79, 103, 103, 83]).buffer };
    }
  };
  w.modules = (extra = {}) => ({
    "@core/i18n": i18n,
    "@core/files": {
      openFile: async () => { throw new Error("no picker here"); },
      isCancelled: e => e?.code === "OPERATION_CANCELED",
      saveBinaryFile: async (name, base64, type) => { w.saved.push({ name, base64, type }); return "saved"; },
    },
    "@lib/api/assets": { findAssetId: name => name },
    "@lib/api/native/modules": { NativeFileModule: {} },
    "@lib/ui/toasts": { showToast: text => w.toasts.push(text) },
    "@lib/ui/alerts": { openAlert: (key, element) => w.alerts.push({ key, element }) },
    "@metro/common/components": { AlertModal: "AlertModal", AlertActions: "AlertActions", AlertActionButton: "AlertActionButton" },
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
    "../api": { definePlugin: definition => definition },
    "../bigFileUpload/upload": { pickFile: async () => undefined },
    "../common": {
      addChatButton(button) { w.chatButtons.set(button.key, button); return () => w.chatButtons.delete(button.key); },
      addToolboxAction(key, action) { w.toolbox.set(key, action); return () => w.toolbox.delete(key); },
      dispatchSoon: action => w.dispatched.push(action),
      getChatInputActionButton: () => "ActionButton",
      getStore: name => w.stores[name],
    },
    "../hooks": {
      async api(method, url, body) { w.api.push({ method, url, body }); return w.respond(method, url, body); },
      addMessageAction(action) { w.actions.set(action.key, action); return () => w.actions.delete(action.key); },
      command(def) { w.commands.set(def.name, def); return () => w.commands.delete(def.name); },
      currentChannelId: () => w.current,
      describeError: e => String(e?.message ?? e),
      generatedIcon: name => name + "Component",
      getChannel: id => w.channels[id],
      isAndroid: () => true,
      localSnowflake: () => "1234567890",
    },
    "../shared/audio": audio,
    "../shared/navigation": { BUTTON_OPTIONS: [{ label: "Hidden", value: "none" }, { label: "Left", value: "left" }, { label: "Right", value: "right" }] },
    "../shared/transcode": { MAX_SECONDS: 900, soundLength: () => 3, toVoiceMessage: transcode.toVoiceMessage, toMp3: transcode.toMp3 },
    "../ui/dialogs": { choose: (title, choices, onPick) => w.chooses.push({ title, choices, onPick }) },
    ...extra,
  });
  return w;
}

async function startPlugin(path, w, settings = {}) {
  const module = await nativeModule(path, w.modules(), w.globals);
  const plugin = module.default;
  plugin.store = { ...Object.fromEntries(Object.entries(plugin.settings ?? {}).map(([key, setting]) => [key, setting.default])), ...settings };
  const cleanups = [];
  await plugin.start({ store: plugin.store, cleanup: (...fns) => cleanups.push(...fns.filter(Boolean)), logger: { error() { }, warn() { } } });
  return { plugin, module, stop: () => cleanups.splice(0).reverse().forEach(fn => fn()) };
}

const VOICE = "runtime/src/plugins/voiceMessages/index.tsx";
const DOWNLOAD = "runtime/src/plugins/voiceDownload/index.ts";

test("VoiceMessages sits at the far right of the chat bar, in the toolbox and as /voicemessage", async () => {
  const w = world();
  const { plugin, stop } = await startPlugin(VOICE, w);
  same([plugin.id, plugin.name, plugin.icon, plugin.tags], ["moggcord.voice-messages", "VoiceMessages", "MicrophoneIcon", ["Voice", "Media"]]);
  const manifest = readFileSync("runtime/src/plugins/manifest.ts", "utf8");
  assert.match(manifest, /\{ id: "moggcord\.voice-messages", name: "VoiceMessages", icon: "MicrophoneIcon", tags: \["Voice", "Media"\], hasSettings: true \}/);
  assert.match(manifest, /"moggcord\.voice-messages": \(\) => require\("\.\/voiceMessages"\)/);
  const descriptions = JSON.parse(readFileSync("runtime/src/plugins/descriptions.json", "utf8"));
  assert.equal(descriptions["moggcord.voice-messages"], plugin.description);

  const button = w.chatButtons.get("voice-messages");
  assert.equal(button.side(), "right");
  assert.equal(button.last, true, "after Discord's own buttons");
  assert.equal(button.render().props.IconComponent, "MicrophoneIconComponent");
  assert.ok(w.commands.has("voicemessage"));
  assert.ok(w.toolbox.has("voice-messages"));

  // Pressing it asks where the sound comes from
  button.render().props.onPress();
  same(w.chooses[0].choices.map(c => c.value), ["gallery", "file"]);
  stop();
  assert.equal(w.chatButtons.size + w.commands.size + w.toolbox.size, 0);
});

test("voice messages are offered only where they may be sent", async () => {
  const w = world();
  const { module } = await startPlugin(VOICE, w);
  const asked = [];
  w.stores.PermissionStore = { can: (bit, channel) => { asked.push(bit); return bit !== BigInt(2) ** BigInt(46); } };
  assert.equal(module.canSendVoice("chan"), false);
  same(asked.map(String), [String(1 << 11), String(2 ** 46)]);
  assert.equal(module.canSendVoice("dm"), true, "DMs aren't checked");

  module.startVoiceMessage("chan", false);
  same(w.toasts, ["You can't send voice messages in this channel"]);
  module.startVoiceMessage(undefined, false);
  assert.equal(w.toasts.at(-1), "Open a chat first");
  assert.equal(w.chooses.length, 0);
});

test("the voice message is uploaded and sent like Discord sends one, as a reply when one is open", async () => {
  const w = world();
  const { module } = await startPlugin(VOICE, w);
  const voice = { bytes: new Uint8Array([1, 2, 3, 4, 5]), duration: 3.14159, waveform: "AAAA", converted: true };
  w.stores.PendingReplyStore = { getPendingReply: id => id === "chan" ? { message: { id: "replied" }, shouldMention: false } : undefined };

  same(await module.sendVoiceMessage("chan", voice, true), { id: "sent" });
  const [slot, message] = w.api;
  same(slot, { method: "post", url: "/channels/chan/attachments",
    body: { files: [{ id: "0", filename: "voice-message.ogg", file_size: 5, is_clip: false }] } });
  const [put] = w.fetches;
  assert.equal(put.url, "https://upload.example/slot");
  same([put.init.method, put.init.headers], ["PUT", { "Content-Type": "audio/ogg" }]);
  same(Array.from(put.init.body), [1, 2, 3, 4, 5]);
  assert.equal(message.url, "/channels/chan/messages");
  same(message.body, {
    flags: (1 << 13) | (1 << 12), channel_id: "chan", content: "", nonce: "1234567890", sticker_ids: [], type: 0,
    attachments: [{ id: "0", filename: "voice-message.ogg", uploaded_filename: "uploads/abc/voice-message.ogg", duration_secs: 3.14, waveform: "AAAA" }],
    message_reference: { channel_id: "chan", message_id: "replied", guild_id: "guild" },
    allowed_mentions: { parse: ["users", "roles", "everyone"], replied_user: false },
  });
  same(w.dispatched, [{ type: "DELETE_PENDING_REPLY", channelId: "chan" }]);

  // Without a reply and not silent
  w.api.length = 0;
  await module.sendVoiceMessage("dm", voice, false);
  assert.equal(w.api[1].body.flags, 1 << 13);
  assert.equal(w.api[1].body.message_reference, undefined);

  // Discord giving no upload slot is an error, and nothing is sent
  w.api.length = 0;
  w.respond = () => ({ attachments: [] });
  await assert.rejects(module.sendVoiceMessage("dm", voice, false), /didn't give a place/);
  assert.equal(w.api.length, 1);
});

test("a picked WAV is converted and sent after the user agrees", async () => {
  const w = world();
  const { module } = await startPlugin(VOICE, w);
  await module.convertAndSend("dm", { name: "song.wav", bytes: wav({ seconds: 1 }).file }, false);
  const sent = w.api.find(call => call.url.endsWith("/messages"));
  assert.ok(sent, "sent");
  const { attachments: [file] } = sent.body;
  assert.equal(file.filename, "voice-message.ogg");
  assert.equal(file.duration_secs, 1);
  assert.equal(audio.isOggOpus(w.fetches[0].init.body), true, "the upload is Ogg Opus");
  assert.equal(w.toasts.at(-1), "Voice message sent");

  // A file that can't be converted shows why, and nothing is uploaded
  w.api.length = 0;
  await module.convertAndSend("dm", { name: "notes.txt", bytes: new Uint8Array(64) }, false);
  assert.equal(w.api.length, 0);
  assert.match(w.toasts.at(-1), /can't be turned into a voice message/);
});

test("VoiceDownload offers MP3, MP4 or the original for voice messages and sound files, nothing for other files", async () => {
  const w = world();
  const { plugin, module } = await startPlugin(DOWNLOAD, w);
  assert.equal(JSON.parse(readFileSync("runtime/src/plugins/descriptions.json", "utf8"))["moggcord.voice-download"], plugin.description);
  const action = w.actions.get("voice-download");
  const voiceMessage = { id: "42", flags: 1 << 13, attachments: [{ url: "https://cdn/voice-message.ogg", filename: "voice-message.ogg" }] };
  const mp3 = { id: "43", flags: 0, attachments: [{ url: "https://cdn/a.png", filename: "a.png", content_type: "image/png" }, { url: "https://cdn/song.mp3", filename: "song.mp3", content_type: "audio/mpeg" }] };
  const photo = { id: "44", flags: 0, attachments: [{ url: "https://cdn/a.png", filename: "a.png", content_type: "image/png" }] };
  same([action.visible(voiceMessage), action.visible(mp3), action.visible(photo)], [true, true, false]);
  same([action.label(voiceMessage), action.label(mp3)], ["Download Voice Message", "Download Audio"]);

  same(module.formatsFor(voiceMessage.attachments[0]), ["mp3", "mp4", "original"]);
  same(module.formatsFor({ filename: "talk.m4a" }), ["mp3", "original"]);
  same(module.formatsFor({ filename: "song.mp3" }), ["original"]);
  assert.equal(module.saveName(voiceMessage, voiceMessage.attachments[0], "mp3"), "voice-message-42.mp3");
  assert.equal(module.saveName(mp3, { filename: "my:song.mp3" }, "mp3"), "my_song.mp3");

  action.onPress(voiceMessage);
  same(w.chooses[0].choices.map(c => [c.label, c.value]), [["MP3", "mp3"], ["MP4", "mp4"], ["Original (OGG)", "original"]]);
});

test("a downloaded voice message is saved in the format picked", async () => {
  const w = world();
  const voice = await transcode.toVoiceMessage(wav({ seconds: 1 }).file);
  w.globals.fetch = async url => {
    w.fetches.push({ url });
    return { ok: true, status: 200, arrayBuffer: async () => voice.bytes.slice().buffer };
  };
  const { module } = await startPlugin(DOWNLOAD, w);
  const message = { id: "42", flags: 1 << 13, attachments: [{ url: "https://cdn/voice-message.ogg", filename: "voice-message.ogg" }] };
  for (const format of ["mp3", "mp4", "original"]) await module.saveSound(message, message.attachments[0], format);
  same(w.saved.map(s => [s.name, s.type]), [
    ["voice-message-42.mp3", "audio/mpeg"], ["voice-message-42.mp4", "audio/mp4"], ["voice-message-42.ogg", "audio/ogg"]
  ]);
  const bytes = w.saved.map(s => audio.base64ToBytes(s.base64));
  same(bytes.map(b => audio.sniffAudio(b)), ["mp3", "mp4", "ogg"]);
  assert.deepEqual(Array.from(bytes[2]), Array.from(voice.bytes), "the original is the file as it was");
  assert.equal(w.toasts.at(-1), "Saved");
});

test("a gallery video handed over as a content:// link is copied by Android into the cache and read from there", async () => {
  const w = world();
  const copies = [], removed = [], files = [];
  const uri = "content://media/external/video/media/20";
  w.globals.fetch = () => new Promise(() => { });
  const { module } = await startPlugin(VOICE, Object.assign(w, {
    modules: (base => () => base({
      "../bigFileUpload/upload": { pickFile: async () => ({ uri, name: "clip.mp4", type: "video/mp4", size: 4 }) },
      "@core/files": {
        openFile: async () => { throw new Error("not the file screen"); },
        copyToCache: async (from, name) => {
          copies.push([from, name]);
          return { path: "/cache/moggcord-1-clip.mp4", uri: "file:///cache/moggcord-1-clip.mp4", remove: () => removed.push(name) };
        },
      },
      "@lib/api/native/modules": { NativeFileModule: { readFile: async path => {
        files.push(path);
        if (path.startsWith("content:")) throw new Error(`${path}: open failed: ENOENT`);
        return "T2dnUw==";
      } } },
    }))(w.modules),
  }));
  const picked = await module.pickSound("gallery");
  same(copies, [[uri, "clip.mp4"]]);
  same(files, ["/cache/moggcord-1-clip.mp4"], "the copy is read, not the link, and never through fetch");
  same(removed, ["clip.mp4"], "and deleted afterwards");
  assert.equal(picked.name, "clip.mp4");
  same([...picked.bytes], [79, 103, 103, 83]);
  assert(w.toasts.includes("Opening clip.mp4…"), "the user sees it's being opened");
});
