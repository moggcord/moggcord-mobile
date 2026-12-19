# Vendored audio decoders

Copied unchanged except for their `require` paths, for VoiceMessages, which turns sound files and the sound of videos
into Ogg Opus on the phone, and VoiceDownload, which saves voice messages as MP3 (`runtime/src/plugins/shared/transcode.ts`).

- `aac/`: aac.js 0.1.3 (https://github.com/audiocogs/aac.js), an AAC-LC decoder. LGPL-3.0, see `aac/LICENSE`.
- `aurora/`: the base classes of Aurora.js 0.4.9 that aac.js needs. MIT, see `aurora/LICENSE`.
- `lame/`: lamejs 1.2.1 (https://github.com/zhuker/lamejs), LAME's MP3 encoder in JavaScript, its `lame.all.js` with a
  line at the end that exports the encoder instead of leaving it a global. LGPL-3.0, see `lame/LICENSE`.

The npm packages also pull in Aurora's players and a native speaker module, which the app doesn't use.

# Vendored patcher

- `spitroast/`: spitroast 1.4.4 (https://github.com/Cynosphere/spitroast), the function patcher every plugin goes
  through, in one file. The code that runs on each call of a patched function no longer builds an array and closures
  when there's no instead patch, and keeps the hooks as arrays. CC0-1.0, see `spitroast/LICENSE`.
