import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { nativeModule } from "./native-host.mjs";

const audio = await nativeModule("runtime/src/plugins/shared/audio.ts", {});
const same = (actual, expected, message) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected, message);

const u32 = n => [n >>> 24, n >> 16 & 255, n >> 8 & 255, n & 255];
const text = s => [...s].map(c => c.charCodeAt(0));
const box = (type, ...parts) => {
  const body = parts.flat();
  return [...u32(body.length + 8), ...text(type), ...body];
};

/** A video's MP4 with one AAC sound track of two frames, its esds descriptors as given */
function video(descriptors) {
  const frames = [[0x21, 0x10, 0x05], [0x21, 0x10, 0x07, 0x09]];
  const esds = box("esds", u32(0), descriptors);
  const mp4a = box("mp4a", Array(6).fill(0), [0, 1], Array(8).fill(0), [0, 1, 0, 16], [0, 0, 0, 0], u32(44100 << 16), esds);
  const stbl = offset => box("stbl",
    box("stsd", u32(0), u32(1), mp4a),
    box("stts", u32(0), u32(1), u32(2), u32(1024)),
    box("stsc", u32(0), u32(1), u32(1), u32(2), u32(1)),
    box("stsz", u32(0), u32(0), u32(2), u32(frames[0].length), u32(frames[1].length)),
    box("stco", u32(0), u32(1), u32(offset)));
  const moov = offset => box("moov",
    box("mvhd", u32(0), u32(0), u32(0), u32(1000), u32(46), Array(80).fill(0)),
    box("trak", box("mdia",
      box("mdhd", u32(0), u32(0), u32(0), u32(44100), u32(2048), [0, 0, 0, 0]),
      box("hdlr", u32(0), u32(0), text("soun"), u32(0), u32(0), u32(0), [0]),
      box("minf", stbl(offset)))));
  const ftyp = box("ftyp", text("isom"), u32(0x200), text("isom"));
  const head = ftyp.length + moov(0).length;
  return Uint8Array.from([...ftyp, ...moov(head + 8), ...box("mdat", frames.flat())]);
}

test("the AAC setup is found in the esds layouts phones write, whatever the ES descriptor's flags", () => {
  // As a phone's camera and most apps write it: short lengths, and stream priority 16 in the flags byte
  const priority = video([3, 25, 0, 0, 0x10, 4, 17, 0x40, 0x15, 0, 6, 0, 0, 3, 0xc2, 0x67, 0, 2, 0xdd, 0x17, 5, 2, 0x11, 0x90, 6, 1, 2]);
  // As some encoders write it: every length in four bytes
  const long = video([3, 0x80, 0x80, 0x80, 0x25, 0, 2, 0, 4, 0x80, 0x80, 0x80, 0x17, 0x40, 0x15, 0, 0, 0, 0, 0, 0x2e, 0xe0, 0, 0, 0x2e, 0x40,
    5, 0x80, 0x80, 0x80, 5, 0x12, 0x10, 0x56, 0xe5, 0, 6, 0x80, 0x80, 0x80, 1, 2]);
  for (const [name, file, config] of [["priority", priority, [0x11, 0x90]], ["long", long, [0x12, 0x10, 0x56, 0xe5, 0]]]) {
    const track = audio.aacTrack(file);
    assert(track, name + ": the sound is found");
    same([...track.config], config, name);
    same(track.frames.map(frame => [...frame]), [[0x21, 0x10, 0x05], [0x21, 0x10, 0x07, 0x09]], name);
  }
});

test("the app never reads Node's global, which Discord's Hermes doesn't have", () => {
  // npm test builds the payload first, with the app's own settings
  const payload = readFileSync("dist/moggcord-mobile.js", "utf8");
  const reads = [...payload.matchAll(/(?<![\w$.'"])global(?=\s*[.[])/g)].map(match => payload.slice(match.index - 30, match.index + 30));
  same(reads, [], "a read of global crashes with \"Property 'global' doesn't exist\"");
});

test("a TextDecoder for an encoding Hermes refuses never stops a library from loading", () => {
  // opusscript asks for "utf8" and "utf-16le" as it loads, and Hermes's TextDecoder throws for both
  const payload = readFileSync("dist/moggcord-mobile.js", "utf8");
  const unguarded = [...payload.matchAll(/new TextDecoder\(["'][^"']+["']\)/g)]
    .filter(match => !payload.slice(match.index - 30, match.index).endsWith("(function(){try{return "))
    .map(match => payload.slice(match.index - 40, match.index + 40));
  same(unguarded, [], "Failed to construct 'TextDecoder': The encoding label provided is invalid");
  assert(payload.includes('(function(){try{return new TextDecoder("utf8")}catch'), "opusscript's decoders are still there, guarded");
});
