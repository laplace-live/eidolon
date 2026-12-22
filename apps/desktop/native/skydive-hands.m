// Skydive's hands on a Mac: the program the local server runs to post Skydive's mouse and key events
// (apps/bot/src/local/hands/mac.ts), a JSON line each way. macOS has one pointer, so Skydive borrows
// it, and an event tap gives it back as the owner reaches for it: docs/skydive.md, "The pointer".
//
// apps/bot/test/local/skydive-hands.m includes this with SIMULATED set, over a pointer in memory.

#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <QuartzCore/QuartzCore.h>
#include <dlfcn.h>
#include <pthread.h>
#include <time.h>

/// On every event posted here, which the tap sees too.
static const int64_t TAG = 0x6569646f6c6f6e;
/// The mode a request's events go out in: the tap runs between them, and no other request does.
static CFStringRef const POSTING = CFSTR("live.laplace.eidolon.posting");
static const double CLICK_SECONDS = 0.015;
static const double KEY_SECONDS = 0.001;
static const double TEXT_SECONDS = 0.00025;
/// How long the tap outlives a request: the request's last events are still on their way, and a
/// second click on Stop is for no app.
static const double LINGER_SECONDS = 1;
/// macOS shows a hidden pointer again as another app comes to the front, so it is hidden once more
/// then, and this often.
static const double HIDE_SECONDS = 0.4;
static const double ESCAPE_MS = 500;
enum {
  ESCAPE_KEY = 53,
  SPACE_KEY = 49,
  /// macOS keeps this much text an event.
  TEXT_UNITS = 20,
};

typedef struct {
  CGEventType down, up, dragged;
  CGMouseButton which;
} Button;
static const Button LEFT = {kCGEventLeftMouseDown, kCGEventLeftMouseUp, kCGEventLeftMouseDragged,
                            kCGMouseButtonLeft};
static const Button RIGHT = {kCGEventRightMouseDown, kCGEventRightMouseUp,
                             kCGEventRightMouseDragged, kCGMouseButtonRight};
static const Button MIDDLE = {kCGEventOtherMouseDown, kCGEventOtherMouseUp,
                              kCGEventOtherMouseDragged, kCGMouseButtonCenter};
static const Button *const BUTTONS[] = {&LEFT, &RIGHT, &MIDDLE};

#pragma mark - The Mac

static void post(CGEventRef event);
static CGPoint where(void);
static void warp(CGPoint to);
static void hidePointer(void);
static void showPointer(void);
static void stand(CGPoint at);
static void unstand(void);
static void tap(BOOL on);
static BOOL tapping(void);
static unsigned pressed(void);
static BOOL trusted(void);
static NSString *frontApp(void);

#pragma mark - What one thread owns

/// The run loop of the thread that owns all of this: it runs the tap and posts every event, so
/// nothing here takes a lock.
static CFRunLoopRef hands;
/// A request is under way, or ended less than LINGER_SECONDS ago.
static BOOL watching;
static CFRunLoopTimerRef lingering;

/// The pointer is where Skydive put it, hidden, and a copy of the owner's arrow stands at `owner`.
static BOOL borrowed;
static CGPoint owner;
/// When the pointer last went back to the owner, on the clock of the events' timestamps.
static uint64_t returnedAt;
static CFRunLoopTimerRef hiding;

/// The buttons the owner holds down, a bit each.
static unsigned buttons;
/// When the owner last moved the mouse, and last did anything else, in epoch ms.
static double movedAt, actedAt;
/// The owner acted while a request's events were going out: the rest of them don't.
static BOOL cut;
/// Skydive let go of something as the owner acted, and has yet to hear of it.
static BOOL dropped;

static CGPoint placed;
static const Button *holding;
static int64_t holdingClicks;
/// Skydive's keys that are down, in order, each with the flags its event went down with.
static NSMutableArray<NSArray<NSNumber *> *> *keys;

