# Moggcord Mobile and Moggcord PC

`node scripts/pc-parity.mjs ../desktop` lists which plugins both apps have, with a Moggcord PC checkout next to this one. On 12 December 2026:

| | Plugins |
|---|---|
| On both | 254 |
| Only on the phone | 52, mostly slash commands such as `/weather` and `/define`, and phone fixes such as NoCamera |
| Only on PC | 308, of which many are PC's internal APIs or only make sense on a computer |

## What the apps share

- **Names.** Both apps call a plugin the same, so backups and configs match plugins by name, without case or spaces. The one plugin the apps spell differently, PC's FavouriteAnything and the phone's FavoriteAnything, is matched too.
- **Backups.** A Moggcord PC settings backup restores on the phone: the switches of the plugins both apps have, and those of their settings that the phone's plugin has too, with the same kind of value. Secrets such as API keys stay out.
- **Descriptions.** About half of the shared plugins describe themselves differently on the phone, on purpose: they work by long-press or with slash commands there, not with right-click menus or keyboard shortcuts.

## PC plugins worth bringing to the phone

These work with Discord's data and the chat rows the phone already changes, so they fit how Moggcord Mobile works:

| Plugin | What it does | Effort |
|---|---|---|
| NoNitroUpsell | Hides the Nitro upsell and gift popups | Small |
| FriendsSince | Shows when you became friends, on the profile | Small |
| ValidUser, ValidReply | Loads the users and replies Discord shows as unknown | Small |
| NoUnblockToJump | Jumps to messages of blocked users without unblocking them | Small |
| ReactionTimestamps | Shows when each reaction was added | Small |
| UnlimitedFavoriteGIFs | Removes the limit on favorite GIFs | Small |
| RoleColorEverywhere | Role colors in mentions; the phone's MentionColors does something else | Medium |
| LocalTimes | Shows times with a time zone in messages in your own time | Medium |
| MoreQuickReactions | More reactions in the long-press menu | Medium |
| SuspiciousLinks | Warns before opening links that imitate other sites | Medium |
| ShowHiddenChannels | Lists channels you can't open | Large |

Not worth porting: plugins for windows, the keyboard, the mouse, screen sharing or the desktop's look (ChannelTabs, CommandPalette, CustomCursor, BetterFolders, GameMode and similar). Not recommended: plugins that log in with tokens, send mass messages or copy servers (LoginWithToken, TokenImporter, MassDM, DMBomb, ServerCloner and similar), as they put accounts at risk.
