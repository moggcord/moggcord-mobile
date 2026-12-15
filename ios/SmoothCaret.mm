/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
#import "SmoothCaret.h"
#import <UIKit/UIKit.h>
#import <objc/runtime.h>

namespace {
// Only touched on the main thread
UIColor *caretColor = nil;

/// Text boxes draw their caret in their tintColor: while SmoothType is on, theirs is the plugin's color
void hookTint(Class cls) {
    SEL selector = @selector(tintColor);
    Method method = class_getInstanceMethod(cls, selector);
    if (!method) return;
    using Getter = UIColor *(*)(id, SEL);
    Getter previous = reinterpret_cast<Getter>(method_getImplementation(method));
    IMP replacement = imp_implementationWithBlock(^UIColor *(id view) {
        return caretColor ?: previous(view, selector);
    });
    // Added to the class itself, so UIView's own tintColor stays untouched
    if (!class_addMethod(cls, selector, replacement, method_getTypeEncoding(method))) method_setImplementation(method, replacement);
}

void refresh(UIView *view) {
    if ([view isKindOfClass:UITextView.class] || [view isKindOfClass:UITextField.class]) [view tintColorDidChange];
    for (UIView *child in view.subviews) refresh(child);
}
}

void MoggcordConfigureSmoothCaret(BOOL enabled, unsigned rgb) {
    dispatch_async(dispatch_get_main_queue(), ^{
        static dispatch_once_t once;
        dispatch_once(&once, ^{
            hookTint(UITextView.class);
            hookTint(UITextField.class);
        });
        caretColor = enabled ? [UIColor colorWithRed:((rgb >> 16) & 255) / 255.0 green:((rgb >> 8) & 255) / 255.0
            blue:(rgb & 255) / 255.0 alpha:1] : nil;
        for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
            if (![scene isKindOfClass:UIWindowScene.class]) continue;
            for (UIWindow *window in ((UIWindowScene *)scene).windows) refresh(window);
        }
    });
}
