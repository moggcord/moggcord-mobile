/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
package cc.moggcord.mobile.loader;

import android.annotation.TargetApi;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.Drawable;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.text.Layout;
import android.view.Gravity;
import android.view.animation.Interpolator;
import android.view.animation.PathInterpolator;
import android.widget.EditText;
import android.widget.TextView;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.WeakHashMap;

import de.robv.android.xposed.XC_MethodHook;
import de.robv.android.xposed.XposedHelpers;

/**
 * SmoothType's caret: text boxes get a caret that glides to where you type instead of jumping, in the plugin's color.
 * Android's own caret is hidden while it's on and comes back when it's turned off.
 */
final class SmoothCaret {
    private static final long BLINK = 500;
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    // Only touched on the main thread
    private static final Map<TextView, State> STATES = new WeakHashMap<>();
    private static volatile boolean enabled;
    private static volatile int color = 0xffffffff;
    private static volatile long duration = 60;
    private static volatile Interpolator easing = curve("ease");
    private static boolean installed;

    private SmoothCaret() { }

    private static final class State {
        Drawable original;
        boolean shown;
        float fromX, fromTop, fromBottom, toX, toTop, toBottom;
        long start, moved;
    }

    static synchronized void install() {
        if (installed || Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return;
        XposedHelpers.findAndHookMethod(TextView.class, "onDraw", Canvas.class, new XC_MethodHook() {
            @Override
            protected void afterHookedMethod(MethodHookParam call) {
                if (!enabled || !(call.thisObject instanceof EditText)) return;
                try {
                    draw((TextView) call.thisObject, (Canvas) call.args[0]);
                } catch (Throwable ignored) {
                    // A text box Discord draws in a way this doesn't expect keeps Android's caret
                }
            }
        });
        installed = true;
    }

    /** From SmoothType: enabled, color (0xRRGGBB), transition delay in milliseconds, CSS easing name */
    static Object configure(List<Object> args) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) throw new IllegalStateException("This needs Android 10 or newer.");
        if (!installed) throw new IllegalStateException("The caret couldn't be attached.");
        boolean on = args.size() > 0 && Boolean.TRUE.equals(args.get(0));
        if (args.size() > 1 && args.get(1) instanceof Number) color = 0xff000000 | (((Number) args.get(1)).intValue() & 0xffffff);
        if (args.size() > 2 && args.get(2) instanceof Number) duration = Math.max(0, Math.min(2000, ((Number) args.get(2)).longValue()));
        if (args.size() > 3 && args.get(3) instanceof String) easing = curve((String) args.get(3));
        enabled = on;
        MAIN.post(() -> refresh(on));
        return true;
    }

    private static Interpolator curve(String name) {
        switch (name) {
            case "linear": return new PathInterpolator(0f, 0f, 1f, 1f);
            case "ease-in": return new PathInterpolator(0.42f, 0f, 1f, 1f);
            case "ease-out": return new PathInterpolator(0f, 0f, 0.58f, 1f);
            case "ease-in-out": return new PathInterpolator(0.42f, 0f, 0.58f, 1f);
            default: return new PathInterpolator(0.25f, 0.1f, 0.25f, 1f);
        }
    }

    @TargetApi(Build.VERSION_CODES.Q)
    private static void refresh(boolean on) {
        for (Map.Entry<TextView, State> entry : new ArrayList<>(STATES.entrySet())) {
            TextView view = entry.getKey();
            if (view == null) continue;
            if (!on) view.setTextCursorDrawable(entry.getValue().original);
            view.invalidate();
        }
        if (!on) STATES.clear();
    }

    @TargetApi(Build.VERSION_CODES.Q)
    private static void draw(TextView view, Canvas canvas) {
        State state = STATES.get(view);
        if (state == null) {
            state = new State();
            state.original = view.getTextCursorDrawable();
            STATES.put(view, state);
            view.setTextCursorDrawable(new ColorDrawable(Color.TRANSPARENT));
        }
        Layout layout = view.getLayout();
        int offset = view.getSelectionStart();
        if (layout == null || !view.isFocused() || offset < 0 || offset != view.getSelectionEnd()) {
            state.shown = false;
            return;
        }

        int line = layout.getLineForOffset(offset);
        float top = view.getExtendedPaddingTop() + verticalOffset(view, layout);
        float x = view.getCompoundPaddingLeft() + layout.getPrimaryHorizontal(offset);
        float lineTop = top + layout.getLineTop(line);
        float lineBottom = top + layout.getLineBottom(line);
        long now = SystemClock.uptimeMillis();
        float progress = state.shown && duration > 0 ? Math.min(1f, (now - state.start) / (float) duration) : 1f;
        float eased = easing.getInterpolation(progress);
        float currentX = state.fromX + (state.toX - state.fromX) * eased;
        float currentTop = state.fromTop + (state.toTop - state.fromTop) * eased;
        float currentBottom = state.fromBottom + (state.toBottom - state.fromBottom) * eased;

        if (!state.shown) {
            // Appears where it is, without gliding in from the last text box
            state.fromX = state.toX = currentX = x;
            state.fromTop = state.toTop = currentTop = lineTop;
            state.fromBottom = state.toBottom = currentBottom = lineBottom;
            state.start = state.moved = now;
            state.shown = true;
            progress = 1f;
        } else if (x != state.toX || lineTop != state.toTop || lineBottom != state.toBottom) {
            state.fromX = currentX;
            state.fromTop = currentTop;
            state.fromBottom = currentBottom;
            state.toX = x;
            state.toTop = lineTop;
            state.toBottom = lineBottom;
            state.start = state.moved = now;
            progress = duration > 0 ? 0f : 1f;
            if (duration <= 0) {
                currentX = x;
                currentTop = lineTop;
                currentBottom = lineBottom;
            }
        }

        // Stays lit while it moves, then blinks like Android's caret
        long still = now - state.moved;
        if (progress < 1f || (still / BLINK) % 2 == 0) {
            float width = Math.max(1f, 2f * view.getResources().getDisplayMetrics().density);
            Paint paint = new Paint();
            paint.setColor(color);
            canvas.drawRect(currentX - width / 2, currentTop, currentX + width / 2, currentBottom, paint);
        }
        if (progress < 1f) view.postInvalidateOnAnimation();
        else view.postInvalidateDelayed(BLINK - still % BLINK);
    }

    /** Where TextView puts its text in a box taller than it, as its own private getVerticalOffset does */
    private static int verticalOffset(TextView view, Layout layout) {
        int gravity = view.getGravity() & Gravity.VERTICAL_GRAVITY_MASK;
        if (gravity == Gravity.TOP) return 0;
        int box = view.getMeasuredHeight() - view.getExtendedPaddingTop() - view.getExtendedPaddingBottom();
        int text = layout.getHeight();
        if (text >= box) return 0;
        return gravity == Gravity.BOTTOM ? box - text : (box - text) >> 1;
    }
}
