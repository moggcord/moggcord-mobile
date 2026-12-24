/*
 * Copyright (c) 2026 Moggcord contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
package cc.moggcord.mobile.loader;

import android.util.Log;

import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.List;

import de.robv.android.xposed.XC_MethodHook;
import de.robv.android.xposed.XposedBridge;

/**
 * Lets plugins call the loader. The runtime sends { revenge: { method, args } } to FileReaderModule.readAsDataURL, or
 * synchronously to react-native-svg's getBBox where Discord still has it, and gets { result } or { error } back.
 */
final class LoaderBridge {
    private static final String TAG = "MoggcordMobile";
    private static final String KEY = "revenge";
    private static boolean installed;

    private LoaderBridge() { }

    static synchronized void install(ClassLoader loader) {
        if (installed) return;
        Class<?> readableMap;
        try {
            readableMap = Class.forName("com.facebook.react.bridge.ReadableMap", false, loader);
        } catch (Throwable error) {
            Log.w(TAG, "Plugins can't call the loader: React Native's maps weren't found.", error);
            return;
        }
        Calls calls = new Calls(loader, readableMap);
        boolean any = false;
        try {
            Class<?> reader = Class.forName("com.facebook.react.modules.blob.FileReaderModule", false, loader);
            for (Method method : reader.getDeclaredMethods()) {
                if (!method.getName().equals("readAsDataURL") || method.getParameterTypes().length != 2) continue;
                XposedBridge.hookMethod(method, new XC_MethodHook() {
                    @Override
                    protected void beforeHookedMethod(MethodHookParam call) throws Throwable {
                        Object request = calls.request(call.args[0]);
                        if (request == null) return;
                        Object promise = call.args[1];
                        promise.getClass().getMethod("resolve", Object.class).invoke(promise, calls.answer(request));
                        call.setResult(null);
                    }
                });
                any = true;
            }
        } catch (Throwable error) {
            Log.w(TAG, "The asynchronous loader bridge isn't available.", error);
        }
        // Newer Discord has no react-native-svg; the asynchronous bridge is enough then
        for (String name : new String[] { "com.horcrux.svg.RNSVGRenderableManager", "com.horcrux.svg.RenderableViewManager" }) {
            try {
                Class<?> svg = Class.forName(name, false, loader);
                for (Method method : svg.getDeclaredMethods()) {
                    if (!method.getName().equals("getBBox") || method.getParameterTypes().length != 2) continue;
                    XposedBridge.hookMethod(method, new XC_MethodHook() {
                        @Override
                        protected void beforeHookedMethod(MethodHookParam call) throws Throwable {
                            Object request = calls.request(call.args[1]);
                            if (request != null) call.setResult(calls.answer(request));
                        }
                    });
                    any = true;
                }
            } catch (Throwable ignored) {
                // Not this version's class
            }
        }
        installed = any;
    }

    /** What plugins can ask for */
    static Object dispatch(String method, List<Object> args) throws Exception {
        switch (method) {
            case "revenge.info":
                return "Moggcord Mobile " + BuildConfig.RUNTIME_VERSION;
            case "moggcord.smoothType.configure":
                return SmoothCaret.configure(args);
            case "moggcord.screenPrivacy.set":
                return ScreenPrivacy.set(args);
            default:
                throw new IllegalArgumentException("The loader has no " + method);
        }
    }

    /** Reads requests from React Native's maps and writes answers back, through their interfaces */
    private static final class Calls {
        private final Class<?> readableMap;
        private final Method hasKey, getMap, getString, getArray;
        private final Method size, getType, getBoolean, getDouble, getArrayString;
        private final Method createMap;

        Calls(ClassLoader loader, Class<?> readableMap) {
            this.readableMap = readableMap;
            try {
                Class<?> readableArray = Class.forName("com.facebook.react.bridge.ReadableArray", false, loader);
                hasKey = readableMap.getMethod("hasKey", String.class);
                getMap = readableMap.getMethod("getMap", String.class);
                getString = readableMap.getMethod("getString", String.class);
                getArray = readableMap.getMethod("getArray", String.class);
                size = readableArray.getMethod("size");
                getType = readableArray.getMethod("getType", int.class);
                getBoolean = readableArray.getMethod("getBoolean", int.class);
                getDouble = readableArray.getMethod("getDouble", int.class);
                getArrayString = readableArray.getMethod("getString", int.class);
                createMap = Class.forName("com.facebook.react.bridge.Arguments", false, loader).getMethod("createMap");
            } catch (ReflectiveOperationException error) {
                throw new IllegalStateException(error);
            }
        }

        /** The { method, args } a plugin sent, or null for Discord's own calls */
        Object request(Object value) throws ReflectiveOperationException {
            if (!readableMap.isInstance(value) || !(Boolean) hasKey.invoke(value, KEY)) return null;
            return getMap.invoke(value, KEY);
        }

        Object answer(Object request) throws ReflectiveOperationException {
            Object response = createMap.invoke(null);
            Class<?> type = response.getClass();
            try {
                String method = (String) getString.invoke(request, "method");
                List<Object> args = new ArrayList<>();
                Object list = (Boolean) hasKey.invoke(request, "args") ? getArray.invoke(request, "args") : null;
                int count = list == null ? 0 : (Integer) size.invoke(list);
                for (int index = 0; index < count; index++) {
                    String kind = String.valueOf(getType.invoke(list, index));
                    if (kind.equals("Boolean")) args.add(getBoolean.invoke(list, index));
                    else if (kind.equals("Number")) args.add(getDouble.invoke(list, index));
                    else if (kind.equals("String")) args.add(getArrayString.invoke(list, index));
                    else args.add(null);
                }
                Object result = dispatch(String.valueOf(method), args);
                if (result instanceof Boolean) type.getMethod("putBoolean", String.class, boolean.class).invoke(response, "result", result);
                else if (result instanceof Number) type.getMethod("putDouble", String.class, double.class).invoke(response, "result", ((Number) result).doubleValue());
                else if (result != null) type.getMethod("putString", String.class, String.class).invoke(response, "result", result.toString());
                else type.getMethod("putNull", String.class).invoke(response, "result");
            } catch (Throwable error) {
                Throwable cause = error instanceof java.lang.reflect.InvocationTargetException && error.getCause() != null ? error.getCause() : error;
                type.getMethod("putString", String.class, String.class).invoke(response, "error", String.valueOf(cause.getMessage()));
            }
            return response;
        }
    }
}
