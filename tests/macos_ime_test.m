// Unit tests for macOS AppKit NSTextInputClient IME candidate window positioning
// (flipped Y, non-zero window position, titlebar offset, scroll offset, Retina DPR,
// live caret/preedit tracking, clamping, and inputContext invalidation).
#import <Cocoa/Cocoa.h>
#import <QuartzCore/QuartzCore.h>
#include <assert.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

@interface CarafeMetalView : NSView <NSTextInputClient, NSWindowDelegate>
- (void)redrawIfDirty:(BOOL)force syncTransaction:(BOOL)syncTx;
- (void)windowDidMove:(NSNotification *)note;
- (void)syncImeCoordsIfNeeded;
- (void)wakeDisplayLink;
- (void)onDisplayLink:(CADisplayLink *)link;
@end

// Stubs for Sidra runtime + Carafe exports referenced by carafe_macos.m
void __sidra_carafe_boot(void) {}
void carafe_init(double w, double h, void *fv) { (void)w; (void)h; (void)fv; }
uint8_t carafe_step_frame(double w, double h, void *fv) { (void)w; (void)h; (void)fv; return 0; }
void carafe_pointer_move(double x, double y, void *fv) { (void)x; (void)y; (void)fv; }
void carafe_pointer_drag(double x, double y, void *fv) { (void)x; (void)y; (void)fv; }
void carafe_pointer_down(double x, double y, void *fv) { (void)x; (void)y; (void)fv; }
void carafe_pointer_up(double x, double y, void *fv) { (void)x; (void)y; (void)fv; }
void carafe_touch_start(double x, double y, void *fv) { (void)x; (void)y; (void)fv; }
void carafe_touch_move(double x, double y, void *fv) { (void)x; (void)y; (void)fv; }
void carafe_touch_end(double x, double y, void *fv) { (void)x; (void)y; (void)fv; }
static int g_wheel_calls = 0;
static double g_wheel_last_dx = 0.0, g_wheel_last_dy = 0.0;
static int g_wheel_end_calls = 0;
static int g_wheel_phase_calls = 0;
static int32_t g_wheel_last_phase = -1, g_wheel_last_mphase = -1;
static double g_wheel_phase_dx = 0.0, g_wheel_phase_dy = 0.0;
void carafe_scroll_wheel(double x, double y, double dx, double dy, void *fv) {
    (void)x; (void)y; (void)fv;
    g_wheel_calls++; g_wheel_last_dx = dx; g_wheel_last_dy = dy;
}
void carafe_scroll_wheel_end(void *fv) { (void)fv; g_wheel_end_calls++; }
void carafe_scroll_wheel_phase(double x, double y, double dx, double dy, int32_t phase, int32_t momentumPhase, void *fv) {
    (void)x; (void)y; (void)fv;
    g_wheel_phase_calls++;
    g_wheel_phase_dx = dx;
    g_wheel_phase_dy = dy;
    g_wheel_last_phase = phase;
    g_wheel_last_mphase = momentumPhase;
    if (fabs(dx) >= 1e-6 || fabs(dy) >= 1e-6) { g_wheel_calls++; g_wheel_last_dx = dx; g_wheel_last_dy = dy; }
    if (phase == 5 || phase == 6 || momentumPhase == 5 || momentumPhase == 6) g_wheel_end_calls++;
}
void carafe_key_down(const char *key, uint8_t shift, uint8_t cmd, void *fv) { (void)key; (void)shift; (void)cmd; (void)fv; }
void carafe_text_input(const char *txt, void *fv) { (void)txt; (void)fv; }
void carafe_blur(void *fv) { (void)fv; }
void carafe_on_http_response(int32_t reqId, int32_t status, const char *body, void *fv) { (void)reqId; (void)status; (void)body; (void)fv; }
void carafe_on_sse_event(int32_t subId, const char *evType, const char *payload, void *fv) { (void)subId; (void)evType; (void)payload; (void)fv; }
void carafe_on_sse_error(int32_t subId, const char *err, void *fv) { (void)subId; (void)err; (void)fv; }
void carafe_on_timer(int32_t timerId, void *fv) { (void)timerId; (void)fv; }
void carafe_on_clipboard(const char *txt, void *fv) { (void)txt; (void)fv; }
void carafe_on_image_loaded(const char *url, double w, double h, void *fv) { (void)url; (void)w; (void)h; (void)fv; }

