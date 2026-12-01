/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
package cc.moggcord.mobile.loader;

import android.graphics.Canvas;
import android.graphics.ColorFilter;
import android.graphics.LinearGradient;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.Shader;
import android.graphics.drawable.Drawable;

// A slanted band of light that sweeps across a pill, like the liquid shine on the panel's primary buttons.
// It only redraws itself, so the sweep sends no accessibility events.
final class ShineDrawable extends Drawable {
    // The design file slants the shine with skewX(-18deg).
    private static final float SKEW = -0.32f;
    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Matrix matrix = new Matrix();
    private final LinearGradient gradient;
    private final float band;
    private final float radius;
    private float phase = -1f;
    private float reach = 1f;
    private boolean enabled = true;

    // A negative radius rounds the ends into a pill.
    ShineDrawable(float band, float radius, int peak) {
        this.band = band;
        this.radius = radius;
        int clear = peak & 0x00FFFFFF;
        gradient = new LinearGradient(0f, 0f, band, 0f, new int[] {clear, peak, clear}, null, Shader.TileMode.CLAMP);
        paint.setShader(gradient);
    }

    // 0 starts the band just outside the left edge and 1 ends it just outside the right edge.
    // Values outside 0..1 hide it.
    void setPhase(float value) {
        if (phase == value) return;
        phase = value;
        invalidateSelf();
    }

    // The share of the width the band crosses, such as the filled part of a progress bar.
    void setReach(float value) {
        if (reach == value) return;
        reach = value;
        invalidateSelf();
    }

    @Override
    public void draw(Canvas canvas) {
        Rect bounds = getBounds();
        float width = bounds.width() * Math.min(1f, reach);
        float height = bounds.height();
        if (!enabled || phase < 0f || phase > 1f || width <= 0f || height <= 0f) return;
        float start = -band;
        float end = width - SKEW * height;
        matrix.setSkew(SKEW, 0f);
        matrix.postTranslate(bounds.left + start + phase * (end - start), bounds.top);
        gradient.setLocalMatrix(matrix);
        float corner = radius < 0f ? height / 2f : radius;
        canvas.drawRoundRect(bounds.left, bounds.top, bounds.left + width, bounds.bottom, corner, corner, paint);
    }

    @Override
    public boolean isStateful() {
        return true;
    }

    @Override
    protected boolean onStateChange(int[] state) {
        boolean value = false;
        for (int item : state) {
            if (item == android.R.attr.state_enabled) value = true;
        }
        if (value == enabled) return false;
        enabled = value;
        invalidateSelf();
        return true;
    }

    @Override
    public void setAlpha(int alpha) {
        paint.setAlpha(alpha);
        invalidateSelf();
    }

    @Override
    public void setColorFilter(ColorFilter filter) {
        paint.setColorFilter(filter);
        invalidateSelf();
    }

    @Override
    public int getOpacity() {
        return PixelFormat.TRANSLUCENT;
    }
}
