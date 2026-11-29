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
// closed app reads "notRunning".
static NSString *automation(NSString *bundle) {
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
