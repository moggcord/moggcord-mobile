/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
import { noteCrash } from "@core/debug/bootGuard";
import { after } from "@lib/api/patcher";
import { _lazyContextSymbol } from "@metro/lazy";
import type { LazyModuleContext } from "@metro/types";
import { findByNameLazy } from "@metro/wrappers";

/** Tells the boot guard when Discord's crash screen comes up, which stays as Discord draws it */
export default function noteCrashes() {
    const context: LazyModuleContext = findByNameLazy("ErrorBoundary")[_lazyContextSymbol];
    const prototype = new Promise(resolve => context.getExports((exp: any) => resolve(exp.prototype)));
    return after.await("render", prototype as any, function (this: any) {
        if (this.state?.error) noteCrash();
    });
}
