// Carafe Native iOS UIKit Shell (`host/apple/carafe_ios.m`)
//
// Thin UIKit host (`UIApplicationDelegate`, `CAMetalLayer`, `UIKeyInput`, touch pan scrolling,
// `UIPasteboard`, `UIApplication.openURL`, safe-area insets) sharing 100% of the Metal 4-primitive
// shader, CoreText Glyph Atlas, `OP_IMAGE`, and `NSURLSession` HTTP/SSE/Timer core in `carafe_apple_core.h`.

#import "carafe_apple_core.h"

@interface CarafeIOSView : UIView <UIKeyInput> {
    CarafeMetalRenderer *_renderer;
    BOOL _inited;
    CGFloat _lastDpr;
}
- (void)redrawIfDirty:(BOOL)force;
@end

static CarafeIOSView *g_ios_view = nil;
static atomic_bool    g_ios_redraw_pending = ATOMIC_VAR_INIT(false);

static void carafe_platform_schedule_redraw(void) {
    if (!g_ios_view) return;
    bool expected = false;
    if (!atomic_compare_exchange_strong(&g_ios_redraw_pending, &expected, true)) return;
    dispatch_async(dispatch_get_main_queue(), ^{
        atomic_store(&g_ios_redraw_pending, false);
        if (g_ios_view) [g_ios_view redrawIfDirty:NO];
    });
}

void carafe_host_set_cursor(const char *cursor) { (void)cursor; }

void carafe_host_focus_ime(int32_t inputId, const char *text, float x, float y, float w, float h) {
    (void)inputId; (void)text; (void)x; (void)y; (void)w; (void)h;
    if (g_ios_view) [g_ios_view becomeFirstResponder];
}

void carafe_host_blur_ime(void) {
    if (g_ios_view) [g_ios_view resignFirstResponder];
}

void carafe_host_clipboard_write(const char *text) {
    UIPasteboard.generalPasteboard.string = text ? [NSString stringWithUTF8String:text] : @"";
}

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
    return self;
}

- (BOOL)canBecomeFirstResponder { return YES; }

- (void)layoutSubviews {
    [super layoutSubviews];
    [self redrawIfDirty:YES];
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
    uint8_t changed = carafe_step_frame((double)sz.width, (double)sz.height, NULL);
    if (!changed && !force && !dprChanged) return;
    if (!_renderer) return;

    CAMetalLayer *ml = (CAMetalLayer *)self.layer;
    CGSize wantSize = CGSizeMake(sz.width * dpr, sz.height * dpr);
    if (fabs(ml.contentsScale - dpr) > 0.01) {
        ml.contentsScale = dpr;
    }
    if (!CGSizeEqualToSize(ml.drawableSize, wantSize)) {
        ml.drawableSize = wantSize;
    }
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
    [self redrawIfDirty:NO];
}

- (void)touchesMoved:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
    (void)event;
    UITouch *t = [touches anyObject];
    if (!t) return;
    CGPoint p = [t locationInView:self];
    carafe_touch_move((double)p.x, (double)p.y, NULL);
    carafe_platform_schedule_redraw();
}

- (void)touchesEnded:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
    (void)event;
    UITouch *t = [touches anyObject];
    if (!t) return;
    CGPoint p = [t locationInView:self];
    carafe_touch_end((double)p.x, (double)p.y, NULL);
    [self redrawIfDirty:NO];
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
