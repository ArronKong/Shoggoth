// Private macOS Companion accelerator. prepare() only reads accessibility
// metadata, off the Service event loop. commit() consumes one bound ticket.
// Never activate a window, post input events, read AXValue or request TCC.
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#include <node_api.h>

static double now(void) { return NSProcessInfo.processInfo.systemUptime; }

static AXUIElementRef ax(id obj) {
  if (!obj || CFGetTypeID((__bridge CFTypeRef)obj) != AXUIElementGetTypeID()) return NULL;
  return (__bridge AXUIElementRef)obj;
}

static BOOL owned(id element, pid_t pid) {
  pid_t owner = 0;
  return ax(element) && AXUIElementGetPid(ax(element), &owner) == kAXErrorSuccess && owner == pid;
}

static id attribute(id obj, NSString *name) {
  if (!ax(obj)) return nil;
  CFTypeRef result = NULL;
  AXUIElementSetMessagingTimeout(ax(obj), 0.08);
  if (AXUIElementCopyAttributeValue(ax(obj), (__bridge CFStringRef)name, &result) != kAXErrorSuccess) return nil;
  return CFBridgingRelease(result);
}

// Batch per node. Never interpret a timeout, truncated tree or transient read
// failure as evidence that a candidate is unique.
static NSDictionary *attributes(id obj, NSArray *names) {
  if (!ax(obj)) return nil;
  CFArrayRef output = NULL;
  AXUIElementSetMessagingTimeout(ax(obj), 0.08);
  if (AXUIElementCopyMultipleAttributeValues(ax(obj), (__bridge CFArrayRef)names, 0, &output) != kAXErrorSuccess) return nil;
  NSArray *values = CFBridgingRelease(output);
  if (values.count != names.count) return nil;
  NSMutableDictionary *result = [NSMutableDictionary dictionary];
  for (NSUInteger i = 0; i < names.count; i++) {
    id value = values[i];
    if (CFGetTypeID((__bridge CFTypeRef)value) == AXValueGetTypeID()
        && AXValueGetType((__bridge AXValueRef)value) == kAXValueAXErrorType) {
      AXError error;
      if (!AXValueGetValue((__bridge AXValueRef)value, kAXValueAXErrorType, &error)
          || (error != kAXErrorAttributeUnsupported && error != kAXErrorNoValue)) return nil;
    } else if (value != NSNull.null) result[names[i]] = value;
  }
  return result;
}

static CGRect frame(NSDictionary *attrs) {
  CGPoint origin;
  CGSize size;
  id p = attrs[@"AXPosition"], s = attrs[@"AXSize"];
  if (!p || !s || CFGetTypeID((__bridge CFTypeRef)p) != AXValueGetTypeID()
      || CFGetTypeID((__bridge CFTypeRef)s) != AXValueGetTypeID()
      || !AXValueGetValue((__bridge AXValueRef)p, kAXValueCGPointType, &origin)
      || !AXValueGetValue((__bridge AXValueRef)s, kAXValueCGSizeType, &size)
      || !(size.width > 0 && size.height > 0)) return CGRectNull;
  return (CGRect){ origin, size };
}

static BOOL sameFrame(CGRect a, CGRect b) {
  return !CGRectIsNull(a) && !CGRectIsNull(b) && fabs(a.origin.x - b.origin.x) <= 1
    && fabs(a.origin.y - b.origin.y) <= 1 && fabs(a.size.width - b.size.width) <= 1
    && fabs(a.size.height - b.size.height) <= 1;
}

static NSString *label(id text) {
  if (![text isKindOfClass:NSString.class]) return nil;
  return [[text precomposedStringWithCompatibilityMapping]
    stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].lowercaseString;
}

static BOOL clickable(NSString *role) {
  return [@[@"AXButton", @"AXLink", @"AXCheckBox", @"AXRadioButton"] containsObject:role];
}

