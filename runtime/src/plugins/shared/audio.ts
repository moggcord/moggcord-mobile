/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * Audio files in plain JavaScript, for VoiceMessages and VoiceDownload. Hermes has no Web Audio and no WebAssembly, so
 * nothing here decodes sound: it reads containers. That is enough for what the plugins need:
 *
 * - how long a file plays, from its headers (WAV, MP3, OGG, MP4/MOV/M4A);
 * - a waveform for Discord's voice message player: measured from the samples of a WAV, and for compressed files read
 *   from what follows loudness without decoding (the size of each Opus packet, the gain of each MP3 granule, the size of
 *   each AAC frame);
 * - the sound of a video as an audio-only MP4, so a voice message doesn't carry the picture;
 * - a voice message (Ogg Opus) as an MP4 with the same Opus sound, repacked without re-encoding, so it loses nothing.
 */

export type AudioKind = "ogg" | "wav" | "mp3" | "mp4" | "webm" | "flac" | "unknown";

// ---------------------------------------------------------------------------------------------------------------------
// Bytes
// ---------------------------------------------------------------------------------------------------------------------

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_INDEX = (() => {
    const index = new Int16Array(128).fill(-1);
    for (let i = 0; i < B64.length; i++) index[B64.charCodeAt(i)] = i;
    index["-".charCodeAt(0)] = 62;
    index["_".charCodeAt(0)] = 63;
    return index;
})();

/** Base64 (with or without padding and line breaks) as bytes; fast enough for files of many megabytes */
export function base64ToBytes(text: string): Uint8Array {
    const out = new Uint8Array(Math.floor(text.length * 3 / 4) + 3);
    let length = 0, buffer = 0, bits = 0;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        const value = code < 128 ? B64_INDEX[code] : -1;
        if (value < 0) continue;
        buffer = (buffer << 6 | value) & 0xFFFFFF;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            out[length++] = buffer >> bits & 0xFF;
        }
    }
    return out.subarray(0, length);
}

export function bytesToBase64(bytes: Uint8Array): string {
    const parts: string[] = [];
    let line = "";
    for (let i = 0; i < bytes.length; i += 3) {
        const n = bytes[i] << 16 | (i + 1 < bytes.length ? bytes[i + 1] << 8 : 0) | (i + 2 < bytes.length ? bytes[i + 2] : 0);
        line += B64[n >> 18 & 63] + B64[n >> 12 & 63] + (i + 1 < bytes.length ? B64[n >> 6 & 63] : "=") + (i + 2 < bytes.length ? B64[n & 63] : "=");
        if (line.length >= 8192) {
            parts.push(line);
            line = "";
        }
    }
    parts.push(line);
    return parts.join("");
}

const ascii = (b: Uint8Array, at: number, length: number) => {
    let text = "";
    for (let i = 0; i < length && at + i < b.length; i++) text += String.fromCharCode(b[at + i]);
    return text;
};
const u16be = (b: Uint8Array, at: number) => b[at] << 8 | b[at + 1];
const u32be = (b: Uint8Array, at: number) => (b[at] << 24 >>> 0) + (b[at + 1] << 16 | b[at + 2] << 8 | b[at + 3]);
const u64be = (b: Uint8Array, at: number) => u32be(b, at) * 2 ** 32 + u32be(b, at + 4);
const u16le = (b: Uint8Array, at: number) => b[at] | b[at + 1] << 8;
const u32le = (b: Uint8Array, at: number) => (b[at] | b[at + 1] << 8 | b[at + 2] << 16) + (b[at + 3] << 24 >>> 0);

function concat(parts: Uint8Array[]): Uint8Array {
    let length = 0;
    for (const part of parts) length += part.length;
    const out = new Uint8Array(length);
    let at = 0;
    for (const part of parts) {
        out.set(part, at);
        at += part.length;
    }
    return out;
}

/** What kind of file the bytes are, from their first bytes rather than the file name */
export function sniffAudio(b: Uint8Array): AudioKind {
    if (b.length < 12) return "unknown";
    const head = ascii(b, 0, 4);
    if (head === "OggS") return "ogg";
    if (head === "RIFF" && ascii(b, 8, 4) === "WAVE") return "wav";
    if (head === "fLaC") return "flac";
    if (ascii(b, 4, 4) === "ftyp" || ["moov", "mdat", "wide", "free"].includes(ascii(b, 4, 4))) return "mp4";
    if (b[0] === 0x1A && b[1] === 0x45 && b[2] === 0xDF && b[3] === 0xA3) return "webm";
    if (ascii(b, 0, 3) === "ID3" || mp3Frame(b, 0)) return "mp3";
    return "unknown";
}

// ---------------------------------------------------------------------------------------------------------------------
// Waveforms
// ---------------------------------------------------------------------------------------------------------------------

