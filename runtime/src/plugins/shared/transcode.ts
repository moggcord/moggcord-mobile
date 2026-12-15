/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * Turns sound files and the sound of videos into Ogg Opus on the phone, the format Discord's apps record voice messages
 * in and the only one every Discord app plays as one, the iPhone app included.
 *
 * Hermes has no audio decoders and no WebAssembly, so this is plain JavaScript: libopus built to asm.js (opusscript)
 * encodes, js-mp3 decodes MP3, and aac.js decodes the AAC sound of MP4 and MOV videos and M4A files; WAV is read as it is.
 * The sound is mixed to one channel at 48 kHz, as Discord's own voice messages are. The work pauses after every second
 * of sound so the app keeps drawing, and reports how far it got.
 *
 * The other way, for VoiceDownload, voice messages and other sound files are decoded the same way (Opus with libopus)
 * and encoded to MP3 with LAME (lamejs), which every phone and computer plays.
 */

import { t } from "@core/i18n";

import { aacTrack, audioInfo, isOggOpus, OPUS_PRE_SKIP, opusHead, readOgg, sniffAudio, wavSamples, waveformOf, writeOggOpus } from "./audio";

export interface VoiceFile {
    /** Ogg Opus */
    bytes: Uint8Array;
    /** In seconds */
    duration: number;
    waveform: string;
    /** False when the file already was Ogg Opus and is sent as it is */
    converted: boolean;
}

/** How far the work got, from 0 to 1 */
export type Progress = (done: number) => void;

const RATE = 48000;
const FRAME = 960; // 20 ms
const BITRATE = 64000;
/**
 * libopus's fastest setting: in asm.js on a phone even its default of 10 takes minutes for a long video, and 0 is a
 * quarter faster than 3 with no difference you'd hear in a voice message
 */
const COMPLEXITY = 0;
/** Longer sound would keep the phone busy for minutes */
export const MAX_SECONDS = 15 * 60;

const breathe = () => new Promise<void>(resolve => setTimeout(resolve, 0));

interface Pcm { rate: number; samples: Float32Array; }

const unsupported = () => new Error(t("This file can't be turned into a voice message. Use MP3, WAV, OGG, M4A, MP4 or MOV."));

// ---------------------------------------------------------------------------------------------------------------------
// Decoding
// ---------------------------------------------------------------------------------------------------------------------

async function decodeMp3(b: Uint8Array, progress: Progress): Promise<Pcm> {
    const Mp3 = require("js-mp3");
    const Frame = require("js-mp3/src/frame");
    const decoder = Mp3.newDecoder(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
    if (!decoder?.frame) throw unsupported();
    // js-mp3's own decode() copies everything it decoded so far for every frame; frame by frame avoids that
    const channels: number[] = [];
    const chunks: Int16Array[] = [];
    const add = (bytes: Uint8Array, mono: boolean) => {
        chunks.push(new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1));
        channels.push(mono ? 1 : 2);
    };
    add(new Uint8Array(decoder.buf), decoder.frame.header.numberOfChannels() === 1);
    for (let n = 1; ; n++) {
        const result = Frame.read(decoder.source, decoder.source.pos, decoder.frame);
        if (result.err) break;
        decoder.frame = result.f;
        add(result.f.decode(), result.f.header.numberOfChannels() === 1);
        if (n % 40 === 0) {
            progress(Math.min(1, decoder.source.pos / b.byteLength));
            await breathe();
        }
    }
    let total = 0;
    for (let i = 0; i < chunks.length; i++) total += chunks[i].length / channels[i];
    const samples = new Float32Array(total);
    let at = 0;
    for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        if (channels[i] === 1) for (let j = 0; j < chunk.length; j++) samples[at++] = chunk[j] / 32768;
        else for (let j = 0; j + 1 < chunk.length; j += 2) samples[at++] = (chunk[j] + chunk[j + 1]) / 65536;
    }
    return { rate: decoder.sampleRate, samples };
}

const AAC_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