static CGRect windowBounds(pid_t pid, CGWindowID wid) {
  NSArray *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionIncludingWindow, wid));
  if (windows.count != 1) return CGRectNull;
  NSDictionary *win = windows.firstObject;
  CGRect bounds;
  if (![win[(id)kCGWindowNumber] isEqual:@(wid)] || ![win[(id)kCGWindowOwnerPID] isEqual:@(pid)]
      || ![win[(id)kCGWindowIsOnscreen] boolValue] || ![win[(id)kCGWindowLayer] isEqual:@0]
      || !CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)win[(id)kCGWindowBounds], &bounds))
    return CGRectNull;
  return bounds;
}

@interface SGPress : NSObject
@property(nonatomic) pid_t pid;
@property(nonatomic) CGWindowID wid;
@property(nonatomic) CGRect bounds;
@property(nonatomic, copy) NSString *bundle, *target, *key, *requestedTitle, *title, *role;
@property(nonatomic, strong) NSRunningApplication *process;
@property(nonatomic, strong) id app, window, element;
@property(nonatomic) BOOL consumed;
@property(nonatomic) double expires;
@end

@implementation SGPress

// CG supplies the captured window number. AX has no public window-number
// accessor, so require a unique matching frame owned by that process.
- (NSString *)bindWindow:(BOOL)recheck {
  if (!AXIsProcessTrusted() || !CGPreflightScreenCaptureAccess()) return @"permission";
  if (!_process || _process.terminated || ![_process.bundleIdentifier isEqual:_bundle]) return @"changed";
  CGRect actual = windowBounds(_pid, _wid);
  if (CGRectIsNull(actual) || (recheck && !sameFrame(actual, _bounds))) return @"changed";
  NSArray *windows = attribute(_app, @"AXWindows");
  if (![windows isKindOfClass:NSArray.class] || !windows.count || windows.count > 16) return @"unsupported";
  id match = nil;
  NSString *caption = nil;
  for (id win in windows) {
    if (now() > _expires) return @"unsupported";
    if (!owned(win, _pid)) return @"changed";
    NSDictionary *attrs = attributes(win, @[@"AXPosition", @"AXSize", @"AXTitle", @"AXMinimized", @"AXSheets"]);
    if (!attrs) return @"unsupported";
    if ([attrs[@"AXMinimized"] boolValue]) continue;
    CGRect rect = frame(attrs);
    if (CGRectIsNull(rect)) return @"unsupported";
    if (!sameFrame(rect, actual)) continue;
    if (match || [attrs[@"AXSheets"] count]) return @"ambiguous";
    match = win;
    caption = attrs[@"AXTitle"] ?: @"";
  }
  if (!match) return @"changed";
  if (_requestedTitle && ![caption isEqual:_requestedTitle]) return @"changed";
  // A menu command is application-wide. Refuse to guess which document
  // receives it if the captured window is not the app's main window.
  if (_key && windows.count > 1 && ![match isEqual:attribute(_app, @"AXMainWindow")]) return @"ambiguous";
  if (recheck && (![_window isEqual:match] || ![_title isEqual:caption])) return @"changed";
  _bounds = actual;
  _window = match;
  _title = caption;
  return nil;
}

- (BOOL)matches:(NSDictionary *)attrs {
  NSString *role = attrs[@"AXRole"];
  if ([_target isEqual:@"@close"]) {
    return [role isEqual:@"AXButton"] && [attrs[@"AXSubrole"] isEqual:@"AXCloseButton"]
      && [_element isEqual:attribute(_window, @"AXCloseButton")];
  }
  if (_key) {
    if (![role isEqual:@"AXMenuItem"] || ![attrs[@"AXMenuItemCmdModifiers"] isEqual:@0]
        || ![label(attrs[@"AXMenuItemCmdChar"]) isEqual:[_key substringFromIndex:4]]) return NO;
    NSString *name = label(attrs[@"AXTitle"]);
    if (!name.length) return NO;
    if ([_key isEqual:@"cmd+r"]) {
      return [@[@"刷新", @"刷新页面", @"刷新网页", @"重新加载", @"重新加载页面", @"重新加载此页", @"重新载入",
        @"重新载入页面", @"重新载入此页", @"重新載入頁面", @"reload", @"refresh", @"reload page", @"refresh page",
        @"reload this page", @"reload tab"] containsObject:name];
    }
    return [name isEqual:@"undo"] || [name hasPrefix:@"undo "] || [name hasPrefix:@"撤销"] || [name hasPrefix:@"撤銷"];
  }
  return clickable(role)
    && ([label(attrs[@"AXTitle"]) isEqual:_target] || [label(attrs[@"AXDescription"]) isEqual:_target]);
}

