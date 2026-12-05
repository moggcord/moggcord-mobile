/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
/*
 * Avatar decorations, Discord's own: a profile keeps the decoration's asset, as Moggcord PC does, and Discord draws it.
 */

import { findByProps } from "@metro";

import { getStore } from "../common";

/** Discord's collectible item type for avatar decorations */
export const COLLECTIBLE_AVATAR_DECORATION = 0;

/**
 * Discord's avatar decoration for a saved pick. Earlier picks saved the shop product's skuId instead of the
 * decoration's asset, so those are looked up in the shop
 */
export function avatarDecoration(id: string) {
    const products = getStore("CollectiblesCategoryStore")?.products;
    const product = products?.get?.(id) ?? products?.[id];
    const asset = product?.items?.find((item: any) => item?.type === COLLECTIBLE_AVATAR_DECORATION)?.asset;
    return { asset: typeof asset === "string" ? asset : id, skuId: id };
}

/** The picture of a saved decoration, as Discord draws it */
export function decorationUrl(id: string, size = 96): string | undefined {
    return findByProps("getAvatarDecorationURL")?.getAvatarDecorationURL?.({ avatarDecoration: avatarDecoration(id), size, canAnimate: false });
}
