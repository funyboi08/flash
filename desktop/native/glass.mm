// The Liquid Glass behind Flash's windows. Electron can't make it, so this puts macOS's own
// view (NSGlassEffectView) under the page. macOS 13 to 15 don't have it and get a blurred background.
//   glass(window.getNativeWindowHandle(), { radius, inset, tint: [r, g, b, a], blur }) -> 'glass' | 'blur'
//   fade(window.getNativeWindowHandle(), from, to, seconds)
#import <AppKit/AppKit.h>
#import <node_api.h>

static NSString *const NAME = @"flash-glass";

static double number(napi_env env, napi_value from, const char *key, double otherwise) {
    napi_value v;
    double n = otherwise;
    if (napi_get_named_property(env, from, key, &v) == napi_ok) napi_get_value_double(env, v, &n);
    return n;
}

static NSImage *rounded(CGFloat r) {
    NSImage *image = [NSImage imageWithSize:NSMakeSize(r * 2 + 1, r * 2 + 1) flipped:NO drawingHandler:^BOOL(NSRect box) {
        [[NSBezierPath bezierPathWithRoundedRect:box xRadius:r yRadius:r] fill];
        return YES;
    }];
    image.capInsets = NSEdgeInsetsMake(r, r, r, r);
    image.resizingMode = NSImageResizingModeStretch;
    return image;
}

static NSView *view(napi_env env, napi_value handle) {
    void *bytes = nullptr;
    size_t length = 0;
    bool is = false;
    if (napi_is_buffer(env, handle, &is) != napi_ok || !is || napi_get_buffer_info(env, handle, &bytes, &length) != napi_ok || length != sizeof(void *)) {
        napi_throw_type_error(env, nullptr, "not a window handle");
        return nil;
    }
    return (__bridge NSView *)*(void **)bytes;
}

static napi_value Glass(napi_env env, napi_callback_info info) {
    size_t count = 2;
    napi_value args[2];
    napi_get_cb_info(env, info, &count, args, nullptr, nullptr);
    if (count < 2) { napi_throw_type_error(env, nullptr, "glass(handle, options)"); return nullptr; }
    NSView *root = view(env, args[0]);
    if (!root) return nullptr;
    CGFloat radius = number(env, args[1], "radius", 0), inset = number(env, args[1], "inset", 0);
    double c[4] = {0, 0, 0, 0};
    napi_value tint;
    bool isArray = false;
    if (napi_get_named_property(env, args[1], "tint", &tint) == napi_ok) napi_is_array(env, tint, &isArray);
    for (uint32_t i = 0; isArray && i < 4; i++) {
        napi_value part;
        if (napi_get_element(env, tint, i, &part) == napi_ok) napi_get_value_double(env, part, &c[i]);
    }

    const char *made = "blur";
    @autoreleasepool {
        NSWindow *window = root.window;
        window.opaque = NO;
        window.backgroundColor = NSColor.clearColor;
        window.appearance = [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua]; // Flash's text is always light
        for (NSView *old in [root.subviews copy]) if ([old.identifier isEqual:NAME]) [old removeFromSuperview];

        NSView *under;
        NSRect frame = NSInsetRect(root.bounds, inset, inset);
        bool plain = number(env, args[1], "blur", 0) != 0; // to see on a new Mac what an older one shows
        if (@available(macOS 26.0, *)) {
            if (!plain) {
                NSGlassEffectView *glass = [[NSGlassEffectView alloc] initWithFrame:frame];
                glass.style = NSGlassEffectViewStyleClear;
                glass.cornerRadius = radius;
                if (c[3] > 0) glass.tintColor = [NSColor colorWithSRGBRed:c[0] green:c[1] blue:c[2] alpha:c[3]];
                under = glass;
                made = "glass";
            }
        }
        if (!under) {
            NSVisualEffectView *blur = [[NSVisualEffectView alloc] initWithFrame:frame];
            blur.material = NSVisualEffectMaterialHUDWindow;
            blur.blendingMode = NSVisualEffectBlendingModeBehindWindow;
            blur.state = NSVisualEffectStateActive;
            if (radius > 0) blur.maskImage = rounded(radius);
            under = blur;
        }
        under.identifier = NAME;
        under.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
        [root addSubview:under positioned:NSWindowBelow relativeTo:nil];
        [window invalidateShadow];
    }
    napi_value result;
    napi_create_string_utf8(env, made, NAPI_AUTO_LENGTH, &result);
    return result;
}

/// The glass isn't part of the page, so the page can't fade it. This fades the whole window, without any work per frame for Flash.
static napi_value Fade(napi_env env, napi_callback_info info) {
    size_t count = 4;
    napi_value args[4];
    napi_get_cb_info(env, info, &count, args, nullptr, nullptr);
    if (count < 4) { napi_throw_type_error(env, nullptr, "fade(handle, from, to, seconds)"); return nullptr; }
    NSView *root = view(env, args[0]);
    if (!root) return nullptr;
    double from = 1, to = 1, seconds = 0;
    napi_get_value_double(env, args[1], &from);
    napi_get_value_double(env, args[2], &to);
    napi_get_value_double(env, args[3], &seconds);
    @autoreleasepool {
        NSWindow *window = root.window;
        window.alphaValue = from;
        [NSAnimationContext runAnimationGroup:^(NSAnimationContext *context) {
            context.duration = seconds;
            window.animator.alphaValue = to;
        }];
    }
    return nullptr;
}

NAPI_MODULE_INIT() {
    napi_value fn;
    napi_create_function(env, "glass", NAPI_AUTO_LENGTH, Glass, nullptr, &fn);
    napi_set_named_property(env, exports, "glass", fn);
    napi_create_function(env, "fade", NAPI_AUTO_LENGTH, Fade, nullptr, &fn);
    napi_set_named_property(env, exports, "fade", fn);
    return exports;
}