- (BOOL)validateElement {
  if (!owned(_element, _pid)) return NO;
  NSArray *fields = _key
    ? @[@"AXRole", @"AXTitle", @"AXMenuItemCmdChar", @"AXMenuItemCmdModifiers", @"AXEnabled"]
    : @[@"AXRole", @"AXTitle", @"AXDescription", @"AXEnabled", @"AXWindow", @"AXPosition", @"AXSize", @"AXSubrole"];
  NSDictionary *attrs = attributes(_element, fields);
  if (![attrs[@"AXRole"] isEqual:_role] || ![self matches:attrs] || ![attrs[@"AXEnabled"] isEqual:@YES]) return NO;
  if (_key) return YES;
  for (NSString *name in @[@"AXTitle", @"AXDescription"]) {
    NSString *text = label(attrs[name]);
    if (text.length && [text rangeOfString:@"secure|password|passcode|密码|口令|验证码"
                                   options:NSRegularExpressionSearch].location != NSNotFound) return NO;
  }
  CGRect box = frame(attrs);
  return [attrs[@"AXWindow"] isEqual:_window] && ![attrs[@"AXSubrole"] isEqual:@"AXSecureTextField"]
    && !CGRectIsNull(box) && CGRectContainsPoint(_bounds, CGPointMake(CGRectGetMidX(box), CGRectGetMidY(box)));
}

- (NSString *)findElement:(SGPress *)hint aliases:(NSArray *)aliases {
  if ([_target isEqual:@"@close"]) {
    _element = attribute(_window, @"AXCloseButton");
    _role = @"AXButton";
    if (!_element) return @"unsupported";
    return [self validateElement] ? nil : @"ambiguous";
  }
  id root = _key ? attribute(_app, @"AXMenuBar") : _window;
  if (!owned(root, _pid)) return @"unsupported";
  NSMutableArray *nodes = [NSMutableArray arrayWithObject:root];
  NSArray *fields = _key
    ? @[@"AXRole", @"AXTitle", @"AXMenuItemCmdChar", @"AXMenuItemCmdModifiers", @"AXChildren"]
    : @[@"AXRole", @"AXTitle", @"AXDescription", @"AXChildren"];
  // An existing reference is only a candidate. Walk the live tree even on
  // cache hits to catch new duplicates and removed controls.
  BOOL warm = [hint.window isEqual:_window] && [hint.title isEqual:_title]
    && (_key ? [_key isEqual:hint.key] : [_target isEqual:hint.target]);
  if (warm) {
    _element = hint.element;
    _role = hint.role;
  }
  BOOL found = NO;
  id alternative = nil;
  NSString *alternateName = nil, *alternateRole = nil;
  BOOL multiple = NO;
  for (NSUInteger i = 0; i < nodes.count; i++) {
    if (now() > _expires || !owned(nodes[i], _pid)) return @"unsupported";
    BOOL cached = [_element isEqual:nodes[i]] && !found;
    NSDictionary *attrs = attributes(nodes[i], cached ? @[@"AXChildren"] : fields);
    if (!attrs || (!cached && !attrs[@"AXRole"])) return @"unsupported";
    if (cached || [self matches:attrs]) {
      if (found) return @"ambiguous";
      if (_element && !cached) return @"changed";
      found = YES;
      _element = nodes[i];
      if (!cached) _role = attrs[@"AXRole"];
    } else if (!found && aliases.count && clickable(attrs[@"AXRole"])) {
      for (NSString *field in @[@"AXTitle", @"AXDescription"]) {
        NSString *name = label(attrs[field]);
        if (!name.length || ![aliases containsObject:name]) continue;
        if (alternative) multiple = YES;
        alternative = nodes[i];
        alternateName = name;
        alternateRole = attrs[@"AXRole"];
        break;
      }
    }
    NSArray *children = attrs[@"AXChildren"];
    if (!children) continue;
    if (![children isKindOfClass:NSArray.class] || nodes.count + children.count > 512) return @"unsupported";
    [nodes addObjectsFromArray:children];
  }
  if (!found) {
    if (warm) return @"changed";
    if (!alternative) return @"unsupported";
    if (multiple) return @"ambiguous";
    // Pin the actual matched name for both validation and commit.
    _element = alternative;
    _role = alternateRole;
    _target = alternateName;
  }
  if (![self validateElement]) return @"ambiguous";
  CFArrayRef names = NULL;
  if (AXUIElementCopyActionNames(ax(_element), &names) != kAXErrorSuccess) return @"unsupported";
  NSArray *actions = CFBridgingRelease(names);
  return [actions containsObject:@"AXPress"] ? nil : @"unsupported";
}

