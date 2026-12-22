// apps/desktop/native/skydive-hands.m over a pointer in memory, for skydive-hands.test.ts: Skydive's
// events and the owner's go the way macOS takes them, moving the pointer, then through the tap, then
// to the apps, and nothing on this Mac moves. It takes two ops more: `hand`, what the owner's own
// hand does, now or once `after` more of Skydive's events have gone by, and `look`, how all of it
// stands and what the apps got since the last look. A last look goes to the file it is given, as it
// exits; `no-tap` after that is macOS refusing the tap.
#define SIMULATED
#import "../../../desktop/native/skydive-hands.m"

static CGPoint pointer = {100, 100};
static unsigned hides;
/// The mouse's one button as macOS keeps it, whoever has it down.
static BOOL pressing;
static BOOL tapOn, noTap, standing;
static CGPoint standsAt;
static NSMutableArray<NSString *> *got;
static NSMutableArray<NSDictionary *> *waiting;
static long gone;

static void deliver(CGEventRef event) {
  CGEventType type = CGEventGetType(event);
  // The real tap's mask leaves these two out.
  if (tapOn && type != kCGEventKeyUp && type != kCGEventFlagsChanged) {
    event = tapped(NULL, type, event, NULL);
    if (event == NULL) return;
  }
  NSString *who = CGEventGetIntegerValueField(event, kCGEventSourceUserData) == TAG ? @"skydive"
                                                                                    : @"owner";
  if (type == kCGEventKeyDown || type == kCGEventKeyUp || type == kCGEventFlagsChanged) {
    unichar text[32];
    UniCharCount length = 0;
    CGEventKeyboardGetUnicodeString(event, 32, &length, text);
    int64_t code = CGEventGetIntegerValueField(event, kCGKeyboardEventKeycode);
    NSString *what = code == 0 ? [NSString stringWithCharacters:text length:length]
                               : [NSString stringWithFormat:@"key %lld", code];
    [got addObject:[NSString stringWithFormat:@"%@ %@%@ %llx", who, what,
                                              type == kCGEventKeyUp ? @" up" : @"",
                                              CGEventGetFlags(event)]];
    return;
  }
  NSDictionary *names = @{
    @(kCGEventMouseMoved) : @"move",
    @(kCGEventLeftMouseDown) : @"down",
    @(kCGEventLeftMouseUp) : @"up",
    @(kCGEventLeftMouseDragged) : @"drag",
    @(kCGEventScrollWheel) : @"scroll",
  };
  CGPoint at = CGEventGetLocation(event);
  int64_t clicks = CGEventGetIntegerValueField(event, kCGMouseEventClickState);
  CGEventFlags flags = CGEventGetFlags(event);
  [got addObject:[NSString stringWithFormat:@"%@ %@ %g,%g%@%@", who, names[@(type)], at.x, at.y,
                                            type == kCGEventLeftMouseDown && clicks > 1
                                                ? [NSString stringWithFormat:@" x%lld", clicks]
                                                : @"",
                                            flags != 0
                                                ? [NSString stringWithFormat:@" %llx", flags]
                                                : @""]];
}

static void hand(NSDictionary *m) {
  NSString *act = m[@"act"];
  CGEventRef event;
  if ([act isEqual:@"key"]) {
    event = CGEventCreateKeyboardEvent(NULL, [m[@"code"] unsignedShortValue], true);
  } else if ([act isEqual:@"scroll"]) {
    event = CGEventCreateScrollWheelEvent2(NULL, kCGScrollEventUnitPixel, 1, [m[@"dy"] intValue],
                                           0, 0);
    CGEventSetLocation(event, pointer);
  } else {
    int dx = [m[@"dx"] intValue], dy = [m[@"dy"] intValue];
    // One that left the mouse before the pointer was back moved it before that.
    NSArray<NSNumber *> *late = m[@"late"];
    if (late == nil) pointer = CGPointMake(pointer.x + dx, pointer.y + dy);
    CGEventType type = pressing ? kCGEventLeftMouseDragged : kCGEventMouseMoved;
    if (![act isEqual:@"move"]) {
      BOOL presses = [act isEqual:@"down"];
      // Pressing a button that is down is no event, nor is letting go of one that is up.
      if (presses == pressing) return;
      pressing = presses;
      type = presses ? kCGEventLeftMouseDown : kCGEventLeftMouseUp;
    }
    event = CGEventCreateMouseEvent(
        NULL, type, late ? CGPointMake(late[0].doubleValue, late[1].doubleValue) : pointer,
        kCGMouseButtonLeft);
    CGEventSetIntegerValueField(event, kCGMouseEventDeltaX, dx);
    CGEventSetIntegerValueField(event, kCGMouseEventDeltaY, dy);
  }
  CGEventSetFlags(event, [m[@"flags"] unsignedLongLongValue]);
  CGEventSetIntegerValueField(event, kCGEventSourceUnixProcessID, [m[@"pid"] longLongValue]);
  CGEventSetTimestamp(event, uptime() - (m[@"late"] ? 10 * NSEC_PER_SEC : 0));
  deliver(event);
  CFRelease(event);
}