extern void carafe_host_focus_ime(int32_t inputId, const char *text, float x, float y, float w, float h, const char *enterKeyHint);
extern void carafe_host_blur_ime(void);
extern int32_t carafe_host_modifiers(void);
extern void carafe_host_add_menu_item(const char *menuTitle, const char *itemTitle, const char *keyEquiv, int32_t modMask, int32_t actionId);

// Controllable mock IME bridge state
static int32_t g_mock_bridge_enabled = 1;
static int32_t g_mock_focused = 1;
static int32_t g_mock_sel_start = 0;
static int32_t g_mock_sel_end = 0;
static int32_t g_mock_cursor = 0;
static int32_t g_mock_ime_gen = 1;
static double g_mock_origin_x = 120.0;
static double g_mock_origin_y = 500.0;
static double g_mock_scroll_y = 0.0;
static double g_mock_char_adv = 9.5;
static double g_mock_line_h = 20.0;
static int32_t g_mock_line_wrap_chars = 0; // 0 = single line
static char g_mock_last_preedit[256];
static char g_mock_last_commit[256];

void carafe_ime_preedit(const char *pre, void *fv) {
    (void)fv;
    strlcpy(g_mock_last_preedit, pre ? pre : "", sizeof(g_mock_last_preedit));
    g_mock_ime_gen++;
}

void carafe_ime_commit(const char *txt, void *fv) {
    (void)fv;
    strlcpy(g_mock_last_commit, txt ? txt : "", sizeof(g_mock_last_commit));
    g_mock_last_preedit[0] = '\0';
    g_mock_cursor += txt ? (int32_t)[[NSString stringWithUTF8String:txt] length] : 0;
    g_mock_sel_start = g_mock_cursor;
    g_mock_sel_end = g_mock_cursor;
    g_mock_ime_gen++;
}

int32_t carafe_ime_info(int32_t field, void *fv) {
    (void)fv;
    if (!g_mock_bridge_enabled) return -999999;
    switch (field) {
        case 0: return g_mock_focused;
        case 2: return g_mock_sel_start;
        case 3: return g_mock_sel_end;
        case 5: return g_mock_sel_start;
        case 6: return g_mock_cursor;
        case 8: return g_mock_ime_gen;
        default: return 0;
    }
}

double carafe_ime_caret_rect(int32_t u16Pos, int32_t field, void *fv) {
    (void)fv;
    if (!g_mock_bridge_enabled || !g_mock_focused || u16Pos < 0) return -1.0;
    int32_t row = 0;
    int32_t col = u16Pos;
    if (g_mock_line_wrap_chars > 0) {
        row = u16Pos / g_mock_line_wrap_chars;
        col = u16Pos % g_mock_line_wrap_chars;
    }
    double x = g_mock_origin_x + (double)col * g_mock_char_adv;
    double y = g_mock_origin_y - g_mock_scroll_y + (double)row * g_mock_line_h;
    if (field == 0) return x;
    if (field == 1) return y;
    if (field == 2) return g_mock_line_h;
    return -1.0;
}

// Fake NSTextInputContext to count invalidateCharacterCoordinates calls
@interface MockInputContext : NSObject
@property (nonatomic, assign) int invalidateCount;
- (void)invalidateCharacterCoordinates;
@end
@implementation MockInputContext
- (void)invalidateCharacterCoordinates { self.invalidateCount++; }
@end

// Fake NSWindow allowing arbitrary backingScaleFactor (e.g. 2x Retina) and screen position
@interface MockWindow : NSWindow
@property (nonatomic, assign) CGFloat fakeScale;
@end
@implementation MockWindow
- (CGFloat)backingScaleFactor { return _fakeScale > 0.0 ? _fakeScale : [super backingScaleFactor]; }
@end