/// The page's Stop button, in global points; null until it says.
static CGRect stopButton;
/// The owner's button went down on Stop: its up is for no app either.
static BOOL stopping;
/// The owner stopped the request.
static BOOL stopped;
static double escapedAt;

static uint64_t uptime(void) { return clock_gettime_nsec_np(CLOCK_UPTIME_RAW); }
static double epochMs(void) { return (double)clock_gettime_nsec_np(CLOCK_REALTIME) / 1e6; }

static void say(NSDictionary *line) {
  NSMutableData *data = [[NSJSONSerialization dataWithJSONObject:line options:0
                                                           error:NULL] mutableCopy];
  [data appendBytes:"\n" length:1];
  (void)write(STDOUT_FILENO, data.bytes, data.length);
}

static void onHands(CFRunLoopMode mode, void (^run)(void)) {
  CFRunLoopPerformBlock(hands, mode, run);
  CFRunLoopWakeUp(hands);
}

static CFRunLoopTimerRef every(double seconds, void (^run)(void)) {
  CFRunLoopTimerRef timer =
      CFRunLoopTimerCreateWithHandler(NULL, CFAbsoluteTimeGetCurrent() + seconds, seconds, 0, 0,
                                      ^(CFRunLoopTimerRef fired) {
                                        (void)fired;
                                        run();
                                      });
  CFRunLoopAddTimer(hands, timer, kCFRunLoopCommonModes);
  return timer;
}

static void cancel(CFRunLoopTimerRef *timer) {
  if (*timer == NULL) return;
  CFRunLoopTimerInvalidate(*timer);
  CFRelease(*timer);
  *timer = NULL;
}

/// The next event of a request goes out this long after the last; the owner's own come through.
static void pauseFor(double seconds) { CFRunLoopRunInMode(POSTING, seconds, false); }

#pragma mark - Skydive's events

static CGEventSourceRef source(void) {
  // Its own table of held keys and buttons, apart from the owner's, as Apple's header has it for
  // programs that control a computer.
  static CGEventSourceRef made;
  if (made == NULL) made = CGEventSourceCreate(kCGEventSourceStatePrivate);
  return made;
}

static void emit(CGEventRef event, CGEventFlags flags) {
  if (event == NULL) return;
  CGEventSetFlags(event, flags);
  CGEventSetIntegerValueField(event, kCGEventSourceUserData, TAG);
  CGEventSetTimestamp(event, uptime());
  post(event);
  CFRelease(event);
}

static void emitMouse(CGEventType type, CGMouseButton which, int64_t clicks, CGEventFlags flags) {
  CGEventRef event = CGEventCreateMouseEvent(source(), type, placed, which);
  if (clicks > 0) CGEventSetIntegerValueField(event, kCGMouseEventClickState, clicks);
  emit(event, flags);
}

static void emitKey(CGKeyCode code, BOOL down, CGEventFlags flags) {
  emit(CGEventCreateKeyboardEvent(source(), code, down), flags);
}

/// The flags of the keys Skydive holds.
static CGEventFlags heldFlags(void) { return keys.lastObject[1].unsignedLongLongValue; }

static void letGoOfButton(void) {
  if (holding == NULL) return;
  emitMouse(holding->up, holding->which, holdingClicks, heldFlags());
  holding = NULL;
}

static void letGo(void) {
  dropped = NO;
  letGoOfButton();
  while (keys.count > 0) {
    CGKeyCode code = keys.lastObject[0].unsignedShortValue;
    [keys removeLastObject];
    emitKey(code, NO, heldFlags());
  }
}

#pragma mark - The pointer

static void goHome(void) {
  warp(owner);
  returnedAt = uptime();
}

static void borrow(void) {
  if (borrowed) return;
  CGPoint now = where();
  // Where Skydive's last event left it is no place of the owner's: the tap has yet to undo that.
  if (hypot(now.x - placed.x, now.y - placed.y) > 1) owner = now;
  borrowed = YES;
  stand(owner);
  hidePointer();
  hiding = every(HIDE_SECONDS, ^{
    hidePointer();
  });
}