/**
 * The AudioSpecificConfig as aac.js reads it. HE-AAC (with SBR or parametric stereo) is signalled as its own kind,
 * which aac.js doesn't know: it gets the AAC-LC core at the core rate, which carries the sound up to half that rate.
 */
function lcConfig(config: Uint8Array): Uint8Array {
    let position = 0;
    const read = (count: number) => {
        let value = 0;
        for (let i = 0; i < count; i++, position++) value = value << 1 | config[position >> 3] >> 7 - (position & 7) & 1;
        return value;
    };
    let kind = read(5);
    if (kind === 31) kind = 32 + read(6);
    const rateIndex = read(4);
    if (rateIndex === 15) return config;
    const channels = read(4);
    if (kind !== 5 && kind !== 29) return config;
    if (read(4) === 15) read(24); // the rate with SBR
    kind = read(5);
    if (kind !== 2) return config;
    const value = 2 << 11 | rateIndex << 7 | channels << 3;
    return Uint8Array.from([value >> 8, value & 255]);
}

async function decodeAac(b: Uint8Array, progress: Progress): Promise<Pcm> {
    const track = aacTrack(b);
    if (!track) throw new Error(t("This video has no sound Moggcord can read"));
    const AV = require("../../../vendor/aurora");
    const AACDecoder = require("../../../vendor/aac/decoder");
    const demuxer = new AV.EventEmitter();
    const decoder = new AACDecoder(demuxer, { formatID: "mp4a" });
    const decoded: Float32Array[] = [];
    let error: unknown;
    decoder.on("data", (data: Float32Array) => decoded.push(data));
    decoder.on("error", (e: unknown) => error ??= e);
    demuxer.emit("cookie", new AV.Buffer(lcConfig(track.config)));
    if (error) throw unsupported();
    for (let i = 0; i < track.frames.length; i++) {
        demuxer.emit("data", new AV.Buffer(track.frames[i]));
        decoder.decode();
        if (error) throw error;
        if (i % 40 === 39) {
            progress(i / track.frames.length);
            await breathe();
        }
    }
    const channels = Math.max(1, decoder.config?.chanConfig || 1);
    const rate = decoder.config?.sampleRate || AAC_RATES[4];
    let total = 0;
    for (const data of decoded) total += Math.floor(data.length / channels);
    const samples = new Float32Array(total);
    let at = 0;
    for (const data of decoded) {
        for (let i = 0; i + channels <= data.length; i += channels) {
            let sum = 0;
            for (let c = 0; c < channels; c++) sum += data[i + c];
            samples[at++] = sum / channels;
        }
    }
    return { rate, samples };
}

/** An Ogg Opus file's sound as one channel at 48 kHz, without the encoder's look-ahead and the padding at the end */
export async function decodeOggOpus(b: Uint8Array, progress: Progress): Promise<Pcm> {
    const { packets, granule } = readOgg(b);
    const head = opusHead(packets[0]);
    if (!head) throw unsupported();
    // Discord's and Moggcord's voice messages have one stream; files with more channels than stereo aren't decoded here
    if (head.family !== 0 && head.channels > 2) throw unsupported();
    loadOpus();
    // libopus mixes a stereo stream down when asked for one channel
    const handler = new opus.OpusScriptHandler(RATE, 1, 2049);
    const input = opus._malloc(4000);
    // The decoder writes each sample as two bytes, each in a 16-bit slot, like the encoder reads them
    const output = opus._malloc(5760 * 4);
    const chunks: Float32Array[] = [];
    let total = 0;
    try {
        const audio = packets.slice(2);
        for (let i = 0; i < audio.length; i++) {
            const packet = audio[i];
            if (!packet.length || packet.length > 4000) continue;
            opus.HEAPU8.set(packet, input);
            const count = handler._decode(input, packet.length, output);
            if (count < 0) throw new Error(t("The sound couldn't be decoded ({error})", { error: count }));
            const heap: Uint16Array = opus.HEAPU16;
            const base = output >> 1;
            const chunk = new Float32Array(count);
            for (let j = 0; j < count; j++) chunk[j] = ((heap[base + 2 * j] & 255 | heap[base + 2 * j + 1] << 8) << 16 >> 16) / 32768;
            chunks.push(chunk);
            total += count;
            if (i % 100 === 99) {
                progress(i / audio.length);
                await breathe();
            }
        }
    } finally {
        opus.OpusScriptHandler.destroy_handler(handler);
        opus._free(input);
        opus._free(output);
    }
    const all = new Float32Array(total);
    let at = 0;
    for (const chunk of chunks) {
        all.set(chunk, at);
        at += chunk.length;
    }
    const end = granule > head.preSkip && granule <= total ? granule : total;
    return { rate: RATE, samples: all.subarray(Math.min(head.preSkip, end), end) };
}