// Mock scroll wheel event for testing AppKit trackpad phase dispatch semantics
@interface MockScrollEvent : NSObject
@property (nonatomic, assign) BOOL hasPreciseScrollingDeltas;
@property (nonatomic, assign) CGFloat scrollingDeltaX;
@property (nonatomic, assign) CGFloat scrollingDeltaY;
@property (nonatomic, assign) NSEventPhase phase;
@property (nonatomic, assign) NSEventPhase momentumPhase;
@property (nonatomic, assign) NSPoint locationInWindow;
@end
@implementation MockScrollEvent
@end

// Mock CADisplayLink to verify idle-coast behavior (no per-frame pause/unpause VSync halving)
@interface MockDisplayLink : NSObject
@property (nonatomic, assign) BOOL paused;
@property (nonatomic, assign) CFTimeInterval timestamp;
@property (nonatomic, assign) CFTimeInterval targetTimestamp;
@property (nonatomic, assign) CAFrameRateRange preferredFrameRateRange;
@end
@implementation MockDisplayLink
@end

// Subclass exposing MockInputContext without swizzling AppKit globals
@interface TestableCarafeView : CarafeMetalView
@property (nonatomic, strong) MockInputContext *mockContext;
@property (nonatomic, assign) BOOL suppressMetalDraw;
@property (nonatomic, assign) int redrawCalls;
@end
@implementation TestableCarafeView
- (NSTextInputContext *)inputContext { return (NSTextInputContext *)self.mockContext; }
- (void)redrawIfDirty:(BOOL)force syncTransaction:(BOOL)syncTx {
    if (self.suppressMetalDraw) { self.redrawCalls++; return; }
    [super redrawIfDirty:force syncTransaction:syncTx];
}
@end

static BOOL approx(double a, double b) { return fabs(a - b) < 0.01; }

static NSRect expectedScreenRect(NSWindow *win, NSView *view, NSRect localFlippedRect) {
    // Flip inside view (isFlipped == YES) -> window content coords (bottom-left origin) -> screen coords
    NSRect viewInWin = [view convertRect:view.bounds toView:nil];
    CGFloat winY = NSMinY(viewInWin) + (view.bounds.size.height - (localFlippedRect.origin.y + localFlippedRect.size.height));
    CGFloat winX = NSMinX(viewInWin) + localFlippedRect.origin.x;
    return NSMakeRect(
        win.frame.origin.x + winX,
        win.frame.origin.y + winY,
        localFlippedRect.size.width,
        localFlippedRect.size.height
    );
}

static void assertRectEq(NSRect got, NSRect exp, const char *label) {
    if (!approx(got.origin.x, exp.origin.x) || !approx(got.origin.y, exp.origin.y) ||
        !approx(got.size.width, exp.size.width) || !approx(got.size.height, exp.size.height)) {
        fprintf(stderr, "FAIL %s:\n  got = (%.2f, %.2f, %.2f, %.2f)\n  exp = (%.2f, %.2f, %.2f, %.2f)\n",
                label, got.origin.x, got.origin.y, got.size.width, got.size.height,
                exp.origin.x, exp.origin.y, exp.size.width, exp.size.height);
        assert(0);
    }
}

