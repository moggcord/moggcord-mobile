/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
package cc.moggcord.mobile.loader;

import android.text.SpannableStringBuilder;
import android.text.Spanned;
import android.text.style.ForegroundColorSpan;

// The digit field behind the Moggcord Mobile hero. It uses the seed, glyphs and fade of digitRows in
// shared/screen.js, so the launcher and the panel show the same pattern.
final class HeroDigits {
    private static final String GLYPHS = "0123456789SX$#";
    private static final int ROWS = 12;
    private static final int COLUMNS = 40;
    private static final long MODULUS = 2147483647L;
    private long seed = 11;

    private HeroDigits() {}

    static CharSequence create(int accent) {
        HeroDigits digits = new HeroDigits();
        SpannableStringBuilder text = new SpannableStringBuilder();
        for (int row = 0; row < ROWS; row++) {
            if (row > 0) text.append('\n');
            int start = text.length();
            for (int column = 0; column < COLUMNS; column++) {
                if (column > 0) text.append(' ');
                text.append(digits.random() < 0.46 ? GLYPHS.charAt((int) (digits.random() * GLYPHS.length())) : ' ');
            }
            int alpha = Math.round(255 * 0.3f * (1f - row / (float) ROWS));
            text.setSpan(new ForegroundColorSpan((alpha << 24) | (accent & 0x00FFFFFF)), start, text.length(),
                Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        }
        return text;
    }

    private double random() {
        seed = seed * 16807 % MODULUS;
        return seed / (double) MODULUS;
    }
}
