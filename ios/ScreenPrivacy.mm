/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
#import "ScreenPrivacy.h"
#import <UIKit/UIKit.h>

namespace {
NSString *const savedKey = @"MoggcordScreenPrivacy";
// Only touched on the main thread
BOOL hiding = NO;
NSHashTable<UIView *> *curtains = nil;

UIView *makeCurtain(CGRect frame) {
    UIView *curtain = [[UIView alloc] initWithFrame:frame];
    curtain.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
    curtain.backgroundColor = UIColor.systemBackgroundColor;
    UIImageView *icon = [[UIImageView alloc] initWithImage:[UIImage systemImageNamed:@"eye.slash.fill"
        withConfiguration:[UIImageSymbolConfiguration configurationWithPointSize:44 weight:UIImageSymbolWeightRegular]]];
    icon.tintColor = UIColor.secondaryLabelColor;
    icon.center = CGPointMake(CGRectGetMidX(curtain.bounds), CGRectGetMidY(curtain.bounds));
    icon.autoresizingMask = UIViewAutoresizingFlexibleLeftMargin | UIViewAutoresizingFlexibleRightMargin |
        UIViewAutoresizingFlexibleTopMargin | UIViewAutoresizingFlexibleBottomMargin;
    [curtain addSubview:icon];
    return curtain;
}

void drawOpen() {
    for (UIView *curtain in curtains.allObjects) [curtain removeFromSuperview];
    [curtains removeAllObjects];
}

void drawClosed() {
    if (!hiding) return;
    drawOpen();
    for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
        if (![scene isKindOfClass:UIWindowScene.class]) continue;
        for (UIWindow *window in ((UIWindowScene *)scene).windows) {
            if (window.hidden) continue;
            UIView *curtain = makeCurtain(window.bounds);
            [window addSubview:curtain];
            [curtains addObject:curtain];
        }
    }
}

void apply(BOOL hidden) {
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        curtains = [NSHashTable weakObjectsHashTable];
        NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
        // Posted before iOS takes the app switcher's picture, and whether or not the app uses scenes
        [center addObserverForName:UIApplicationWillResignActiveNotification object:nil queue:nil
            usingBlock:^(NSNotification *) { drawClosed(); }];
        [center addObserverForName:UIApplicationDidBecomeActiveNotification object:nil queue:nil
            usingBlock:^(NSNotification *) { drawOpen(); }];
    });
    hiding = hidden;
    if (!hidden) drawOpen();
    else if (UIApplication.sharedApplication.applicationState != UIApplicationStateActive) drawClosed();
}
}

void MoggcordSetScreenPrivacy(BOOL hidden) {
    if (hidden) [NSUserDefaults.standardUserDefaults setBool:YES forKey:savedKey];
    else [NSUserDefaults.standardUserDefaults removeObjectForKey:savedKey];
    dispatch_async(dispatch_get_main_queue(), ^{ apply(hidden); });
}

void MoggcordRestoreScreenPrivacy(void) {
    if (![NSUserDefaults.standardUserDefaults boolForKey:savedKey]) return;
    dispatch_async(dispatch_get_main_queue(), ^{ apply(YES); });
}