static void giveBack(void) {
  if (!borrowed) return;
  borrowed = NO;
  cancel(&hiding);
  goHome();
  showPointer();
  unstand();
}

#pragma mark - The owner's events

/// The owner did more than move the mouse: Skydive stops where it is, holding nothing.
static void ownerActed(void) {
  actedAt = epochMs();
  cut = YES;
  BOOL drops = dropped || holding != NULL || keys.count > 0;
  letGo();
  dropped = drops;
}

static void stop(void) {
  stopped = YES;
  ownerActed();
  say(@{@"event" : @"stop"});
}

static BOOL isKey(CGEventRef event, int64_t code, CGEventFlags modifiers) {
  return CGEventGetIntegerValueField(event, kCGKeyboardEventKeycode) == code &&
         (CGEventGetFlags(event) & (kCGEventFlagMaskCommand | kCGEventFlagMaskShift |
                                    kCGEventFlagMaskAlternate | kCGEventFlagMaskControl)) ==
             modifiers;
}

/// Esc twice, which stops Skydive's own app too.
static BOOL escapesTwice(CGEventRef event) {
  if (!isKey(event, ESCAPE_KEY, 0) ||
      CGEventGetIntegerValueField(event, kCGKeyboardEventAutorepeat) != 0) {
    return NO;
  }
  double now = epochMs();
  BOOL twice = now - escapedAt < ESCAPE_MS;
  escapedAt = twice ? 0 : now;
  return twice;
}

static BOOL isEmpty(CGEventRef event, CGEventField across, CGEventField down) {
  return CGEventGetIntegerValueField(event, across) == 0 &&
         CGEventGetIntegerValueField(event, down) == 0;
}

/// Every mouse event and key press of this login session, Skydive's included, before any app: what
/// it answers is what the apps get.
static CGEventRef tapped(CGEventTapProxy proxy, CGEventType type, CGEventRef event, void *info) {
  (void)proxy;
  (void)info;
  if (type == kCGEventTapDisabledByTimeout || type == kCGEventTapDisabledByUserInput) {
    if (!watching) return event;
    // macOS turned it off, and what the owner did since went by unseen.
    tap(YES);
    buttons = pressed();
    giveBack();
    ownerActed();
    return event;
  }
  BOOL key = type == kCGEventKeyDown;
  BOOL scroll = type == kCGEventScrollWheel;
  BOOL move = type == kCGEventMouseMoved || type == LEFT.dragged || type == RIGHT.dragged ||
              type == MIDDLE.dragged;
  if (CGEventGetIntegerValueField(event, kCGEventSourceUserData) == TAG) {
    // The owner took the pointer back with this one on its way, and it has just moved it again.
    if (!borrowed && !key && !scroll) {
      goHome();
      if (type == kCGEventMouseMoved) CGEventSetLocation(event, owner);
    }
    // macOS has one of each button: with Skydive's up, theirs is up too, and their own no event.
    for (unsigned i = 0; i < 3; i++) {
      if (type == BUTTONS[i]->up) buttons &= ~(1u << i);
    }
    return event;
  }

  // Another program's events aren't the owner's hand, as Skydive's own app has it too.
  BOOL hardware = CGEventGetIntegerValueField(event, kCGEventSourceUnixProcessID) == 0;
  BOOL still = move && isEmpty(event, kCGMouseEventDeltaX, kCGMouseEventDeltaY);
  if (!key) {
    if (hardware && !still) giveBack();
    if (!borrowed) {
      // One that left the mouse before the pointer was back says Skydive's place.
      if (hardware && CGEventGetTimestamp(event) <= returnedAt) CGEventSetLocation(event, owner);
      else owner = CGEventGetLocation(event);
    }
  }

  // The window over the display lets clicks through while Skydive works, so Stop's are taken here.
  if (type == LEFT.up && stopping) {
    stopping = NO;
    return NULL;
  }
  // With one of each button, their press of the one Skydive holds is no event, and their letting go
  // of it would drop what Skydive drags where their arrow stood.
  BOOL dropping = holding != NULL && type == holding->up;
  if ((type == LEFT.down || dropping) &&
      CGRectContainsPoint(stopButton, CGEventGetLocation(event))) {
    stopping = type == LEFT.down;
    stop();
    return NULL;
  }
  if (key && escapesTwice(event)) stop();

  if (!hardware || still) return event;
  // Two fingers resting on a trackpad scroll by nothing.
  if (scroll && isEmpty(event, kCGScrollWheelEventPointDeltaAxis1,
                        kCGScrollWheelEventPointDeltaAxis2)) {
    return event;
  }
  // ⌃⌥Space, which the desktop app takes, is for talking to Skydive as it works.
  if (key && isKey(event, SPACE_KEY, kCGEventFlagMaskControl | kCGEventFlagMaskAlternate)) {
    return event;
  }
  for (unsigned i = 0; i < 3; i++) {
    if (type == BUTTONS[i]->down) buttons |= 1u << i;
    if (type == BUTTONS[i]->up) buttons &= ~(1u << i);
  }
  if (move && buttons == 0 && holding == NULL) movedAt = epochMs();
  else ownerActed();
  return dropping ? NULL : event;
}

