// What macOS lets Dashledge read and control, for Settings › Connections. Every check
// only reads the current answer: nothing here asks macOS, so no permission prompt
// appears. The caller frees the returned JSON string with free().
#import <Foundation/Foundation.h>
#import <Photos/Photos.h>
#import <EventKit/EventKit.h>
#import <CoreServices/CoreServices.h>
#include <string.h>

// "allowed", "denied", or "notAsked" when macOS hasn't asked yet.
static NSString *photos(void) {
    switch ([PHPhotoLibrary authorizationStatusForAccessLevel:PHAccessLevelReadWrite]) {
        case PHAuthorizationStatusAuthorized: case PHAuthorizationStatusLimited: return @"allowed";
        case PHAuthorizationStatusNotDetermined: return @"notAsked";
        default: return @"denied";
    }
}

static NSString *events(EKEntityType type) {
    EKAuthorizationStatus status = [EKEventStore authorizationStatusForEntityType:type];
    if (status == EKAuthorizationStatusNotDetermined) return @"notAsked";
    if (@available(macOS 14.0, *)) return status == EKAuthorizationStatusFullAccess ? @"allowed" : @"denied";
#if __MAC_OS_X_VERSION_MIN_REQUIRED < 140000
    return status == EKAuthorizationStatusAuthorized ? @"allowed" : @"denied";
#else
    return @"denied";
#endif
}

// Apple Events to another app. macOS answers only while that app is running, so a
// closed app reads "notRunning". This call can block indefinitely (seen with
// Spotify), so only `automation` below calls it, with a deadline.
static NSString *automation_now(NSString *bundle) {
    const char *id = bundle.UTF8String;
    AEAddressDesc target = {typeNull, NULL};
    if (AECreateDesc(typeApplicationBundleID, id, strlen(id), &target) != noErr) return @"unknown";
    OSStatus status = AEDeterminePermissionToAutomateTarget(&target, typeWildCard, typeWildCard, false);
    AEDisposeDesc(&target);
    switch (status) {
        case noErr: return @"allowed";
        case errAEEventNotPermitted: return @"denied";
        case errAEEventWouldRequireUserConsent: return @"notAsked";
        case procNotFound: return @"notRunning";
        default: return @"unknown";
    }
}

// How long Settings waits for one app's answer before reading "unknown".
static const int64_t AUTOMATION_DEADLINE_NS = 2 * NSEC_PER_SEC;

// `automation_now` with a deadline. A check that runs past it reads "unknown"
// and keeps running in the background. Until it ends, later calls for that app
// read "unknown" at once, so a stuck app holds at most one thread and never
// stalls Settings, which asks every few seconds.
static NSString *automation(NSString *bundle) {
    static NSMutableSet<NSString *> *pending;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ pending = [NSMutableSet set]; });
    NSString *key = [bundle copy];
    @synchronized (pending) {
        if ([pending containsObject:key]) return @"unknown";
        [pending addObject:key];
    }
    __block NSString *answer = @"unknown";
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
        NSString *status = automation_now(key);
        @synchronized (pending) {
            answer = status;
            [pending removeObject:key];
        }
        dispatch_semaphore_signal(done);
    });
    if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, AUTOMATION_DEADLINE_NS)) != 0) return @"unknown";
    @synchronized (pending) { return answer; }
}

char *ew_mac_access(void) {
    @autoreleasepool {
        NSDictionary *answer = @{
            @"photos": photos(),
            @"calendars": events(EKEntityTypeEvent),
            @"reminders": events(EKEntityTypeReminder),
            @"automation": @{
                @"mail": automation(@"com.apple.mail"),
                @"music": automation(@"com.apple.Music"),
                @"spotify": automation(@"com.spotify.client"),
            },
        };
        NSData *json = [NSJSONSerialization dataWithJSONObject:answer options:0 error:nil];
        if (!json) return NULL;
        NSString *text = [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding];
        return strdup(text.UTF8String);
    }
}
