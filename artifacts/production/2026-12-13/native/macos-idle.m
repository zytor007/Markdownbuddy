#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <libproc.h>
#import <sys/resource.h>
#import <unistd.h>

// macOS assigns WebKit XPC services to the application that requested them.
extern pid_t responsibility_get_pid_responsible_for_pid(pid_t pid);

static id attr(AXUIElementRef element, CFStringRef key) {
    CFTypeRef value = NULL;
    AXUIElementCopyAttributeValue(element, key, &value);
    return CFBridgingRelease(value);
}

static BOOL hasOpenButton(AXUIElementRef element, NSUInteger depth) {
    if (depth > 30) return NO;
    if ([attr(element, kAXRoleAttribute) isEqual:@"AXButton"]) {
        NSArray *labels = @[@"Open a file", @"打开文件"];
        for (id value in @[attr(element, kAXTitleAttribute) ?: @"", attr(element, kAXDescriptionAttribute) ?: @""]) {
            if ([labels containsObject:value]) return YES;
        }
    }
    for (id child in attr(element, kAXChildrenAttribute)) {
        if (hasOpenButton((__bridge AXUIElementRef)child, depth + 1)) return YES;
    }
    return NO;
}

static BOOL welcome(pid_t pid) {
    AXUIElementRef app = AXUIElementCreateApplication(pid);
    AXUIElementSetMessagingTimeout(app, 1);
    BOOL found = NO;
    for (id window in attr(app, kAXWindowsAttribute)) {
        if ((found = hasOpenButton((__bridge AXUIElementRef)window, 0))) break;
    }
    CFRelease(app);
    return found;
}

static BOOL captureWelcome(pid_t pid, NSString *path) {
    NSArray *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly, kCGNullWindowID));
    for (NSDictionary *window in windows) {
        if ([window[(id)kCGWindowOwnerPID] intValue] != pid || [window[(id)kCGWindowLayer] intValue] != 0) continue;
        NSTask *capture = [[NSTask alloc] init];
        capture.executableURL = [NSURL fileURLWithPath:@"/usr/sbin/screencapture"];
        capture.arguments = @[@"-ox", @"-l", [window[(id)kCGWindowNumber] stringValue], path];
        if (![capture launchAndReturnError:nil]) return NO;
        [capture waitUntilExit];
        return capture.terminationStatus == 0;
    }
    return NO;
}

static NSDictionary *measure(pid_t appPID) {
    int capacity = proc_listallpids(NULL, 0) + 64;
    NSMutableData *buffer = [NSMutableData dataWithLength:capacity * sizeof(pid_t)];
    pid_t *pids = buffer.mutableBytes;
    int count = proc_listallpids(pids, (int)buffer.length);
    NSMutableArray *members = [NSMutableArray array];
    unsigned long long total = 0;
    BOOL content = NO, gpu = NO, network = NO;
    for (int index = 0; index < count; index++) {
        pid_t pid = pids[index];
        pid_t owner = responsibility_get_pid_responsible_for_pid(pid);
        if (pid != appPID && owner != appPID) continue;
        char path[PROC_PIDPATHINFO_MAXSIZE];
        struct rusage_info_v0 usage;
        if (proc_pidpath(pid, path, sizeof(path)) <= 0 ||
            proc_pid_rusage(pid, RUSAGE_INFO_V0, (rusage_info_t *)&usage) != 0) return nil;
        NSString *name = [@(path) lastPathComponent];
        content |= [name containsString:@"WebKit.WebContent"];
        gpu |= [name containsString:@"WebKit.GPU"];
        network |= [name containsString:@"WebKit.Networking"];
        total += usage.ri_phys_footprint;
        [members addObject:@{@"name":name, @"pid":@(pid), @"responsible_pid":@(owner),
                             @"physical_footprint_bytes":@(usage.ri_phys_footprint)}];
    }
    if (!(content && gpu && network)) {
        NSLog(@"Incomplete WebKit process attribution: %@", members);
        return nil;
    }
    return @{@"app_pid":@(appPID), @"processes":members, @"total_footprint_bytes":@(total)};
}

static BOOL waitUntil(NSTimeInterval seconds, BOOL (^ready)(void)) {
    NSDate *limit = [NSDate dateWithTimeIntervalSinceNow:seconds];
    do {
        if (ready()) return YES;
        [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.1]];
    } while (limit.timeIntervalSinceNow > 0);
    return NO;
}

int main(int argc, const char **argv) {
    @autoreleasepool {
        if (argc != 4 || atoi(argv[3]) < 1) return 2;
        NSURL *bundle = [NSURL fileURLWithPath:@(argv[1])];
        NSString *identifier = [NSBundle bundleWithURL:bundle].bundleIdentifier;
        NSString *output = @(argv[2]);
        NSFileManager *files = NSFileManager.defaultManager;
        if (![identifier isEqual:@"com.markdownbuddy.local.trial.20261213"] || [NSRunningApplication runningApplicationsWithBundleIdentifier:identifier].count ||
            [files fileExistsAtPath:output] || ![files createDirectoryAtPath:output withIntermediateDirectories:YES attributes:nil error:nil]) return 2;
        NSWorkspace *workspace = NSWorkspace.sharedWorkspace;
        NSRunningApplication *previous = workspace.frontmostApplication;
        NSMutableArray *runs = [NSMutableArray array];
        for (int index = 1; index <= atoi(argv[3]); index++) {
            __block NSRunningApplication *app = nil;
            __block NSError *error = nil;
            NSWorkspaceOpenConfiguration *config = [NSWorkspaceOpenConfiguration configuration];
            [workspace openApplicationAtURL:bundle configuration:config completionHandler:^(NSRunningApplication *opened, NSError *failed) {
                app = opened;
                error = failed;
            }];
            if (!waitUntil(15, ^{ return (BOOL)(app || error); }) || !app) return 3;
            BOOL ok = NO;
            @try {
                pid_t pid = app.processIdentifier;
                if (!waitUntil(15, ^{ return welcome(pid); })) return 4;
                [NSThread sleepForTimeInterval:10];
                NSDictionary *reading = measure(pid);
                if (!reading || !welcome(pid)) return 5;
                if (index == 1 && !captureWelcome(pid, [output stringByAppendingPathComponent:@"welcome.png"])) return 6;
                [runs addObject:reading];
                NSData *bytes = [NSJSONSerialization dataWithJSONObject:@{@"bundle_identifier":identifier, @"runs":runs}
                    options:NSJSONWritingPrettyPrinted | NSJSONWritingSortedKeys error:nil];
                if (![bytes writeToFile:[output stringByAppendingPathComponent:@"footprint.json"] atomically:YES]) return 7;
                printf("Run %d: %llu bytes\n", index, [reading[@"total_footprint_bytes"] unsignedLongLongValue]);
                fflush(stdout);
                ok = YES;
            } @finally {
                BOOL restoreFocus = app.active;
                [app terminate];
                if (!waitUntil(6, ^{ return app.terminated; })) [app forceTerminate];
                if (restoreFocus && previous && !previous.terminated) [previous activateWithOptions:0];
            }
            if (!ok) return 8;
        }
        return 0;
    }
}