#pragma mark - Requests

static void type(NSString *text) {
  for (NSUInteger at = 0, count = 0; at < text.length && !cut; at += count) {
    count = MIN(TEXT_UNITS, text.length - at);
    // Never half an emoji: an app takes each event's text on its own.
    if (at + count < text.length &&
        CFStringIsSurrogateHighCharacter([text characterAtIndex:at + count - 1])) {
      count--;
    }
    unichar units[TEXT_UNITS];
    [text getCharacters:units range:NSMakeRange(at, count)];
    for (int down = 1; down >= 0; down--) {
      CGEventRef event = CGEventCreateKeyboardEvent(source(), 0, down == 1);
      CGEventKeyboardSetUnicodeString(event, count, units);
      emit(event, 0);
    }
    pauseFor(TEXT_SECONDS);
  }
}

static void press(NSArray<NSDictionary *> *events) {
  for (NSDictionary *each in events) {
    if (cut) return;
    NSNumber *code = each[@"code"];
    BOOL down = [each[@"down"] boolValue];
    CGEventFlags flags = [each[@"flags"] unsignedLongLongValue];
    // An up is always for the last key that went down.
    if (down) [keys addObject:@[ code, @(flags) ]];
    else [keys removeLastObject];
    emitKey(code.unsignedShortValue, down, flags);
    pauseFor(KEY_SECONDS);
  }
}

static void point(NSString *op, NSDictionary *m) {
  CGEventFlags flags = [m[@"flags"] unsignedLongLongValue];
  borrow();
  placed = CGPointMake([m[@"x"] doubleValue], [m[@"y"] doubleValue]);
  // A button held down makes a drag of a move.
  emitMouse(holding != NULL ? holding->dragged : kCGEventMouseMoved,
            holding != NULL ? holding->which : kCGMouseButtonLeft, 0, flags);
  if ([op isEqual:@"move"]) return;
  if ([op isEqual:@"scroll"]) {
    CGEventRef event =
        CGEventCreateScrollWheelEvent2(source(), kCGScrollEventUnitPixel, 2,
                                       [m[@"dy"] intValue], [m[@"dx"] intValue], 0);
    // Made where the pointer is, which has yet to move.
    CGEventSetLocation(event, placed);
    emit(event, flags);
    return;
  }
  letGoOfButton();
  holding = BUTTONS[[@[ @"left", @"right", @"middle" ] indexOfObject:m[@"button"]]];
  holdingClicks = [m[@"clicks"] longLongValue];
  emitMouse(holding->down, holding->which, holdingClicks, flags);
  if ([op isEqual:@"down"]) return;
  pauseFor(CLICK_SECONDS);
  letGoOfButton();
}

