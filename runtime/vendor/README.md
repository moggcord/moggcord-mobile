# Vendored audio decoders

Copied unchanged except for their `require` paths, for VoiceMessages, which turns sound files and the sound of videos
into Ogg Opus on the phone (`runtime/src/plugins/shared/transcode.ts`).

- `aac/`: aac.js 0.1.3 (https://github.com/audiocogs/aac.js), an AAC-LC decoder. LGPL-3.0, see `aac/LICENSE`.
- `aurora/`: the base classes of Aurora.js 0.4.9 that aac.js needs. MIT, see `aurora/LICENSE`.

The npm packages also pull in Aurora's players and a native speaker module, which the app doesn't use.
