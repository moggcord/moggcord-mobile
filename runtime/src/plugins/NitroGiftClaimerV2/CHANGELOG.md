# 1.0.4

- Resolve decoration webhook names from Discord's authenticated collectibles catalog with `locale=en-US`, or explicit English localization fields.
- Ignore untranslated cached names, slugs, and unrelated recursively nested names.
- Keep one bounded gift-metadata request and a separate bounded English-product lookup. Known message/entitlement SKUs skip waiting for gift metadata.
- Start the naming/notification job before local bookkeeping; redemption and local success processing do not wait for naming, and each target receives at most one success notification.
- Retain the native helper, current emoji, settings, proxy-safe persistence, filters, and explicit test-message button.

# 1.0.3

- Copy flat history and webhook records before array append/remove operations so settings remain cloneable across IPC.
- Preserve existing saved data and start automatic success webhooks before optional local bookkeeping or notifications.
- Add an explicit “Send test message” button in the webhook panel; test messages do not ping roles/users or change claim history/statistics.
- Keep the native helper, current emoji, claim filters, and redemption behavior unchanged.

# 1.0.2

- Use animated Nitro emoji `<a:a_nitro:1578580907210707058>` in webhook notifications.

# 1.0.1

- Restore all thirteen boolean controls in a plugin-owned settings panel compatible with Moggcord's current plugin modal.
- Preserve existing setting keys, defaults, and saved values. Direct-message claiming keeps its positive on/off meaning.
- Keep the six gift-type switches disabled in Fastest mode and editable in Type Filtered mode.
- No changes to redemption, webhook delivery, native helper, or logging behavior.

# 1.0.0

- Package the current plugin source for Moggcord Desktop, including its native helper.
- Remove every built-in webhook destination, legacy fallback endpoint, role constant, and personal author ID. Keep original author names and license notices.
- Use only locally configured custom webhooks; the initial list is empty.
- Include public animated emoji `1541212212859895929` in webhook notifications.
- Process message edits through the same filter and duplicate-protection path as new messages.
- Validate complete gift URL hosts and paths, including full code length, instead of matching valid-looking substrings.
- Bound metadata lookups to two seconds. Successful redemption bookkeeping and notifications do not wait for metadata, and a failed lookup is not retried within the same attempt.
- Recognize nested payment-source errors and keep optional success reporting outside the redemption error handler.
- Require an explicit validated webhook URL in the native helper. Use existing browser notification permission instead of importing Electron into community code.
