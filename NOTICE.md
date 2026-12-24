# Credits and licenses

Moggcord Mobile code is licensed under GPL-3.0-or-later. See [LICENSE](LICENSE).

- [Endcord Mobile at 0891b7c](https://github.com/Endcord/endcord-mobile/tree/0891b7c079bac1543bc23bf0a661da56422453fc) was the technical reference for the Android React Native bundle hook, iOS runtime initialization, mobile settings integration and the mobile dispatcher and voice-state interfaces used by Message Logger, Call Timer and Fake Deafen. Its upstream contributors include Team Vendetta, pylixonly, Team Revenge and the RainTweak contributors. See the reference project's [upstream history](https://github.com/Endcord/endcord-mobile/blob/0891b7c079bac1543bc23bf0a661da56422453fc/UPSTREAM.md).
- The two vendored JSI headers in `ios/vendor/jsi/` are Meta's MIT-licensed headers from that reference revision. Their notices are retained and the [MIT license](ios/vendor/LICENSE-META) accompanies them.
- Android uses [Xposed API 82](https://api.xposed.info/) as a compile-time interface and [DexKit](https://github.com/LuckyPray/DexKit) under Apache-2.0. The launcher bundles [JingMatrix's LSPatch canary 492](https://github.com/JingMatrix/LSPatch/releases/tag/canary-492), licensed under GPL-3.0. Its [corresponding source](https://github.com/JingMatrix/LSPatch/tree/4d573639e4192c33afb3f1b76b16fc248dbeb830) includes its dependency and license information.
- The Moggcord mark and community links are from [Moggcord](https://moggcord.cc).
- The release pictures use the [Geist](https://github.com/vercel/geist-font) font under the [SIL Open Font License 1.1](design/fonts/Geist.LICENSE.txt). It isn't part of the app.

Discord is a product of Discord Inc. This project is independent of Discord Inc., Apple and Google.

## Bundled mobile framework and plugins

The runtime is adapted from Endcord Mobile revision
0891b7c079bac1543bc23bf0a661da56422453fc. The framework retains its original
BSD-3-Clause license in [runtime/LICENSE](runtime/LICENSE), with notices for
Team Vendetta, pylixonly and Team Revenge. Marked plugin files retain the
copyright of rootpoi and contributors and their GPL-3.0-or-later notices.
Message Logger also credits PalmDevs' GPL-3.0 message-logger approach.

On 24 December 2026, 35 more plugins, better versions of shared plugins, the
start-up check behind Safe Mode, the copies of earlier settings and translations
were taken from Endcord Mobile revision
[d9d5c45](https://github.com/Endcord/endcord-mobile/tree/d9d5c45), from its
BSD-3-Clause framework and its plugins marked GPL-3.0-or-later, with their
notices. The native halves of PrivacyCurtain are Moggcord's own; its Android half
follows the approach of Endcord Mobile's GPL-3.0 loader.

Theme Library thumbnails are derived from the publicly published previews from
Catppuccin, the mobile theme marketplace and the individual theme authors.
The [thumbnail source list](runtime/src/plugins/themeLibrary/bundled-previews.ts)
links to each original, and the library credits each theme's authors.

VoiceMessages turns sound files into Ogg Opus with
[opusscript](https://github.com/abalabahaha/opusscript) (MIT), which bundles
[libopus](https://opus-codec.org/) (BSD-3-Clause, notice in
`node_modules/opusscript/build/COPYING.libopus`), [js-mp3](https://github.com/soundbus-technologies/js-mp3) (MIT),
and the vendored [aac.js](https://github.com/audiocogs/aac.js) (LGPL-3.0) and
[Aurora.js](https://github.com/audiocogs/aurora.js) base classes (MIT) in
[runtime/vendor](runtime/vendor/README.md), with their licenses. VoiceDownload
encodes MP3 with the vendored [lamejs](https://github.com/zhuker/lamejs) (LGPL-3.0),
a port of [LAME](https://lame.sourceforge.io/).

Moggcord changes include branding, settings integration, bundled plugin
management, the compact voice control, update behavior and storage integration.
