# NitroGiftClaimerV2 1.0.4

Desktop plugin for Moggcord. Original authors: **Subsavr and Martiin**. Licensed under GPL-3.0-or-later; preserve the attribution in `NOTICE` and `LICENSE.plugin.txt`.

## Deutsch

Erkennt Discord-Geschenklinks in neuen und bearbeiteten Nachrichten und versucht sie über Discord einzulösen. Enthält Typfilter, lokale Statistik, Verlauf und optionale Benachrichtigungen. Ein erfolgreicher Anspruch oder die Verfügbarkeit eines Geschenks wird nicht garantiert.

Das vollständige Paket mit `index.tsx` und `native.ts` über die Moggcord-Community installieren und vom passenden Moggcord-Compiler bauen lassen. Es ist kein Plugin für den Browser und kein eigenständiger Installer.

Version 1.0.1 stellt die Schalter unter „Claim options and notifications“ wieder dar und behält vorhandene Werte. „Claim gifts from direct messages (DMs)“ eingeschaltet bedeutet, dass auch Direktnachrichten berücksichtigt werden. Die sechs Geschenktyp-Schalter sind nur im Modus „Type Filtered“ bedienbar.

Version 1.0.3 behebt die Speicherung mehrerer Verlaufseinträge und Webhookziele, ohne vorhandene Daten zurückzusetzen. Der Erfolgs-Webhook wird vor optionaler lokaler Statistik, Verlauf und Systembenachrichtigung gestartet. „Send test message“ im Webhook-Panel sendet ausdrücklich eine Testnachricht ohne Ping und ohne Änderung der Claim-Statistik.

Version 1.0.4 verwendet für Deko-Namen im Webhook englische Discord-Katalogdaten oder ausdrücklich englische Lokalisierungen. Die Einlösung und lokale Erfolgsbuchung warten darauf nicht. Nur die Benachrichtigung kann für die begrenzten Namensabfragen bis zu vier Sekunden später folgen. Fehlen englische Daten, erscheint „Avatar Decoration“ beziehungsweise „Discord Gift“; es wird keine Übersetzung erfunden.

Unter den Plugin-Einstellungen können eigene Discord-Webhooks hinzugefügt werden. **Standardmäßig ist kein Webhook konfiguriert. Es gibt kein eingebautes Supportziel.** Ziele und optionale Rollen-IDs werden ausschließlich lokal gespeichert. Geschenkcodes und Nachrichteninhalte werden nicht in den Claim-Verlauf oder Webhooktext geschrieben. „Include message source“ überträgt optional Absender- und Kanalangaben an die selbst gewählten Ziele. Der Webhook-Test sendet erst nach ausdrücklichem Klick eine Testnachricht. Systembenachrichtigungen werden nur angezeigt, wenn der Client die Berechtigung bereits hat.

## English

Detects Discord gift links in new and edited messages and attempts redemption through Discord. Includes type filters, local statistics, history, and optional notifications. Availability and successful redemption are not guaranteed.

Install the complete folder through Moggcord Community using its matching compiler. Both source files are required: `index.tsx` provides the UI/event handling; `native.ts` sends only to explicitly configured Discord webhook URLs.

Version 1.0.1 restores the switches in “Claim options and notifications” while retaining saved values. “Claim gifts from direct messages (DMs)” enables claiming from those messages; turning it off ignores them. The six gift-type switches are editable only in Type Filtered mode.

Version 1.0.3 fixes persistence of multiple history entries and saved webhook targets while retaining existing data. Success webhooks start before optional local bookkeeping and desktop notifications. Use “Send test message” in the webhook panel for an explicit test without pings or claim-statistic changes.

Version 1.0.4 uses Discord's English catalog data or explicitly English localizations for decoration names in webhooks. Redemption and local bookkeeping remain immediate. Only the notification may wait up to four seconds for bounded naming requests. If English data is unavailable, the fallback is “Avatar Decoration” or “Discord Gift”; no translation is invented.

No webhook is configured by default, and there is no built-in support destination. URLs and optional role IDs stay in local settings. A configured success notification mentions the claiming account; optional source information can additionally include sender/channel details. Gift codes and message contents are excluded from history and webhook text. Desktop notifications require an existing permission grant.

## Validation

The release is checked with isolated fixtures and a Moggcord build. Tests do not redeem gifts or contact webhooks. This does not replace a real runtime test against future Discord updates.