/** Discord's waveform: about ten values a second, between 32 and 256 of them, each 0 to 255, as base64 */
const MIN_BINS = 32;
const MAX_BINS = 256;
export const FLAT_WAVEFORM = bytesToBase64(new Uint8Array(MIN_BINS).fill(64));

function binCount(duration: number, values: number) {
    return Math.max(1, Math.min(MAX_BINS, Math.max(Math.min(MIN_BINS, values), Math.floor(duration * 10))));
}

/** Averages `values` (spread evenly over the sound) into Discord's bins */
function toBins(values: ArrayLike<number>, duration: number): number[] {
    const count = binCount(duration, values.length);
    const bins: number[] = [];
    for (let bin = 0; bin < count; bin++) {
        const from = Math.floor(bin * values.length / count);
        const to = Math.max(from + 1, Math.floor((bin + 1) * values.length / count));
        let sum = 0;
        for (let i = from; i < to; i++) sum += values[i] ?? 0;
        bins.push(sum / (to - from));
    }
    return bins;
}

/**
 * A waveform from values that rise and fall with loudness but aren't loudness: the quietest part sits low, the loudest
 * at the top. Single loud spikes don't flatten the rest.
 */
function relativeWaveform(values: ArrayLike<number>, duration: number): string {
    if (!values.length) return FLAT_WAVEFORM;
    const bins = toBins(values, duration);
    const sorted = [...bins].sort((a, b) => a - b);
    const low = sorted[Math.floor(sorted.length * 0.05)];
    const high = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.97))];
    const out = new Uint8Array(bins.length);
    for (let i = 0; i < bins.length; i++) {
        const level = high > low ? Math.min(1, Math.max(0, (bins[i] - low) / (high - low))) : 0.5;
        out[i] = Math.round(12 + level * 243);
    }
    return bytesToBase64(out);
}

/** Moggcord PC's waveform from samples between -1 and 1: the loudness of each bin, eased up when the sound is quiet */
function sampleWaveform(rms: number[]): string {
    const bins = rms.map(value => Math.min(255, Math.floor(value * 255)));
    const max = Math.max(0, ...bins);
    if (max) {
        const easing = Math.min(1, 100 * (max / 255) ** 3);
        const ratio = 1 + (255 / max - 1) * easing;
        for (let i = 0; i < bins.length; i++) bins[i] = Math.min(255, Math.floor(bins[i] * ratio));
    }
    return bytesToBase64(Uint8Array.from(bins));
}

// ---------------------------------------------------------------------------------------------------------------------
// WAV
// ---------------------------------------------------------------------------------------------------------------------

interface Wav { format: number; channels: number; rate: number; byteRate: number; bits: number; data: number; size: number; }

function readWav(b: Uint8Array): Wav | null {
    let fmt: Omit<Wav, "data" | "size"> | null = null;
    for (let at = 12; at + 8 <= b.length;) {
        const id = ascii(b, at, 4);
        const size = u32le(b, at + 4);
        if (id === "fmt " && size >= 16) {
            let format = u16le(b, at + 8);
            // WAVE_FORMAT_EXTENSIBLE keeps the real format in its sub-format GUID
            if (format === 0xFFFE && size >= 26) format = u16le(b, at + 32);
            fmt = { format, channels: u16le(b, at + 10), rate: u32le(b, at + 12), byteRate: u32le(b, at + 16), bits: u16le(b, at + 22) };
        } else if (id === "data" && fmt) {
            return { ...fmt, data: at + 8, size: Math.min(size, b.length - at - 8) };
        }
        at += 8 + size + (size & 1);
    }
    return null;
}

function wavInfo(b: Uint8Array): AudioInfo | null {
    const wav = readWav(b);
    if (!wav || !wav.byteRate || !wav.channels) return null;
    const duration = wav.size / wav.byteRate;
    const pcm = wavSamples(b);
    return { duration, waveform: pcm ? waveformOf(pcm.samples, pcm.rate) : FLAT_WAVEFORM };
}

// ---------------------------------------------------------------------------------------------------------------------
// MP3
// ---------------------------------------------------------------------------------------------------------------------

