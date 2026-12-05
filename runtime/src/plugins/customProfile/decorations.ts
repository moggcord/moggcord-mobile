/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * Avatar decorations, Discord's own: a profile keeps the decoration's shop product, as Moggcord PC does, and Discord
 * draws it.
 */

import { findByProps } from "@metro";

import { getStore } from "../common";

/** Discord's collectible item type for avatar decorations */
export const COLLECTIBLE_AVATAR_DECORATION = 0;

const SKU_ID = /^\d{17,20}$/;
const isDecoration = (item: any) => item?.type === COLLECTIBLE_AVATAR_DECORATION;

/**
 * Discord's avatar decoration for a saved pick. Discord draws a decoration from its shop product and uses the
 * decoration's asset only without one. Picks made in 0.5.4 and 0.5.5 saved the asset, so those are looked up in the
 * shop, and drawn from the asset where the shop doesn't have them
 */
export function avatarDecoration(id: string) {
    const products = getStore("CollectiblesCategoryStore")?.products;
    const item = SKU_ID.test(id)
        ? (products?.get?.(id) ?? products?.[id])?.items?.find(isDecoration)
        : (typeof products?.values === "function" ? [...products.values()] : Object.values(products ?? {}))
            .flatMap((entry: any) => entry?.items ?? [])
            .find((entry: any) => isDecoration(entry) && entry.asset === id);
    return { asset: typeof item?.asset === "string" ? item.asset : id, skuId: item?.skuId ?? (SKU_ID.test(id) ? id : undefined) };
}

/** The picture of a saved decoration, as Discord draws it */
export function decorationUrl(id: string, size = 96): string | undefined {
    return findByProps("getAvatarDecorationURL")?.getAvatarDecorationURL?.({ avatarDecoration: avatarDecoration(id), size, canAnimate: false });
}