- (NSString *)prepare:(NSDictionary *)input hint:(SGPress *)hint {
  _pid = [input[@"pid"] intValue];
  _wid = [input[@"windowId"] unsignedIntValue];
  _bundle = input[@"app"];
  _requestedTitle = input[@"title"];
  _target = label(input[@"label"]);
  _key = input[@"key"];
  if (_pid <= 0 || _pid == getpid() || !_wid || _wid == UINT32_MAX
      || ![input[@"pid"] isEqual:@(_pid)] || ![input[@"windowId"] isEqual:@(_wid)]
      || !_bundle.length || (_key && ![@[@"cmd+r", @"cmd+z"] containsObject:_key])
      || (_key != nil) == (_target.length != 0)
      || ([_target hasPrefix:@"@"] && ![input[@"label"] isEqual:@"@close"])) return @"changed";
  _expires = now() + 0.30;
  _process = [NSRunningApplication runningApplicationWithProcessIdentifier:_pid];
  BOOL reuse = hint && hint.pid == _pid && hint.wid == _wid && [hint.bundle isEqual:_bundle]
    && [hint.process isEqual:_process] && !hint.process.terminated;
  _app = reuse ? hint.app : CFBridgingRelease(AXUIElementCreateApplication(_pid));
  NSString *error = [self bindWindow:NO];
  if (error) return error;
  error = [self findElement:reuse ? hint : nil aliases:input[@"aliases"]];
  if (error) return error;
  _expires = now() + 0.25;
  return nil;
}

- (NSString *)commit {
  if (_consumed || now() > _expires) return @"changed";
  _consumed = YES;
  NSString *error = [self bindWindow:YES];
  if (error) return [error isEqual:@"unsupported"] ? @"changed" : error;
  if (![self validateElement] || now() > _expires) return @"changed";
  // After entering AXPress, *all* errors (including timeouts) are uncertain.
  return AXUIElementPerformAction(ax(_element), kAXPressAction) == kAXErrorSuccess ? @"dispatched" : @"unknown";
}
@end

static const napi_type_tag ticketTag = { 0xc2321299aca30d06ULL, 0xa70323bebfeb419fULL };

static napi_value stringValue(napi_env env, NSString *str) {
  napi_value result;
  napi_create_string_utf8(env, str.UTF8String, NAPI_AUTO_LENGTH, &result);
  return result;
}

static SGPress *unwrap(napi_env env, napi_value value) {
  void *ptr = NULL;
  bool valid = false;
  napi_valuetype type;
  if (value && napi_typeof(env, value, &type) == napi_ok && type == napi_object
      && napi_check_object_type_tag(env, value, &ticketTag, &valid) == napi_ok && valid
      && napi_unwrap(env, value, &ptr) == napi_ok) return (__bridge SGPress *)ptr;
  return nil;
}