int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];

        const CGFloat viewW = 800.0, viewH = 600.0;
        NSRect initContent = NSMakeRect(240.0, 180.0, viewW, viewH);
        MockWindow *win = [[MockWindow alloc]
            initWithContentRect:initContent
                      styleMask:(NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskResizable)
                        backing:NSBackingStoreBuffered
                          defer:NO];
        win.fakeScale = 2.0; // Retina 2x DPR
        TestableCarafeView *view = [[TestableCarafeView alloc] initWithFrame:NSMakeRect(0, 0, viewW, viewH)];
        view.mockContext = [MockInputContext new];
        [win setContentView:view];

        assert([view isFlipped] == YES);

        // Verify titlebar offset exists on titled window (frame height > content height).
        CGFloat titlebarH = win.frame.size.height - win.contentLayoutRect.size.height;
        assert(titlebarH > 0.0);

        // 1. Focus a wide multiline composer box at bottom of window (like Loom's composer).
        //    g_ime_rect is the FULL box (40, 500, 720, 80), while caret is at u16=12.
        g_mock_bridge_enabled = 1;
        g_mock_focused = 1;
        g_mock_cursor = 12;
        g_mock_sel_start = 12;
        g_mock_sel_end = 12;
        g_mock_origin_x = 56.0;
        g_mock_origin_y = 512.0;
        g_mock_scroll_y = 0.0;
        g_mock_line_wrap_chars = 0;
        g_mock_char_adv = 10.0;
        g_mock_line_h = 20.0;
        carafe_host_focus_ime(7, "hello world!", 40.0f, 500.0f, 720.0f, 80.0f, "enter");

        // selectedRange must reflect real UTF-16 caret (12, 0), NOT (0, 0)
        NSRange sel = [view selectedRange];
        assert(sel.location == 12 && sel.length == 0);
        assert([view markedRange].location == NSNotFound);

        // 2. firstRectForCharacterRange must return caret rect (flipped Y + non-zero window pos + 1x pt under 2x DPR),
        //    NOT the full 720x80 composer box!
        NSRange actual = NSMakeRange(NSNotFound, 0);
        NSRect got = [view firstRectForCharacterRange:NSMakeRange(12, 0) actualRange:&actual];
        assert(actual.location == 12 && actual.length == 0);
        NSRect expCaret = expectedScreenRect(win, view, NSMakeRect(176.0, 512.0, 1.0, 20.0));
        assertRectEq(got, expCaret, "caret at u16=12 (flipped Y, non-zero window, 2x DPR in pt)");
        assert(approx(got.size.width, 1.0) && approx(got.size.height, 20.0));
        // Double-check DPR did NOT multiply coordinates by 2
        assert(approx(got.origin.x, win.frame.origin.x + 176.0));
        assert(approx(got.origin.y, win.frame.origin.y + (viewH - 532.0)));
        puts("PASS 1: Caret rect uses flipped Y, non-zero window, titlebar, and logical pt at 2x DPR");

        // 3. setMarkedText tracks markedOrigin/markedSelectedRange and queries live preedit span
        int invBefore = view.mockContext.invalidateCount;
        [view setMarkedText:@"nihao" selectedRange:NSMakeRange(5, 0) replacementRange:NSMakeRange(NSNotFound, 0)];
        assert(strcmp(g_mock_last_preedit, "nihao") == 0);
        assert(view.mockContext.invalidateCount > invBefore);
        NSRange mk = [view markedRange];
        assert(mk.location == 12 && mk.length == 5);
        NSRange msel = [view selectedRange];
        assert(msel.location == 17 && msel.length == 0);
        NSRect gotMarked = [view firstRectForCharacterRange:mk actualRange:&actual];
        assert(actual.location == 12 && actual.length == 5);
        assertRectEq(gotMarked, expectedScreenRect(win, view, NSMakeRect(176.0, 512.0, 50.0, 20.0)), "marked range span");
        NSRect gotNotFound = [view firstRectForCharacterRange:NSMakeRange(NSNotFound, 0) actualRange:&actual];
        assert(actual.location == 17 && actual.length == 0);
        assertRectEq(gotNotFound, expectedScreenRect(win, view, NSMakeRect(226.0, 512.0, 1.0, 20.0)), "NSNotFound falls back to preedit caret");
        puts("PASS 2: Marked text preedit range & live span tracking");

        // 4. insertText commits, clears marked state, and advances caret
        invBefore = view.mockContext.invalidateCount;
        [view insertText:@"你好" replacementRange:NSMakeRange(NSNotFound, 0)];
        assert(![view hasMarkedText]);
        assert([view markedRange].location == NSNotFound);
        assert(strcmp(g_mock_last_commit, "你好") == 0);
        assert([view selectedRange].location == 14 && [view selectedRange].length == 0);
        assert(view.mockContext.invalidateCount > invBefore);
        NSRect gotAfterCommit = [view firstRectForCharacterRange:NSMakeRange(14, 0) actualRange:NULL];
        assertRectEq(gotAfterCommit, expectedScreenRect(win, view, NSMakeRect(196.0, 512.0, 1.0, 20.0)), "post-commit caret");
        puts("PASS 3: Commit clears marked state and advances caret rect");

        // 5. Multiline wrap + scroll offset moves caret rect accurately
        g_mock_line_wrap_chars = 10; // u16=14 -> row 1, col 4 -> x=96, y=532
        g_mock_scroll_y = 20.0;      // scrolled down 1 line -> y=512
        NSRect gotScrolled = [view firstRectForCharacterRange:NSMakeRange(14, 0) actualRange:NULL];
        assertRectEq(gotScrolled, expectedScreenRect(win, view, NSMakeRect(96.0, 512.0, 1.0, 20.0)), "multiline scrolled caret");
        // Cross-line range keeps first line anchor
        NSRect gotWrap = [view firstRectForCharacterRange:NSMakeRange(8, 6) actualRange:NULL];
        assertRectEq(gotWrap, expectedScreenRect(win, view, NSMakeRect(136.0, 492.0, 1.0, 20.0)), "cross-line range uses first line");
        puts("PASS 4: Multiline wrap + scroll offset tracking");

        // 6. Clamping when caret scrolls outside view bounds
        g_mock_scroll_y = 800.0; // local y < 0
        NSRect gotClampedTop = [view firstRectForCharacterRange:NSMakeRange(14, 0) actualRange:NULL];
        assertRectEq(gotClampedTop, expectedScreenRect(win, view, NSMakeRect(96.0, 0.0, 1.0, 20.0)), "clamped to top of view");
        g_mock_scroll_y = -400.0; // local y > viewH
        NSRect gotClampedBot = [view firstRectForCharacterRange:NSMakeRange(14, 0) actualRange:NULL];
        assertRectEq(gotClampedBot, expectedScreenRect(win, view, NSMakeRect(96.0, viewH - 20.0, 1.0, 20.0)), "clamped to bottom of view");
        g_mock_scroll_y = 0.0;
        puts("PASS 5: Out-of-bounds scrolled caret clamped to view bounds");

        // 7. Window move updates screen coords and invalidates character coordinates
        invBefore = view.mockContext.invalidateCount;
        [win setFrameOrigin:NSMakePoint(400.0, 300.0)];
        [view windowDidMove:nil];
        assert(view.mockContext.invalidateCount > invBefore);
        NSRect gotMoved = [view firstRectForCharacterRange:NSMakeRange(14, 0) actualRange:NULL];
        assertRectEq(gotMoved, expectedScreenRect(win, view, NSMakeRect(96.0, 532.0, 1.0, 20.0)), "caret after window move");
        puts("PASS 6: Window move invalidates and translates screen coords");

        // 8. Retina scale change (2x -> 1x) keeps logical pt coordinates unchanged
        win.fakeScale = 1.0;
        NSRect got1x = [view firstRectForCharacterRange:NSMakeRange(14, 0) actualRange:NULL];
        assertRectEq(got1x, gotMoved, "1x and 2x DPR produce identical pt rect");
        puts("PASS 7: DPR invariance (1x vs 2x logical points)");

        // 9. syncImeCoordsIfNeeded invalidates when caret shifts even without focus call
        [view syncImeCoordsIfNeeded];
        invBefore = view.mockContext.invalidateCount;
        g_mock_cursor = 18;
        g_mock_ime_gen++;
        [view syncImeCoordsIfNeeded];
        assert(view.mockContext.invalidateCount > invBefore);
        puts("PASS 8: syncImeCoordsIfNeeded triggers invalidation on caret/gen change");

        // 10. Switching input clears stale marked text; fallback to g_ime_rect when bridge unavailable
        [view setMarkedText:@"abc" selectedRange:NSMakeRange(3, 0) replacementRange:NSMakeRange(NSNotFound, 0)];
        assert([view hasMarkedText]);
        carafe_host_focus_ime(99, "", 10.0f, 20.0f, 200.0f, 36.0f, "search");
        assert(![view hasMarkedText]);
        g_mock_bridge_enabled = 0;
        NSRect gotFallback = [view firstRectForCharacterRange:NSMakeRange(0, 0) actualRange:NULL];
        assertRectEq(gotFallback, expectedScreenRect(win, view, NSMakeRect(10.0, 20.0, 200.0, 36.0)), "fallback g_ime_rect when bridge unavailable");
        carafe_host_blur_ime();
        puts("PASS 9: Input switch clears marked state and bridge fallback works");

        // 11. Trackpad scrollWheel: authoritative phase + momentumPhase forwarding
        g_wheel_calls = 0; g_wheel_end_calls = 0; g_wheel_phase_calls = 0;
        g_wheel_last_phase = -1; g_wheel_last_mphase = -1;
        MockScrollEvent *ev = [[MockScrollEvent alloc] init];
        ev.hasPreciseScrollingDeltas = YES;
        ev.locationInWindow = NSMakePoint(120.0, 200.0);

        ev.phase = NSEventPhaseMayBegin; ev.momentumPhase = NSEventPhaseNone; ev.scrollingDeltaX = 0; ev.scrollingDeltaY = 0;
        [view scrollWheel:(NSEvent *)ev];
        assert(g_wheel_phase_calls == 1 && g_wheel_last_phase == 1 && g_wheel_last_mphase == 0 && g_wheel_calls == 0);

        ev.phase = NSEventPhaseBegan; [view scrollWheel:(NSEvent *)ev];
        assert(g_wheel_phase_calls == 2 && g_wheel_last_phase == 2 && g_wheel_last_mphase == 0);

        ev.phase = NSEventPhaseStationary; [view scrollWheel:(NSEvent *)ev];
        assert(g_wheel_phase_calls == 3 && g_wheel_last_phase == 4 && g_wheel_last_mphase == 0 && g_wheel_end_calls == 0);

        ev.phase = NSEventPhaseChanged; ev.scrollingDeltaY = -14.0;
        [view scrollWheel:(NSEvent *)ev];
        assert(g_wheel_phase_calls == 4 && g_wheel_last_phase == 3 && g_wheel_last_mphase == 0);
        assert(fabs(g_wheel_phase_dy - 14.0) < 1e-6);

        ev.phase = NSEventPhaseEnded; ev.scrollingDeltaX = 0; ev.scrollingDeltaY = 0;
        [view scrollWheel:(NSEvent *)ev];
        assert(g_wheel_phase_calls == 5 && g_wheel_last_phase == 5 && g_wheel_last_mphase == 0 && g_wheel_end_calls == 1);

        ev.phase = NSEventPhaseNone; ev.momentumPhase = NSEventPhaseBegan; ev.scrollingDeltaY = -18.0;
        [view scrollWheel:(NSEvent *)ev];
        assert(g_wheel_phase_calls == 6 && g_wheel_last_phase == 0 && g_wheel_last_mphase == 2 && fabs(g_wheel_phase_dy - 18.0) < 1e-6);

        ev.momentumPhase = NSEventPhaseEnded; ev.scrollingDeltaY = 0;
        [view scrollWheel:(NSEvent *)ev];
        assert(g_wheel_phase_calls == 7 && g_wheel_last_phase == 0 && g_wheel_last_mphase == 5 && g_wheel_end_calls == 2);

        ev.momentumPhase = NSEventPhaseCancelled;
        [view scrollWheel:(NSEvent *)ev];
        assert(g_wheel_phase_calls == 8 && g_wheel_last_phase == 0 && g_wheel_last_mphase == 6 && g_wheel_end_calls == 3);

        // Discrete mouse wheel (phase=0, momentumPhase=0)
        ev.hasPreciseScrollingDeltas = NO;
        ev.phase = NSEventPhaseNone; ev.momentumPhase = NSEventPhaseNone; ev.scrollingDeltaY = -2.0;
        [view scrollWheel:(NSEvent *)ev];
        assert(g_wheel_phase_calls == 9 && g_wheel_last_phase == 0 && g_wheel_last_mphase == 0 && fabs(g_wheel_phase_dy - 28.0) < 1e-6);
        puts("PASS 10: macOS trackpad scrollWheel phase + momentumPhase forwarding");

        // 12. CADisplayLink idle coast: stays unpaused across 1..3 inter-event VSyncs (preventing
        //     macOS pause/unpause VSync-miss FPS halving during trackpad overscroll) and pauses cleanly at tick 4.
        //     Use a fresh view with `_forceNextFrame` cleared via a mocked draw so this runs headlessly in CI.
        TestableCarafeView *dlView = [[TestableCarafeView alloc] initWithFrame:NSMakeRect(0, 0, viewW, viewH)];
        dlView.suppressMetalDraw = YES;
        [dlView setValue:@NO forKey:@"_forceNextFrame"];
        MockDisplayLink *mockLink = [MockDisplayLink new];
        mockLink.paused = NO;
        mockLink.timestamp = 100.0;
        mockLink.targetTimestamp = 100.0 + 1.0 / 120.0;
        [dlView wakeDisplayLink];
        [dlView onDisplayLink:(CADisplayLink *)mockLink]; // draws frame; must NOT pause immediately
        assert(dlView.redrawCalls == 1 && mockLink.paused == NO);
        [dlView onDisplayLink:(CADisplayLink *)mockLink]; // idle tick 1 (0 redraw work)
        assert(dlView.redrawCalls == 1 && mockLink.paused == NO);
        [dlView onDisplayLink:(CADisplayLink *)mockLink]; // idle tick 2 (0 redraw work)
        assert(dlView.redrawCalls == 1 && mockLink.paused == NO);
        [dlView onDisplayLink:(CADisplayLink *)mockLink]; // idle tick 3 (0 redraw work)
        assert(dlView.redrawCalls == 1 && mockLink.paused == NO);
        [dlView onDisplayLink:(CADisplayLink *)mockLink]; // idle tick 4 -> clean 0%-idle pause
        assert(dlView.redrawCalls == 1 && mockLink.paused == YES);
        // Waking again resets the idle coast counter cleanly
        mockLink.paused = NO;
        [dlView wakeDisplayLink];
        [dlView onDisplayLink:(CADisplayLink *)mockLink];
        assert(dlView.redrawCalls == 2 && mockLink.paused == NO);
        puts("PASS 11: macOS CADisplayLink 4-VSync idle coast prevents pause/unpause VSync misses");

        // 13. Live keyboard modifier query returns canonical 4-bit mask (0..15)
        int32_t liveMods = carafe_host_modifiers();
        assert((liveMods & ~0xF) == 0);
        puts("PASS 12: macOS carafe_host_modifiers returns normalized 4-bit mask");

        // 14. Native menu registration is strictly idempotent (re-registering a full menu group
        //     never duplicates items or separators and updates action tags in place).
        NSMenu *testMainMenu = [[NSMenu alloc] initWithTitle:@""];
        NSMenuItem *winItem = [[NSMenuItem alloc] initWithTitle:@"Window" action:nil keyEquivalent:@""];
        winItem.submenu = [[NSMenu alloc] initWithTitle:@"Window"];
        [testMainMenu addItem:winItem];
        [NSApp setMainMenu:testMainMenu];
        for (int pass = 0; pass < 2; pass++) {
            int32_t baseId = pass * 100;
            carafe_host_add_menu_item("View", "Command Palette…", "P", 12, baseId + 1);
            carafe_host_add_menu_item("View", "Live Filter Lens…", "F", 12, baseId + 2);
            carafe_host_add_menu_item("View", "-", "", 0, baseId + 3);
            carafe_host_add_menu_item("View", "Toggle Sidebar", "b", 4, baseId + 4);
            carafe_host_add_menu_item("View", "-", "", 0, baseId + 5);
            carafe_host_add_menu_item("View", "Toggle Light / Dark Theme", "T", 12, baseId + 6);
        }
        NSMenuItem *viewTop = [testMainMenu itemWithTitle:@"View"];
        assert(viewTop != nil && viewTop.submenu != nil);
        assert(viewTop.submenu.numberOfItems == 6); // 4 items + 2 separators, zero duplicates!
        assert([viewTop.submenu itemAtIndex:0].tag == 101);
        assert([viewTop.submenu itemAtIndex:2].isSeparatorItem);
        assert([viewTop.submenu itemAtIndex:3].tag == 104);
        assert([viewTop.submenu itemAtIndex:4].isSeparatorItem);
        assert([viewTop.submenu itemAtIndex:5].tag == 106);
        puts("PASS 13: macOS carafe_host_add_menu_item is strictly idempotent");

        puts("ALL macOS IME tests PASSED");
    }
    return 0;
}
