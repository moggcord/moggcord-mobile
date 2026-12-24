# Moggcord Mobile and Moggcord PC

`node scripts/pc-parity.mjs ../desktop` lists which plugins both apps have, with a Moggcord PC checkout next to this one. On 24 December 2026:

| | Plugins |
|---|---|
| On both | 342 |
| Only on the phone | 54, mostly slash commands such as `/weather` and `/define`, and phone fixes such as NoCamera |
| Only on PC | 222, of which many are PC's internal APIs or only make sense on a computer |

## What the apps share

- **Names.** Both apps call a plugin the same, so backups and configs match plugins by name, without case or spaces. The one plugin the apps spell differently, PC's FavouriteAnything and the phone's FavoriteAnything, is matched too.
- **Backups.** A Moggcord PC settings backup restores on the phone: the switches of the plugins both apps have, and those of their settings that the phone's plugin has too, with the same kind of value. Secrets such as API keys stay out.
- **Descriptions.** About half of the shared plugins describe themselves differently on the phone, on purpose: they work by long-press or with slash commands there, not with right-click menus or keyboard shortcuts.

## PC plugins worth bringing to the phone

These work with Discord's data and the chat rows the phone already changes, so they fit how Moggcord Mobile works:

| Plugin | What it does | Effort |
|---|---|---|
| UnlimitedFavoriteGIFs | Removes the limit on favorite GIFs | Small |
| MoreQuickReactions | More reactions in the long-press menu | Medium |

Not worth porting: plugins for windows, the keyboard, the mouse, screen sharing or the desktop's look (ChannelTabs, CommandPalette, CustomCursor, BetterFolders, GameMode and similar). Not recommended: plugins that log in with tokens, send mass messages or copy servers (LoginWithToken, TokenImporter, MassDM, DMBomb, ServerCloner and similar), as they put accounts at risk.
