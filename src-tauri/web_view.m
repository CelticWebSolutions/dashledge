// Real input for a web page on the Edge (web_view.rs). On the Mac, Dashledge holds the Edge's
// touches, so a tap over a page is replayed here as a mouse click, and a drag a double tap
// handed to the page as a trackpad scroll: the page gets trusted events from WebKit itself,
// and a map or a table moves as it does under two fingers on a trackpad.
#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>

// `kind`: 0 moves the pointer there, 1 presses, 2 drags, 3 releases. `x` and `y` are in the
// view's own points from its top-left corner.
void ew_page_mouse(void *view, int kind, double x, double y) {
    NSView *v = (__bridge NSView *)view;
    if (!v || !v.window || v.hidden) return;
    NSPoint local = v.isFlipped ? NSMakePoint(x, y) : NSMakePoint(x, v.bounds.size.height - y);
    NSPoint inWindow = [v convertPoint:local toView:nil];
    NSEventType type = kind == 1 ? NSEventTypeLeftMouseDown : kind == 2 ? NSEventTypeLeftMouseDragged
        : kind == 3 ? NSEventTypeLeftMouseUp : NSEventTypeMouseMoved;
    NSEvent *e = [NSEvent mouseEventWithType:type location:inWindow modifierFlags:0
        timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:v.window.windowNumber context:nil
        eventNumber:0 clickCount:kind == 0 ? 0 : 1 pressure:kind == 1 || kind == 2 ? 1 : 0];
    if (!e) return;
    switch (kind) {
        case 1: [v mouseDown:e]; break;
        case 2: [v mouseDragged:e]; break;
        case 3: [v mouseUp:e]; break;
        default: [v mouseMoved:e]; break;
    }
}

// One step of a trackpad scroll at `x`, `y` (the view's own points from its top-left corner),
// moving the content by `dx`, `dy` points. `phase`: 1 begins, 2 continues, 4 ends, as
// CGScrollPhase numbers them.
void ew_page_wheel(void *view, double x, double y, double dx, double dy, int phase) {
    NSView *v = (__bridge NSView *)view;
    if (!v || !v.window || v.hidden) return;
    NSPoint local = v.isFlipped ? NSMakePoint(x, y) : NSMakePoint(x, v.bounds.size.height - y);
    NSPoint inWindow = [v convertPoint:local toView:nil];
    NSPoint onScreen = [v.window convertPointToScreen:inWindow];
    CGFloat top = NSScreen.screens.firstObject.frame.size.height;
    // The event's location is read back in window points on some systems and screen points on
    // others; the one that lands on the view is used.
    CGPoint places[2] = {CGPointMake(onScreen.x, top - onScreen.y), CGPointMake(inWindow.x, top - inWindow.y)};
    for (int i = 0; i < 2; i++) {
        CGEventRef cg = CGEventCreateScrollWheelEvent2(NULL, kCGScrollEventUnitPixel, 2, (int32_t)lround(dy), (int32_t)lround(dx), 0);
        if (!cg) return;
        CGEventSetLocation(cg, places[i]);
        CGEventSetIntegerValueField(cg, kCGScrollWheelEventIsContinuous, 1);
        CGEventSetIntegerValueField(cg, kCGScrollWheelEventScrollPhase, phase);
        CGEventSetIntegerValueField(cg, kCGMouseEventWindowUnderMousePointer, v.window.windowNumber);
        CGEventSetIntegerValueField(cg, kCGMouseEventWindowUnderMousePointerThatCanHandleThisEvent, v.window.windowNumber);
        NSEvent *e = [NSEvent eventWithCGEvent:cg];
        CFRelease(cg);
        if (e && hypot(e.locationInWindow.x - inWindow.x, e.locationInWindow.y - inWindow.y) < 1) {
            [v scrollWheel:e];
            return;
        }
    }
}