static void releaseTicket(napi_env env, void *data, void *hint) {
  (void)env; (void)hint;
  CFRelease(data);
}

@interface SGPreparation : NSObject
@property(nonatomic) napi_async_work work;
@property(nonatomic) napi_deferred deferred;
@property(nonatomic, strong) NSData *input;
@property(nonatomic, strong) SGPress *hint, *ticket;
@property(nonatomic, copy) NSString *error;
@end
@implementation SGPreparation
@end

static void findTarget(napi_env env, void *data) {
  (void)env;
  @autoreleasepool {
    SGPreparation *job = (__bridge SGPreparation *)data;
    @try {
      id request = [NSJSONSerialization JSONObjectWithData:job.input options:0 error:nil];
      if (![request isKindOfClass:NSDictionary.class]) { job.error = @"changed"; return; }
      job.ticket = [SGPress new];
      job.error = [job.ticket prepare:request hint:job.hint];
    } @catch (NSException *exception) { job.error = @"changed"; }
  }
}

static void finishTarget(napi_env env, napi_status status, void *data) {
  @autoreleasepool {
    SGPreparation *job = CFBridgingRelease(data);
    napi_value result;
    if (status != napi_ok || job.error || !job.ticket) {
      result = stringValue(env, job.error ?: @"changed");
    } else {
      void *ptr = (__bridge_retained void *)job.ticket;
      if (napi_create_object(env, &result) != napi_ok || napi_type_tag_object(env, result, &ticketTag) != napi_ok
          || napi_wrap(env, result, ptr, releaseTicket, NULL, NULL) != napi_ok) {
        CFRelease(ptr);
        result = stringValue(env, @"changed");
      }
    }
    napi_resolve_deferred(env, job.deferred, result);
    napi_delete_async_work(env, job.work);
  }
}

static napi_value prepare(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    napi_value args[2], promise;
    size_t argc = 2, size = 0;
    char buffer[4096];
    if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || !argc
        || napi_get_value_string_utf8(env, args[0], buffer, sizeof(buffer), &size) != napi_ok
        || size == 0 || size >= sizeof(buffer) - 1) return stringValue(env, @"changed");
    SGPreparation *job = [SGPreparation new];
    job.input = [NSData dataWithBytes:buffer length:size];
    if (argc > 1) job.hint = unwrap(env, args[1]);
    napi_deferred deferred;
    napi_async_work work;
    if (napi_create_promise(env, &deferred, &promise) != napi_ok) return stringValue(env, @"changed");
    job.deferred = deferred;
    void *data = (__bridge_retained void *)job;
    if (napi_create_async_work(env, NULL, stringValue(env, @"companion.findTarget"), findTarget, finishTarget,
        data, &work) == napi_ok) {
      job.work = work;
      if (napi_queue_async_work(env, work) == napi_ok) return promise;
      napi_delete_async_work(env, work);
    }
    CFRelease(data);
    napi_resolve_deferred(env, deferred, stringValue(env, @"changed"));
    return promise;
  }
}

static napi_value commit(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    napi_value value;
    size_t argc = 1;
    if (napi_get_cb_info(env, info, &argc, &value, NULL, NULL) != napi_ok || !argc) return stringValue(env, @"changed");
    @try { return stringValue(env, [unwrap(env, value) commit] ?: @"changed"); }
    @catch (NSException *exception) { return stringValue(env, @"unknown"); }
  }
}

NAPI_MODULE_INIT() {
  napi_property_descriptor properties[] = {
    { "prepare", NULL, prepare, NULL, NULL, NULL, napi_default, NULL },
    { "commit", NULL, commit, NULL, NULL, NULL, napi_default, NULL },
  };
  napi_define_properties(env, exports, 2, properties);
  return exports;
}
