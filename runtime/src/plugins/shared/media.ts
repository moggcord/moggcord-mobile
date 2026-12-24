/*
 * Endcord for Android
 * Copyright (c) 2026 rootpoi and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Endcord PC's file and media plugins: viewing documents and archives, keeping favourites, and better YouTube titles.
 *
 * What more than one of the FileViewer, PdfViewer, ZipPreview, FixFileExtensions, FavoriteAnything and GifCollections plugins uses.
 */

import { choose } from "../ui/dialogs";

export const extension = (name?: string) => (name?.split(".").pop() ?? "").toLowerCase();

export function pick<T extends { filename?: string; }>(title: string, items: T[], then: (item: T) => void) {
    if (items.length === 1) then(items[0]);
    else choose(title, items.map(item => ({ label: item.filename ?? "?", value: item })), then);
}
