// Carafe Native iOS UIKit Shell (`host/apple/carafe_ios.m`)
//
// Thin UIKit host (`UIApplicationDelegate`, `CAMetalLayer`, `UIKeyInput`, touch pan scrolling,
// `UIPasteboard`, `UIApplication.openURL`, safe-area insets) sharing 100% of the Metal 4-primitive
// shader, CoreText Glyph Atlas, `OP_IMAGE`, and `NSURLSession` HTTP/SSE/Timer core in `carafe_apple_core.h`.

#import "carafe_apple_core.h"

@interface CarafeIOSView : UIView <UIKeyInput> {
    CarafeMetalRenderer *_renderer;
    CADisplayLink *_displayLink;
    BOOL _needsFrame;
    BOOL _presentedScrollThisStep;
    BOOL _inited;
    CGFloat _lastDpr;
    float _lastPacedHz;
}
- (void)redrawIfDirty:(BOOL)force;
- (int32_t)presentCompScrollClipX:(float)cx clipY:(float)cy clipW:(float)cw clipH:(float)ch deltaY:(float)dy thumbY:(float)ty inOverlay:(int32_t)inOv;
- (void)wakeDisplayLink;
- (void)onDisplayLink:(CADisplayLink *)link;
@end

static CarafeIOSView *g_ios_view = nil;
static atomic_bool    g_ios_redraw_pending = ATOMIC_VAR_INIT(false);

static void carafe_platform_schedule_redraw(void) {
    if (!g_ios_view) return;
    if ([NSThread isMainThread]) {
        [g_ios_view wakeDisplayLink];
        return;
    }
    bool expected = false;
    if (!atomic_compare_exchange_strong(&g_ios_redraw_pending, &expected, true)) return;
    dispatch_async(dispatch_get_main_queue(), ^{
        atomic_store(&g_ios_redraw_pending, false);
        if (g_ios_view) [g_ios_view wakeDisplayLink];
    });
}

static int32_t carafe_platform_present_scroll(
    float clipX, float clipY, float clipW, float clipH,
    float deltaY, float thumbY, int32_t inOverlay
) {
    if (!g_ios_view) return 0;
    return [g_ios_view presentCompScrollClipX:clipX clipY:clipY clipW:clipW clipH:clipH
                                       deltaY:deltaY thumbY:thumbY inOverlay:inOverlay];
}

int32_t carafe_host_reduced_motion(void) {
    return UIAccessibilityIsReduceMotionEnabled() ? 1 : 0;
}

void carafe_host_set_cursor(const char *cursor) { (void)cursor; }

void carafe_host_focus_ime(int32_t inputId, const char *text, float x, float y, float w, float h, const char *enterKeyHint) {
    (void)inputId; (void)text; (void)x; (void)y; (void)w; (void)h; (void)enterKeyHint;
    if (g_ios_view) [g_ios_view becomeFirstResponder];
}

void carafe_host_blur_ime(void) {
    if (g_ios_view) [g_ios_view resignFirstResponder];
}

void carafe_host_clipboard_write_rich(const char *plain, const char *html) {
    NSMutableDictionary *d = [NSMutableDictionary dictionary];
    d[@"public.utf8-plain-text"] = plain ? [NSString stringWithUTF8String:plain] : @"";
    if (html && html[0]) d[@"public.html"] = [NSString stringWithUTF8String:html];
    UIPasteboard.generalPasteboard.items = @[d];
}
void carafe_host_clipboard_write(const char *text) { UIPasteboard.generalPasteboard.string = text ? [NSString stringWithUTF8String:text] : @""; }

void carafe_host_clipboard_read(void) {
    NSString *s = UIPasteboard.generalPasteboard.string ?: @"";
    carafe_on_clipboard(gs_dup_cstr(s.UTF8String), NULL);
    carafe_platform_schedule_redraw();
}

void carafe_host_open_url(const char *url) {
    if (!url || url[0] == '\0') return;
    NSURL *u = [NSURL URLWithString:[NSString stringWithUTF8String:url]];
    if (u) [[UIApplication sharedApplication] openURL:u options:@{} completionHandler:nil];
}

void carafe_host_pick_files(int32_t reqId, const char *accept, int32_t multiple, int32_t maxBytes) {
    (void)reqId; (void)accept; (void)multiple; (void)maxBytes;
}

