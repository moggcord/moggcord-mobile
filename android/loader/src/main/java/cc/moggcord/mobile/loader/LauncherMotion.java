/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
package cc.moggcord.mobile.loader;

import android.animation.ValueAnimator;
import android.graphics.LinearGradient;
import android.graphics.Matrix;
import android.graphics.Shader;
import android.view.View;
import android.view.animation.DecelerateInterpolator;
import android.view.animation.LinearInterpolator;
import android.widget.TextView;

// Motion from the Moggcord Mobile panel: the hero rises in once and the title shimmers.
// With animations turned off in Android, the launcher stays still and shows the first shimmer frame.
final class LauncherMotion {
    // The Midnight shimmer, repeated once per title width so it loops without a seam.
    private static final int[] SHIMMER = {0xFF8EAFF4, 0xFFBCD1FC, 0xFFE7EEFF, 0xFFB3BFF7, 0xFFA29BDD, 0xFF8EAFF4};
    private static final float[] STOPS = {0f, 0.28f, 0.48f, 0.68f, 0.86f, 1f};
    private final TextView title;
    private final Matrix offset = new Matrix();
    private ValueAnimator shimmer;

    LauncherMotion(TextView title) {
        this.title = title;
        title.addOnLayoutChangeListener((view, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom) -> {
            if (right - left != oldRight - oldLeft) paint(right - left);
        });
    }

    static void rise(View... views) {
        if (!ValueAnimator.areAnimatorsEnabled()) return;
        float distance = 14 * views[0].getResources().getDisplayMetrics().density;
        for (int index = 0; index < views.length; index++) {
            View view = views[index];
            view.setAlpha(0f);
            view.setTranslationY(distance);
            view.animate().alpha(1f).translationY(0f).setStartDelay(80L * index).setDuration(700)
                .setInterpolator(new DecelerateInterpolator(2f));
        }
    }

    void resume() {
        if (shimmer != null) {
            shimmer.resume();
            return;
        }
        if (!ValueAnimator.areAnimatorsEnabled()) return;
        shimmer = ValueAnimator.ofFloat(0f, 1f);
        shimmer.setDuration(3200);
        shimmer.setRepeatCount(ValueAnimator.INFINITE);
        shimmer.setInterpolator(new LinearInterpolator());
        shimmer.addUpdateListener(animation -> {
            Shader shader = title.getPaint().getShader();
            if (shader == null) return;
            offset.setTranslate(animation.getAnimatedFraction() * title.getWidth(), 0);
            shader.setLocalMatrix(offset);
            title.invalidate();
        });
        shimmer.start();
    }

    void pause() {
        if (shimmer != null) shimmer.pause();
    }

    void stop() {
        if (shimmer != null) shimmer.cancel();
        shimmer = null;
    }

    private void paint(int width) {
        Shader shader = null;
        if (width > 0) {
            shader = new LinearGradient(0, 0, width, 0, SHIMMER, STOPS, Shader.TileMode.REPEAT);
            shader.setLocalMatrix(offset);
        }
        title.getPaint().setShader(shader);
        title.invalidate();
    }
}