/// Whether Skydive may act on a picture taken at `seen`: one from after what the owner last did,
/// and for a press, from after they last moved the mouse too.
static BOOL mayAct(double seen, BOOL presses) {
  return buttons == 0 && seen > actedAt && (!presses || seen > movedAt);
}

static NSDictionary *act(NSString *op, NSDictionary *m) {
  // With no tap the owner's own input would go unseen.
  if (!tapping()) return @{@"error" : @"macOS doesn't let it watch the owner's mouse and keys"};
  // The rest of a drag they ended would go on as moves, however new its picture.
  if (dropped || !mayAct([m[@"seen"] doubleValue], [@[ @"click", @"down" ] containsObject:op])) {
    letGo();
    return @{@"code" : @"stale"};
  }
  cut = NO;
  if ([op isEqual:@"type"]) type(m[@"text"]);
  else if ([op isEqual:@"press"]) press(m[@"keys"]);
  else point(op, m);
  if (!cut) return @{};
  dropped = NO;
  return @{@"code" : @"interrupted"};
}

static void begin(void) {
  cancel(&lingering);
  if (!watching) owner = where();
  watching = YES;
  // What the owner did before they asked, their Enter included, is no reason to wait.
  movedAt = actedAt = escapedAt = 0;
  stopButton = CGRectNull;
  stopping = NO;
  stopped = NO;
  tap(YES);
  buttons = pressed();
}

static void end(void) {
  letGo();
  giveBack();
  // Stop Listening may be there now; a second click on Stop is still for no app.
  if (!stopped) stopButton = CGRectNull;
  cancel(&lingering);
  lingering = every(LINGER_SECONDS, ^{
    cancel(&lingering);
    watching = NO;
    tap(NO);
  });
}

static NSDictionary *perform(NSDictionary *m) {
  NSString *op = m[@"op"];
  if ([op isEqual:@"check"]) return @{@"trusted" : @(trusted())};
  if ([op isEqual:@"front"]) return @{@"bundle" : frontApp() ?: NSNull.null};
  if ([op isEqual:@"begin"]) begin();
  else if ([op isEqual:@"end"]) end();
  else if ([op isEqual:@"release"]) letGo();
  else if ([op isEqual:@"stop-button"]) {
    stopButton = CGRectMake([m[@"x"] doubleValue], [m[@"y"] doubleValue],
                            [m[@"width"] doubleValue], [m[@"height"] doubleValue]);
  } else return act(op, m);
  return @{};
}

static void answer(NSData *line) {
  NSDictionary *m = [NSJSONSerialization JSONObjectWithData:line options:0 error:NULL];
  NSMutableDictionary *reply = [perform(m) mutableCopy];
  reply[@"id"] = m[@"id"];
  say(reply);
}

static void *readRequests(void *unused) {
  (void)unused;
  char *line = NULL;
  size_t room = 0;
  for (ssize_t length; (length = getline(&line, &room, stdin)) > 0;) {
    NSData *data = [NSData dataWithBytes:line length:(NSUInteger)length];
    onHands(kCFRunLoopDefaultMode, ^{
      answer(data);
    });
  }
  // The server is done with Skydive, or gone.
  onHands(kCFRunLoopDefaultMode, ^{
    end();
    pauseFor(0.1);
    exit(0);
  });
  return NULL;
}

static void *runHands(void *ready) {
  hands = CFRunLoopGetCurrent();
  CFRunLoopAddCommonMode(hands, POSTING);
  keys = [NSMutableArray array];
  // One that does nothing: a run loop with none ends at once.
  CFRunLoopSourceContext nothing = {0};
  CFRunLoopSourceRef open = CFRunLoopSourceCreate(NULL, 0, &nothing);
  CFRunLoopAddSource(hands, open, kCFRunLoopCommonModes);
  dispatch_semaphore_signal((__bridge dispatch_semaphore_t)ready);
  CFRunLoopRun();
  return NULL;
}

