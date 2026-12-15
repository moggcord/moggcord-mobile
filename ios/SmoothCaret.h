/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
#import <Foundation/Foundation.h>

/// SmoothType's caret color in text boxes; iOS 17 and newer already glide the caret themselves. Call on any thread.
void MoggcordConfigureSmoothCaret(BOOL enabled, unsigned rgb);
