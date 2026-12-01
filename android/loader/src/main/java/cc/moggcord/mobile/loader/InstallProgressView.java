/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
package cc.moggcord.mobile.loader;

import android.animation.ValueAnimator;
import android.content.Context;
import android.text.TextUtils;
import android.util.AttributeSet;
import android.view.LayoutInflater;
import android.view.animation.LinearInterpolator;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

public final class InstallProgressView extends LinearLayout {
    private final ProgressBar bar;
    private final ShineDrawable shine;
    private final TextView percent;
    private final TextView phase;
    private final TextView time;
    private final TextView log;
    private final Runnable observer = this::scheduleRender;
    private final Runnable frame = this::render;
    private final Runnable clock = this::updateClock;
    private boolean renderScheduled;
    private ValueAnimator sweep;

    public InstallProgressView(Context context, AttributeSet attributes) {
        super(context, attributes);
        setOrientation(VERTICAL);
        LayoutInflater.from(context).inflate(R.layout.install_progress_content, this, true);
        bar = findViewById(R.id.install_progress);
        percent = findViewById(R.id.install_percent);
        phase = findViewById(R.id.install_phase);
        time = findViewById(R.id.install_time);
        log = findViewById(R.id.install_log);
        // A light that runs along the filled part of the bar while Moggcord is being installed.
        float density = getResources().getDisplayMetrics().density;
        shine = new ShineDrawable(90 * density, 3 * density, 0x8CFFFFFF);
        bar.setForeground(shine);
    }

    @Override
    protected void onAttachedToWindow() {
        super.onAttachedToWindow();
        InstallProgress.observe(observer);
        render();
    }

    @Override
    protected void onDetachedFromWindow() {
        InstallProgress.stopObserving(observer);
        removeCallbacks(frame);
        removeCallbacks(clock);
        renderScheduled = false;
        stopShine();
        super.onDetachedFromWindow();
    }

    @Override
    protected void onWindowVisibilityChanged(int visibility) {
        super.onWindowVisibilityChanged(visibility);
        animateShine();
    }

    private void scheduleRender() {
        if (renderScheduled) return;
        renderScheduled = true;
        postOnAnimation(frame);
    }

    private void render() {
        renderScheduled = false;
        setVisibility(InstallProgress.hasProgress() ? VISIBLE : GONE);
        animateShine();
        if (!InstallProgress.hasProgress()) {
            removeCallbacks(clock);
            return;
        }
        Context context = getContext();
        int value = InstallProgress.percent();
        bar.setProgress(value);
        shine.setReach(value / 100f);
        updateText(percent, context.getString(R.string.install_percent_value, value));
        updateText(phase, InstallProgress.phaseText(context));
        updateText(log, InstallProgress.logText(context));
        updateClock();
    }

    private void updateClock() {
        removeCallbacks(clock);
        updateText(time, InstallProgress.timeText(getContext()));
        if (InstallProgress.isRunning()) postDelayed(clock, 1000);
    }

    // The light only runs while an install is in progress and the launcher is on screen.
    private void animateShine() {
        boolean run = InstallProgress.isRunning() && isAttachedToWindow() && getWindowVisibility() == VISIBLE
            && ValueAnimator.areAnimatorsEnabled();
        if (run == (sweep != null)) return;
        if (!run) {
            stopShine();
            return;
        }
        sweep = ValueAnimator.ofFloat(0f, 1f);
        sweep.setDuration(1600);
        sweep.setRepeatCount(ValueAnimator.INFINITE);
        sweep.setInterpolator(new LinearInterpolator());
        sweep.addUpdateListener(animation -> shine.setPhase(animation.getAnimatedFraction()));
        sweep.start();
    }

    private void stopShine() {
        if (sweep != null) sweep.cancel();
        sweep = null;
        shine.setPhase(-1f);
    }

    private static void updateText(TextView view, String text) {
        if (!TextUtils.equals(view.getText(), text)) view.setText(text);
    }
}
