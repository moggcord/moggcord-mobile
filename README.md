<div align="center">
  <img src="https://raw.githubusercontent.com/moggcord/.github/main/profile/assets/moggcord-avatar.png" width="72" height="72" alt="">
  <h1>Moggcord™ Mobile</h1>
  <p>Plugins, themes and a dedicated Moggcord settings panel for Discord on Android, iPhone and iPad.</p>
  <p>
    <a href="https://moggcord.cc/#download-panel-android"><strong>Android</strong></a> ·
    <a href="https://moggcord.cc/#download-panel-ios"><strong>iOS and iPadOS</strong></a> ·
    <a href="https://github.com/moggcord/moggcord-mobile/releases">Releases</a> ·
    <a href="https://github.com/moggcord/moggcord">Desktop</a> ·
    <a href="https://github.com/sponsors/caedesdev">Sponsor</a>
  </p>
</div>

## Install Moggcord Mobile

| Platform | Package | Download size | Guide |
| --- | --- | ---: | --- |
| <img src="https://raw.githubusercontent.com/moggcord/.github/main/profile/assets/android.svg" width="20" height="20" alt=""> **Android 9+** | [Launcher APK](https://github.com/moggcord/moggcord-mobile/releases/latest/download/Moggcord-Android.apk) | 19.8 MiB | [Setup](android/README.md) |
| <img src="https://raw.githubusercontent.com/moggcord/.github/main/profile/assets/apple.svg" width="20" height="20" alt=""> **iOS / iPadOS 16+** | [IPA kit](https://github.com/moggcord/moggcord-mobile/releases/latest) or [loader only](https://github.com/moggcord/moggcord-mobile/releases/latest/download/MoggcordMobile.dylib) | 2.1 MiB | [Signing guide](ios/README.md) |

Android requires a compatible Discord installation. On iOS and iPadOS, the kit turns an arm64 Discord IPA into the Moggcord IPA, which you sign with AltStore Classic or Sideloadly. Without a computer, add `MoggcordMobile.dylib` as a tweak in a signing app such as Feather. Since 0.5.8, updates come in the app; if you installed 0.5.7 or older, install 0.5.8 once. Download sizes refer to the linked packages. Installed storage varies with the Discord installation.

On Android, open the launcher and choose **Install in Discord**. It creates a separate Moggcord app with its own sign-in and settings. On iPhone or iPad, follow the signing steps in the iOS guide. In the installed app, open **Discord Settings → Moggcord Mobile**.


<details>
  <summary>Android launcher preview</summary>
  <br>
  <p align="center">
    <img src="docs/assets/android-launcher.png" width="260" alt="Moggcord Android launcher in the emulator with Open, Reinstall, and Uninstall actions">
  </p>
</details>

## What you can customize

| Feature | Where to find it |
| --- | --- |
| **Home** | See how many plugins are running, switch popular plugins from **Quick toggles** and hold one for its details. |
| **Plugins** | Pick a category in the side rail, search the bundled mobile plugins and switch them on. Tap a plugin for details and its settings. Enabled plugins can add entries to supported Discord menus. |
| **Themes** | Browse mobile themes in **Community → Themes → Open Theme Library**. Apply a JSON color theme and restart Discord. Midnight, Cobalt and Dusk style the Moggcord panel. |
| **Community and favorites** | Browse community uploads and save favorites from the Community tab. |
| **Share configs** | In **Settings → Share & import**, **Share my config** posts your plugins and their settings in #configs on the Moggcord server. You see the whole post first, and it is only sent once you tap **Share**. Switches, numbers and choices go along; lists, keys and private text, like blocked words, stay on your phone. In the chat a shared config has a **Use this config** button, which shows what it changes and keeps your setup of before under **Earlier settings**. You can also copy your config as text or save it as a file. |
| **Share profiles** | Saving your Custom Profile shares it in #profiles on the Moggcord server, in the same format as Moggcord PC, so Moggcord users on phones and PCs see it. Email, phone and pictures from your phone stay private. Long-press a shared profile in any chat to preview or copy it. |
| **Backup** | In **Settings → Backup & restore**, save everything as a .json file (plugins and their settings, colors, saved items, themes and fonts) and restore it later, or restore a file from a friend or a Moggcord PC settings backup. Passwords and API keys stay out. You see what a backup changes before it's restored. **Earlier settings** goes back to the copy Moggcord keeps once a day. |
| **Safe Mode** | **Settings → Safe Mode** starts Discord without plugins and themes, to find out what causes a problem. After three starts in a row that never come up, Moggcord turns it on by itself and offers to turn off the plugins you added last. |
| **Ban warnings** | Plugins Discord can suspend accounts for say so before they turn on. |
| **Signed runtime updates** | Open **Settings → Moggcord updates** for compatible plugin and UI updates. See the [loader requirements and recovery guide](docs/in-app-updates.md). |

## Build and get help

Use Node.js 24 to test the shared payload. Use the [Android](android/README.md) or [iOS](ios/README.md) guide to build the native loader for that platform.

~~~sh
npm ci
npm test
npm run build
~~~

The shared React Native code lives in **shared/**. Both platform loaders package the built payload with the native artifact. [Development builds](https://github.com/moggcord/moggcord-mobile/actions/workflows/mobile.yml)

When reporting a problem, include your device, OS version, Discord build and Moggcord version. [Report an issue](https://github.com/moggcord/moggcord-mobile/issues) · [Community Discord](https://discord.gg/moggcord) · [Service status](https://moggcord.cc/status)

## Support Moggcord

[**Sponsor Moggcord on GitHub**](https://github.com/sponsors/caedesdev). Contributions support mobile development and compatibility work.

Moggcord Mobile is an independent project for Discord. [License](LICENSE) · [Credits and third-party licenses](NOTICE.md)