void carafe_host_set_file_drop(int32_t enabled, int32_t maxBytes) {
    (void)enabled; (void)maxBytes;
}

@implementation CarafeIOSView

+ (Class)layerClass { return [CAMetalLayer class]; }

- (instancetype)initWithFrame:(CGRect)frame {
    self = [super initWithFrame:frame];
    if (!self) return nil;
    CAMetalLayer *ml = (CAMetalLayer *)self.layer;
    id<MTLDevice> dev = MTLCreateSystemDefaultDevice();
    ml.device = dev;
    ml.pixelFormat = MTLPixelFormatBGRA8Unorm;
    ml.framebufferOnly = YES;
    if (dev) _renderer = [[CarafeMetalRenderer alloc] initWithDevice:dev];
    _inited = NO;
    _lastPacedHz = -1.0f;
    return self;
}

- (void)dealloc {
    if (_displayLink) {
        [_displayLink invalidate];
        _displayLink = nil;
    }
}

- (void)willMoveToWindow:(UIWindow *)newWindow {
    if (!newWindow && _displayLink) {
        [_displayLink invalidate];
        _displayLink = nil;
    }
    [super willMoveToWindow:newWindow];
}

- (void)didMoveToWindow {
    [super didMoveToWindow];
    if (self.window && !_displayLink) {
        _displayLink = [CADisplayLink displayLinkWithTarget:self selector:@selector(onDisplayLink:)];
        _displayLink.preferredFrameRateRange = CAFrameRateRangeMake(60.0f, 120.0f, 120.0f);
        _lastPacedHz = 0.0f;
        _displayLink.paused = !_needsFrame;
        [_displayLink addToRunLoop:[NSRunLoop mainRunLoop] forMode:NSRunLoopCommonModes];
    }
}

- (void)wakeDisplayLink {
    _needsFrame = YES;
    if (_displayLink) {
        carafe_update_display_link_rate(_displayLink, &_lastPacedHz);
        if (_displayLink.paused) _displayLink.paused = NO;
    } else {
        bool expected = false;
        if (atomic_compare_exchange_strong(&g_ios_redraw_pending, &expected, true)) {
            dispatch_async(dispatch_get_main_queue(), ^{
                atomic_store(&g_ios_redraw_pending, false);
                [self redrawIfDirty:NO];
            });
        }
    }
}

- (void)onDisplayLink:(CADisplayLink *)link {
    _needsFrame = NO;
    [self redrawIfDirty:NO];
    if (_needsFrame) carafe_update_display_link_rate(link, &_lastPacedHz);
    else link.paused = YES;
}

- (BOOL)canBecomeFirstResponder { return YES; }

- (void)layoutSubviews {
    [super layoutSubviews];
    [self redrawIfDirty:YES];
}

- (int32_t)presentCompScrollClipX:(float)cx clipY:(float)cy clipW:(float)cw clipH:(float)ch
                           deltaY:(float)dy thumbY:(float)ty inOverlay:(int32_t)inOv {
    CGSize sz = self.bounds.size;
    if (sz.width <= 0 || sz.height <= 0 || !_renderer || ![_renderer canCompScroll:(inOv != 0)]) return 0;
    CGFloat dpr = self.window.screen.scale > 0 ? self.window.screen.scale : [UIScreen mainScreen].scale;
    if (dpr < 1.0) dpr = 2.0;
    CAMetalLayer *ml = (CAMetalLayer *)self.layer;
    CGSize wantSize = CGSizeMake(sz.width * dpr, sz.height * dpr);
    if (fabs(ml.contentsScale - dpr) > 0.01) ml.contentsScale = dpr;
    if (!CGSizeEqualToSize(ml.drawableSize, wantSize)) ml.drawableSize = wantSize;
    _lastDpr = dpr;
    id<CAMetalDrawable> drawable = [ml nextDrawable];
    if (!drawable) return 0;
    if ([_renderer renderCompScrollIntoTexture:drawable.texture drawable:drawable
                                         clipX:cx clipY:cy clipW:cw clipH:ch
                                        deltaY:dy thumbY:ty inOverlay:(inOv != 0)]) {
        _presentedScrollThisStep = YES;
        return 1;
    }
    return 0;
}