/** Any sound Moggcord reads, as one channel: Ogg Opus, WAV, MP3, and the AAC sound of MP4, MOV and M4A files */
export async function decodeSound(b: Uint8Array, progress: Progress): Promise<Pcm> {
    const kind = sniffAudio(b);
    const pcm = isOggOpus(b) ? await decodeOggOpus(b, progress)
        : kind === "wav" ? wavSamples(b)
            : kind === "mp3" ? await decodeMp3(b, progress)
                : kind === "mp4" ? await decodeAac(b, progress)
                    : null;
    if (!pcm || !pcm.samples.length) throw unsupported();
    progress(1);
    return pcm;
}

/** To 48 kHz, between neighbouring samples: plenty for voice and music on a phone speaker */
export function resample({ rate, samples }: Pcm): Float32Array {
    if (rate === RATE) return samples;
    const out = new Float32Array(Math.round(samples.length * RATE / rate));
    const step = rate / RATE;
    for (let i = 0; i < out.length; i++) {
        const position = i * step;
        const index = Math.floor(position);
        const next = Math.min(samples.length - 1, index + 1);
        const fraction = position - index;
        out[i] = samples[index] * (1 - fraction) + samples[next] * fraction;
    }
    return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Encoding
// ---------------------------------------------------------------------------------------------------------------------

let opus: any;
const loadOpus = () => opus ??= require("opusscript/build/opusscript_native_nasm.js")();

/** Mono Opus packets of 20 ms each, with the encoder's look-ahead flushed at the end */
export async function encodeOpus(samples: Float32Array, progress: Progress): Promise<Uint8Array[]> {
    loadOpus();
    const handler = new opus.OpusScriptHandler(RATE, 1, 2049 /* OPUS_APPLICATION_AUDIO */);
    // opusscript's encoder takes the sound as little-endian bytes, each byte in a 16-bit slot of its own, and how many
    // bytes there are (its own wrapper copies a Node Buffer in that way); it packs them into samples in place
    const input = opus._malloc(FRAME * 4);
    const output = opus._malloc(4000);
    try {
        handler._encoder_ctl(4002 /* OPUS_SET_BITRATE */, BITRATE);
        handler._encoder_ctl(4010 /* OPUS_SET_COMPLEXITY */, COMPLEXITY);
        const packets: Uint8Array[] = [];
        const frames = Math.ceil((samples.length + OPUS_PRE_SKIP) / FRAME);
        for (let f = 0; f < frames; f++) {
            // The heap's views are read each time: they are new ones if the heap grew
            const heap: Uint16Array = opus.HEAPU16;
            const base = input >> 1;
            for (let i = 0; i < FRAME; i++) {
                const value = samples[f * FRAME + i] ?? 0;
                const sample = Math.max(-32768, Math.min(32767, Math.round(value * 32767)));
                heap[base + 2 * i] = sample & 255;
                heap[base + 2 * i + 1] = sample >> 8 & 255;
            }
            const length = handler._encode(input, FRAME * 2, output, FRAME);
            if (length < 0) throw new Error(t("The sound couldn't be encoded ({error})", { error: length }));
            packets.push(opus.HEAPU8.slice(output, output + length));
            if (f % 50 === 49) {
                progress(f / frames);
                await breathe();
            }
        }
        return packets;
    } finally {
        opus.OpusScriptHandler.destroy_handler(handler);
        opus._free(input);
        opus._free(output);
    }
}

const MP3_FRAME = 1152;

/** Sound as an MP3, one channel at 128 kbit/s, at the rate it has (MP3 takes 48, 44.1 and 32 kHz and lower ones) */
export async function encodeMp3({ rate, samples }: Pcm, progress: Progress): Promise<Uint8Array> {
    const { Mp3Encoder } = require("../../../vendor/lame/lame.all.js");
    const MP3_RATES = [48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000];
    if (!MP3_RATES.includes(rate)) {
        samples = resample({ rate, samples });
        rate = RATE;
    }
    const encoder = new Mp3Encoder(1, rate, 128);
    const parts: Uint8Array[] = [];
    const block = new Int16Array(MP3_FRAME);
    const blocks = Math.ceil(samples.length / MP3_FRAME);
    for (let n = 0; n < blocks; n++) {
        const from = n * MP3_FRAME;
        const length = Math.min(MP3_FRAME, samples.length - from);
        for (let i = 0; i < length; i++) block[i] = Math.max(-32768, Math.min(32767, Math.round(samples[from + i] * 32767)));
        const out = encoder.encodeBuffer(length === MP3_FRAME ? block : block.subarray(0, length));
        if (out.length) parts.push(new Uint8Array(out.buffer, out.byteOffset, out.length).slice());
        if (n % 40 === 39) {
            progress(n / blocks);
            await breathe();
        }
    }
    const last = encoder.flush();
    if (last.length) parts.push(new Uint8Array(last.buffer, last.byteOffset, last.length).slice());
    let size = 0;
    for (const p of parts) size += p.length;
    const mp3 = new Uint8Array(size);
    let at = 0;
    for (const p of parts) {
        mp3.set(p, at);
        at += p.length;
    }
    progress(1);
    return mp3;
}

/** Any sound Moggcord reads as an MP3; an MP3 stays as it is */
export async function toMp3(b: Uint8Array, progress: Progress = () => { }): Promise<Uint8Array> {
    if (sniffAudio(b) === "mp3") {
        progress(1);
        return b;
    }
    const pcm = await decodeSound(b, done => progress(done * 0.3));
    await breathe();
    return encodeMp3(pcm, done => progress(0.3 + done * 0.7));
}

// ---------------------------------------------------------------------------------------------------------------------
// Together
// ---------------------------------------------------------------------------------------------------------------------

/** How long the sound of a file plays, before it is converted; 0 when that can't be told */
export function soundLength(b: Uint8Array): number {
    try {
        return audioInfo(b).duration;
    } catch {
        return 0;
    }
}

/**
 * A file as a voice message: Ogg Opus as it is, anything else decoded and encoded into Ogg Opus. Rejects with a message
 * to show when the file isn't sound Moggcord can read, or is longer than MAX_SECONDS.
 */
export async function toVoiceMessage(b: Uint8Array, progress: Progress = () => { }): Promise<VoiceFile> {
    if (isOggOpus(b)) {
        const info = audioInfo(b);
        progress(1);
        return { bytes: b, duration: info.duration, waveform: info.waveform, converted: false };
    }
    const kind = sniffAudio(b);
    if (kind !== "wav" && kind !== "mp3" && kind !== "mp4") throw unsupported();
    if (soundLength(b) > MAX_SECONDS) throw new Error(t("Voice messages from files can be up to {minutes} minutes long", { minutes: MAX_SECONDS / 60 }));

    // Decoding is about a third of the work, encoding the rest
    const pcm = await decodeSound(b, done => progress(done * 0.35));
    const samples = resample(pcm);
    await breathe();
    const packets = await encodeOpus(samples, done => progress(0.35 + done * 0.65));
    progress(1);
    return { bytes: writeOggOpus(packets, samples.length), duration: samples.length / RATE, waveform: waveformOf(samples, RATE), converted: true };
}
