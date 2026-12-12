# Moggcord Mobile in-app updates

The apps read their updates from this branch. Nothing here is edited by hand: the **Publish in-app update** workflow on `main` adds each release's signed runtime when the release is published.

- `PLATFORM/manifest.json` is the signed update the apps are offered.
- `PLATFORM/VERSION/moggcord-mobile.js` is that version's runtime. It never changes once published.

See [docs/in-app-updates.md](https://github.com/moggcord/moggcord-mobile/blob/main/docs/in-app-updates.md).