static void handsDue(void) {
  while (waiting.count > 0 && [waiting[0][@"due"] longValue] <= gone) {
    NSDictionary *m = waiting[0];
    [waiting removeObjectAtIndex:0];
    hand(m);
  }
}

static NSDictionary *look(void) {
  NSDictionary *seen = @{
    @"pointer" : @[ @(pointer.x), @(pointer.y) ],
    @"hidden" : hides > 0 ? @YES : @NO,
    @"arrow" : standing ? @[ @(standsAt.x), @(standsAt.y) ] : NSNull.null,
    @"got" : [got copy],
    @"pid" : @(getpid()),
  };
  [got removeAllObjects];
  return seen;
}

static void post(CGEventRef event) {
  CFRetain(event);
  onHands(kCFRunLoopCommonModes, ^{
    CGEventType type = CGEventGetType(event);
    if (type != kCGEventScrollWheel && type != kCGEventKeyDown && type != kCGEventKeyUp &&
        type != kCGEventFlagsChanged) {
      pointer = CGEventGetLocation(event);
    }
    if (type == kCGEventLeftMouseDown || type == kCGEventLeftMouseUp) {
      pressing = type == kCGEventLeftMouseDown;
    }
    deliver(event);
    CFRelease(event);
    gone++;
    handsDue();
  });
}

static CGPoint where(void) { return pointer; }
static void warp(CGPoint to) { pointer = to; }
static void hidePointer(void) { hides++; }
static void showPointer(void) { hides = 0; }
static void stand(CGPoint at) {
  standing = YES;
  standsAt = at;
}
static void unstand(void) { standing = NO; }
static void tap(BOOL on) { tapOn = on && !noTap; }
static BOOL tapping(void) { return tapOn; }
static unsigned pressed(void) { return pressing ? 1 : 0; }
static BOOL trusted(void) { return YES; }
static NSString *frontApp(void) { return @"live.laplace.front"; }

static NSString *lastLook;

static void lookAgain(void) {
  [[NSJSONSerialization dataWithJSONObject:look() options:0 error:NULL] writeToFile:lastLook
                                                                         atomically:YES];
}

int main(int argc, char **argv) {
  @autoreleasepool {
    lastLook = @(argv[1]);
    noTap = argc > 2;
    got = [NSMutableArray array];
    waiting = [NSMutableArray array];
    atexit(lookAgain);
    // The two ops are taken here, and what's left goes on to where the helper reads.
    FILE *asked = fdopen(dup(STDIN_FILENO), "r");
    int ends[2];
    pipe(ends);
    dup2(ends[0], STDIN_FILENO);
    start();
    char *line = NULL;
    size_t room = 0;
    for (ssize_t length; (length = getline(&line, &room, asked)) > 0;) {
      NSData *data = [NSData dataWithBytes:line length:(NSUInteger)length];
      NSDictionary *m = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
      BOOL looks = [m[@"op"] isEqual:@"look"];
      if (!looks && ![m[@"op"] isEqual:@"hand"]) {
        write(ends[1], line, (size_t)length);
        continue;
      }
      onHands(kCFRunLoopDefaultMode, ^{
        NSMutableDictionary *reply = [(looks ? look() : @{}) mutableCopy];
        if (!looks) {
          NSMutableDictionary *each = [m mutableCopy];
          each[@"due"] = @(gone + [m[@"after"] longValue]);
          [waiting addObject:each];
          handsDue();
        }
        reply[@"id"] = m[@"id"];
        say(reply);
      });
    }
    close(ends[1]);
    for (;;) pause();
  }
}