- (void)redrawIfDirty:(BOOL)force {
    CGSize sz = self.bounds.size;
    if (sz.width <= 0 || sz.height <= 0) return;
    CGFloat dpr = self.window.screen.scale > 0 ? self.window.screen.scale : [UIScreen mainScreen].scale;
    if (dpr < 1.0) dpr = 2.0;

    if (!_inited) {
        _inited = YES;
        carafe_init((double)sz.width, (double)sz.height, NULL);
    }

    BOOL dprChanged = (fabs(dpr - _lastDpr) > 0.01);
    _presentedScrollThisStep = NO;
    uint8_t changed = carafe_step_frame((double)sz.width, (double)sz.height, NULL);
    if (_presentedScrollThisStep) return;
    if (!changed && !force && !dprChanged) return;
    if (!_renderer) return;

    CAMetalLayer *ml = (CAMetalLayer *)self.layer;
    CGSize wantSize = CGSizeMake(sz.width * dpr, sz.height * dpr);
    if (fabs(ml.contentsScale - dpr) > 0.01) ml.contentsScale = dpr;
    if (!CGSizeEqualToSize(ml.drawableSize, wantSize)) ml.drawableSize = wantSize;
    _lastDpr = dpr;

    id<CAMetalDrawable> drawable = [ml nextDrawable];
    if (!drawable) return;
    [_renderer renderIntoTexture:drawable.texture drawable:drawable logicalW:(float)sz.width logicalH:(float)sz.height dpr:(float)dpr];
}

- (void)touchesBegan:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
    (void)event;
    UITouch *t = [touches anyObject];
    if (!t) return;
    CGPoint p = [t locationInView:self];
    carafe_touch_start((double)p.x, (double)p.y, NULL);
    carafe_platform_schedule_redraw();
}

- (void)touchesMoved:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
    UITouch *t = [touches anyObject];
    if (!t) return;
    NSArray<UITouch *> *coalesced = [event coalescedTouchesForTouch:t];
    if (coalesced.count == 0) coalesced = @[t];
    for (UITouch *ct in coalesced) {
        CGPoint p = [ct locationInView:self];
        carafe_touch_move((double)p.x, (double)p.y, NULL);
    }
    carafe_platform_schedule_redraw();
}

- (void)touchesEnded:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
    (void)event;
    UITouch *t = [touches anyObject];
    if (!t) return;
    CGPoint p = [t locationInView:self];
    carafe_touch_end((double)p.x, (double)p.y, NULL);
    carafe_platform_schedule_redraw();
}

- (void)touchesCancelled:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
    (void)touches; (void)event;
    carafe_touch_cancel(NULL);
    carafe_platform_schedule_redraw();
}

// UIKeyInput for iOS system & CJK keyboards
- (BOOL)hasText { return YES; }

- (void)insertText:(NSString *)text {
    if ([text isEqualToString:@"\n"]) {
        carafe_key_down(gs_dup_cstr("Enter"), 0, 0, NULL);
    } else if (text.length > 0) {
        carafe_ime_commit(gs_dup_cstr(text.UTF8String), NULL);
    }
    [self redrawIfDirty:NO];
}

- (void)deleteBackward {
    carafe_key_down(gs_dup_cstr("Backspace"), 0, 0, NULL);
    [self redrawIfDirty:NO];
}

@end

@interface CarafeIOSAppDelegate : UIResponder <UIApplicationDelegate>
@property (strong, nonatomic) UIWindow *window;
@end

@implementation CarafeIOSAppDelegate

- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)launchOptions {
    (void)application; (void)launchOptions;
    CGRect bounds = [UIScreen mainScreen].bounds;
    self.window = [[UIWindow alloc] initWithFrame:bounds];
    UIViewController *vc = [[UIViewController alloc] init];
    CarafeIOSView *view = [[CarafeIOSView alloc] initWithFrame:bounds];
    view.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
    g_ios_view = view;
    vc.view = view;
    self.window.rootViewController = vc;
    [self.window makeKeyAndVisible];
    [view redrawIfDirty:YES];
    return YES;
}

@end

int main(int argc, char *argv[]) {
    int stack_anchor = 0;
    gc_init_with_stack(4 * 1024 * 1024, &stack_anchor);
    gc_enable_generational();
    __sidra_carafe_boot();
    @autoreleasepool {
        return UIApplicationMain(argc, argv, nil, NSStringFromClass([CarafeIOSAppDelegate class]));
    }
}
