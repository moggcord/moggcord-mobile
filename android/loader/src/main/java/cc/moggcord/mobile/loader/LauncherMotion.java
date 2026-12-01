/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
package cc.moggcord.mobile.loader;

import android.animation.Animator;
import android.animation.ObjectAnimator;
import android.animation.ValueAnimator;
import android.graphics.LinearGradient;
import android.graphics.Matrix;
import android.graphics.Shader;
import android.view.View;
import android.view.animation.AccelerateDecelerateInterpolator;
import android.view.animation.DecelerateInterpolator;
import android.view.animation.LinearInterpolator;
import android.widget.TextView;

import java.util.ArrayList;
import java.util.List;

// Motion from the Moggcord Mobile panel: the hero rises in once, the title shimmers, the glow behind the
// logo breathes and a shine sweeps across the main button. The loops only change alpha, shaders and
// drawables, never position or size, so they do not flood accessibility services with events.
// With animations turned off in Android, the launcher stays still and shows the first frame.
final class LauncherMotion {
    // The Midnight shimmer, repeated once per title width so it loops without a seam.
    private static final int[] SHIMMER = {0xFF8EAFF4, 0xFFBCD1FC, 0xFFE7EEFF, 0xFFB3BFF7, 0xFFA29BDD, 0xFF8EAFF4};
    private static final float[] STOPS = {0f, 0.28f, 0.48f, 0.68f, 0.86f, 1f};
    // The shine crosses the button in the first part of each loop, then the button rests.
    private static final float SWEEP = 0.3f;
    private final TextView title;
    private final View halo;
    private final ShineDrawable[] shines;
    private final Matrix offset = new Matrix();
    private final List<Animator> loops = new ArrayList<>();

    LauncherMotion(TextView title, View halo, ShineDrawable... shines) {
        this.title = title;
        this.halo = halo;
        this.shines = shines;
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
        if (!loops.isEmpty()) {
            for (Animator loop : loops) loop.resume();
            return;
        }
        if (!ValueAnimator.areAnimatorsEnabled()) return;

        ValueAnimator shimmer = loop(3200);
        shimmer.addUpdateListener(animation -> {
            Shader shader = title.getPaint().getShader();
            if (shader == null) return;
            offset.setTranslate(animation.getAnimatedFraction() * title.getWidth(), 0);
            shader.setLocalMatrix(offset);
            title.invalidate();
        });

        ObjectAnimator breathe = ObjectAnimator.ofFloat(halo, View.ALPHA, 1f, 0.55f);
        breathe.setDuration(2800);
        breathe.setRepeatCount(ValueAnimator.INFINITE);
        breathe.setRepeatMode(ValueAnimator.REVERSE);
        breathe.setInterpolator(new AccelerateDecelerateInterpolator());

        ValueAnimator sweep = loop(4200);
        sweep.addUpdateListener(animation -> {
            float progress = animation.getAnimatedFraction() / SWEEP;
            float phase = progress > 1f ? -1f : 1f - (1f - progress) * (1f - progress) * (1f - progress);
            for (ShineDrawable shine : shines) shine.setPhase(phase);
        });

        loops.add(shimmer);
        loops.add(breathe);
        loops.add(sweep);
        for (Animator loop : loops) loop.start();
    }

    void pause() {
        for (Animator loop : loops) loop.pause();
    }

    void stop() {
        for (Animator loop : loops) loop.cancel();
        loops.clear();
    }

    private static ValueAnimator loop(long duration) {
        ValueAnimator animator = ValueAnimator.ofFloat(0f, 1f);
        animator.setDuration(duration);
        animator.setRepeatCount(ValueAnimator.INFINITE);
        animator.setInterpolator(new LinearInterpolator());
        return animator;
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
