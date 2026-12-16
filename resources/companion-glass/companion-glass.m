#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>
#include <node_api.h>

// Keep Electron's root intact, including its first responder and compositor.
// AppKit manages the glass material and samples the desktop without screenshots.
@interface SGCompanionSurface : NSView
@property(nonatomic, strong) NSView *renderer;
@property(nonatomic) NSAutoresizingMaskOptions originalMask;
@end
@implementation SGCompanionSurface
@end

static bool SetGlass(int32_t number, bool enable) {
  NSWindow *window = [NSApp windowWithWindowNumber:number];
  NSView *content = window.contentView;
  // ElectronNSPanel subclasses ElectronNSWindow and uses AppKit's nonactivating panel mask.
  if (!content || !(window.styleMask & NSWindowStyleMaskNonactivatingPanel)) return false;

  if ([content isKindOfClass:SGCompanionSurface.class]) {
    if (enable) return true;
    SGCompanionSurface *surface = (SGCompanionSurface *)content;
    NSView *renderer = surface.renderer;
    [renderer removeFromSuperview];
    renderer.autoresizingMask = surface.originalMask;
    window.contentView = renderer;
    [window invalidateShadow];
    return false;
  }
  if (!enable) return false;

  if (@available(macOS 26.0, *)) {
    // Keep the continuous corners of the integrated panel without a specular outline.
    const CGFloat radius = 28, inset = 1.5;
    const NSRect bounds = content.bounds;
    SGCompanionSurface *surface = [[SGCompanionSurface alloc] initWithFrame:bounds];
    surface.wantsLayer = YES;
    surface.layer.cornerRadius = radius;
    surface.layer.cornerCurve = kCACornerCurveContinuous;
    surface.layer.masksToBounds = YES;
    surface.renderer = content;
    surface.originalMask = content.autoresizingMask;

    NSGlassEffectView *glass = [[NSGlassEffectView alloc] initWithFrame:NSInsetRect(bounds, -inset, -inset)];
    glass.style = NSGlassEffectViewStyleRegular;
    glass.appearance = [NSAppearance appearanceNamed:NSAppearanceNameAqua];
    glass.cornerRadius = radius + inset;
    glass.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    NSView *box = [[NSView alloc] initWithFrame:glass.bounds];
    glass.contentView = box;
    [surface addSubview:glass];

    // Electron's frameless NSPanel still has a title bar in its style mask.
    // Without this flag AppKit reserves that height when the panel resizes.
    window.styleMask |= NSWindowStyleMaskFullSizeContentView;
    window.contentView = surface;
    surface.frame = bounds;
    [box addSubview:content];
    content.frame = NSInsetRect(box.bounds, inset, inset);
    content.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    [window invalidateShadow];
    return true;
  }
  return false;
}

static napi_value Apply(napi_env env, napi_callback_info info) {
  size_t count = 2;
  napi_value args[2], result;
  int32_t number;
  bool enable;
  if (napi_get_cb_info(env, info, &count, args, NULL, NULL) != napi_ok || count != 2 ||
      napi_get_value_int32(env, args[0], &number) != napi_ok || number <= 0 ||
      napi_get_value_bool(env, args[1], &enable) != napi_ok || !NSThread.isMainThread) {
    napi_throw_type_error(env, NULL, "Expected a panel number and enabled flag on the main thread");
    return NULL;
  }
  napi_get_boolean(env, SetGlass(number, enable), &result);
  return result;
}

// The web layer cannot clip the AppKit material behind it. Animate one mask
// around both layers while Chromium lays out at the final window size.
static napi_value Reveal(napi_env env, napi_callback_info info) {
  size_t count = 6;
  napi_value args[6], result;
  int32_t number, x, y, size, ms;
  bool closing;
  if (napi_get_cb_info(env, info, &count, args, NULL, NULL) != napi_ok || count != 6 ||
      napi_get_value_int32(env, args[0], &number) != napi_ok ||
      napi_get_value_int32(env, args[1], &x) != napi_ok ||
      napi_get_value_int32(env, args[2], &y) != napi_ok ||
      napi_get_value_int32(env, args[3], &size) != napi_ok ||
      napi_get_value_bool(env, args[4], &closing) != napi_ok ||
      napi_get_value_int32(env, args[5], &ms) != napi_ok || !NSThread.isMainThread) {
    napi_throw_type_error(env, NULL, "Expected panel, avatar bounds, direction and duration");
    return NULL;
  }
  NSView *surface = [NSApp windowWithWindowNumber:number].contentView;
  if (![surface isKindOfClass:SGCompanionSurface.class]) {
    napi_get_boolean(env, false, &result);
    return result;
  }
  CALayer *layer = surface.layer;
  [CATransaction begin];
  [CATransaction setDisableActions:YES];
  if (!closing && !ms) {
    layer.mask = nil;
  } else {
    CGRect full = layer.bounds;
    CGRect orb = CGRectMake(x, layer.geometryFlipped ? y : full.size.height - y - size, size, size);
    CALayer *mask = layer.mask ?: [CALayer layer];
    if (!layer.mask) {
      mask.backgroundColor = NSColor.blackColor.CGColor;
      mask.frame = full;
      mask.cornerRadius = layer.cornerRadius;
      layer.mask = mask;
    }
    // A second click can reverse the transition before the first one ends.
    CALayer *from = mask.presentationLayer ?: mask;
    CGRect bounds = from.bounds;
    CGPoint position = from.position;
    CGFloat radius = from.cornerRadius;
    [mask removeAllAnimations];
    mask.frame = closing ? orb : full;
    mask.cornerRadius = closing ? size / 2.0 : layer.cornerRadius;
    if (ms > 0) {
      NSDictionary *start = @{@"bounds": [NSValue valueWithRect:bounds],
                              @"position": [NSValue valueWithPoint:position], @"cornerRadius": @(radius)};
      for (NSString *key in start) {
        CABasicAnimation *animation = [CABasicAnimation animationWithKeyPath:key];
        animation.fromValue = start[key];
        animation.toValue = [mask valueForKey:key];
        animation.duration = ms / 1000.0;
        animation.timingFunction = [CAMediaTimingFunction functionWithControlPoints:0.45 :0 :0.15 :1];
        [mask addAnimation:animation forKey:key];
      }
    }
  }
  [CATransaction commit];
  napi_get_boolean(env, true, &result);
  return result;
}

NAPI_MODULE_INIT() {
  napi_value fn;
  napi_create_function(env, "setGlass", NAPI_AUTO_LENGTH, Apply, NULL, &fn);
  napi_set_named_property(env, exports, "setGlass", fn);
  napi_create_function(env, "reveal", NAPI_AUTO_LENGTH, Reveal, NULL, &fn);
  napi_set_named_property(env, exports, "reveal", fn);
  return exports;
}