const MP3_BITRATES = {
    "1-1": [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
    "1-2": [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
    "1-3": [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
    "2-1": [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
    "2-2": [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
    "2-3": [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
} as Record<string, number[]>;
const MP3_RATES = [44100, 48000, 32000];

interface Mp3Frame { length: number; samples: number; rate: number; mpeg1: boolean; layer: number; mono: boolean; crc: boolean; }

function mp3Frame(b: Uint8Array, at: number): Mp3Frame | null {
    if (at + 4 > b.length || b[at] !== 0xFF || (b[at + 1] & 0xE0) !== 0xE0) return null;
    const version = b[at + 1] >> 3 & 3; // 3: MPEG 1, 2: MPEG 2, 0: MPEG 2.5
    const layer = 4 - (b[at + 1] >> 1 & 3); // 1, 2 or 3
    const bitrateIndex = b[at + 2] >> 4;
    const rateIndex = b[at + 2] >> 2 & 3;
    if (version === 1 || layer === 4 || bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) return null;
    const mpeg1 = version === 3;
    const bitrate = MP3_BITRATES[`${mpeg1 ? 1 : 2}-${layer}`][bitrateIndex] * 1000;
    const rate = MP3_RATES[rateIndex] / (mpeg1 ? 1 : version === 2 ? 2 : 4);
    const padding = b[at + 2] >> 1 & 1;
    const samples = layer === 1 ? 384 : layer === 2 || mpeg1 ? 1152 : 576;
    const length = layer === 1 ? (Math.floor(12 * bitrate / rate) + padding) * 4 : Math.floor(samples / 8 * bitrate / rate) + padding;
    return { length, samples, rate, mpeg1, layer, mono: (b[at + 3] >> 6) === 3, crc: !(b[at + 1] & 1) };
}

/** Reads `count` bits from a bit position */
function bits(b: Uint8Array, position: number, count: number) {
    let value = 0;
    for (let i = 0; i < count; i++) {
        const bit = position + i;
        value = value * 2 + (b[bit >> 3] >> 7 - (bit & 7) & 1);
    }
    return value;
}

/** The global gain of a Layer III frame's granules, which follows the loudness of the sound they code */
function mp3Gain(b: Uint8Array, at: number, frame: Mp3Frame): number {
    const side = (at + 4 + (frame.crc ? 2 : 0)) * 8;
    const channels = frame.mono ? 1 : 2;
    const start = side + (frame.mpeg1 ? 9 + (frame.mono ? 5 : 3) + 4 * channels : 8 + channels);
    const block = frame.mpeg1 ? 59 : 63;
    const granules = frame.mpeg1 ? 2 : 1;
    let sum = 0;
    for (let g = 0; g < granules; g++) sum += bits(b, start + g * channels * block + 21, 8);
    return sum / granules;
}

function mp3Info(b: Uint8Array): AudioInfo | null {
    let at = 0;
    if (ascii(b, 0, 3) === "ID3" && b.length > 10) {
        at = 10 + ((b[6] & 127) << 21 | (b[7] & 127) << 14 | (b[8] & 127) << 7 | b[9] & 127) + (b[5] & 0x10 ? 10 : 0);
    }
    // The first frame: where one frame leads straight into another, past any junk before it
    let first: Mp3Frame | null = null;
    for (let tries = 0; at < b.length - 4 && tries < 65536; at++, tries++) {
        const frame = mp3Frame(b, at);
        if (frame && mp3Frame(b, at + frame.length)) {
            first = frame;
            break;
        }
    }
    if (!first) return null;
    let samples = 0;
    const loudness: number[] = [];
    for (let frame: Mp3Frame | null = first; frame && frame.length > 4; frame = mp3Frame(b, at)) {
        samples += frame.samples;
        if (frame.layer === 3 && at + frame.length <= b.length) loudness.push(mp3Gain(b, at, frame));
        else loudness.push(frame.length);
        at += frame.length;
    }
    const duration = samples / first.rate;
    return { duration, waveform: relativeWaveform(loudness, duration) };
}

// ---------------------------------------------------------------------------------------------------------------------
// Ogg
// ---------------------------------------------------------------------------------------------------------------------

interface Ogg { packets: Uint8Array[]; granule: number; }

/** The packets of the first stream in an Ogg file, and the last granule position it reached */
export function readOgg(b: Uint8Array): Ogg {
    const packets: Uint8Array[] = [];
    let parts: Uint8Array[] = [];
    let serial: number | null = null;
    let granule = 0;
    for (let at = 0; at + 27 <= b.length;) {
        if (ascii(b, at, 4) !== "OggS") {
            // Lost sync: look for the next page
            const next = indexOf(b, "OggS", at + 1);
            if (next < 0) break;
            at = next;
            continue;
        }
        const segments = b[at + 26];
        const body = at + 27 + segments;
        const pageSerial = u32le(b, at + 14);
        let size = 0;
        for (let i = 0; i < segments; i++) size += b[at + 27 + i];
        if (body + size > b.length) break;
        if (serial === null) serial = pageSerial;
        if (pageSerial === serial) {
            const low = u32le(b, at + 6);
            const high = u32le(b, at + 10);
            // -1 marks a page where no packet ends
            if (!(low === 0xFFFFFFFF && high === 0xFFFFFFFF)) granule = high * 2 ** 32 + low;
            let offset = body;
            for (let i = 0; i < segments; i++) {
                const lace = b[at + 27 + i];
                parts.push(b.subarray(offset, offset + lace));
                offset += lace;
                if (lace < 255) {
                    packets.push(parts.length === 1 ? parts[0] : concat(parts));
                    parts = [];
                }
            }
        }
        at = body + size;
    }
    return { packets, granule };
}

function indexOf(b: Uint8Array, text: string, from: number) {
    const first = text.charCodeAt(0);
    for (let i = from; i <= b.length - text.length; i++) {
        if (b[i] !== first) continue;
        let match = true;
        for (let j = 1; j < text.length; j++) if (b[i + j] !== text.charCodeAt(j)) { match = false; break; }
        if (match) return i;
    }
    return -1;
}

interface OpusHead { channels: number; preSkip: number; inputRate: number; gain: number; family: number; streams: number; coupled: number; mapping: number[]; }

export function opusHead(p: Uint8Array | undefined): OpusHead | null {
    if (!p || p.length < 19 || ascii(p, 0, 8) !== "OpusHead") return null;
    const channels = p[9];
    const family = p[18];
    return {
        channels, preSkip: u16le(p, 10), inputRate: u32le(p, 12), gain: u16le(p, 16) << 16 >> 16, family,
        streams: family ? p[19] : 1, coupled: family ? p[20] : channels > 1 ? 1 : 0,
        mapping: family ? Array.from(p.subarray(21, 21 + channels)) : [],
    };
}

/** How many samples, at 48 kHz, an Opus packet decodes to (RFC 6716, section 3.1) */
export function opusSamples(p: Uint8Array): number {
    if (!p.length) return 0;
    const config = p[0] >> 3;
    const size = config < 12 ? [480, 960, 1920, 2880][config & 3] : config < 16 ? [480, 960][config & 1] : [120, 240, 480, 960][config & 3];
    const code = p[0] & 3;
    const frames = code === 0 ? 1 : code < 3 ? 2 : p.length > 1 ? p[1] & 63 : 0;
    return frames * size;
}

export function isOggOpus(b: Uint8Array) {
    return sniffAudio(b) === "ogg" && indexOf(b.subarray(0, 512), "OpusHead", 0) >= 0;
}

function oggInfo(b: Uint8Array): AudioInfo | null {
    const { packets, granule } = readOgg(b);
    const head = opusHead(packets[0]);
    if (head) {
        const audio = packets.slice(2);
        let total = 0;
        for (const p of audio) total += opusSamples(p);
        const duration = Math.max(0, (granule || total) - head.preSkip) / 48000;
        // An Opus packet's size follows the loudness it codes: silence takes a few bytes, speech many
        return { duration, waveform: relativeWaveform(audio.map(p => p.length), duration), opus: true };
    }
    const vorbis = packets[0];
    if (vorbis && vorbis[0] === 1 && ascii(vorbis, 1, 6) === "vorbis") {
        const rate = u32le(vorbis, 12);
        const duration = rate ? granule / rate : 0;
        return { duration, waveform: relativeWaveform(packets.slice(3).map(p => p.length), duration) };
    }
    return null;
}

// ---------------------------------------------------------------------------------------------------------------------
// MP4, MOV and M4A
// ---------------------------------------------------------------------------------------------------------------------

interface Box { type: string; start: number; body: number; end: number; }

function boxes(b: Uint8Array, from: number, to: number): Box[] {
    const out: Box[] = [];
    for (let at = from; at + 8 <= to;) {
        let size = u32be(b, at);
        let body = at + 8;
        if (size === 1) {
            size = u64be(b, at + 8);
            body = at + 16;
        } else if (size === 0) {
            size = to - at;
        }
        if (size < body - at || at + size > to) {
            // A box cut short, as in a file that wasn't fully copied: keep what fits
            out.push({ type: ascii(b, at + 4, 4), start: at, body, end: to });
            break;
        }
        out.push({ type: ascii(b, at + 4, 4), start: at, body, end: at + size });
        at += size;
    }
    return out;
}

const child = (b: Uint8Array, box: Box | undefined, type: string, skip = 0) =>
    box ? boxes(b, box.body + skip, box.end).find(c => c.type === type) : undefined;

function path(b: Uint8Array, box: Box | undefined, ...types: string[]) {
    let current = box;
    for (const type of types) current = child(b, current, type);
    return current;
}

interface Mp4Track {
    timescale: number;
    duration: number;
    sampleEntry: Uint8Array;
    sizes: number[];
    offsets: number[];
    stts: Array<[number, number]>;
    edts?: Uint8Array;
}

/** The first sound track of an MP4 or QuickTime file */
function soundTrack(b: Uint8Array): { track: Mp4Track; movieScale: number; } | null {
    const moov = boxes(b, 0, b.length).find(box => box.type === "moov");
    if (!moov) return null;
    const mvhd = child(b, moov, "mvhd");
    const movieScale = mvhd ? b[mvhd.body] === 1 ? u32be(b, mvhd.body + 20) : u32be(b, mvhd.body + 12) : 1000;
    for (const trak of boxes(b, moov.body, moov.end).filter(box => box.type === "trak")) {
        const mdia = child(b, trak, "mdia");
        const hdlr = child(b, mdia, "hdlr");
        if (!hdlr || ascii(b, hdlr.body + 8, 4) !== "soun") continue;
        const mdhd = child(b, mdia, "mdhd");
        const stbl = path(b, mdia, "minf", "stbl");
        if (!mdhd || !stbl) continue;
        const v1 = b[mdhd.body] === 1;
        const timescale = v1 ? u32be(b, mdhd.body + 20) : u32be(b, mdhd.body + 12);
        const duration = v1 ? u64be(b, mdhd.body + 24) : u32be(b, mdhd.body + 16);

        const stsd = child(b, stbl, "stsd");
        const entry = stsd && boxes(b, stsd.body + 8, stsd.end)[0];
        if (!entry || entry.type === "enca") continue;

        const sizes: number[] = [];
        const stsz = child(b, stbl, "stsz");
        if (stsz) {
            const fixed = u32be(b, stsz.body + 4);
            const count = u32be(b, stsz.body + 8);
            for (let i = 0; i < count; i++) sizes.push(fixed || u32be(b, stsz.body + 12 + i * 4));
        }

        const chunks: number[] = [];
        const stco = child(b, stbl, "stco");
        const co64 = child(b, stbl, "co64");
        if (stco) for (let i = 0, n = u32be(b, stco.body + 4); i < n; i++) chunks.push(u32be(b, stco.body + 8 + i * 4));
        else if (co64) for (let i = 0, n = u32be(b, co64.body + 4); i < n; i++) chunks.push(u64be(b, co64.body + 8 + i * 8));

        const stsc = child(b, stbl, "stsc");
        const runs: Array<[number, number]> = [];
        if (stsc) for (let i = 0, n = u32be(b, stsc.body + 4); i < n; i++) runs.push([u32be(b, stsc.body + 8 + i * 12), u32be(b, stsc.body + 12 + i * 12)]);

        // Where each sample is: chunk by chunk, the samples of a chunk one after another
        const offsets: number[] = [];
        let sample = 0;
        for (let c = 0, run = 0; c < chunks.length && sample < sizes.length; c++) {
            while (run + 1 < runs.length && runs[run + 1][0] <= c + 1) run++;
            let at = chunks[c];
            for (let s = 0; s < (runs[run]?.[1] ?? 0) && sample < sizes.length; s++, sample++) {
                offsets.push(at);
                at += sizes[sample];
            }
        }

        const stts: Array<[number, number]> = [];
        const sttsBox = child(b, stbl, "stts");
        if (sttsBox) for (let i = 0, n = u32be(b, sttsBox.body + 4); i < n; i++) stts.push([u32be(b, sttsBox.body + 8 + i * 8), u32be(b, sttsBox.body + 12 + i * 8)]);

        const edts = child(b, trak, "edts");
        return {
            movieScale,
            track: {
                timescale, duration, sampleEntry: b.subarray(entry.start, entry.end), sizes: sizes.slice(0, offsets.length),
                offsets, stts, edts: edts && b.subarray(edts.start, edts.end),
            },
        };
    }
    return null;
}

function mp4Info(b: Uint8Array): AudioInfo | null {
    const sound = soundTrack(b);
    if (sound && sound.track.timescale) {
        const duration = sound.track.duration / sound.track.timescale;
        return { duration, waveform: relativeWaveform(sound.track.sizes, duration) };
    }
    const moov = boxes(b, 0, b.length).find(box => box.type === "moov");
    const mvhd = child(b, moov, "mvhd");
    if (!mvhd) return null;
    const v1 = b[mvhd.body] === 1;
    const scale = v1 ? u32be(b, mvhd.body + 20) : u32be(b, mvhd.body + 12);
    const duration = scale ? (v1 ? u64be(b, mvhd.body + 24) : u32be(b, mvhd.body + 16)) / scale : 0;
    return { duration, waveform: FLAT_WAVEFORM };
}

// Writing

function box(type: string, ...parts: Array<Uint8Array | number[]>): Uint8Array {
    const body = concat(parts.map(part => part instanceof Uint8Array ? part : Uint8Array.from(part)));
    const out = new Uint8Array(8 + body.length);
    const size = out.length;
    out[0] = size >>> 24; out[1] = size >> 16 & 255; out[2] = size >> 8 & 255; out[3] = size & 255;
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(body, 8);
    return out;
}

const u8 = (n: number) => [n & 255];
const u16 = (n: number) => [n >> 8 & 255, n & 255];
const u32 = (n: number) => [n >>> 24 & 255, n >>> 16 & 255, n >>> 8 & 255, n & 255];
const text = (s: string) => Array.from(s, c => c.charCodeAt(0));
const MATRIX = [...u32(0x10000), ...u32(0), ...u32(0), ...u32(0), ...u32(0x10000), ...u32(0), ...u32(0), ...u32(0), ...u32(0x40000000)];

function u32list(values: number[]) {
    const out = new Uint8Array(values.length * 4);
    for (let i = 0; i < values.length; i++) {
        const n = values[i];
        out[i * 4] = n >>> 24; out[i * 4 + 1] = n >> 16 & 255; out[i * 4 + 2] = n >> 8 & 255; out[i * 4 + 3] = n & 255;
    }
    return out;
}

/** An audio-only MP4 with one track, its samples in one chunk after the header, so it plays while it downloads */
function writeMp4(track: Omit<Mp4Track, "offsets">, samples: Uint8Array[], movieScale: number, brands: string[], trackDuration: number) {
    const ftyp = box("ftyp", text(brands[0]), u32(0x200), ...brands.map(text));
    const stts = box("stts", u32(0), u32(track.stts.length), u32list(track.stts.flat()));
    const stsc = box("stsc", u32(0), u32(1), u32(1), u32(samples.length), u32(1));
    const stsz = box("stsz", u32(0), u32(0), u32(samples.length), u32list(track.sizes));
    const stsd = box("stsd", u32(0), u32(1), track.sampleEntry);
    const mdhd = box("mdhd", u32(0), u32(0), u32(0), u32(track.timescale), u32(track.duration), u16(0x55C4), u16(0));
    const hdlr = box("hdlr", u32(0), u32(0), text("soun"), u32(0), u32(0), u32(0), text("SoundHandler"), u8(0));
    const smhd = box("smhd", u32(0), u16(0), u16(0));
    const dinf = box("dinf", box("dref", u32(0), u32(1), box("url ", u32(1))));
    const tkhd = box("tkhd", u32(3), u32(0), u32(0), u32(1), u32(0), u32(trackDuration), u32(0), u32(0), u16(0), u16(0), u16(0x100), u16(0), MATRIX, u32(0), u32(0));
    const mvhd = box("mvhd", u32(0), u32(0), u32(0), u32(movieScale), u32(trackDuration), u32(0x10000), u16(0x100), u16(0), u32(0), u32(0), MATRIX,
        u32(0), u32(0), u32(0), u32(0), u32(0), u32(0), u32(2));
    // The chunk offset is only known once the header's size is: write it with a placeholder, then fill it in
    const build = (offset: number) => box("moov", mvhd, box("trak", tkhd, ...track.edts ? [track.edts] : [],
        box("mdia", mdhd, hdlr, box("minf", smhd, dinf, box("stbl", stsd, stts, stsc, stsz, box("stco", u32(0), u32(1), u32(offset)))))));
    const moovSize = build(0).length;
    const moov = build(ftyp.length + moovSize + 8);
    let dataSize = 0;
    for (const s of samples) dataSize += s.length;
    const mdatHead = Uint8Array.from([...u32(dataSize + 8), ...text("mdat")]);
    return concat([ftyp, moov, mdatHead, ...samples]);
}

/** The sound of an MP4 or MOV video (or an M4A with cover art) as an audio-only MP4; null when it has no sound track */
export function extractMp4Audio(b: Uint8Array): Uint8Array | null {
    const sound = soundTrack(b);
    if (!sound || !sound.track.offsets.length) return null;
    const { track, movieScale } = sound;
    const samples = track.offsets.map((at, i) => b.subarray(at, at + track.sizes[i]));
    if (samples.some((s, i) => s.length !== track.sizes[i])) return null;
    const trackDuration = Math.round(track.duration * movieScale / track.timescale);
    const isAac = ascii(track.sampleEntry, 4, 4) === "mp4a";
    return writeMp4(track, samples, movieScale, isAac ? ["M4A ", "isom", "iso2", "mp41"] : ["isom", "iso2", "mp41"], trackDuration);
}

/**
 * An Ogg Opus file (a Discord voice message) as an MP4 with the same Opus packets, as the Opus-in-ISOBMFF
 * specification describes it: an "Opus" sample entry with a "dOps" box, and an edit list that drops the pre-skip.
 * Nothing is decoded or re-encoded, so it sounds exactly like the voice message.
 */
export function oggOpusToMp4(b: Uint8Array): Uint8Array {
    const { packets, granule } = readOgg(b);
    const head = opusHead(packets[0]);
    if (!head) throw new Error("This isn't an Ogg Opus file");
    const samples = packets.slice(2).filter(p => p.length);
    if (!samples.length) throw new Error("This voice message has no sound");

    const durations = samples.map(opusSamples);
    const stts: Array<[number, number]> = [];
    for (const d of durations) {
        const last = stts[stts.length - 1];
        if (last && last[1] === d) last[0]++;
        else stts.push([1, d]);
    }
    const total = durations.reduce((sum, d) => sum + d, 0);
    const end = granule > head.preSkip && granule <= total ? granule : total;
    const playing = Math.max(0, end - head.preSkip);

    const dOps = box("dOps", u8(0), u8(head.channels), u16(head.preSkip), u32(head.inputRate), u16(head.gain & 0xFFFF), u8(head.family),
        ...head.family ? [u8(head.streams), u8(head.coupled), head.mapping] : []);
    const entry = box("Opus", [0, 0, 0, 0, 0, 0], u16(1), u32(0), u32(0), u16(head.channels), u16(16), u16(0), u16(0), u32(48000 * 65536), dOps);
    const edts = box("edts", box("elst", u32(0), u32(1), u32(playing), u32(head.preSkip), u32(0x10000)));
    return writeMp4({ timescale: 48000, duration: total, sampleEntry: entry, sizes: samples.map(s => s.length), stts, edts },
        samples, 48000, ["isom", "iso2", "mp41", "Opus"], playing);
}

// ---------------------------------------------------------------------------------------------------------------------
// What the converter reads and writes
// ---------------------------------------------------------------------------------------------------------------------

/** The samples of a WAV file as one channel between -1 and 1, the channels mixed; null when it isn't PCM */
export function wavSamples(b: Uint8Array): { rate: number; samples: Float32Array; } | null {
    const wav = readWav(b);
    if (!wav || !wav.channels || !wav.rate) return null;
    const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const read: ((at: number) => number) | null =
        wav.format === 1 && wav.bits === 16 ? at => view.getInt16(at, true) / 32768
            : wav.format === 1 && wav.bits === 8 ? at => (b[at] - 128) / 128
                : wav.format === 1 && wav.bits === 24 ? at => ((b[at] | b[at + 1] << 8 | b[at + 2] << 16) << 8 >> 8) / 8388608
                    : wav.format === 1 && wav.bits === 32 ? at => view.getInt32(at, true) / 2147483648
                        : wav.format === 3 && wav.bits === 32 ? at => view.getFloat32(at, true)
                            : null;
    if (!read) return null;
    const bytes = wav.bits / 8;
    const frame = bytes * wav.channels;
    const frames = Math.floor(wav.size / frame);
    const samples = new Float32Array(frames);
    for (let i = 0; i < frames; i++) {
        let sum = 0;
        for (let c = 0; c < wav.channels; c++) sum += read(wav.data + i * frame + c * bytes);
        samples[i] = sum / wav.channels;
    }
    return { rate: wav.rate, samples };
}

/** The AAC frames of a file's sound track and the decoder setup (AudioSpecificConfig) from its "esds" box */
export function aacTrack(b: Uint8Array): { config: Uint8Array; frames: Uint8Array[]; } | null {
    const sound = soundTrack(b);
    const entry = sound?.track.sampleEntry;
    if (!sound || !entry || ascii(entry, 4, 4) !== "mp4a") return null;
    // The esds box sits among the entry's children, after its fixed fields (28 bytes, or more in QuickTime's versions)
    const at = indexOf(entry, "esds", 8);
    if (at < 4) return null;
    // After the box's size, type, version and flags: the descriptors start right there
    const esds = entry.subarray(at + 8, at - 4 + u32be(entry, at - 4));
    // MPEG-4 descriptors, each a tag and a length of up to four 7-bit bytes: find the decoder-specific info (tag 5)
    const config = (function find(from: number, to: number): Uint8Array | null {
        for (let i = from; i < to;) {
            const tag = esds[i++];
            let length = 0;
            for (let n = 0; n < 4; n++) {
                const byte = esds[i++];
                length = length << 7 | byte & 127;
                if (!(byte & 128)) break;
            }
            if (tag === 5) return esds.subarray(i, i + length);
            if (tag === 3) {
                // ES descriptor: an ID, flags, and what the flags add, then its own descriptors
                const flags = esds[i + 2];
                let skip = 3;
                if (flags & 128) skip += 2;
                if (flags & 64) skip += 1 + esds[i + skip];
                if (flags & 32) skip += 2;
                const found = find(i + skip, i + length);
                if (found) return found;
            } else if (tag === 4) {
                // Decoder config: 13 bytes of fields, then the decoder-specific info
                const found = find(i + 13, i + length);
                if (found) return found;
            }
            i += length;
        }
        return null;
    })(0, esds.length);
    if (!config?.length) return null;
    const frames = sound.track.offsets.map((offset, i) => b.subarray(offset, offset + sound.track.sizes[i]));
    return { config, frames };
}

// Ogg pages are checked with a CRC-32 (polynomial 0x04C11DB7, not reflected)
const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let r = i << 24;
        for (let j = 0; j < 8; j++) r = r & 0x80000000 ? r << 1 ^ 0x04C11DB7 : r << 1;
        table[i] = r >>> 0;
    }
    return table;
})();

function oggCrc(page: Uint8Array) {
    let crc = 0;
    for (let i = 0; i < page.length; i++) crc = (crc << 8 ^ CRC_TABLE[(crc >>> 24 ^ page[i]) & 255]) >>> 0;
    return crc;
}

function oggPage(packets: Uint8Array[], granule: number, serial: number, sequence: number, flags: number) {
    const lacing: number[] = [];
    for (const p of packets) {
        for (let left = p.length; ; left -= 255) {
            lacing.push(Math.min(255, left));
            if (left < 255) break;
        }
    }
    const header = new Uint8Array(27 + lacing.length);
    header.set([0x4F, 0x67, 0x67, 0x53, 0, flags]);
    const low = granule % 2 ** 32, high = Math.floor(granule / 2 ** 32);
    const view = new DataView(header.buffer);
    view.setUint32(6, low, true);
    view.setUint32(10, high, true);
    view.setUint32(14, serial, true);
    view.setUint32(18, sequence, true);
    header[26] = lacing.length;
    header.set(lacing, 27);
    const page = concat([header, ...packets]);
    new DataView(page.buffer).setUint32(22, oggCrc(page), true);
    return page;
}

/** libopus's look-ahead at 48 kHz, which a decoder skips at the start of the sound */
export const OPUS_PRE_SKIP = 312;

/**
 * An Ogg Opus file from mono 20 ms Opus packets, like the voice messages Discord's apps record. `samples` is how many
 * samples of sound there are, so the end of the last packet past them is cut off on playback.
 */
export function writeOggOpus(packets: Uint8Array[], samples: number, inputRate = 48000): Uint8Array {
    const serial = Math.floor(Math.random() * 2 ** 32) >>> 0;
    const head = Uint8Array.from([...text("OpusHead"), 1, 1, OPUS_PRE_SKIP & 255, OPUS_PRE_SKIP >> 8,
        inputRate & 255, inputRate >> 8 & 255, inputRate >> 16 & 255, inputRate >>> 24, 0, 0, 0]);
    const vendor = text("Moggcord Mobile");
    const tags = Uint8Array.from([...text("OpusTags"), vendor.length, 0, 0, 0, ...vendor, 0, 0, 0, 0]);
    const pages = [oggPage([head], 0, serial, 0, 2), oggPage([tags], 0, serial, 1, 0)];
    let position = 0;
    const end = OPUS_PRE_SKIP + samples;
    // About a second of sound a page, and never more than a page's 255 lacing values
    for (let i = 0, sequence = 2; i < packets.length; sequence++) {
        const page: Uint8Array[] = [];
        let lacing = 0;
        while (i < packets.length && page.length < 50) {
            const needed = Math.floor(packets[i].length / 255) + 1;
            if (lacing + needed > 255) break;
            lacing += needed;
            position += opusSamples(packets[i]);
            page.push(packets[i++]);
        }
        const last = i >= packets.length;
        pages.push(oggPage(page, last ? Math.min(position, end) : position, serial, sequence, last ? 4 : 0));
    }
    return concat(pages);
}

/** A waveform measured from samples between -1 and 1 */
export function waveformOf(samples: Float32Array, rate: number): string {
    const duration = samples.length / rate;
    const count = binCount(duration, samples.length);
    const rms: number[] = [];
    for (let bin = 0; bin < count; bin++) {
        const from = Math.floor(bin * samples.length / count);
        const to = Math.floor((bin + 1) * samples.length / count);
        const step = Math.max(1, Math.floor((to - from) / 2000));
        let sum = 0, n = 0;
        for (let i = from; i < to; i += step) {
            sum += samples[i] * samples[i];
            n++;
        }
        rms.push(n ? Math.sqrt(sum / n) : 0);
    }
    return sampleWaveform(rms);
}

// ---------------------------------------------------------------------------------------------------------------------
// Everything together
// ---------------------------------------------------------------------------------------------------------------------

export interface AudioInfo {
    /** In seconds */
    duration: number;
    /** Discord's base64 waveform */
    waveform: string;
    /** Ogg Opus, the only kind every Discord app plays as a voice message, the iPhone app included */
    opus?: boolean;
}

/** How long a file plays and its waveform; a flat waveform and a guess from the size when the file can't be read */
export function audioInfo(b: Uint8Array): AudioInfo & { kind: AudioKind; } {
    const kind = sniffAudio(b);
    let info: AudioInfo | null = null;
    try {
        info = kind === "wav" ? wavInfo(b) : kind === "mp3" ? mp3Info(b) : kind === "ogg" ? oggInfo(b) : kind === "mp4" ? mp4Info(b) : null;
    } catch (e) {
        console.warn("[Moggcord] Couldn't read the audio file", e);
    }
    if (!info || !Number.isFinite(info.duration) || info.duration <= 0) {
        // About 128 kbit/s, which most music and voice files are near
        info = { duration: Math.max(1, b.length / 16000), waveform: info?.waveform ?? FLAT_WAVEFORM, opus: info?.opus };
    }
    return { ...info, kind };
}
