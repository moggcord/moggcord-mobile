/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
#import <Foundation/Foundation.h>

/// PrivacyCurtain: covers Discord while it isn't the active app, so the app switcher shows no chats. Saved for the next
/// start. iOS lets no app block screenshots. Call on any thread.
void MoggcordSetScreenPrivacy(BOOL hidden);

/// Covers Discord from the start when that was on last time, before plugins run
void MoggcordRestoreScreenPrivacy(void);
