"""Send a native click to the content area of a fixture-owned macOS window."""
import subprocess


CLICK = r"""
#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>
#import <unistd.h>
int main(int argc, char **argv) {
    pid_t pid = atoi(argv[1]);
    NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
    [app activateWithOptions:NSApplicationActivateIgnoringOtherApps];
    for (int attempt = 0; attempt < 30; attempt++) {
        usleep(100000);
        NSArray *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID));
        for (NSDictionary *window in windows) {
            if ([window[(id)kCGWindowLayer] intValue] != 0) continue;
            if ([window[(id)kCGWindowOwnerPID] intValue] != pid) continue;
            CGRect r;
            if (!CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)window[(id)kCGWindowBounds], &r) || r.size.width < 320) continue;
            CGPoint p = CGPointMake(r.origin.x + r.size.width * .75, r.origin.y + r.size.height * .55);
            NSInteger number = [window[(id)kCGWindowNumber] integerValue];
            NSPoint location = NSMakePoint(r.size.width * .75, r.size.height * .45);
            NSEventType types[] = {NSEventTypeLeftMouseDown, NSEventTypeLeftMouseUp};
            for (int i = 0; i < 2; i++) {
                NSEvent *event = [NSEvent mouseEventWithType:types[i] location:location modifierFlags:0
                    timestamp:[NSProcessInfo processInfo].systemUptime windowNumber:number context:nil
                    eventNumber:i + 1 clickCount:1 pressure:i ? 0.0 : 1.0];
                CGEventRef cg = event.CGEvent;
                CGEventSetLocation(cg, p);
                CGEventSetIntegerValueField(cg, kCGMouseEventWindowUnderMousePointer, number);
                CGEventSetIntegerValueField(cg, kCGMouseEventWindowUnderMousePointerThatCanHandleThisEvent, number);
                CGEventPostToPid(pid, cg);
                usleep(60000);
            }
            return 0;
        }
    }
    fprintf(stderr, "The fixture does not own the front window.\n");
    return 1;
}
"""


def build_click(root):
    click = root / "click-fixture"
    subprocess.run(["clang", "-Wno-deprecated-declarations", "-fobjc-arc", "-x", "objective-c", "-framework", "AppKit",
        "-framework", "CoreGraphics", "-", "-o", click], input=CLICK, text=True, check=True)
    return click