static void start(void) {
  // Ctrl+C in a terminal, or its window closing, reaches this too. It ends with its stdin instead,
  // as the server does, once what Skydive holds is let go of.
  for (NSNumber *each in @[ @SIGINT, @SIGHUP, @SIGTERM, @SIGPIPE ]) signal(each.intValue, SIG_IGN);
  pthread_attr_t attributes;
  pthread_attr_init(&attributes);
  // The owner's every mouse event waits for the tap.
  pthread_attr_set_qos_class_np(&attributes, QOS_CLASS_USER_INTERACTIVE, 0);
  pthread_t thread;
  dispatch_semaphore_t ready = dispatch_semaphore_create(0);
  pthread_create(&thread, &attributes, runHands, (__bridge void *)ready);
  dispatch_semaphore_wait(ready, DISPATCH_TIME_FOREVER);
  pthread_create(&thread, &attributes, readRequests, NULL);
}

#ifndef SIMULATED

static CFMachPortRef port;

static void post(CGEventRef event) { CGEventPost(kCGHIDEventTap, event); }

static CGPoint where(void) {
  CGEventRef event = CGEventCreate(NULL);
  CGPoint at = CGEventGetLocation(event);
  CFRelease(event);
  return at;
}

static void warp(CGPoint to) {
  static CGEventSourceRef session;
  if (session == NULL) session = CGEventSourceCreate(kCGEventSourceStateCombinedSessionState);
  // Without the quarter second macOS otherwise holds the owner's own mouse still after a warp.
  CFTimeInterval interval = CGEventSourceGetLocalEventsSuppressionInterval(session);
  CGEventSourceSetLocalEventsSuppressionInterval(session, 0);
  CGWarpMouseCursorPosition(to);
  CGEventSourceSetLocalEventsSuppressionInterval(session, interval);
  CGAssociateMouseAndMouseCursorPosition(true);
}

static unsigned hides;

static void hidePointer(void) {
  // Private: with it, a process that isn't in front may hide the pointer.
  int (*connection)(void) = dlsym(RTLD_DEFAULT, "_CGSDefaultConnection");
  CGError (*setProperty)(int, int, CFStringRef, CFTypeRef) =
      dlsym(RTLD_DEFAULT, "CGSSetConnectionProperty");
  if (connection != NULL && setProperty != NULL) {
    setProperty(connection(), connection(), CFSTR("SetsCursorInBackground"), kCFBooleanTrue);
  }
  if (CGDisplayHideCursor(kCGNullDirectDisplay) == kCGErrorSuccess) hides++;
}

static void showPointer(void) {
  for (; hides > 0; hides--) CGDisplayShowCursor(kCGNullDirectDisplay);
}

static NSPanel *arrow;

static void makeArrow(void) {
  arrow = [[NSPanel alloc]
      initWithContentRect:NSZeroRect
                styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
                  backing:NSBackingStoreBuffered
                    defer:NO];
  arrow.backgroundColor = NSColor.clearColor;
  arrow.opaque = NO;
  arrow.hasShadow = NO;
  arrow.ignoresMouseEvents = YES;
  arrow.hidesOnDeactivate = NO;
  arrow.animationBehavior = NSWindowAnimationBehaviorNone;
  arrow.accessibilityElement = NO;
  // Over Skydive's own window, which is at the screen saver's level.
  arrow.level = NSScreenSaverWindowLevel + 1;
  // Out of screen captures: Skydive's picture has one cursor, its own.
  arrow.sharingType = NSWindowSharingNone;
  arrow.collectionBehavior =
      NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorStationary |
      NSWindowCollectionBehaviorIgnoresCycle | NSWindowCollectionBehaviorFullScreenAuxiliary |
      NSWindowCollectionBehaviorCanJoinAllApplications;
  NSImageView *view = [NSImageView imageViewWithImage:NSCursor.arrowCursor.image];
  view.imageScaling = NSImageScaleAxesIndependently;
  arrow.contentView = view;
}

