#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#include <sys/stat.h>
#include <libproc.h>
#include <unistd.h>

static id attribute(AXUIElementRef element, CFStringRef key) {
    CFTypeRef value = NULL;
    AXUIElementCopyAttributeValue(element, key, &value);
    return CFBridgingRelease(value);
}

static BOOL match(AXUIElementRef element, NSString *text, BOOL press, NSUInteger depth) {
    if (depth > 35) return NO;
    BOOL button = [attribute(element, kAXRoleAttribute) isEqual:@"AXButton"];
    for (NSString *key in @[@"AXValue", @"AXTitle", @"AXDescription"]) {
        id value = attribute(element, (__bridge CFStringRef)key);
        if (![value isKindOfClass:NSString.class]) continue;
        if (press && button && [value isEqual:text]) return AXUIElementPerformAction(element, kAXPressAction) == kAXErrorSuccess;
        if (!press && [value containsString:text]) return YES;
    }
    for (id child in attribute(element, kAXChildrenAttribute)) {
        if (match((__bridge AXUIElementRef)child, text, press, depth + 1)) return YES;
    }
    return NO;
}

// Read only the launched executable's windows. Print the ID of its window
// after WebKit has exposed the expected document text to accessibility.
int main(int argc, const char *argv[]) {
    @autoreleasepool {
        BOOL press = argc == 5 && [@(argv[4]) isEqual:@"press"];
        if (argc != 4 && !press) return 2;
        pid_t pid = atoi(argv[1]);
        NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
        const char *running = app.executableURL.fileSystemRepresentation;
        struct stat actual, expected;
        BOOL installed = running && !stat(running, &actual) && !stat(argv[2], &expected)
            && actual.st_dev == expected.st_dev && actual.st_ino == expected.st_ino;
        // The updater exchanges bundle directories while this test's original
        // child is running. Its old executable URL can disappear before Restart.
        struct proc_bsdinfo process;
        BOOL driverChild = proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &process, sizeof(process)) == sizeof(process)
            && process.pbi_ppid == getppid();
        if (!installed && !driverChild) return 2;
        AXUIElementRef ax = AXUIElementCreateApplication(pid);
        AXUIElementSetMessagingTimeout(ax, 1);
        BOOL found = NO;
        for (id window in attribute(ax, kAXWindowsAttribute)) {
            if ((found = match((__bridge AXUIElementRef)window, @(argv[3]), press, 0))) break;
        }
        CFRelease(ax);
        if (!found) return 1;
        if (press) return 0;
        NSArray *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly, kCGNullWindowID));
        for (NSDictionary *window in windows) {
            if ([window[(id)kCGWindowOwnerPID] intValue] == pid && [window[(id)kCGWindowLayer] intValue] == 0) {
                puts([window[(id)kCGWindowNumber] stringValue].UTF8String);
                return 0;
            }
        }
        return 1;
    }
}