static void stand(CGPoint at) {
  dispatch_semaphore_t shown = dispatch_semaphore_create(0);
  dispatch_async(dispatch_get_main_queue(), ^{
    NSCursor *cursor = NSCursor.arrowCursor;
    // The pointer's size in the owner's Accessibility settings.
    double scale = MAX(1, [[[NSUserDefaults alloc] initWithSuiteName:@"com.apple.universalaccess"]
                              doubleForKey:@"mouseDriverCursorSize"]);
    NSSize size = NSMakeSize(cursor.image.size.width * scale, cursor.image.size.height * scale);
    // AppKit counts up from the main display's bottom, CoreGraphics down from its top.
    double top = NSMaxY(NSScreen.screens.firstObject.frame) - at.y + cursor.hotSpot.y * scale;
    [arrow setFrame:NSMakeRect(at.x - cursor.hotSpot.x * scale, top - size.height, size.width,
                               size.height)
            display:YES];
    [arrow orderFrontRegardless];
    [CATransaction flush];
    dispatch_semaphore_signal(shown);
  });
  // So that the owner's arrow doesn't blink; no longer than this, as their mouse waits too.
  dispatch_semaphore_wait(shown, dispatch_time(DISPATCH_TIME_NOW, 20 * NSEC_PER_MSEC));
}

static void unstand(void) {
  dispatch_async(dispatch_get_main_queue(), ^{
    [arrow orderOut:nil];
  });
}

static BOOL tapping(void) { return port != NULL && CGEventTapIsEnabled(port); }

static void tap(BOOL on) {
  if (port == NULL && on) {
    CGEventMask mask = CGEventMaskBit(kCGEventMouseMoved) | CGEventMaskBit(kCGEventScrollWheel) |
                       CGEventMaskBit(kCGEventKeyDown);
    for (int i = 0; i < 3; i++) {
      mask |= CGEventMaskBit(BUTTONS[i]->down) | CGEventMaskBit(BUTTONS[i]->up) |
              CGEventMaskBit(BUTTONS[i]->dragged);
    }
    port = CGEventTapCreate(kCGSessionEventTap, kCGHeadInsertEventTap, kCGEventTapOptionDefault,
                            mask, tapped, NULL);
    if (port == NULL) return;
    CFRunLoopSourceRef events = CFMachPortCreateRunLoopSource(NULL, port, 0);
    CFRunLoopAddSource(hands, events, kCFRunLoopCommonModes);
    CFRelease(events);
  }
  if (port != NULL) CGEventTapEnable(port, on);
}

static unsigned pressed(void) {
  unsigned down = 0;
  for (unsigned i = 0; i < 3; i++) {
    if (CGEventSourceButtonState(kCGEventSourceStateHIDSystemState, BUTTONS[i]->which)) {
      down |= 1u << i;
    }
  }
  return down;
}

static BOOL trusted(void) { return AXIsProcessTrusted(); }

static NSString *frontApp(void) {
  __block NSString *bundle;
  dispatch_sync(dispatch_get_main_queue(), ^{
    bundle = NSWorkspace.sharedWorkspace.frontmostApplication.bundleIdentifier;
  });
  return bundle;
}

int main(void) {
  @autoreleasepool {
    // No Dock icon and never in front: it is an app for the arrow's sake.
    [NSApplication sharedApplication];
    NSApp.activationPolicy = NSApplicationActivationPolicyAccessory;
    // App Nap would slow the tap, and the owner's mouse with it.
    __unused id awake = [NSProcessInfo.processInfo
        beginActivityWithOptions:NSActivityUserInitiatedAllowingIdleSystemSleep |
                                 NSActivityLatencyCritical
                          reason:@"Skydive"];
    makeArrow();
    start();
    [NSWorkspace.sharedWorkspace.notificationCenter
        addObserverForName:NSWorkspaceDidActivateApplicationNotification
                    object:nil
                     queue:nil
                usingBlock:^(NSNotification *note) {
                  (void)note;
                  onHands(kCFRunLoopCommonModes, ^{
                    if (borrowed) hidePointer();
                  });
                }];
    [NSApp run];
  }
  return 0;
}

#endif
